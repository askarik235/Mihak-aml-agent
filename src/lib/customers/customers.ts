import "server-only";

import { z } from "zod";
import { oneOrNone } from "@/lib/cases/open-case";
import { MAX_HITS, parseCustomerQuery } from "@/lib/customers/search";
import { supabaseAdmin } from "@/lib/supabase/server";

// ---------- Finding a customer ----------

export type CustomerHit = {
  customerId: string;
  name: string;
  nationality: string;
  documentNumber: string;
  lastSeen: string;
  cashFils: number; // all cash ever paid on this passport, cancelled payments left out
};

/** Newest first. An empty search gives the newest customers. */
export async function findCustomers(shopId: string, typed: string): Promise<CustomerHit[]> {
  const q = parseCustomerQuery(typed);
  let query = supabaseAdmin()
    .from("id_documents")
    .select("customer_id, full_name, nationality, document_number, created_at, customers!inner(shop_id, cases(payments(amount_fils, method, voided_at)))")
    .eq("customers.shop_id", shopId);
  if (q.by === "document") query = query.ilike("document_number", `${q.prefix}%`);
  // Every word must be in the name, in any order.
  if (q.by === "name") for (const word of q.words) query = query.ilike("full_name", `%${word}%`);
  const { data, error } = await query.order("created_at", { ascending: false }).limit(500);
  if (error) throw new Error(`Customer search failed: ${error.code}`);

  const rows = z
    .array(
      z.object({
        customer_id: z.uuid(),
        full_name: z.string(),
        nationality: z.string(),
        document_number: z.string(),
        created_at: z.string(),
        customers: z.object({
          cases: z.array(
            z.object({ payments: z.array(z.object({ amount_fils: z.number().int(), method: z.string(), voided_at: z.string().nullable() })) }),
          ),
        }),
      }),
    )
    .parse(data);
  // One line per customer: their newest ID upload.
  const hits = new Map<string, CustomerHit>();
  for (const r of rows) {
    if (hits.has(r.customer_id)) continue;
    hits.set(r.customer_id, {
      customerId: r.customer_id,
      name: r.full_name,
      nationality: r.nationality,
      documentNumber: r.document_number,
      lastSeen: r.created_at,
      cashFils: r.customers.cases
        .flatMap((c) => c.payments)
        .filter((p) => p.method === "cash" && !p.voided_at)
        .reduce((sum, p) => sum + p.amount_fils, 0),
    });
  }
  return [...hits.values()].slice(0, MAX_HITS);
}

// ---------- Everything about one customer ----------

const historySchema = z.object({
  id: z.uuid(),
  nationality: z.string(),
  document_number: z.string(),
  cases: z.array(
    z.object({
      id: z.uuid(),
      status: z.enum(["open", "closed"]),
      opened_at: z.string(),
      closed_at: z.string().nullable(),
      id_documents: z.array(
        z.object({
          id: z.uuid(),
          document_type: z.enum(["passport", "emirates_id"]),
          full_name: z.string(),
          date_of_birth: z.string(),
          expiry_date: z.string(),
          mrz_valid: z.boolean().nullable(),
        }),
      ),
      payments: z.array(
        z.object({
          id: z.uuid(),
          amount_fils: z.number().int(),
          method: z.enum(["cash", "card", "transfer", "other"]),
          paid_at: z.string(),
          voided_at: z.string().nullable(),
          void_reason: z.string().nullable(),
        }),
      ),
      decisions: z.array(
        z.object({
          id: z.uuid(),
          action: z.enum(["STOP_AND_ESCALATE", "PAUSE_FOR_REVIEW", "NEED_DOCUMENT", "PROCEED"]),
          screening: z.enum(["CLEAR", "POSSIBLE_MATCH", "MATCH", "NOT_SCREENED"]),
          report_due_date: z.string().nullable(),
          rule_result: z.object({ linked_cash_total_aed: z.number(), linked_payment_count: z.number() }),
          decided_at: z.string(),
          screenings: z.object({ list_versions: z.array(z.object({ source: z.string(), version: z.string() })) }).nullable(),
          reviews: z.array(
            z.object({
              disposition: z.enum(["CLEARED", "ESCALATED"]),
              reason: z.string(),
              created_at: z.string(),
              reviewer_id: z.uuid(),
            }),
          ),
          ai_reviews: oneOrNone(
            z.object({
              status: z.enum(["running", "done", "failed"]),
              risk: z.enum(["low", "medium", "high"]).nullable(),
              recommendation: z.enum(["proceed", "review", "escalate"]).nullable(),
              summary: z.string().nullable(),
              failure: z.string().nullable(),
              ai_steps: z.array(z.object({ step_no: z.number(), tool: z.string(), why: z.string().nullable(), finding: z.string() })),
            }),
          ),
        }),
      ),
      holds: z.array(
        z.object({
          id: z.uuid(),
          reason_code: z.string(),
          evidence: z.string(),
          placed_at: z.string(),
          resolution: z.enum(["CLEARED", "ESCALATED"]).nullable(),
        }),
      ),
      reports: z.array(z.object({ status: z.string(), goaml_reference: z.string().nullable(), submitted_at: z.string().nullable() })),
      audit_log: z.array(
        z.object({
          seq: z.number(),
          actor: z.string(),
          event: z.string(),
          data: z.record(z.string(), z.unknown()),
          created_at: z.string(),
        }),
      ),
    }),
  ),
});
export type Visit = z.infer<typeof historySchema>["cases"][number];
const personSchema = z.object({
  id: z.uuid(),
  document_number: z.string(),
  id_documents: z.array(z.object({ full_name: z.string(), created_at: z.string() })),
});
const linksSchema = z.array(
  z.object({ same_person: z.boolean(), answered_at: z.string(), answered_by: z.uuid(), a: personSchema, b: personSchema }),
);
/** An officer's answer about this customer and one with another passport. */
export type CustomerLink = {
  customerId: string;
  name: string;
  documentNumber: string;
  same: boolean;
  by: string; // staff id
  at: string;
};

