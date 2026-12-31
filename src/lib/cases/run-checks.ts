import "server-only";

import { z } from "zod";

import { loadedCaseSchema, prepareChecks } from "@/lib/cases/checks";
import { screenAgainstLists } from "@/lib/screening/lists";
import { supabaseAdmin } from "@/lib/supabase/server";

export type RunChecksResult =
  // decisionId: the saved check, so the AI watcher can review exactly this one.
  | { status: "CHECKS_DONE"; decisionId: string }
  | { status: "WAITING_FOR_ID" }
  | { status: "NO_OPEN_CASE" }
  | { status: "CHANGED" };

/**
 * Rule -> screen -> decide -> save, always in this order (TOOLS.md 2.7).
 * The same function serves the dashboard button and, later, the voice tool:
 * that is why it returns a status only, never the outcome (no tipping-off).
 * Two database calls in total, because each one crosses Dubai <-> Mumbai.
 */
export async function runChecks(input: {
  staffId: string;
  caseId: string;
  via: "dashboard" | "voice";
  now?: Date;
}): Promise<RunChecksResult> {
  const db = supabaseAdmin();
  const { data, error } = await db.rpc("load_case_for_checks", { p_staff_id: input.staffId, p_case_id: input.caseId });
  if (error?.code === "MH001") return { status: "NO_OPEN_CASE" };
  if (error) throw new Error(`Loading the case failed: ${error.code}`);

  const prepared = prepareChecks(loadedCaseSchema.parse(data), input.now ?? new Date(), screenAgainstLists);
  if (prepared.status === "WAITING_FOR_ID") return { status: "WAITING_FOR_ID" };

  const { decision: d, screening: s } = prepared;
  const { data: decisionId, error: saveError } = await db.rpc("save_checks", {
    p_staff_id: input.staffId,
    p_case_id: input.caseId,
    p_id_document_id: prepared.documentId,
    p_via: input.via,
    p_rule: prepared.rule,
    p_screening: { outcome: s.outcome, list_versions: s.listVersions, candidates: s.candidates },
    p_decision: {
      cdd: d.cdd,
      screening: d.screening,
      report: d.report,
      action: d.action,
      reasons: d.reasons,
      unverified: d.unverified,
      report_due_date: d.reportDueDate ?? null,
    },
  });
  if (saveError?.code === "MH001") return { status: "NO_OPEN_CASE" };
  // A payment was added or voided while we checked: the result would be wrong.
  if (saveError?.code === "MH006") return { status: "CHANGED" };
  if (saveError) throw new Error(`Saving the checks failed: ${saveError.code}`);
  return { status: "CHECKS_DONE", decisionId: z.uuid().parse(decisionId) };
}
