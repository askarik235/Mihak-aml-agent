// The pure middle of runChecks(): from what the database returned to the
// rows to save. No database, no clock of its own, and screening is passed in,
// so the whole "Code decides" path is unit-tested on a fixed list.
import { z } from "zod";
import { checkCashRule } from "@/lib/rules/cash-rule";
import { decide, type Decision } from "@/lib/rules/decide";
import type { ScreeningInput, ScreeningResult } from "@/lib/screening/screen";
import type { IdDocument, Payment } from "@/lib/types";

// The shape load_case_for_checks() returns (migration 0005).
export const loadedCaseSchema = z.object({
  case_id: z.uuid(),
  document: z
    .object({
      id: z.uuid(),
      document_type: z.enum(["passport", "emirates_id"]),
      full_name: z.string(),
      mrz_name: z.string().nullable(),
      nationality: z.string(),
      date_of_birth: z.string(),
      document_number: z.string(),
      expiry_date: z.string(),
      mrz_valid: z.boolean().nullable(),
    })
    .nullable(),
  payments: z.array(
    z.object({
      id: z.uuid(),
      case_id: z.uuid(),
      amount_fils: z.number().int().positive(),
      method: z.enum(["cash", "card", "transfer", "other"]),
      paid_at: z.string(),
    }),
  ),
});
export type LoadedCase = z.infer<typeof loadedCaseSchema>;

/** What the decision row keeps of the cash rule. */
export type SavedRule = {
  report_required: boolean;
  linked_cash_total_aed: number;
  linked_payment_count: number;
  window_days: number;
  transaction_at: string;
  // Every payment this check looked at. The database compares it with the
  // current payments to spot a check that is out of date.
  payment_ids: string[];
};

export type PreparedChecks =
  | { status: "WAITING_FOR_ID" }
  | {
      status: "READY";
      documentId: string;
      rule: SavedRule;
      screening: ScreeningResult;
      decision: Decision;
    };

export function prepareChecks(
  loaded: LoadedCase,
  checkedAt: Date,
  screen: (input: ScreeningInput) => ScreeningResult,
): PreparedChecks {
  const d = loaded.document;
  if (!d) return { status: "WAITING_FOR_ID" };

  const id: IdDocument = {
    documentType: d.document_type,
    fullName: d.full_name,
    mrzName: d.mrz_name ?? undefined,
    nationality: d.nationality,
    dateOfBirth: d.date_of_birth,
    documentNumber: d.document_number,
    expiryDate: d.expiry_date,
    mrzValid: d.mrz_valid,
  };
  // The transaction is this case's newest payment: the 30-day window and the
  // report deadline run from it, not from when someone pressed the button.
  // No payment yet: screen anyway (cheap, and asked for in TOOLS.md Q3).
  const own = loaded.payments.filter((p) => p.case_id === loaded.case_id).map((p) => Date.parse(p.paid_at));
  const transactionAt = own.length > 0 ? new Date(Math.max(...own)) : checkedAt;

  // Linked = this customer's payments up to this transaction. One from
  // another visit dated later isn't part of it.
  const payments: Payment[] = loaded.payments
    .filter((p) => Date.parse(p.paid_at) <= transactionAt.getTime())
    .map((p) => ({ amountAed: p.amount_fils / 100, method: p.method, paidAt: p.paid_at }));

  const rule = checkCashRule(payments, transactionAt);
  const screening = screen({
    fullName: id.fullName,
    mrzName: id.mrzName,
    dateOfBirth: id.dateOfBirth,
    nationality: id.nationality,
    documentNumber: id.documentNumber,
  });
  const decision = decide({ id, rule, screening, now: transactionAt });

  return {
    status: "READY",
    documentId: d.id,
    rule: {
      report_required: rule.reportRequired,
      linked_cash_total_aed: rule.linkedCashTotalAed,
      linked_payment_count: rule.linkedPaymentCount,
      window_days: rule.windowDays,
      transaction_at: transactionAt.toISOString(),
      payment_ids: loaded.payments.map((p) => p.id).sort(),
    },
    screening,
    decision,
  };
}
