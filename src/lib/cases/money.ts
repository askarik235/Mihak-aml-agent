// Amounts and payment dates as staff type them. Pure, so they're tested
// without a database. Money stays in whole fils (1/100 AED) end to end, like
// the database and the cash rule: no floating point near the 55k line.
import { dubaiDate } from "@/lib/rules/decide";

const MAX_FILS = 1_000_000_000; // AED 10m, as in the database (catches extra zeros)
const DAY_MS = 24 * 60 * 60 * 1000;

/** "55,000" or "18333.33" -> fils, or null if it isn't a sensible amount. */
export function parseAedToFils(text: string): number | null {
  const clean = text.trim().replace(/[,\s]/g, "");
  const m = /^(\d{1,8})(?:\.(\d{1,2}))?$/.exec(clean);
  if (!m) return null;
  // Built from the digits, never as 18333.33 * 100 (= 1833332.9999...).
  const fils = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
  return fils > 0 && fils <= MAX_FILS ? fils : null;
}

/** 5500000 -> "55,000.00" */
export function formatFils(fils: number): string {
  const aed = Math.floor(fils / 100).toLocaleString("en-US");
  return `${aed}.${String(fils % 100).padStart(2, "0")}`;
}

/**
 * The Dubai date staff picked -> the payment time to store. Today means now;
 * an earlier day means noon that day (the exact hour isn't known, and noon
 * keeps it on the right date in any time zone). Null if it's in the future
 * or over a year ago.
 */
export function paidAtFor(date: string, now: Date): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const today = dubaiDate(now);
  if (date === today) return now.toISOString();
  const noon = new Date(`${date}T12:00:00+04:00`);
  if (Number.isNaN(noon.getTime()) || dubaiDate(noon) !== date) return null; // e.g. 2026-02-30
  if (date > today || now.getTime() - noon.getTime() > 365 * DAY_MS) return null;
  return noon.toISOString();
}
