import "server-only";

import { cache } from "react";
import { z } from "zod";
import { draftDpmsr, parseDraft, reportStage, type DpmsrDraft, type ReportStage } from "@/lib/reports/dpmsr";
import { supabaseAdmin } from "@/lib/supabase/server";

const submittedSchema = z.object({
  status: z.enum(["DRAFT", "SUBMITTED"]),
  goaml_reference: z.string().nullable(),
  submitted_at: z.string().nullable(),
});
const reviewsSchema = z.array(z.object({ disposition: z.enum(["CLEARED", "ESCALATED"]) }));

// ---------- The list: every sale whose newest check asked for a report ----------

export type ReportItem = {
  caseId: string;
  customer: string | null;
  totalAed: number;
  dueDate: string;
  stage: ReportStage;
  reference: string | null;
};

const listSchema = z.array(
  z.object({
    id: z.uuid(),
    status: z.enum(["open", "closed"]),
    reports: z.array(submittedSchema),
    decisions: z.array(
      z.object({
        action: z.string(),
        report: z.enum(["NOT_REQUIRED", "DPMSR_REQUIRED"]),
        report_due_date: z.string().nullable(),
        rule_result: z.object({ linked_cash_total_aed: z.number() }),
        id_documents: z.object({ full_name: z.string() }).nullable(),
        reviews: reviewsSchema,
      }),
    ),
  }),
);

/** Closest deadline first. Reads the newest 1,000 sales, far more than two weeks' worth. */
export const listReports = cache(async (shopId: string): Promise<ReportItem[]> => {
  const { data, error } = await supabaseAdmin()
    .from("cases")
    .select(
      `id, status,
       reports(status, goaml_reference, submitted_at),
       decisions(action, report, report_due_date, rule_result, decided_at, id_documents(full_name), reviews(disposition))`,
    )
    .eq("shop_id", shopId)
    .order("opened_at", { ascending: false })
    .limit(1000)
    .order("decided_at", { referencedTable: "decisions", ascending: false })
    .limit(1, { referencedTable: "decisions" });
  if (error) throw new Error(`Report list lookup failed: ${error.code}`);

  return listSchema
    .parse(data)
    .flatMap((c) => {
      const d = c.decisions[0];
      if (!d?.report_due_date || d.report !== "DPMSR_REQUIRED") return [];
      const filed = c.reports.find((r) => r.status === "SUBMITTED");
      return [
        {
          caseId: c.id,
          customer: d.id_documents?.full_name ?? null,
          totalAed: d.rule_result.linked_cash_total_aed,
          dueDate: d.report_due_date,
          stage: reportStage({
            caseStatus: c.status,
            action: d.action,
            review: d.reviews[0]?.disposition ?? null,
            submitted: filed !== undefined,
          }),
          reference: filed?.goaml_reference ?? null,
        },
      ];
    })
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate));
});

// ---------- One report ----------

export type Report = {
  stage: ReportStage;
  draft: DpmsrDraft;
  submitted: { reference: string; at: string; by: string } | null;
};

const documentSchema = z.object({
  document_type: z.enum(["passport", "emirates_id"]),
  full_name: z.string(),
  nationality: z.string(),
  date_of_birth: z.string(),
  document_number: z.string(),
  expiry_date: z.string(),
});
const person = (doc: z.infer<typeof documentSchema>): DpmsrDraft["customer"] => ({
  fullName: doc.full_name,
  dateOfBirth: doc.date_of_birth,
  nationality: doc.nationality,
  documentType: doc.document_type,
  documentNumber: doc.document_number,
  documentExpiry: doc.expiry_date,
});

const caseSchema = z.object({
  id: z.uuid(),
  customer_id: z.uuid().nullable(),
  status: z.enum(["open", "closed"]),
  shops: z.object({ name: z.string() }),
  reports: z.array(submittedSchema.extend({ draft: z.unknown(), staff: z.object({ display_name: z.string() }).nullable() })),
  decisions: z.array(
    z.object({
      id: z.uuid(),
      action: z.string(),
      report: z.enum(["NOT_REQUIRED", "DPMSR_REQUIRED"]),
      report_due_date: z.string().nullable(),
      unverified: z.array(z.string()),
      rule_result: z.object({
        linked_cash_total_aed: z.number(),
        linked_payment_count: z.number(),
        window_days: z.number(),
        transaction_at: z.string(),
        payment_ids: z.array(z.uuid()),
      }),
      id_documents: documentSchema.nullable(),
      reviews: reviewsSchema,
    }),
  ),
});

const paymentsSchema = z.array(
  z.object({
    id: z.uuid(),
    case_id: z.uuid(),
    amount_fils: z.number().int(),
    method: z.string(),
    paid_at: z.string(),
    voided_at: z.string().nullable(),
    cases: z.object({
      customer_id: z.uuid().nullable(),
      reports: z.array(submittedSchema),
      id_documents: z.array(documentSchema.extend({ created_at: z.string() })),
    }),
  }),
);

