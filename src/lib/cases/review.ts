import "server-only";

import { cache } from "react";
import { z } from "zod";
import { aiActiveAt, isAiRunning } from "@/lib/cases/cashier-view";
import type { Candidate } from "@/lib/screening/screen";
import { supabaseAdmin } from "@/lib/supabase/server";

const NEEDS_OFFICER = ["PAUSE_FOR_REVIEW", "STOP_AND_ESCALATE"] as const;

const decisionSchema = z.object({
  id: z.uuid(),
  action: z.enum(["STOP_AND_ESCALATE", "PAUSE_FOR_REVIEW", "NEED_DOCUMENT", "PROCEED"]),
  cdd: z.enum(["OK", "ID_UNREADABLE", "MRZ_MISMATCH", "ID_EXPIRED"]),
  screening: z.enum(["CLEAR", "POSSIBLE_MATCH", "MATCH", "NOT_SCREENED"]),
  report: z.enum(["NOT_REQUIRED", "DPMSR_REQUIRED"]),
  report_due_date: z.string().nullable(),
  reasons: z.array(z.string()),
  unverified: z.array(z.string()),
  rule_result: z.object({ linked_cash_total_aed: z.number(), linked_payment_count: z.number(), window_days: z.number(), transaction_at: z.string().optional() }),
  decided_at: z.string(),
  reviews: z.array(z.object({ disposition: z.enum(["CLEARED", "ESCALATED"]) })),
});

// ---------- The queue: open cases whose newest check needs an officer ----------
// Needs an officer: the code paused or stopped it, or an AI hold is open.

export type QueueItem = {
  caseId: string;
  customer: string | null;
  decidedAt: string;
  stop: boolean;
  held: boolean;
  holdReason: string | null; // of the newest open AI hold
  cashFils: number; // what the code counted, earlier visits included
};

/** cache(): the menu and the page both ask, in one request; the database answers once. */
export const getReviewQueue = cache(async (shopId: string): Promise<QueueItem[]> => {
  const { data, error } = await supabaseAdmin()
    .from("cases")
    .select(
      `id,
       id_documents(full_name, created_at),
       decisions(id, action, cdd, screening, report, report_due_date, reasons, unverified, rule_result, decided_at, reviews(disposition)),
       holds(reason_code, placed_at, resolved_at)`,
    )
    .eq("shop_id", shopId)
    .eq("status", "open")
    .order("created_at", { referencedTable: "id_documents", ascending: false })
    .limit(1, { referencedTable: "id_documents" })
    .order("decided_at", { referencedTable: "decisions", ascending: false })
    .limit(1, { referencedTable: "decisions" });
  if (error) throw new Error(`Review queue lookup failed: ${error.code}`);

  const rows = z
    .array(
      z.object({
        id: z.uuid(),
        id_documents: z.array(z.object({ full_name: z.string() })),
        decisions: z.array(decisionSchema),
        holds: z.array(z.object({ reason_code: z.string(), placed_at: z.string(), resolved_at: z.string().nullable() })),
      }),
    )
    .parse(data);
  return rows
    .map((r) => ({
      r,
      hold: r.holds.filter((h) => h.resolved_at === null).sort((a, b) => b.placed_at.localeCompare(a.placed_at))[0] ?? null,
    }))
    .filter(({ r, hold }) => {
      const d = r.decisions[0];
      return d && ((NEEDS_OFFICER as readonly string[]).includes(d.action) || hold) && d.reviews.length === 0;
    })
    .map(({ r, hold }) => ({
      caseId: r.id,
      customer: r.id_documents[0]?.full_name ?? null,
      decidedAt: r.decisions[0].decided_at,
      stop: r.decisions[0].action === "STOP_AND_ESCALATE",
      held: hold !== null,
      holdReason: hold?.reason_code ?? null,
      cashFils: Math.round(r.decisions[0].rule_result.linked_cash_total_aed * 100),
    }))
    .sort((a, b) => a.decidedAt.localeCompare(b.decidedAt)); // oldest first
});

// ---------- What the AI is looking at right now ----------

export type Watching = { caseId: string; customer: string | null; latest: string | null };

/** Open cases of this shop with an AI review in progress, whatever the code decided. */
export async function getAiAtWork(shopId: string): Promise<Watching[]> {
  const { data, error } = await supabaseAdmin()
    .from("ai_reviews")
    .select(
      `case_id, status, started_at, ai_questions(asked_at, closed_at), ai_steps(step_no, finding),
       cases!inner(shop_id, status, id_documents(full_name, created_at))`,
    )
    .eq("cases.shop_id", shopId)
    .eq("cases.status", "open")
    .eq("status", "running")
    .order("started_at", { ascending: false })
    .limit(20);
  if (error) throw new Error(`AI activity lookup failed: ${error.code}`);
  const rows = z
    .array(
      z.object({
        case_id: z.uuid(),
        status: z.string(),
        started_at: z.string(),
        ai_questions: z.array(z.object({ asked_at: z.string(), closed_at: z.string().nullable() })),
        ai_steps: z.array(z.object({ step_no: z.number(), finding: z.string() })),
        cases: z.object({ id_documents: z.array(z.object({ full_name: z.string(), created_at: z.string() })) }),
      }),
    )
    .parse(data);
  return rows
    .filter((r) => isAiRunning({ status: r.status, activeAt: aiActiveAt(r.started_at, r.ai_questions) }))
    .map((r) => ({
      caseId: r.case_id,
      customer: r.cases.id_documents.sort((a, b) => b.created_at.localeCompare(a.created_at))[0]?.full_name ?? null,
      latest: r.ai_steps.sort((a, b) => b.step_no - a.step_no)[0]?.finding ?? null,
    }));
}

