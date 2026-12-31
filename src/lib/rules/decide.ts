// The "Code decides" step: turns what we know about the ID, the cash rule
// and screening into one Decision. Pure and deterministic: no database, no
// AI, no clock of its own (`now` is passed in), so every outcome is testable
// and can be replayed exactly from the audit log.
import { RULES, UNVERIFIED } from "@/lib/rules/config";
import type { RuleResult } from "@/lib/rules/cash-rule";
import type { ScreeningResult } from "@/lib/screening/screen";
import type { IdDocument } from "@/lib/types";

export type Cdd = "OK" | "ID_UNREADABLE" | "MRZ_MISMATCH" | "ID_EXPIRED";
export type ScreeningOutcome = "CLEAR" | "POSSIBLE_MATCH" | "MATCH" | "NOT_SCREENED";
export type Action = "STOP_AND_ESCALATE" | "PAUSE_FOR_REVIEW" | "NEED_DOCUMENT" | "PROCEED";

export type Reason =
  | "SCREENING_MATCH"
  | "SCREENING_POSSIBLE_MATCH"
  | "CDD_MRZ_MISMATCH"
  | "CDD_ID_UNREADABLE"
  | "CDD_ID_EXPIRED"
  | "SCREENING_NOT_SCREENED"
  | "DPMSR_REQUIRED";

export type Decision = {
  cdd: Cdd;
  screening: ScreeningOutcome;
  report: "NOT_REQUIRED" | "DPMSR_REQUIRED";
  action: Action;
  reasons: Reason[]; // most serious first; empty = nothing to note
  reportDueDate?: string; // YYYY-MM-DD, Dubai calendar
  unverified: (typeof UNVERIFIED)[number][]; // VERIFY values this decision relied on
};

export type DecideInput = {
  id: IdDocument | null; // null = uploaded but could not be read
  rule: RuleResult;
  screening: ScreeningResult | null; // null only when there is no readable ID
  now: Date; // time of the transaction being checked
};

// Dubai is UTC+4 all year (no daylight saving), so a fixed offset is exact.
const DUBAI_OFFSET_MS = 4 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The calendar date in Dubai at this instant, as YYYY-MM-DD. */
export function dubaiDate(at: Date): string {
  return new Date(at.getTime() + DUBAI_OFFSET_MS).toISOString().slice(0, 10);
}

function addDays(isoDate: string, days: number): string {
  return new Date(Date.parse(`${isoDate}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

function isRealDate(s: string): boolean {
  return ISO_DATE.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
}

function checkCdd(id: IdDocument | null, today: string): Cdd {
  if (!id || !isRealDate(id.expiryDate)) return "ID_UNREADABLE";
  // Possible forgery outranks expiry: it needs a person, not a new document.
  if (id.mrzValid === false) return "MRZ_MISMATCH";
  // Valid through its expiry date; string order is date order for YYYY-MM-DD.
  if (id.expiryDate < today) return "ID_EXPIRED";
  return "OK";
}

export function decide({ id, rule, screening, now }: DecideInput): Decision {
  if (id && !screening) {
    // A readable ID must always be screened; deciding without it would be a
    // silent gap in a legal check. This is a bug upstream, so fail loudly.
    throw new Error("decide: a readable ID was not screened");
  }

  const today = dubaiDate(now);
  const cdd = checkCdd(id, today);
  const screeningOutcome: ScreeningOutcome = id && screening ? screening.outcome : "NOT_SCREENED";
  const report = rule.reportRequired ? "DPMSR_REQUIRED" : "NOT_REQUIRED";

  // Most serious first. The report never changes the action: a customer can
  // PROCEED and still need a DPMSR drafted.
  const action: Action =
    screeningOutcome === "MATCH"
      ? "STOP_AND_ESCALATE"
      : screeningOutcome === "POSSIBLE_MATCH" || cdd === "MRZ_MISMATCH"
        ? "PAUSE_FOR_REVIEW"
        : cdd !== "OK" || screeningOutcome === "NOT_SCREENED"
          ? "NEED_DOCUMENT"
          : "PROCEED";

  const reasons: Reason[] = [];
  if (screeningOutcome === "MATCH") reasons.push("SCREENING_MATCH");
  if (screeningOutcome === "POSSIBLE_MATCH") reasons.push("SCREENING_POSSIBLE_MATCH");
  if (cdd !== "OK") reasons.push(`CDD_${cdd}`);
  if (screeningOutcome === "NOT_SCREENED") reasons.push("SCREENING_NOT_SCREENED");
  if (report === "DPMSR_REQUIRED") reasons.push("DPMSR_REQUIRED");

  const unverified: Decision["unverified"] = [];
  // The linking window only mattered if more than one payment was linked.
  if (rule.linkedPaymentCount > 1) unverified.push("linkedPaymentWindowDays");

  const decision: Decision = { cdd, screening: screeningOutcome, report, action, reasons, unverified };
  if (report === "DPMSR_REQUIRED") {
    decision.reportDueDate = addDays(today, RULES.dpmsrDeadlineDays);
    unverified.push("dpmsrDeadlineDays");
  }
  return decision;
}
