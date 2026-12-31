"use server";

// What staff can do with their case. Every action checks the login itself
// and treats its input as hostile, whatever the page sent.
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { z } from "zod";
import { questionAnswers } from "@/lib/ai/questions";
import { startAiReview, watchReview } from "@/lib/ai/watcher";
import { appendAudit } from "@/lib/audit/append";
import { requireStaff } from "@/lib/auth/staff";
import { paidAtFor, parseAedToFils } from "@/lib/cases/money";
import { getOpenCase } from "@/lib/cases/open-case";
import { recordPayment, voidPayment } from "@/lib/cases/payments";
import { runChecks } from "@/lib/cases/run-checks";
import { saveIdDocument } from "@/lib/cases/save-id";
import { isJpeg, MAX_PHOTO_BYTES } from "@/lib/identity/photo";
import { readPassport, type UnreadableReason } from "@/lib/identity/read-passport";
import { supabaseAdmin } from "@/lib/supabase/server";

export async function openCase() {
  const staff = await requireStaff();
  const { error } = await supabaseAdmin().rpc("open_case", { p_staff_id: staff.staffId });
  if (error) throw new Error(`Opening a case failed: ${error.code}`);
  revalidatePath("/");
}

export async function startOver(formData: FormData) {
  const staff = await requireStaff();
  const caseId = z.uuid().parse(formData.get("caseId"));
  const { error } = await supabaseAdmin().rpc("abandon_case", { p_staff_id: staff.staffId, p_case_id: caseId });
  // MH001: already closed, e.g. in another tab. The refreshed page shows it.
  if (error && error.code !== "MH001") throw new Error(`Starting over failed: ${error.code}`);
  revalidatePath("/");
}

export type UploadResult =
  | { status: "SAVED" | "NO_OPEN_CASE" | "OTHER_CUSTOMER" | "FAILED" }
  | { status: "UNREADABLE"; reason: UnreadableReason };

const uploadSchema = z.object({
  caseId: z.uuid(),
  // Raw text per scan. A passport page is well under 2,000 characters. Much
  // longer made-up text would keep the server busy for seconds.
  scans: z.array(z.string().max(3_000)).min(1).max(8),
});

/**
 * The browser sends the scanner's raw text, never finished details: this
 * code works them out again with the same rules, so a changed web page can't
 * simply claim a result. (Someone could still forge the raw text. That is
 * why the photo is kept: a reviewer can compare the two.)
 */
export async function uploadId(formData: FormData): Promise<UploadResult> {
  const staff = await requireStaff();
  try {
    const { caseId, scans } = uploadSchema.parse({
      caseId: formData.get("caseId"),
      scans: JSON.parse(String(formData.get("scans"))),
    });
    const openCase = await getOpenCase(staff.staffId);
    if (openCase?.id !== caseId) return { status: "NO_OPEN_CASE" };

    const reading = readPassport(scans);
    if (reading.status === "UNREADABLE") {
      await appendAudit(staff.shopId, {
        caseId,
        actor: `staff:${staff.staffId}`,
        event: "id_unreadable",
        data: { reason: reading.reason, attempts: scans.length },
      });
      return reading;
    }

    const file = formData.get("photo");
    if (!(file instanceof File) || file.size > MAX_PHOTO_BYTES) return { status: "FAILED" };
    const photo = new Uint8Array(await file.arrayBuffer());
    if (!isJpeg(photo)) return { status: "FAILED" };

    const status = await saveIdDocument({
      staff, caseId, document: reading.document, photo, attempts: scans.length,
    });
    if (status === "SAVED") revalidatePath("/");
    return { status };
  } catch (err) {
    // zod errors list field names, our own errors only codes: no ID details.
    console.error("uploadId failed:", err instanceof z.ZodError ? "invalid input" : err);
    return { status: "FAILED" };
  }
}

// ---------- Payments, checks, finishing (migration 0005) ----------

/** What a form shows after its action: nothing, or one sentence. */
export type FormState = { error?: string; done?: boolean };

const FAILED = "Something went wrong and nothing was saved. Please try again.";
const NOT_OPEN = "This case is no longer open. Reload the page.";

const paymentSchema = z.object({
  caseId: z.uuid(),
  amount: z.string().max(30),
  method: z.enum(["cash", "card", "transfer", "other"]),
  date: z.string().max(10),
});