// ---------- One case, everything the officer needs to decide ----------

const reviewCaseSchema = z.object({
  id: z.uuid(),
  status: z.enum(["open", "closed"]),
  opened_at: z.string(),
  id_documents: z.array(
    z.object({
      id: z.uuid(),
      customer_id: z.uuid(),
      full_name: z.string(),
      mrz_name: z.string().nullable(),
      nationality: z.string(),
      date_of_birth: z.string(),
      document_number: z.string(),
      expiry_date: z.string(),
    }),
  ),
  decisions: z.array(
    decisionSchema.extend({
      id_document_id: z.uuid().nullable(),
      screenings: z
        .object({
          outcome: z.enum(["CLEAR", "POSSIBLE_MATCH", "MATCH"]),
          list_versions: z.array(z.object({ source: z.string(), version: z.string() })),
          candidates: z.array(z.custom<Candidate>((c) => typeof c === "object" && c !== null)),
        })
        .nullable(),
      reviews: z.array(
        z.object({
          disposition: z.enum(["CLEARED", "ESCALATED"]),
          reason: z.string(),
          created_at: z.string(),
          ai_draft_used: z.boolean(),
          staff: z.object({ display_name: z.string() }).nullable(),
        }),
      ),
    }),
  ),
  // The AI's newest opinion on this case: advice, never a decision. Usually on
  // the newest check, but counting again after a "same person" answer makes a
  // new check without a new AI review.
  ai_reviews: z.array(
    z.object({
      decision_id: z.uuid(),
      status: z.enum(["running", "done", "failed"]),
      started_at: z.string(),
      risk: z.enum(["low", "medium", "high"]).nullable(),
      recommendation: z.enum(["proceed", "review", "escalate"]).nullable(),
      summary: z.string().nullable(),
      evidence: z.array(z.string()).nullable(),
      draft_note: z.string().nullable(),
      failure: z.string().nullable(),
      ai_steps: z.array(z.object({ step_no: z.number(), tool: z.string(), why: z.string().nullable(), finding: z.string() })),
      ai_questions: z.array(z.object({ asked_at: z.string(), closed_at: z.string().nullable() })),
    }),
  ),
  // Every AI hold on the case; open ones pause the sale until a review.
  holds: z.array(
    z.object({
      id: z.uuid(),
      reason_code: z.string(),
      evidence: z.string(),
      placed_at: z.string(),
      resolved_at: z.string().nullable(),
      resolution: z.enum(["CLEARED", "ESCALATED"]).nullable(),
    }),
  ),
});
export type ReviewCase = z.infer<typeof reviewCaseSchema>;

/** Null if there is no such case in this shop. */
export async function getReviewCase(shopId: string, caseId: string): Promise<ReviewCase | null> {
  const { data, error } = await supabaseAdmin()
    .from("cases")
    .select(
      `id, status, opened_at,
       id_documents(id, customer_id, full_name, mrz_name, nationality, date_of_birth, document_number, expiry_date, created_at),
       decisions(id, id_document_id, action, cdd, screening, report, report_due_date, reasons, unverified, rule_result, decided_at,
                 screenings(outcome, list_versions, candidates),
                 reviews(disposition, reason, created_at, ai_draft_used, staff(display_name))),
       ai_reviews(decision_id, status, started_at, risk, recommendation, summary, evidence, draft_note, failure,
                  ai_steps(step_no, tool, why, finding), ai_questions(asked_at, closed_at)),
       holds(id, reason_code, evidence, placed_at, resolved_at, resolution)`,
    )
    .eq("shop_id", shopId) // the shop comes from the login, never from the link
    .eq("id", caseId)
    .order("created_at", { referencedTable: "id_documents", ascending: false })
    .limit(1, { referencedTable: "id_documents" })
    .order("decided_at", { referencedTable: "decisions", ascending: false })
    .limit(1, { referencedTable: "decisions" })
    .order("placed_at", { referencedTable: "holds", ascending: true })
    .order("started_at", { referencedTable: "ai_reviews", ascending: false })
    .limit(1, { referencedTable: "ai_reviews" })
    .order("step_no", { referencedTable: "ai_reviews.ai_steps", ascending: true })
    .maybeSingle();
  if (error) throw new Error(`Review case lookup failed: ${error.code}`);
  return data ? reviewCaseSchema.parse(data) : null;
}

export type ReviewResult = "RECORDED" | "ALREADY_REVIEWED" | "NOTHING_TO_REVIEW" | "NOT_AN_OFFICER" | "AI_STILL_REVIEWING";

export async function recordReview(input: {
  officerId: string;
  decisionId: string;
  disposition: "CLEARED" | "ESCALATED";
  reason: string;
  aiDraftUsed: boolean; // the officer started from the AI's draft
}): Promise<ReviewResult> {
  const { error } = await supabaseAdmin().rpc("record_review", {
    p_officer_id: input.officerId,
    p_decision_id: input.decisionId,
    p_disposition: input.disposition,
    p_reason: input.reason,
    p_ai_draft_used: input.aiDraftUsed,
  });
  if (!error) return "RECORDED";
  if (error.code === "MH005") return "ALREADY_REVIEWED";
  if (error.code === "MH008") return "NOTHING_TO_REVIEW";
  if (error.code === "MH009") return "NOT_AN_OFFICER";
  if (error.code === "MH012") return "AI_STILL_REVIEWING";
  throw new Error(`Recording the review failed: ${error.code}`);
}
