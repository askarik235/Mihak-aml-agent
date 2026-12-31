"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { answerMemory } from "@/lib/ai/memory";
import { requireStaff } from "@/lib/auth/staff";

const answerSchema = z.object({ memoryId: z.uuid(), answer: z.enum(["KEEP", "DECLINE", "END"]) });

const REFUSED = {
  NOT_AN_OFFICER: "Only a compliance officer can change what Mihak remembers.",
  ALREADY_ANSWERED: "This was already answered. Reload the page.",
  FULL: "Mihak's memory is full (10 standing orders, 50 notes). End one first.",
} as const;

/** The officer keeps, turns down or ends something Mihak should remember. Logged. */
export async function answer(_prev: { error?: string }, formData: FormData): Promise<{ error?: string }> {
  const staff = await requireStaff();
  const parsed = answerSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: "Something went wrong and nothing was saved. Please try again." };
  // The database checks the role and the shop again; this only saves a trip.
  if (staff.role !== "compliance_officer") return { error: REFUSED.NOT_AN_OFFICER };
  try {
    const result = await answerMemory(staff.staffId, parsed.data.memoryId, parsed.data.answer);
    if (result !== "SAVED") return { error: REFUSED[result] };
  } catch (err) {
    console.error("answering a memory failed:", err);
    return { error: "Something went wrong and nothing was saved. Please try again." };
  }
  revalidatePath("/ask");
  revalidatePath("/memory");
  return {};
}
