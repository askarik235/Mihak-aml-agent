// What the cashier sees after a check: what to do, never why. Pure, so the
// wording rules are tested. The list entries and scores are only on the
// compliance officer's review page (no tipping-off: what the cashier doesn't
// know, they can't let slip).
import type { Action } from "@/lib/rules/decide";

export type CaseDecision = {
  id: string;
  idDocumentId: string | null;
  action: Action;
  report: "NOT_REQUIRED" | "DPMSR_REQUIRED";
  reportDueDate: string | null;
  unverified: string[];
  linkedPaymentCount: number;
  windowDays: number;
  countedPaymentIds: string[];
  decidedAt: string;
  review: "CLEARED" | "ESCALATED" | null;
  // The AI watcher's review of this check (null for checks made before it).
  // activeAt: when it started, or last asked or got an answer.
  ai: { status: "running" | "done" | "failed"; activeAt: string; question: { id: string; code: string } | null } | null;
  // AI holds on the case that no officer has resolved yet.
  openHolds: number;
};

export type CasePayment = { id: string; voided: boolean };

export type CashierView = {
  tone: "go" | "wait" | "stop";
  todo: string;
  sayToCustomer?: string;
  report?: { dueDate: string; unconfirmed: boolean };
  linked?: { count: number; windowDays: number; unconfirmed: boolean };
  waitingForReview: boolean;
  aiRunning: boolean;
  // The AI waits for the cashier: a fixed, neutral question (ai/questions.ts).
  question: { id: string; code: string } | null;
};

// Pause and stop read the same: the cashier's job is identical (don't sell,
// call the officer), and the difference is exactly what must not spread.
const HOLD = {
  tone: "stop" as const,
  todo: "Don't complete the sale yet. Call your compliance officer.",
  sayToCustomer: "We need a few minutes to complete a standard check.",
};

// Same limit as the database (private.ai_running, migration 0008): a stuck AI
// stops blocking.
export const AI_WAIT_MS = 90_000;

export function isAiRunning(ai: { status: string; activeAt: string } | null, now = new Date()): boolean {
  return ai?.status === "running" && now.getTime() - Date.parse(ai.activeAt) < AI_WAIT_MS;
}

/** The newest of: started, a question asked, a question closed. */
export function aiActiveAt(startedAt: string, questions: { asked_at: string; closed_at: string | null }[]): string {
  const times = [startedAt, ...questions.flatMap((q) => [q.asked_at, q.closed_at ?? q.asked_at])];
  return new Date(Math.max(...times.map((t) => Date.parse(t)))).toISOString();
}

export function cashierView(d: CaseDecision, now = new Date()): CashierView {
  // One answer at a time: while the AI looks, the code's answer waits too.
  if (isAiRunning(d.ai, now)) {
    return {
      tone: "wait",
      question: d.ai?.question ?? null,
      todo: "Mihak is still checking this sale. It takes up to a minute.",
      sayToCustomer: "This will only take a moment.",
      waitingForReview: false,
      aiRunning: true,
    };
  }
  // An AI hold reads exactly like the code's pause: same job for the cashier.
  // A review on this check means an officer was needed, whatever the cause.
  const needsOfficer =
    d.action === "PAUSE_FOR_REVIEW" || d.action === "STOP_AND_ESCALATE" || d.openHolds > 0 || d.review !== null;
  const base =
    needsOfficer && d.review === "CLEARED"
      ? { tone: "go" as const, todo: "Your compliance officer cleared this. You can complete the sale." }
      : needsOfficer && d.review === "ESCALATED"
        ? { tone: "stop" as const, todo: "Your compliance officer has taken this over. Follow their instructions." }
        : needsOfficer
          ? HOLD
          : d.action === "NEED_DOCUMENT"
            ? {
                tone: "wait" as const,
                todo: "Ask for a valid passport. This one had expired on the day of payment.",
                sayToCustomer: "We need a valid passport to complete this purchase.",
              }
            : { tone: "go" as const, todo: "You can complete the sale." };

  const view: CashierView = { ...base, waitingForReview: needsOfficer && d.review === null, aiRunning: false, question: null };
  if (d.report === "DPMSR_REQUIRED" && d.reportDueDate) {
    view.report = { dueDate: d.reportDueDate, unconfirmed: d.unverified.includes("dpmsrDeadlineDays") };
  }
  if (d.linkedPaymentCount > 1) {
    view.linked = {
      count: d.linkedPaymentCount,
      windowDays: d.windowDays,
      unconfirmed: d.unverified.includes("linkedPaymentWindowDays"),
    };
  }
  return view;
}

/**
 * Has the case changed since this check? Covers what the cashier can change:
 * a payment added or voided, or a new passport photo. (The database checks
 * the same again, including other visits, before a case can be finished.)
 */
export function isOutOfDate(d: CaseDecision, payments: CasePayment[], documentId: string | null): boolean {
  const counted = new Set(d.countedPaymentIds);
  return (
    d.idDocumentId !== documentId ||
    payments.some((p) => (p.voided ? counted.has(p.id) : !counted.has(p.id)))
  );
}
