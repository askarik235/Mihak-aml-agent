"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { z } from "zod";
import { answerQuestion, askMihak } from "@/lib/ai/ask";
import { DAILY_VOICE_LIMIT, hearOfficer } from "@/lib/ai/ask-voice";
import { isRecording } from "@/lib/ai/voice";
import { requireStaff } from "@/lib/auth/staff";

const askSchema = z.object({ question: z.string().trim().min(3).max(500), saleId: z.uuid().optional() });

const REFUSED = {
  NOT_AN_OFFICER: "Only a compliance officer can ask Mihak.",
  STILL_WORKING: "Mihak is still working on your last question. Wait a moment.",
  DAILY_LIMIT: "Your shop has asked 100 questions in the last 24 hours. Try again later.",
} as const;

/** Saves the question at once; the AI works on it after the response. */
export async function ask(_prev: { error?: string }, formData: FormData): Promise<{ error?: string }> {
  const staff = await requireStaff();
  const parsed = askSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: "Write a question of 3 to 500 characters." };
  // The database checks the role again; this only saves a trip.
  if (staff.role !== "compliance_officer") return { error: REFUSED.NOT_AN_OFFICER };

  const { question, saleId } = parsed.data;
  try {
    const asked = await askMihak(staff.staffId, question);
    if (!asked.ok) return { error: REFUSED[asked.why] };
    after(() => answerQuestion({ questionId: asked.questionId, question, officer: staff, saleId }));
  } catch (err) {
    console.error("ask failed:", err);
    return { error: "Something went wrong and nothing was asked. Please try again." };
  }
  revalidatePath("/ask");
  return {};
}

/** Turns a recording into text for the question box. Asks nothing, keeps no sound and no words. */
export async function hearQuestion(formData: FormData): Promise<{ text: string } | { error: string }> {
  const staff = await requireStaff();
  if (staff.role !== "compliance_officer") return { error: REFUSED.NOT_AN_OFFICER };
  const file = formData.get("sound");
  const sound = file instanceof Blob ? new Uint8Array(await file.arrayBuffer()) : null;
  if (!sound || !isRecording(sound)) return { error: "That was too short to hear. Press Speak and try again." };
  try {
    const text = await hearOfficer(staff, sound);
    if (text === null) return { error: `Your shop has used the voice ${DAILY_VOICE_LIMIT} times in the last 24 hours. Type your question instead.` };
    return text ? { text } : { error: "Mihak heard nothing. Speak closer to the microphone, or type your question." };
  } catch (err) {
    console.error("hearQuestion failed:", err);
    return { error: "Mihak couldn't listen just now. Try again, or type your question." };
  }
}
