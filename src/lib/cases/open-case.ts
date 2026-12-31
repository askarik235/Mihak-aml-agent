import "server-only";

import { z } from "zod";
import { aiActiveAt, type CaseDecision } from "@/lib/cases/cashier-view";
import { supabaseAdmin } from "@/lib/supabase/server";
import type { PaymentMethod } from "@/lib/types";

// ai_reviews has one row per decision; PostgREST may send it as an object or
// as a one-item list, depending on how it reads the unique key.
export function oneOrNone<T extends z.ZodType>(item: T) {
  return z.preprocess((v) => (Array.isArray(v) ? (v[0] ?? null) : v), item.nullable());
}

const caseSchema = z.object({
  id: z.uuid(),
  opened_at: z.string(),
  id_documents: z.array(
    z.object({
      id: z.uuid(),
      full_name: z.string(),
      nationality: z.string(),
      date_of_birth: z.string(),
      document_number: z.string(),
      expiry_date: z.string(),
    }),
  ),
  payments: z.array(
    z.object({
      id: z.uuid(),
      amount_fils: z.number().int(),
      method: z.enum(["cash", "card", "transfer", "other"]),
      paid_at: z.string(),
      source: z.enum(["voice", "dashboard"]),
      voided_at: z.string().nullable(),
    }),
  ),
  decisions: z.array(
    z.object({
      id: z.uuid(),
      id_document_id: z.uuid().nullable(),
      action: z.enum(["STOP_AND_ESCALATE", "PAUSE_FOR_REVIEW", "NEED_DOCUMENT", "PROCEED"]),
      report: z.enum(["NOT_REQUIRED", "DPMSR_REQUIRED"]),
      report_due_date: z.string().nullable(),
      unverified: z.array(z.string()),
      rule_result: z.object({
        linked_payment_count: z.number(),
        window_days: z.number(),
        payment_ids: z.array(z.string()).default([]),
      }),
      decided_at: z.string(),
      reviews: z.array(z.object({ disposition: z.enum(["CLEARED", "ESCALATED"]) })),
      ai_reviews: oneOrNone(
        z.object({
          status: z.enum(["running", "done", "failed"]),
          started_at: z.string(),
          ai_questions: z.array(
            z.object({ id: z.uuid(), question_code: z.string(), asked_at: z.string(), closed_at: z.string().nullable() }),
          ),
        }),
      ),
    }),
  ),
  holds: z.array(z.object({ resolved_at: z.string().nullable() })),
});

export type CaseDocument = {
  id: string;
  fullName: string;
  nationality: string;
  dateOfBirth: string;
  documentNumber: string;
  expiryDate: string;
};
export type CasePaymentRow = {
  id: string;
  amountFils: number;
  method: PaymentMethod;
  paidAt: string;
  source: "voice" | "dashboard";
  voided: boolean;
};
export type OpenCase = {
  id: string;
  openedAt: string;
  document: CaseDocument | null;
  payments: CasePaymentRow[];
  decision: CaseDecision | null; // the newest check
};

/** This staff member's open case: newest ID, payments, newest check. One query. */
export async function getOpenCase(staffId: string): Promise<OpenCase | null> {
  const { data, error } = await supabaseAdmin()
    .from("cases")
    .select(
      `id, opened_at,
       id_documents(id, full_name, nationality, date_of_birth, document_number, expiry_date, created_at),
       payments(id, amount_fils, method, paid_at, source, voided_at),
       decisions(id, id_document_id, action, report, report_due_date, unverified, rule_result, decided_at,
                 reviews(disposition), ai_reviews(status, started_at, ai_questions(id, question_code, asked_at, closed_at))),
       holds(resolved_at)`,
    )
    .eq("opened_by", staffId)
    .eq("status", "open")
    .order("created_at", { referencedTable: "id_documents", ascending: false })
    .limit(1, { referencedTable: "id_documents" })
    .order("paid_at", { referencedTable: "payments", ascending: true })
    .order("decided_at", { referencedTable: "decisions", ascending: false })
    .limit(1, { referencedTable: "decisions" })
    .maybeSingle();
  if (error) throw new Error(`Open case lookup failed: ${error.code}`);
  if (!data) return null;

  const row = caseSchema.parse(data);
  const [d] = row.id_documents;
  const [c] = row.decisions;
  return {
    id: row.id,
    openedAt: row.opened_at,
    document: d
      ? {
          id: d.id,
          fullName: d.full_name,
          nationality: d.nationality,
          dateOfBirth: d.date_of_birth,
          documentNumber: d.document_number,
          expiryDate: d.expiry_date,
        }
      : null,
    payments: row.payments.map((p) => ({
      id: p.id,
      amountFils: p.amount_fils,
      method: p.method,
      paidAt: p.paid_at,
      source: p.source,
      voided: p.voided_at !== null,
    })),
    decision: c
      ? {
          id: c.id,
          idDocumentId: c.id_document_id,
          action: c.action,
          report: c.report,
          reportDueDate: c.report_due_date,
          unverified: c.unverified,
          linkedPaymentCount: c.rule_result.linked_payment_count,
          windowDays: c.rule_result.window_days,
          countedPaymentIds: c.rule_result.payment_ids,
          decidedAt: c.decided_at,
          review: c.reviews[0]?.disposition ?? null,
          ai: c.ai_reviews
            ? {
                status: c.ai_reviews.status,
                activeAt: aiActiveAt(c.ai_reviews.started_at, c.ai_reviews.ai_questions),
                question:
                  c.ai_reviews.ai_questions
                    .filter((q) => q.closed_at === null)
                    .map((q) => ({ id: q.id, code: q.question_code }))[0] ?? null,
              }
            : null,
          openHolds: row.holds.filter((h) => h.resolved_at === null).length,
        }
      : null,
  };
}
