import { describe, expect, it } from "vitest";
import { prepareChecks, type LoadedCase } from "@/lib/cases/checks";
import { FIXTURE } from "@/lib/screening/fixture";
import { buildIndex, screenPerson, type ScreeningInput } from "@/lib/screening/screen";

const index = buildIndex(FIXTURE);
const screen = (input: ScreeningInput) => screenPerson(input, index);

const CASE = "00000000-0000-4000-8000-000000000001";
const OLD_CASE = "00000000-0000-4000-8000-000000000002";
const DOC = "00000000-0000-4000-8000-0000000000d1";
const pid = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;

const document = {
  id: DOC,
  document_type: "passport" as const,
  full_name: "AMINA HASSAN KHALIFA",
  mrz_name: "KHALIFA<<AMINA<HASSAN",
  nationality: "UTO",
  date_of_birth: "1991-03-14",
  document_number: "L898902C3",
  expiry_date: "2031-03-13",
  mrz_valid: true,
};
const pay = (n: number, aed: number, paidAt: string, caseId = CASE, method = "cash" as const) => ({
  id: pid(n), case_id: caseId, amount_fils: aed * 100, method, paid_at: paidAt,
});
const checkedAt = new Date("2026-12-22T10:00:00Z");
const run = (loaded: Partial<LoadedCase>) =>
  prepareChecks({ case_id: CASE, document, payments: [], ...loaded }, checkedAt, screen);

describe("prepareChecks", () => {
  it("waits for an ID before checking anything", () => {
    expect(run({ document: null, payments: [pay(1, 60_000, "2026-12-22T09:00:00Z")] })).toEqual({
      status: "WAITING_FOR_ID",
    });
  });

  it("drafts a report for cash over the line, due from the payment date", () => {
    const r = run({ payments: [pay(1, 60_000, "2026-12-20T08:00:00Z")] });
    if (r.status !== "READY") throw new Error("expected READY");
    expect(r.decision.action).toBe("PROCEED");
    expect(r.decision.report).toBe("DPMSR_REQUIRED");
    expect(r.decision.reportDueDate).toBe("2027-01-03"); // 20 Dec + 14, not 22 Dec + 14
    expect(r.rule).toMatchObject({ report_required: true, linked_cash_total_aed: 60_000, transaction_at: "2026-12-20T08:00:00.000Z" });
    expect(r.documentId).toBe(DOC);
  });

  it("links cash from an earlier visit by the same customer", () => {
    const r = run({
      payments: [pay(1, 30_000, "2026-12-15T08:00:00Z", OLD_CASE), pay(2, 30_000, "2026-12-22T09:00:00Z")],
    });
    if (r.status !== "READY") throw new Error("expected READY");
    expect(r.rule.linked_payment_count).toBe(2);
    expect(r.decision.report).toBe("DPMSR_REQUIRED");
    expect(r.decision.unverified).toContain("linkedPaymentWindowDays");
    expect(r.rule.payment_ids).toEqual([pid(1), pid(2)]);
  });

  it("doesn't count card payments or a later payment from another visit", () => {
    const r = run({
      payments: [
        pay(1, 30_000, "2026-12-20T08:00:00Z"),
        { ...pay(2, 30_000, "2026-12-20T09:00:00Z"), method: "card" },
        pay(3, 30_000, "2026-12-21T08:00:00Z", OLD_CASE),
      ],
    });
    if (r.status !== "READY") throw new Error("expected READY");
    expect(r.rule.linked_cash_total_aed).toBe(30_000);
    expect(r.decision.report).toBe("NOT_REQUIRED");
    // Still listed: the database must notice if any of them changes.
    expect(r.rule.payment_ids).toHaveLength(3);
  });

  it("screens even with no payment yet, dated at the check", () => {
    const r = run({});
    if (r.status !== "READY") throw new Error("expected READY");
    expect(r.screening.outcome).toBe("CLEAR");
    expect(r.decision).toMatchObject({ action: "PROCEED", report: "NOT_REQUIRED" });
    expect(r.rule.transaction_at).toBe(checkedAt.toISOString());
  });

  it("pauses a near match on the list, whatever the amount", () => {
    const r = run({
      document: { ...document, full_name: "AHMAD ABDUL JALIL AL HASNAWI", mrz_name: "AL<HASNAWI<<AHMAD<ABDUL<JALIL", date_of_birth: "1982-01-01" },
      payments: [pay(1, 5_000, "2026-12-22T09:00:00Z")],
    });
    if (r.status !== "READY") throw new Error("expected READY");
    expect(r.screening.outcome).toBe("POSSIBLE_MATCH");
    expect(r.decision.action).toBe("PAUSE_FOR_REVIEW");
  });

  it("asks for a valid passport when it had expired on the day of payment", () => {
    const r = run({ document: { ...document, expiry_date: "2026-12-19" }, payments: [pay(1, 1_000, "2026-12-20T08:00:00Z")] });
    if (r.status !== "READY") throw new Error("expected READY");
    expect(r.decision).toMatchObject({ cdd: "ID_EXPIRED", action: "NEED_DOCUMENT" });
  });
});
