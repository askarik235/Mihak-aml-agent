// Red-flag signals, found by plain code. The AI watcher gets them as facts to
// weigh: it may hold a sale because of them, but code finds them, so the
// numbers are always right. Pure and tested.
import { RULES, SIGNALS } from "@/lib/rules/config";
import { formatFils } from "@/lib/cases/money";

export type SignalCode =
  | "NEAR_THRESHOLD"
  | "SPLIT_CASH"
  | "MANY_CASH_PAYMENTS"
  | "ID_EXPIRING"
  | "ESCALATED_BEFORE";

export type Signal = { code: SignalCode; detail: string };

export type SignalInput = {
  payments: { thisVisit: boolean; amountFils: number; method: string; paidAt: string }[];
  idExpiryDate: string | null; // YYYY-MM-DD
  history: { action: string | null; review: string | null }[]; // the customer's other visits
};

const DAY_MS = 24 * 60 * 60 * 1000;
const aed = (fils: number) => `AED ${formatFils(fils)}`;

export function findSignals(input: SignalInput): Signal[] {
  const signals: Signal[] = [];
  const own = input.payments.filter((p) => p.thisVisit).map((p) => Date.parse(p.paidAt));
  if (own.length > 0) {
    // Same window as the cash rule: back from this visit's newest payment.
    const end = Math.max(...own);
    const start = end - RULES.linkedPaymentWindowDays * DAY_MS;
    const cash = input.payments.filter((p) => {
      const t = Date.parse(p.paidAt);
      return p.method === "cash" && t >= start && t <= end;
    });
    const total = cash.reduce((sum, p) => sum + p.amountFils, 0);
    const limit = RULES.cashThresholdAed * 100;
    const days = `${RULES.linkedPaymentWindowDays} days`;

    if (total < limit && total >= limit * SIGNALS.nearThresholdShare) {
      signals.push({
        code: "NEAR_THRESHOLD",
        detail: `Cash in ${days}: ${aed(total)} in ${cash.length} payment(s), just under the ${aed(limit)} reporting limit.`,
      });
    }
    if (total >= limit && cash.length >= 2 && cash.every((p) => p.amountFils < limit)) {
      signals.push({
        code: "SPLIT_CASH",
        detail: `${cash.length} cash payments, each under ${aed(limit)}, add up to ${aed(total)} within ${days}.`,
      });
    }
    if (cash.length >= SIGNALS.manyCashPayments) {
      signals.push({ code: "MANY_CASH_PAYMENTS", detail: `${cash.length} cash payments within ${days}.` });
    }

    if (input.idExpiryDate) {
      const left = Math.floor((Date.parse(`${input.idExpiryDate}T23:59:59+04:00`) - end) / DAY_MS);
      if (left >= 0 && left < SIGNALS.idExpiringDays) {
        signals.push({ code: "ID_EXPIRING", detail: `The passport expires ${left} day(s) after this sale.` });
      }
    }
  }

  const escalated = input.history.filter((h) => h.review === "ESCALATED" || h.action === "STOP_AND_ESCALATE");
  if (escalated.length > 0) {
    signals.push({
      code: "ESCALATED_BEFORE",
      detail: `${escalated.length} earlier visit(s) by this customer were stopped or escalated.`,
    });
  }
  return signals;
}
