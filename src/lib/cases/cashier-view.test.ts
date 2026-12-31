import { describe, expect, it } from "vitest";
import { aiActiveAt, cashierView, isOutOfDate, type CaseDecision } from "@/lib/cases/cashier-view";

const decision: CaseDecision = {
  id: "d1",
  idDocumentId: "doc1",
  action: "PROCEED",
  report: "NOT_REQUIRED",
  reportDueDate: null,
  unverified: [],
  linkedPaymentCount: 1,
  windowDays: 30,
  countedPaymentIds: ["p1", "p2"],
  decidedAt: "2026-12-22T10:00:00Z",
  review: null,
  ai: { status: "done", activeAt: "2026-12-22T10:00:01Z", question: null },
  openHolds: 0,
};
const NOW = new Date("2026-12-22T10:00:30Z");

describe("cashierView with the AI watcher", () => {
  it("waits while the AI is reviewing, without hinting at any result", () => {
    const running = { ...decision, ai: { status: "running" as const, activeAt: "2026-12-22T10:00:01Z", question: null } };
    const view = cashierView({ ...running, action: "PAUSE_FOR_REVIEW" }, NOW);
    expect(view).toEqual(cashierView(running, NOW)); // same for pause and proceed
    expect(view).toMatchObject({ tone: "wait", aiRunning: true, waitingForReview: false });
  });

  it("stops waiting for an AI stuck for 90 seconds", () => {
    const stuck = { ...decision, ai: { status: "running" as const, activeAt: "2026-12-22T09:58:00Z", question: null } };
    expect(cashierView(stuck, NOW)).toMatchObject({ tone: "go", aiRunning: false });
  });

  it("treats an AI hold exactly like the code's pause", () => {
    const held = cashierView({ ...decision, openHolds: 1 }, NOW);
    expect(held).toEqual(cashierView({ ...decision, action: "PAUSE_FOR_REVIEW" }, NOW));
    expect(cashierView({ ...decision, review: "CLEARED" }, NOW)).toMatchObject({
      tone: "go",
      todo: expect.stringContaining("cleared"),
    });
  });

  it("lets the sale go when the AI failed: the code's decision stands", () => {
    expect(cashierView({ ...decision, ai: { status: "failed", activeAt: decision.decidedAt, question: null } }, NOW)).toMatchObject({ tone: "go" });
  });
});

describe("cashierView", () => {
  it("lets a clear case go ahead", () => {
    expect(cashierView(decision)).toMatchObject({ tone: "go", waitingForReview: false });
  });

  it("words a pause and a stop exactly the same", () => {
    const pause = cashierView({ ...decision, action: "PAUSE_FOR_REVIEW" });
    const stop = cashierView({ ...decision, action: "STOP_AND_ESCALATE" });
    expect(pause).toEqual(stop);
    expect(pause).toMatchObject({ tone: "stop", waitingForReview: true });
    // Nothing a customer could take as "you're on a list".
    expect(JSON.stringify(pause)).not.toMatch(/match|sanction|list|screen/i);
  });

  it("follows the officer's review", () => {
    expect(cashierView({ ...decision, action: "PAUSE_FOR_REVIEW", review: "CLEARED" })).toMatchObject({
      tone: "go",
      waitingForReview: false,
    });
    expect(cashierView({ ...decision, action: "STOP_AND_ESCALATE", review: "ESCALATED" })).toMatchObject({
      tone: "stop",
      waitingForReview: false,
    });
  });

  it("asks for a valid passport", () => {
    expect(cashierView({ ...decision, action: "NEED_DOCUMENT" })).toMatchObject({ tone: "wait" });
  });

  it("shows the report deadline and linked payments, marked unconfirmed", () => {
    const v = cashierView({
      ...decision,
      report: "DPMSR_REQUIRED",
      reportDueDate: "2027-01-05",
      unverified: ["linkedPaymentWindowDays", "dpmsrDeadlineDays"],
      linkedPaymentCount: 2,
    });
    expect(v.report).toEqual({ dueDate: "2027-01-05", unconfirmed: true });
    expect(v.linked).toEqual({ count: 2, windowDays: 30, unconfirmed: true });
  });
});

describe("isOutOfDate", () => {
  const counted = [
    { id: "p1", voided: false },
    { id: "p2", voided: false },
  ];
  it("is current when nothing changed", () => {
    expect(isOutOfDate(decision, counted, "doc1")).toBe(false);
  });
  it("notices a new payment, a voided one or a new passport photo", () => {
    expect(isOutOfDate(decision, [...counted, { id: "p3", voided: false }], "doc1")).toBe(true);
    expect(isOutOfDate(decision, [counted[0], { id: "p2", voided: true }], "doc1")).toBe(true);
    expect(isOutOfDate(decision, counted, "doc2")).toBe(true);
  });
  it("ignores a payment voided before the check", () => {
    expect(isOutOfDate(decision, [...counted, { id: "p0", voided: true }], "doc1")).toBe(false);
  });
});

describe("the AI's question", () => {
  const question = { id: "q", code: "PURCHASE_FOR" };
  it("shows only while the AI is running, and says nothing about the outcome", () => {
    const asking = { ...decision, action: "STOP_AND_ESCALATE" as const, ai: { status: "running" as const, activeAt: "2026-12-22T10:00:01Z", question } };
    expect(cashierView(asking, NOW)).toMatchObject({ tone: "wait", question });
    expect(cashierView({ ...asking, ai: { ...asking.ai, status: "done" } }, NOW).question).toBeNull();
  });
  it("counts waiting for the cashier as being active", () => {
    const at = aiActiveAt("2026-12-22T10:00:00Z", [
      { asked_at: "2026-12-22T10:00:20Z", closed_at: "2026-12-22T10:01:00Z" },
      { asked_at: "2026-12-22T10:00:10Z", closed_at: null },
    ]);
    expect(at).toBe("2026-12-22T10:01:00.000Z");
    expect(aiActiveAt("2026-12-22T10:00:00Z", [])).toBe("2026-12-22T10:00:00.000Z");
  });
});
