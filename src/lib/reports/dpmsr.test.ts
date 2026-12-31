import { describe, expect, it } from "vitest";
import {
  daysLeft, draftDpmsr, dueLabel, goamlReferenceSchema, parseDraft, reportStage, type DraftInput,
} from "@/lib/reports/dpmsr";

const CASE = "case-2";
const pay = (id: string, aed: number, paidAt: string, extra: Partial<DraftInput["payments"][number]> = {}) => ({
  id, caseId: CASE, amountFils: aed * 100, method: "cash", paidAt, cancelled: false, reportedAs: null, paidOn: null, ...extra,
});
const input = (payments: DraftInput["payments"], total: number, count: number): DraftInput => ({
  caseId: CASE,
  shopName: "Demo Gold",
  document: {
    fullName: "AMINA HASSAN KHALIFA", dateOfBirth: "1991-03-14", nationality: "UTO",
    documentType: "passport", documentNumber: "L898902C3", documentExpiry: "2031-03-13",
  },
  payments,
  decision: {
    id: "dec-1", dueDate: "2027-01-06", unverified: ["dpmsrDeadlineDays"],
    linkedCashTotalAed: total, linkedPaymentCount: count, windowDays: 30, transactionAt: "2026-12-23T18:00:00.000Z",
  },
});

describe("draftDpmsr", () => {
  it("fills in the shop, customer, payment, total and due date", () => {
    const draft = draftDpmsr(input([pay("p1", 60_000, "2026-12-23T18:00:00Z")], 60_000, 1));
    expect(draft).toMatchObject({
      shopName: "Demo Gold", totalFils: 6_000_000, dueDate: "2027-01-06", dueDateConfirmed: false,
      customer: { fullName: "AMINA HASSAN KHALIFA", documentNumber: "L898902C3" },
      payments: [{ id: "p1", otherVisit: false, reportedAs: null, cancelled: false }],
    });
    // What gets frozen in the database reads back the same.
    expect(parseDraft(JSON.parse(JSON.stringify(draft)))).toEqual(draft);
  });

  it("marks cash from another visit, and its report if there is one", () => {
    const old = pay("p0", 60_000, "2026-12-22T10:00:00Z", { caseId: "case-1", reportedAs: "REF-1" });
    const draft = draftDpmsr(input([pay("p1", 60_000, "2026-12-23T18:00:00Z"), old], 120_000, 2));
    expect(draft.payments).toMatchObject([
      { id: "p0", otherVisit: true, reportedAs: "REF-1" },
      { id: "p1", otherVisit: false },
    ]);
    expect(draft.totalFils).toBe(12_000_000);
  });

  it("counts only what the cash rule counted: cash, in the window, up to this sale", () => {
    const draft = draftDpmsr(input([
      pay("in", 40_000.55, "2026-12-23T18:00:00Z"),
      pay("edge", 15_000, "2026-11-23T18:00:00Z"), // exactly 30 days before
      pay("card", 9_000, "2026-12-23T17:00:00Z", { method: "card" }),
      pay("old", 9_000, "2026-11-23T17:59:59Z"),
      pay("later", 9_000, "2026-12-24T10:00:00Z", { caseId: "case-3" }),
    ], 55_000.55, 2));
    expect(draft.payments.map((p) => p.id)).toEqual(["edge", "in"]);
  });

  it("names the other passport once, and only if counted cash was paid on it", () => {
    const paidOn = {
      fullName: "AMINA KHALIFA", dateOfBirth: "1991-03-14", nationality: "UTO",
      documentType: "passport" as const, documentNumber: "OTHER1", documentExpiry: "2030-01-01",
    };
    const draft = draftDpmsr(input([
      pay("p0", 20_000, "2026-12-21T10:00:00Z", { caseId: "case-1", paidOn }),
      pay("p1", 9_000, "2026-12-22T10:00:00Z", { caseId: "case-1", paidOn }),
      pay("card", 500, "2026-12-22T10:00:00Z", { caseId: "case-0", method: "card", paidOn: { ...paidOn, documentNumber: "OTHER2" } }),
      pay("p2", 30_000, "2026-12-23T18:00:00Z"),
    ], 59_000, 3));
    expect(draft.otherPassports).toEqual([paidOn]);
    expect(draft.payments.map((p) => p.otherPassport)).toEqual(["OTHER1", "OTHER1", null]);
  });

  it("still reads reports filed before other passports existed", () => {
    const draft = draftDpmsr(input([pay("p1", 60_000, "2026-12-23T18:00:00Z")], 60_000, 1));
    const { otherPassports, ...old } = JSON.parse(JSON.stringify(draft));
    expect(otherPassports).toEqual([]);
    delete old.payments[0].otherPassport;
    expect(parseDraft(old)).toEqual(draft);
  });

  it("refuses to write a report whose numbers differ from the check", () => {
    const p = [pay("p1", 60_000, "2026-12-23T18:00:00Z")];
    expect(() => draftDpmsr(input(p, 60_001, 1))).toThrow(/don't add up/);
    expect(() => draftDpmsr(input(p, 60_000, 2))).toThrow(/don't add up/);
    expect(() => draftDpmsr(input([], 60_000, 1))).toThrow(/don't add up/);
  });

  it("never mentions the screening", () => {
    const text = JSON.stringify(draftDpmsr(input([pay("p1", 60_000, "2026-12-23T18:00:00Z")], 60_000, 1)));
    expect(text).not.toMatch(/screen|match|sanction|escalat|\bhold/i);
  });
});

describe("reportStage", () => {
  const base = { caseStatus: "closed", action: "PROCEED", review: null, submitted: false } as const;
  it.each([
    [{}, "TO_SUBMIT"],
    [{ action: "PAUSE_FOR_REVIEW", review: "CLEARED" }, "TO_SUBMIT"],
    [{ action: "PAUSE_FOR_REVIEW", review: "ESCALATED" }, "NOT_SOLD"],
    [{ review: "ESCALATED" }, "NOT_SOLD"], // an AI hold the officer escalated
    [{ action: "NEED_DOCUMENT" }, "NOT_SOLD"],
    [{ caseStatus: "open" }, "OPEN"],
    [{ submitted: true, review: "ESCALATED" }, "SUBMITTED"],
  ] as const)("%j -> %s", (change, stage) => expect(reportStage({ ...base, ...change })).toBe(stage));
});

describe("due dates", () => {
  it.each([
    ["2027-01-06", "2026-12-23", 14, "due in 14 days"],
    ["2027-01-06", "2027-01-05", 1, "due in 1 day"],
    ["2027-01-06", "2027-01-06", 0, "due today"],
    ["2027-01-06", "2027-01-07", -1, "1 day late"],
  ])("%s seen on %s", (due, today, left, label) => {
    expect(daysLeft(due, today)).toBe(left);
    expect(dueLabel(due, today)).toBe(label);
  });
});

describe("goamlReferenceSchema", () => {
  it("accepts and trims a reference", () => expect(goamlReferenceSchema.parse(" DPMSR-2026/001 ")).toBe("DPMSR-2026/001"));
  it.each(["", "ab", "<b>x</b>", "9".repeat(61), "-start"])("refuses %j", (v) =>
    expect(goamlReferenceSchema.safeParse(v).success).toBe(false));
});
