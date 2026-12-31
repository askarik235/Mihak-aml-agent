import "server-only";

import { supabaseAdmin } from "@/lib/supabase/server";
import type { PaymentMethod } from "@/lib/types";

/** Adds a payment to the staff member's open case. Amount in fils. */
export async function recordPayment(input: {
  staffId: string;
  caseId: string;
  amountFils: number;
  method: PaymentMethod;
  paidAt: string;
  source: "dashboard" | "voice";
}): Promise<"RECORDED" | "NO_OPEN_CASE"> {
  const { error } = await supabaseAdmin().rpc("record_payment", {
    p_staff_id: input.staffId,
    p_case_id: input.caseId,
    p_amount_fils: input.amountFils,
    p_method: input.method,
    p_paid_at: input.paidAt,
    p_source: input.source,
  });
  if (error?.code === "MH001") return "NO_OPEN_CASE";
  if (error) throw new Error(`Recording the payment failed: ${error.code}`);
  return "RECORDED";
}

/** Cancels a wrong payment. It stays in the records, marked void. */
export async function voidPayment(input: {
  staffId: string;
  paymentId: string;
  reason: string;
}): Promise<"VOIDED" | "NOT_FOUND"> {
  const { error } = await supabaseAdmin().rpc("void_payment", {
    p_staff_id: input.staffId,
    p_payment_id: input.paymentId,
    p_reason: input.reason,
  });
  if (error?.code === "MH010") return "NOT_FOUND";
  if (error) throw new Error(`Voiding the payment failed: ${error.code}`);
  return "VOIDED";
}
