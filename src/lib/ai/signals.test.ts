import { describe, expect, it } from "vitest";
import { findSignals, type SignalInput } from "@/lib/ai/signals";

const pay = (aed: number, paidAt: string, thisVisit = true, method = "cash") => ({
  thisVisit, amountFils: aed * 100, method, paidAt,
});
const base: SignalInput = { payments: [], idExpiryDate: "2031-01-01", history: [] };
const codes = (input: Partial<SignalInput>) => findSignals({ ...base, ...input }).map((s) => s.code);

describe("findSignals", () => {
  it("finds nothing for one ordinary payment", () => {
    expect(codes({ payments: [pay(20_000, "2026-12-22T09:00:00Z")] })).toEqual([]);
  });

  it("flags cash just under the limit, also split over two visits", () => {
    expect(codes({ payments: [pay(54_000, "2026-12-22T09:00:00Z")] })).toEqual(["NEAR_THRESHOLD"]);
    const s = findSignals({
      ...base,
      payments: [pay(30_000, "2026-12-15T09:00:00Z", false), pay(24_000, "2026-12-22T09:00:00Z")],
    });
    expect(s).toEqual([
      { code: "NEAR_THRESHOLD", detail: expect.stringContaining("AED 54,000.00 in 2 payment(s)") },
    ]);
  });

  it("doesn't flag exactly the limit as near, nor card payments", () => {
    expect(codes({ payments: [pay(55_000, "2026-12-22T09:00:00Z")] })).toEqual([]);
    expect(codes({ payments: [pay(54_000, "2026-12-22T09:00:00Z", true, "card")] })).toEqual([]);
    expect(codes({ payments: [pay(43_999, "2026-12-22T09:00:00Z")] })).toEqual([]);
  });

  it("flags split cash that crosses the limit, and many payments", () => {
    expect(
      codes({
        payments: [
          pay(20_000, "2026-12-10T09:00:00Z", false),
          pay(20_000, "2026-12-16T09:00:00Z", false),
          pay(20_000, "2026-12-22T09:00:00Z"),
        ],
      }),
    ).toEqual(["SPLIT_CASH", "MANY_CASH_PAYMENTS"]);
  });

  it("ignores cash outside the 30-day window", () => {
    expect(codes({ payments: [pay(30_000, "2026-11-01T09:00:00Z", false), pay(24_000, "2026-12-22T09:00:00Z")] })).toEqual([]);
  });

  it("flags a passport about to expire", () => {
    expect(codes({ payments: [pay(1_000, "2026-12-22T09:00:00Z")], idExpiryDate: "2027-01-10" })).toEqual(["ID_EXPIRING"]);
  });

  it("flags a customer escalated before", () => {
    expect(codes({ history: [{ action: "PAUSE_FOR_REVIEW", review: "ESCALATED" }] })).toEqual(["ESCALATED_BEFORE"]);
    expect(codes({ history: [{ action: "PAUSE_FOR_REVIEW", review: "CLEARED" }] })).toEqual([]);
  });
});