export type CustomerHistory = {
  nationality: string;
  documentNumber: string;
  links: CustomerLink[]; // the newest answer per other customer
  visits: Visit[]; // newest first; inside a visit everything is oldest first
  staff: Map<string, string>; // staff id -> name
};

/** Null if this shop has no such customer. Read-only. */
export async function getCustomerHistory(shopId: string, customerId: string): Promise<CustomerHistory | null> {
  const db = supabaseAdmin();
  const id = z.uuid().parse(customerId); // goes into a filter string below
  const [customer, staff, links] = await Promise.all([
    db
      .from("customers")
      .select(
        `id, nationality, document_number,
         cases(id, status, opened_at, closed_at,
           id_documents(id, document_type, full_name, date_of_birth, expiry_date, mrz_valid, created_at),
           payments(id, amount_fils, method, paid_at, voided_at, void_reason),
           decisions(id, action, screening, report_due_date, rule_result, decided_at,
             screenings(list_versions), reviews(disposition, reason, created_at, reviewer_id),
             ai_reviews(status, risk, recommendation, summary, failure, ai_steps(step_no, tool, why, finding))),
           holds(id, reason_code, evidence, placed_at, resolution),
           reports(status, goaml_reference, submitted_at),
           audit_log(seq, actor, event, data, created_at))`,
      )
      .eq("shop_id", shopId) // the shop comes from the login, never from the link
      .eq("id", customerId)
      .order("opened_at", { referencedTable: "cases", ascending: false })
      .order("created_at", { referencedTable: "cases.id_documents", ascending: true })
      .order("paid_at", { referencedTable: "cases.payments", ascending: true })
      .order("decided_at", { referencedTable: "cases.decisions", ascending: true })
      .order("placed_at", { referencedTable: "cases.holds", ascending: true })
      .order("step_no", { referencedTable: "cases.decisions.ai_reviews.ai_steps", ascending: true })
      .order("seq", { referencedTable: "cases.audit_log", ascending: true })
      .maybeSingle(),
    db.from("staff").select("id, display_name").eq("shop_id", shopId),
    db
      .from("customer_links")
      .select(
        `same_person, answered_at, answered_by,
         a:customers!customer_links_a_fk(id, document_number, id_documents(full_name, created_at)),
         b:customers!customer_links_b_fk(id, document_number, id_documents(full_name, created_at))`,
      )
      .eq("shop_id", shopId)
      .or(`customer_a.eq.${id},customer_b.eq.${id}`)
      .order("id", { ascending: false }),
  ]);
  if (customer.error) throw new Error(`Customer history lookup failed: ${customer.error.code}`);
  if (staff.error) throw new Error(`Staff names lookup failed: ${staff.error.code}`);
  if (links.error) throw new Error(`Customer links lookup failed: ${links.error.code}`);
  if (!customer.data) return null;

  const newest = new Map<string, CustomerLink>();
  for (const l of linksSchema.parse(links.data)) {
    const other = l.a.id === id ? l.b : l.a;
    if (newest.has(other.id)) continue;
    newest.set(other.id, {
      customerId: other.id,
      name: other.id_documents.toSorted((x, y) => y.created_at.localeCompare(x.created_at))[0]?.full_name ?? "Unknown customer",
      documentNumber: other.document_number,
      same: l.same_person,
      by: l.answered_by,
      at: l.answered_at,
    });
  }

  const c = historySchema.parse(customer.data);
  return {
    nationality: c.nationality,
    documentNumber: c.document_number,
    links: [...newest.values()],
    visits: c.cases,
    staff: new Map(staff.data.map((s) => [String(s.id), String(s.display_name)])),
  };
}
