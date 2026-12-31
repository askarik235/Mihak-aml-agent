import { describe, expect, it } from "vitest";
import { checkCashRule } from "@/lib/rules/cash-rule";
import type { Payment, PaymentMethod } from "@/lib/types";

const NOW = new Date("2026-12-20T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

function pay(amountAed: number, daysAgo = 0, method: PaymentMethod = "cash"): Payment {
  return { amountAed, method, paidAt: new Date(NOW.getTime() - daysAgo * DAY).toISOString() };
}

describe("checkCashRule", () => {
  it("requires a report for one AED 60,000 cash payment (demo customer 2)", () => {
    const r = checkCashRule([pay(60_000)], NOW);
    expect(r).toEqual({
      reportRequired: true,
      linkedCashTotalAed: 60_000,
      linkedPaymentCount: 1,
      windowDays: 30,
    });
  });

  it("uses >= : exactly AED 55,000 triggers", () => {
    expect(checkCashRule([pay(55_000)], NOW).reportRequired).toBe(true);
  });

  it("does not trigger one fils below the threshold", () => {
    expect(checkCashRule([pay(54_999.99)], NOW).reportRequired).toBe(false);
  });

  it("links two AED 30,000 cash payments a few days apart (demo customer 3)", () => {
    const r = checkCashRule([pay(30_000, 4), pay(30_000)], NOW);
    expect(r.reportRequired).toBe(true);
    expect(r.linkedPaymentCount).toBe(2);
    expect(r.linkedCashTotalAed).toBe(60_000);
  });

  it("counts only cash, not card (demo customer 1 pays by card)", () => {
    const r = checkCashRule([pay(30_000), pay(30_000, 1, "card")], NOW);
    expect(r.reportRequired).toBe(false);
    expect(r.linkedCashTotalAed).toBe(30_000);
  });

  it("ignores cash older than the window", () => {
    const r = checkCashRule([pay(30_000, 31), pay(30_000)], NOW);
    expect(r.reportRequired).toBe(false);
    expect(r.linkedPaymentCount).toBe(1);
  });

  it("includes a payment exactly on the window boundary", () => {
    expect(checkCashRule([pay(30_000, 30), pay(30_000)], NOW).reportRequired).toBe(true);
  });

  it("adds fils exactly (no floating-point drift)", () => {
    const r = checkCashRule([pay(18_333.33), pay(18_333.33, 1), pay(18_333.33, 2)], NOW);
    expect(r.linkedCashTotalAed).toBe(54_999.99);
    expect(r.reportRequired).toBe(false);
  });

  it("returns a clean result for no payments", () => {
    expect(checkCashRule([], NOW)).toMatchObject({
      reportRequired: false,
      linkedCashTotalAed: 0,
      linkedPaymentCount: 0,
    });
  });

  it("rejects bad data instead of silently skipping it", () => {
    expect(() => checkCashRule([pay(10_000, -1)], NOW)).toThrow(/future/);
    expect(() => checkCashRule([pay(0)], NOW)).toThrow(/positive/);
    expect(() => checkCashRule([{ ...pay(1), paidAt: "yesterday" }], NOW)).toThrow(/paidAt/);
  });
});
