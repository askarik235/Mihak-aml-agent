// Shapes of what the AI watcher reads and writes. The case is fixed by OUR
// code when the session opens: no tool takes a case id, so nothing the AI
// writes can point it at another customer.
import { z } from "zod";

import { formatFils } from "@/lib/cases/money";
import { QUESTION_CODES } from "@/lib/ai/questions";
import { findSignals } from "@/lib/ai/signals";
import { RULES } from "@/lib/rules/config";

// What load_ai_context (migration 0006) returns. No passport number, no photo.
export const aiContextSchema = z.object({
  case: z.object({ id: z.uuid(), opened_at: z.string() }),
  document: z
    .object({
      full_name: z.string(),
      mrz_name: z.string().nullish(),
      nationality: z.string().nullish(),
      date_of_birth: z.string().nullish(),
      expiry_date: z.string().nullish(),
    })
    .nullable(),
  decision: z.object({
    action: z.string(),
    cdd: z.string(),
    screening: z.string(),
    report: z.string(),
    report_due_date: z.string().nullable(),
    reasons: z.unknown(),
    rule_result: z.record(z.string(), z.unknown()),
    decided_at: z.string(),
  }),
  screening: z.object({ outcome: z.string(), candidates: z.array(z.unknown()) }).nullable(),
  payments: z.array(
    z.object({ this_visit: z.boolean(), amount_fils: z.number().int(), method: z.string(), paid_at: z.string() }),
  ),
  history: z.array(
    z.object({ opened_at: z.string(), status: z.string(), action: z.string().nullable(), review: z.string().nullable() }),
  ),
});
export type AiContext = z.infer<typeof aiContextSchema>;

export const HOLD_REASONS = [
  "STRUCTURING",
  "NEAR_THRESHOLD",
  "SCREENING_CONCERN",
  "INCONSISTENT_DETAILS",
  "UNUSUAL_PATTERN",
] as const;

export const holdInputSchema = z.object({
  reason_code: z.enum(HOLD_REASONS),
  evidence: z.string().trim().min(10).max(1000),
});

export const opinionSchema = z.object({
  risk: z.enum(["low", "medium", "high"]),
  recommendation: z.enum(["proceed", "review", "escalate"]),
  summary: z.string().trim().min(1).max(2000),
  evidence: z.array(z.string().trim().min(1).max(500)).max(10),
  draft_note: z.string().trim().max(2000),
});
export type Opinion = z.infer<typeof opinionSchema>;

export function signalsFor(ctx: AiContext) {
  return findSignals({
    payments: ctx.payments.map((p) => ({
      thisVisit: p.this_visit,
      amountFils: p.amount_fils,
      method: p.method,
      paidAt: p.paid_at,
    })),
    idExpiryDate: ctx.document?.expiry_date ?? null,
    history: ctx.history,
  });
}

/** Dubai time the way people write it: the AI repeats it in its texts. */
export const when = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", { timeZone: "Asia/Dubai", dateStyle: "medium", timeStyle: "short" });

/** This customer's cash inside the linking window, back from today's newest payment. */
export function linkedCash(ctx: AiContext) {
  const own = ctx.payments.filter((p) => p.this_visit).map((p) => Date.parse(p.paid_at));
  if (own.length === 0) return [];
  const end = Math.max(...own);
  const start = end - RULES.linkedPaymentWindowDays * 24 * 60 * 60 * 1000;
  return ctx.payments.filter((p) => p.method === "cash" && Date.parse(p.paid_at) >= start && Date.parse(p.paid_at) <= end);
}

// Answers to the plain reading tools (investigate.ts adds the rest). Amounts as AED text, so the model
// doesn't have to divide fils by 100.
export function readTools(ctx: AiContext): Record<string, () => unknown> {
  return {
    get_case: () => ({
      customer: ctx.document
        ? {
            name: ctx.document.full_name,
            name_in_machine_zone: ctx.document.mrz_name ?? null,
            nationality: ctx.document.nationality ?? null,
            date_of_birth: ctx.document.date_of_birth ?? null,
            passport_expires: ctx.document.expiry_date ?? null,
          }
        : null,
      visit_opened_at: when(ctx.case.opened_at),
      code_decision: {
        action: ctx.decision.action,
        identity_check: ctx.decision.cdd,
        screening: ctx.decision.screening,
        report: ctx.decision.report,
        report_due_date: ctx.decision.report_due_date,
        reasons: ctx.decision.reasons,
      },
      cash_rule: ctx.decision.rule_result,
      payments: ctx.payments.map((p) => ({
        this_visit: p.this_visit,
        amount: `AED ${formatFils(p.amount_fils)}`,
        method: p.method,
        paid_at: when(p.paid_at),
      })),
      // Not to be stated as law (aml-rules skill: VERIFY).
      unconfirmed_facts: [
        `linking cash payments within ${RULES.linkedPaymentWindowDays} days is a Mihak design choice`,
        `the ${RULES.dpmsrDeadlineDays}-day report deadline is not yet confirmed`,
      ],
    }),
    get_screening: () =>
      ctx.screening
        ? { outcome: ctx.screening.outcome, closest_list_entries: ctx.screening.candidates }
        : { outcome: "NOT_SCREENED" },
    customer_history: () => ({
      earlier_visits: ctx.history.map((h) => ({
        opened_at: when(h.opened_at),
        status: h.status,
        code_decision: h.action,
        officer_decision: h.review,
      })),
    }),
  };
}

export const otherCustomersSchema = z.array(
  z.object({
    full_name: z.string(),
    mrz_name: z.string().nullish(),
    date_of_birth: z.string().nullish(),
    nationality: z.string().nullish(),
    escalated: z.boolean(),
    cash: z.array(z.object({ amount_fils: z.number().int(), paid_at: z.string() })),
  }),
);

export const questionInputSchema = z.object({ question: z.enum(QUESTION_CODES) });

/** Why the AI takes this step, in its own words; shown to the officer as such. */
export function whyOf(args: unknown): string | null {
  const why = (args as { why?: unknown } | null)?.why;
  return typeof why === "string" && why.trim() ? why.trim().slice(0, 300) : null;
}

// Napster sends arguments as an object; accept a JSON string too.
export function parseArgs(raw: unknown): unknown {
  if (typeof raw !== "string") return raw ?? {};
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

// Field names only, so the model can fix its call. Never echoes values.
export function describeIssues(error: z.ZodError): string {
  return [...new Set(error.issues.map((i) => i.path.join(".") || "input"))].join(", ");
}
