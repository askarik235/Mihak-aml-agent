import { describe, expect, it } from "vitest";
import { whatHappened, whoDidIt } from "@/app/customers/timeline";
import { AUDIT_EVENTS } from "@/lib/audit/event";

const say = (event: string, data: Record<string, unknown> = {}) => whatHappened({ actor: "system", event, data });

describe("whoDidIt", () => {
  const staff = new Map([["u1", "Fatima"]]);
  it.each([["staff:u1", "Fatima"], ["staff:gone", "A staff member"], ["agent", "Mihak AI"], ["system", "Mihak"]])(
    "%s -> %s", (actor, name) => expect(whoDidIt(actor, staff)).toBe(name));
});

describe("whatHappened", () => {
  // Data exactly as the database functions log it.
  it.each([
    ["payment_recorded", { amount_fils: 6000050, method: "cash" }, "recorded a payment of AED 60,000.50 (cash)"],
    ["rule_checked", { linked_cash_total_aed: 60000, linked_payment_count: 1, window_days: 30 }, "ran the checks: AED 60,000 cash in 1 payment within 30 days"],
    ["screened", { outcome: "POSSIBLE_MATCH" }, "compared the customer with the sanctions lists: possible match"],
    ["decided", { action: "PAUSE_FOR_REVIEW", report_due_date: "2027-01-05" }, "decided: pause: needs a person to look. Cash report due 5 January 2027"],
    ["decided", { action: "PROCEED", report_due_date: null }, "decided: go ahead"],
    ["ai_output", { kind: "hold_placed", reason_code: "STRUCTURING" }, "put the sale on hold: cash split to stay under the limit"],
    ["ai_output", { kind: "opinion", risk: "medium", recommendation: "review" }, "gave its opinion: medium risk, advice: take a look"],
    ["ai_output", { kind: "failed", failure: "timeout" }, "couldn't finish: it took too long. The code's decision stands"],
    ["ai_output", { kind: "question_asked", question_code: "PHOTO_MATCH" }, "asked the cashier: Does the photo in the passport look like the customer?"],
    ["question_answered", { question_code: "PURCHASE_FOR", answer: "OTHER" }, "answered the AI's question: for someone else"],
    ["same_person_answered", { same_person: true }, "confirmed that this customer also uses another passport: cash on both counts together"],
    ["same_person_answered", { same_person: false }, "answered that a similar customer is a different person: cash is counted separately"],
    ["alert_sent", { channel: "email" }, "alerted the compliance officer by email"],
    ["review_recorded", { disposition: "CLEARED", ai_draft_used: true, holds_resolved: 1 }, "cleared the sale, resolving 1 AI hold (reason started from the AI's draft)"],
    ["review_recorded", { disposition: "ESCALATED", ai_draft_used: false }, "escalated the sale"],
    ["report_marked_submitted", { goaml_reference: "TEST-001" }, "recorded that the cash report was filed on goAML (TEST-001)"],
    ["case_closed", { reason: "started_over" }, "started over: closed the visit before any payment or check"],
    ["case_closed", { reason: "finished" }, "finished the visit"],
    ["id_extracted", { mrz_valid: false }, "read the ID, but its coded lines are NOT valid"],
  ])("%s %j", (event, data, text) => expect(say(event, data)).toBe(text));

  it("always says something, even for events it doesn't know or with missing data", () => {
    for (const e of [...AUDIT_EVENTS, "something_new"]) expect(say(e).length).toBeGreaterThan(5);
    expect(say("something_new")).toBe("something new");
    expect(say("ai_output", { kind: "new_kind" })).toBe("AI step: new kind");
  });
});
