"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import type { FormState } from "@/app/case/actions";
import { requireStaff } from "@/lib/auth/staff";
import { recordReview } from "@/lib/cases/review";
import { runChecks } from "@/lib/cases/run-checks";
import { answerSamePerson } from "@/lib/customers/links";

const reviewSchema = z.object({
  decisionId: z.uuid(),
  disposition: z.enum(["CLEARED", "ESCALATED"]),
  reason: z.string().max(2000),
  // "1" when the reason box was pre-filled with the AI's draft.
  aiDraft: z.literal("1").optional(),
});

const REFUSED = {
  ALREADY_REVIEWED: "Someone already reviewed this check. Reload the page.",
  NOTHING_TO_REVIEW: "This check no longer needs a review: the case was checked again or closed. Reload the page.",
  NOT_AN_OFFICER: "Only a compliance officer can record a review.",
  AI_STILL_REVIEWING: "Mihak's AI is still reviewing this sale. Wait a moment, reload, and decide with its opinion.",
} as const;

const samePersonSchema = z.object({
  caseId: z.uuid(),
  otherCustomerId: z.uuid(),
  answer: z.enum(["yes", "no"]),
  // "1" when the page showed them as linked: a "no" then changes the count.
  linked: z.literal("1").optional(),
});

const NOT_ANSWERED = {
  ALREADY_REVIEWED: "This sale was already decided, so the answer can't change here. Reload the page.",
  NOT_OPEN: "This sale is finished. Reload the page.",
  NOT_AN_OFFICER: "Only a compliance officer can answer this.",
  AI_STILL_REVIEWING: "Mihak's AI is still reviewing this sale. Wait a moment and try again.",
} as const;

/**
 * The officer says whether two passports belong to one person. Then the same
 * code as always counts the cash again, in the officer's name. No new AI
 * review: its hold stays until the officer decides.
 */
export async function samePerson(_prev: FormState, formData: FormData): Promise<FormState> {
  const staff = await requireStaff();
  const parsed = samePersonSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: "Something went wrong and nothing was saved. Please try again." };
  if (staff.role !== "compliance_officer") return { error: NOT_ANSWERED.NOT_AN_OFFICER };
  const { caseId, otherCustomerId, answer, linked } = parsed.data;

  try {
    const result = await answerSamePerson({ officerId: staff.staffId, caseId, otherCustomerId, same: answer === "yes" });
    if (result !== "SAVED") return { error: NOT_ANSWERED[result] };
  } catch (err) {
    console.error("samePerson failed:", err);
    return { error: "Something went wrong and nothing was saved. Please try again." };
  }

  // If this fails, nothing slips through: the database refuses to finish a
  // sale whose count is out of date.
  let counted = answer === "no" && !linked; // strangers stay strangers: same count
  try {
    if (!counted) counted = (await runChecks({ staffId: staff.staffId, caseId, via: "dashboard" })).status === "CHECKS_DONE";
  } catch (err) {
    console.error("samePerson: counting again failed:", err);
  }
  revalidatePath(`/review/${caseId}`);
  revalidatePath("/reports");
  revalidatePath("/");
  return counted
    ? { done: true }
    : { error: "Your answer is saved, but the cash wasn't counted again. Ask the cashier to press “Run checks again”." };
}

/** A compliance officer clears or escalates. Permanent and logged. */
export async function reviewCase(_prev: FormState, formData: FormData): Promise<FormState> {
  const staff = await requireStaff();
  const parsed = reviewSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: "Choose Cleared or Escalated and write your reason." };
  if (parsed.data.reason.trim().length < 10) return { error: "Write your reason (at least 10 characters)." };
  // The database checks the role and the shop again; this only saves a trip.
  if (staff.role !== "compliance_officer") return { error: REFUSED.NOT_AN_OFFICER };

  try {
    const { aiDraft, ...review } = parsed.data;
    const result = await recordReview({ officerId: staff.staffId, ...review, aiDraftUsed: aiDraft === "1" });
    if (result !== "RECORDED") return { error: REFUSED[result] };
  } catch (err) {
    console.error("reviewCase failed:", err);
    return { error: "Something went wrong and nothing was saved. Please try again." };
  }
  revalidatePath("/review");
  revalidatePath("/");
  redirect("/review");
}
