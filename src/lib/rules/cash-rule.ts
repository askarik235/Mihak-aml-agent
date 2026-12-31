import { RULES } from "@/lib/rules/config";
import type { Payment } from "@/lib/types";

export type RuleResult = {
  reportRequired: boolean;
  linkedCashTotalAed: number;
  linkedPaymentCount: number;
  windowDays: number;
};

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * DPMSR trigger: is the customer's linked cash >= the threshold?
 *
 * `payments` must already belong to ONE customer (same document number +
 * nationality); the caller does that grouping. `now` is the time of the
 * transaction being checked.
 *
 * Linked = cash paid within the last `linkedPaymentWindowDays`, boundary
 * included. That window is a Mihak design choice (VERIFY in config.ts).
 */
export function checkCashRule(payments: readonly Payment[], now: Date): RuleResult {
  const nowMs = now.getTime();
  const windowStartMs = nowMs - RULES.linkedPaymentWindowDays * DAY_MS;

  // Sum in fils (1/100 AED) as integers: floating point would turn
  // 18,333.33 x 3 into 54,999.990000000005 and blur the >= check.
  let totalFils = 0;
  let count = 0;

  for (const p of payments) {
    const paidMs = Date.parse(p.paidAt);
    if (Number.isNaN(paidMs)) throw new Error("checkCashRule: invalid paidAt");
    // A payment after "now" means bad data upstream; fail loudly rather than
    // quietly leaving it out of a legal threshold check.
    if (paidMs > nowMs) throw new Error("checkCashRule: payment is in the future");
    if (!(p.amountAed > 0)) throw new Error("checkCashRule: amount must be positive");

    if (p.method !== "cash") continue;
    if (paidMs < windowStartMs) continue;

    totalFils += Math.round(p.amountAed * 100);
    count += 1;
  }

  return {
    reportRequired: totalFils >= RULES.cashThresholdAed * 100,
    linkedCashTotalAed: totalFils / 100,
    linkedPaymentCount: count,
    windowDays: RULES.linkedPaymentWindowDays,
  };
}