const newestDocument = (docs: (z.infer<typeof documentSchema> & { created_at: string })[]) => {
  const newest = docs.toSorted((a, b) => b.created_at.localeCompare(a.created_at))[0];
  return newest ? person(newest) : null;
};

/** Null if this shop has no such sale, or it needs no report. */
export async function getReport(shopId: string, caseId: string): Promise<Report | null> {
  const db = supabaseAdmin();
  const { data, error } = await db
    .from("cases")
    .select(
      `id, customer_id, status, shops(name),
       reports(status, goaml_reference, submitted_at, draft, staff(display_name)),
       decisions(id, action, report, report_due_date, unverified, rule_result, decided_at,
                 id_documents(document_type, full_name, nationality, date_of_birth, document_number, expiry_date),
                 reviews(disposition))`,
    )
    .eq("shop_id", shopId) // the shop comes from the login, never from the link
    .eq("id", caseId)
    .order("decided_at", { referencedTable: "decisions", ascending: false })
    .limit(1, { referencedTable: "decisions" })
    .maybeSingle();
  if (error) throw new Error(`Report lookup failed: ${error.code}`);
  if (!data) return null;
  const c = caseSchema.parse(data);

  // Already filed: show exactly what was saved then, never a new draft.
  const filed = c.reports.find((r) => r.status === "SUBMITTED");
  if (filed) {
    return {
      stage: "SUBMITTED",
      draft: parseDraft(filed.draft),
      submitted: {
        reference: filed.goaml_reference ?? "",
        at: filed.submitted_at ?? "",
        by: filed.staff?.display_name ?? "an officer",
      },
    };
  }

  const d = c.decisions[0];
  const doc = d?.id_documents;
  if (!d?.report_due_date || d.report !== "DPMSR_REQUIRED" || !doc) return null;

  const { data: rows, error: payError } = await db
    .from("payments")
    .select(
      `id, case_id, amount_fils, method, paid_at, voided_at,
       cases!inner(shop_id, customer_id, reports(status, goaml_reference, submitted_at),
                   id_documents(document_type, full_name, nationality, date_of_birth, document_number, expiry_date, created_at))`,
    )
    .eq("cases.shop_id", shopId)
    .in("id", d.rule_result.payment_ids);
  if (payError) throw new Error(`Report payments lookup failed: ${payError.code}`);

  return {
    stage: reportStage({ caseStatus: c.status, action: d.action, review: d.reviews[0]?.disposition ?? null, submitted: false }),
    submitted: null,
    draft: draftDpmsr({
      caseId: c.id,
      shopName: c.shops.name,
      document: person(doc),
      payments: paymentsSchema.parse(rows).map((p) => ({
        id: p.id,
        caseId: p.case_id,
        amountFils: p.amount_fils,
        method: p.method,
        paidAt: p.paid_at,
        cancelled: p.voided_at !== null,
        reportedAs: p.cases.reports.find((r) => r.status === "SUBMITTED")?.goaml_reference ?? null,
        paidOn: p.cases.customer_id === c.customer_id ? null : newestDocument(p.cases.id_documents),
      })),
      decision: {
        id: d.id,
        dueDate: d.report_due_date,
        unverified: d.unverified,
        linkedCashTotalAed: d.rule_result.linked_cash_total_aed,
        linkedPaymentCount: d.rule_result.linked_payment_count,
        windowDays: d.rule_result.window_days,
        transactionAt: d.rule_result.transaction_at,
      },
    }),
  };
}

export type SubmitResult = "SUBMITTED" | "ALREADY_SUBMITTED" | "NOTHING_TO_SUBMIT" | "NOT_AN_OFFICER";

/**
 * The officer has filed the report on goAML. Mihak sends nothing: it keeps the
 * exact version filed, with the reference. The draft is built here on the
 * server, never taken from the browser.
 */
export async function markReportSubmitted(input: {
  officerId: string;
  shopId: string;
  caseId: string;
  decisionId: string; // the check the officer was looking at
  goamlReference: string;
}): Promise<SubmitResult> {
  const report = await getReport(input.shopId, input.caseId);
  if (!report) return "NOTHING_TO_SUBMIT";
  if (report.stage === "SUBMITTED") return "ALREADY_SUBMITTED";
  if (report.stage === "OPEN" || report.draft.decisionId !== input.decisionId) return "NOTHING_TO_SUBMIT";

  const { error } = await supabaseAdmin().rpc("mark_report_submitted", {
    p_officer_id: input.officerId,
    p_case_id: input.caseId,
    p_decision_id: input.decisionId,
    p_draft: report.draft,
    p_goaml_reference: input.goamlReference,
  });
  if (!error) return "SUBMITTED";
  if (error.code === "MH015") return "ALREADY_SUBMITTED";
  if (error.code === "MH014") return "NOTHING_TO_SUBMIT";
  if (error.code === "MH009") return "NOT_AN_OFFICER";
  throw new Error(`Marking the report as submitted failed: ${error.code}`);
}
