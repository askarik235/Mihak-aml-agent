// The cash report (DPMSR), filled in from the case by plain code: the same
// case always gives the same report. Pure: no database, no AI, no clock.
//
// VERIFY: goAML's official DPMSR field list is still open (docs/TOOLS.md Q1).
// What Mihak doesn't collect is listed as missing, never guessed. Screening
// results are left out on purpose: this report is about the cash.
import { z } from "zod";
import { RULES } from "@/lib/rules/config";

const DAY_MS = 24 * 60 * 60 * 1000;

const personSchema = z.object({
  fullName: z.string(),
  dateOfBirth: z.string(),
  nationality: z.string(),
  documentType: z.enum(["passport", "emirates_id"]),
  documentNumber: z.string(),
  documentExpiry: z.string(),
});

const draftSchema = z.object({
  template: z.literal("mihak-dpmsr-1"),
  caseId: z.string(),
  decisionId: z.string(),
  shopName: z.string(),
  customer: personSchema,
  // Other passports of the same person (an officer confirmed it) that part of
  // the cash was paid on. Reports filed before 0009 don't have this field.
  otherPassports: z.array(personSchema).default([]),
  payments: z.array(
    z.object({
      id: z.string(),
      paidAt: z.string(),
      amountFils: z.number().int(),
      otherVisit: z.boolean(), // paid in another case of the same customer
      otherPassport: z.string().nullable().default(null), // its number, if not this sale's passport
      reportedAs: z.string().nullable(), // goAML reference if that visit was already reported
      cancelled: z.boolean(), // cancelled after the check that counted it
    }),
  ),
  totalFils: z.number().int(),
  thresholdAed: z.number(),
  windowDays: z.number(),
  dueDate: z.string(),
  dueDateConfirmed: z.boolean(),
});
export type DpmsrDraft = z.infer<typeof draftSchema>;

/** Reads back a frozen report from the database. */
export const parseDraft = (saved: unknown): DpmsrDraft => draftSchema.parse(saved);

// Often asked for in cash reports, and not collected by Mihak.
export const NOT_COLLECTED = [
  "Shop's goAML organisation ID",
  "Customer's address",
  "Customer's phone number",
  "Customer's occupation",
  "Passport issue date and issuing country",
  "What was sold (type, weight, value)",
] as const;

export type DraftInput = {
  caseId: string;
  shopName: string;
  document: DpmsrDraft["customer"];
  // Everything the check looked at: any method, any of the customer's visits.
  payments: {
    id: string;
    caseId: string;
    amountFils: number;
    method: string;
    paidAt: string;
    cancelled: boolean;
    reportedAs: string | null;
    paidOn: DpmsrDraft["customer"] | null; // another linked passport; null = this sale's own
  }[];
  decision: {
    id: string;
    dueDate: string;
    unverified: string[];
    linkedCashTotalAed: number;
    linkedPaymentCount: number;
    windowDays: number;
    transactionAt: string;
  };
};

export function draftDpmsr({ caseId, shopName, document, payments, decision: d }: DraftInput): DpmsrDraft {
  // The same choice the cash rule made: cash, up to this sale, in the window.
  const until = Date.parse(d.transactionAt);
  const from = until - d.windowDays * DAY_MS;
  const counted = payments
    .filter((p) => p.method === "cash" && Date.parse(p.paidAt) <= until && Date.parse(p.paidAt) >= from)
    .sort((a, b) => a.paidAt.localeCompare(b.paidAt));
  const totalFils = counted.reduce((sum, p) => sum + p.amountFils, 0);
  // A report must never show other numbers than the check that asked for it.
  if (totalFils !== Math.round(d.linkedCashTotalAed * 100) || counted.length !== d.linkedPaymentCount) {
    throw new Error("draftDpmsr: the payments don't add up to what the check counted");
  }

  const others = new Map(counted.flatMap((p) => (p.paidOn ? [[`${p.paidOn.nationality} ${p.paidOn.documentNumber}`, p.paidOn]] : [])));
  return {
    template: "mihak-dpmsr-1",
    caseId,
    decisionId: d.id,
    shopName,
    customer: document,
    otherPassports: [...others.values()],
    payments: counted.map((p) => ({
      id: p.id,
      paidAt: p.paidAt,
      amountFils: p.amountFils,
      otherVisit: p.caseId !== caseId,
      otherPassport: p.paidOn?.documentNumber ?? null,
      reportedAs: p.caseId !== caseId ? p.reportedAs : null,
      cancelled: p.cancelled,
    })),
    totalFils,
    thresholdAed: RULES.cashThresholdAed,
    windowDays: d.windowDays,
    dueDate: d.dueDate,
    dueDateConfirmed: !d.unverified.includes("dpmsrDeadlineDays"),
  };
}

/**
 * Where a report stands.
 * OPEN: the sale isn't finished, so its numbers can still change.
 * NOT_SOLD: the officer escalated, or a valid ID was missing. Whether a report
 * is still needed then is not confirmed: the officer decides.
 */
export type ReportStage = "TO_SUBMIT" | "OPEN" | "NOT_SOLD" | "SUBMITTED";

export function reportStage(c: {
  caseStatus: "open" | "closed";
  action: string;
  review: "CLEARED" | "ESCALATED" | null;
  submitted: boolean;
}): ReportStage {
  if (c.submitted) return "SUBMITTED";
  if (c.caseStatus === "open") return "OPEN";
  if (c.review === "ESCALATED" || c.action === "NEED_DOCUMENT") return "NOT_SOLD";
  return "TO_SUBMIT";
}

/** Whole days from today (Dubai date) to the due date; negative = late. */
export const daysLeft = (dueDate: string, today: string) =>
  Math.round((Date.parse(`${dueDate}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / DAY_MS);

export function dueLabel(dueDate: string, today: string): string {
  const n = daysLeft(dueDate, today);
  const days = `${Math.abs(n)} day${Math.abs(n) === 1 ? "" : "s"}`;
  return n < 0 ? `${days} late` : n === 0 ? "due today" : `due in ${days}`;
}

// Same rule as the database (migration 0007).
export const goamlReferenceSchema = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9 ./_-]{2,59}$/);
