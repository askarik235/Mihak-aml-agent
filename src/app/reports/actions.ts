"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { FormState } from "@/app/case/actions";
import { requireStaff } from "@/lib/auth/staff";
import { goamlReferenceSchema } from "@/lib/reports/dpmsr";
import { markReportSubmitted } from "@/lib/reports/reports";

const schema = z.object({
  caseId: z.uuid(),
  decisionId: z.uuid(),
  filed: z.literal("on"),
  reference: goamlReferenceSchema,
});

const REFUSED = {
  ALREADY_SUBMITTED: "This report is already marked as submitted. Reload the page.",
  NOTHING_TO_SUBMIT: "This report changed or its sale isn't finished yet. Reload the page.",
  NOT_AN_OFFICER: "Only a compliance officer can mark a report as submitted.",
} as const;

/** The officer filed it on goAML and enters the reference. Permanent and logged. */
export async function submitReport(_prev: FormState, formData: FormData): Promise<FormState> {
  const staff = await requireStaff();
  // The database checks the role and the shop again.
  if (staff.role !== "compliance_officer") return { error: REFUSED.NOT_AN_OFFICER };
  const parsed = schema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path[0];
    return {
      error:
        field === "filed"
          ? "Tick the box once you have filed the report on goAML."
          : "Enter the goAML reference: 3 to 60 letters, digits, spaces or . / _ -",
    };
  }

  try {
    const result = await markReportSubmitted({
      officerId: staff.staffId,
      shopId: staff.shopId,
      caseId: parsed.data.caseId,
      decisionId: parsed.data.decisionId,
      goamlReference: parsed.data.reference,
    });
    if (result !== "SUBMITTED") return { error: REFUSED[result] };
  } catch (err) {
    console.error("submitReport failed:", err instanceof Error ? err.message : "unknown");
    return { error: "Something went wrong and nothing was saved. Please try again." };
  }
  revalidatePath("/reports", "layout");
  revalidatePath("/");
  return {};
}