export async function addPayment(_prev: FormState, formData: FormData): Promise<FormState> {
  const staff = await requireStaff();
  const parsed = paymentSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: FAILED };
  const amountFils = parseAedToFils(parsed.data.amount);
  if (amountFils === null) return { error: "Enter the amount in dirhams, for example 30000 or 18333.50." };
  const paidAt = paidAtFor(parsed.data.date, new Date());
  if (paidAt === null) return { error: "The date must be today or an earlier day within the last year." };
  try {
    const status = await recordPayment({
      staffId: staff.staffId,
      caseId: parsed.data.caseId,
      amountFils,
      method: parsed.data.method,
      paidAt,
      source: "dashboard",
    });
    if (status === "NO_OPEN_CASE") return { error: NOT_OPEN };
  } catch (err) {
    console.error("addPayment failed:", err);
    return { error: FAILED };
  }
  revalidatePath("/");
  return { done: true };
}

const voidSchema = z.object({ paymentId: z.uuid(), reason: z.string().max(500) });

export async function cancelPayment(_prev: FormState, formData: FormData): Promise<FormState> {
  const staff = await requireStaff();
  const parsed = voidSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: FAILED };
  if (parsed.data.reason.trim().length < 5) return { error: "Say briefly why (at least 5 characters)." };
  try {
    const status = await voidPayment({ staffId: staff.staffId, ...parsed.data });
    if (status === "NOT_FOUND") return { error: "This payment can't be cancelled any more. Reload the page." };
  } catch (err) {
    console.error("cancelPayment failed:", err);
    return { error: FAILED };
  }
  revalidatePath("/");
  return { done: true };
}

const caseIdSchema = z.object({ caseId: z.uuid() });

export async function checkCase(_prev: FormState, formData: FormData): Promise<FormState> {
  const staff = await requireStaff();
  const parsed = caseIdSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: FAILED };
  try {
    const result = await runChecks({ staffId: staff.staffId, caseId: parsed.data.caseId, via: "dashboard" });
    if (result.status === "NO_OPEN_CASE") return { error: NOT_OPEN };
    if (result.status === "WAITING_FOR_ID") return { error: "Upload the customer's passport first." };
    if (result.status === "CHANGED") return { error: "A payment changed during the check. Run the checks again." };
    // The AI watcher: registered now, so the sale can't be finished before it
    // has looked; it does its work after the response, so the page doesn't wait.
    // If it can't start, the check is already saved and its decision stands.
    try {
      const reviewId = await startAiReview(result.decisionId);
      if (reviewId) after(() => watchReview(reviewId).catch((err) => console.error("AI watcher crashed:", err)));
      else console.warn("AI watcher not started: this check already has a review or is no longer the newest");
    } catch (err) {
      console.error("AI watcher couldn't start:", err);
    }
  } catch (err) {
    console.error("checkCase failed:", err);
    return { error: "The checks didn't finish and nothing was saved. Please try again." };
  }
  revalidatePath("/");
  return { done: true };
}

const answerSchema = z.object({ questionId: z.uuid(), code: z.string().max(40), answer: z.string().max(40) });

/** The cashier answers the AI's question with one of its fixed buttons. */
export async function answerQuestion(_prev: FormState, formData: FormData): Promise<FormState> {
  const staff = await requireStaff();
  const parsed = answerSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success || !questionAnswers(parsed.data.code).some(([a]) => a === parsed.data.answer)) return { error: FAILED };
  const { error } = await supabaseAdmin().rpc("answer_ai_question", {
    p_staff_id: staff.staffId,
    p_question_id: parsed.data.questionId,
    p_answer: parsed.data.answer,
  });
  // MH016: time was up, or already answered. The refreshed page moves on.
  if (error && error.code !== "MH016") {
    console.error("answerQuestion failed:", error.code);
    return { error: FAILED };
  }
  revalidatePath("/");
  return { done: true };
}

const FINISH_ERRORS: Record<string, string> = {
  MH001: NOT_OPEN,
  MH004: "Run the checks first.",
  MH006: "Something changed since the last check. Run the checks again.",
  MH007: "Waiting for your compliance officer.",
  MH011: "Waiting for your compliance officer.",
  MH012: "Mihak is still reviewing this sale. Try again in a moment.",
};

export async function finishCase(_prev: FormState, formData: FormData): Promise<FormState> {
  const staff = await requireStaff();
  const parsed = caseIdSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: FAILED };
  const { error } = await supabaseAdmin().rpc("finish_case", { p_staff_id: staff.staffId, p_case_id: parsed.data.caseId });
  if (error) {
    if (FINISH_ERRORS[error.code]) return { error: FINISH_ERRORS[error.code] };
    console.error("finishCase failed:", error.code);
    return { error: FAILED };
  }
  revalidatePath("/");
  return { done: true };
}
