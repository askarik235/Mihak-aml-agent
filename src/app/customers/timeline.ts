// The audit log in plain words. Pure. Events are permanent, so an old or
// unknown one must still show something: every lookup has a fallback, and
// nothing is ever left out.
import { showDate } from "@/app/case/format";
import { ACTION, ADVICE, AI_FAILURE, HOLD_REASON, METHOD, RISK } from "@/app/labels";
import { answerText, questionText } from "@/lib/ai/questions";
import { formatFils } from "@/lib/cases/money";

export type LoggedEvent = { actor: string; event: string; data: Record<string, unknown> };

/** Who did it: a staff member's name, the AI, or Mihak's own code. */
export function whoDidIt(actor: string, staff: ReadonlyMap<string, string>): string {
  if (actor === "agent") return "Mihak AI";
  if (actor === "system") return "Mihak";
  return staff.get(actor.replace(/^staff:/, "")) ?? "A staff member";
}

const label = (map: Record<string, string>, code: unknown) => map[String(code)] ?? String(code ?? "unknown");
const lower = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);
const plural = (n: unknown, word: string) => `${Number(n)} ${word}${Number(n) === 1 ? "" : "s"}`;

export function whatHappened({ event, data: d }: LoggedEvent): string {
  switch (event) {
    case "case_opened":
      return "opened a new visit";
    case "id_uploaded":
      return "uploaded the customer's ID";
    case "id_extracted":
      return `read the ID${d.mrz_valid === true ? ", and its coded lines are valid" : d.mrz_valid === false ? ", but its coded lines are NOT valid" : ""}`;
    case "id_unreadable":
      return "uploaded an ID photo that couldn't be read (not kept)";
    case "payment_recorded":
      return `recorded a payment of AED ${formatFils(Number(d.amount_fils))} (${label(METHOD, d.method)})`;
    case "payment_voided":
      return "cancelled a payment";
    case "rule_checked":
      return `ran the checks: AED ${Number(d.linked_cash_total_aed).toLocaleString("en-US")} cash in ${plural(d.linked_payment_count, "payment")} within ${plural(d.window_days, "day")}`;
    case "screened":
      return `compared the customer with the sanctions lists: ${String(d.outcome).replace("_", " ").toLowerCase()}`;
    case "decided":
      return `decided: ${lower(label(ACTION, d.action))}${typeof d.report_due_date === "string" ? `. Cash report due ${showDate(d.report_due_date)}` : ""}`;
    case "ai_output":
      return aiStep(d);
    case "question_answered":
      return `answered the AI's question: ${lower(answerText(String(d.question_code), String(d.answer)))}`;
    case "same_person_answered":
      return d.same_person === true
        ? "confirmed that this customer also uses another passport: cash on both counts together"
        : "answered that a similar customer is a different person: cash is counted separately";
    case "officer_asked":
      return "asked Mihak a question";
    case "memory_changed": {
      const what = d.memory_kind === "NOTE" ? "note" : "standing order";
      return d.answer === "KEEP" ? `gave Mihak a ${what}` : d.answer === "END" ? `ended a ${what}` : `turned down a ${what} the AI suggested`;
    }
    case "alert_sent":
      return `alerted the compliance officer by ${String(d.channel ?? "email")}`;
    case "review_recorded":
      return `${d.disposition === "CLEARED" ? "cleared" : "escalated"} the sale${Number(d.holds_resolved) > 0 ? `, resolving ${plural(d.holds_resolved, "AI hold")}` : ""}${d.ai_draft_used === true ? " (reason started from the AI's draft)" : ""}`;
    case "report_marked_submitted":
      return `recorded that the cash report was filed on goAML (${String(d.goaml_reference)})`;
    case "case_closed":
      return d.reason === "started_over" ? "started over: closed the visit before any payment or check" : "finished the visit";
    default:
      return event.replaceAll("_", " ");
  }
}

function aiStep(d: Record<string, unknown>): string {
  switch (d.kind) {
    case "review_started":
      return "started investigating";
    case "hold_placed":
      return `put the sale on hold: ${lower(label(HOLD_REASON, d.reason_code))}`;
    case "question_asked":
      return `asked the cashier: ${questionText(String(d.question_code))}`;
    case "opinion":
      return `gave its opinion: ${lower(label(RISK, d.risk))}, advice: ${label(ADVICE, d.recommendation)}`;
    case "memory_proposed":
      return `suggested a ${d.memory_kind === "NOTE" ? "note" : "standing order"} to remember`;
    case "answer":
      return "answered the officer's question";
    case "answer_failed":
      return "couldn't answer the officer's question";
    case "failed":
      return `couldn't finish: ${label(AI_FAILURE, d.failure)}. The code's decision stands`;
    default:
      return `AI step: ${String(d.kind ?? "unknown").replaceAll("_", " ")}`;
  }
}
