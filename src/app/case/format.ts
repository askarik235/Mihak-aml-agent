// Dates as staff read them, always on the Dubai calendar.
import { formatFils } from "@/lib/cases/money";

/** "2027-01-05" -> "5 January 2027" */
export const showDate = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

/** A timestamp -> "22 Dec 2026, 14:05" in Dubai time */
export const showDateTime = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Asia/Dubai",
  });

/** 3000000 -> "30,000", 3000050 -> "30,000.50": no empty decimals. */
export const showFils = (fils: number) => formatFils(fils).replace(/\.00$/, "");
