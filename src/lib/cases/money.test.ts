import { describe, expect, it } from "vitest";
import { formatFils, paidAtFor, parseAedToFils } from "@/lib/cases/money";

describe("parseAedToFils", () => {
  it("reads whole and decimal amounts exactly", () => {
    expect(parseAedToFils("55000")).toBe(5_500_000);
    expect(parseAedToFils(" 55,000 ")).toBe(5_500_000);
    expect(parseAedToFils("18333.33")).toBe(1_833_333);
    expect(parseAedToFils("0.5")).toBe(50);
    expect(parseAedToFils("10000000")).toBe(1_000_000_000);
  });

  it("refuses anything that isn't a plain positive amount", () => {
    for (const bad of ["", "0", "0.00", "-5", "1e5", "12.345", "abc", "10000000.01", "1.2.3", "Infinity"]) {
      expect(parseAedToFils(bad), bad).toBeNull();
    }
  });
});

describe("formatFils", () => {
  it("shows dirhams with two decimals", () => {
    expect(formatFils(5_500_000)).toBe("55,000.00");
    expect(formatFils(1_833_333)).toBe("18,333.33");
    expect(formatFils(5)).toBe("0.05");
  });
});

describe("paidAtFor", () => {
  const now = new Date("2026-12-22T21:30:00Z"); // already 23 Dec in Dubai

  it("uses now for today in Dubai", () => {
    expect(paidAtFor("2026-12-23", now)).toBe(now.toISOString());
  });

  it("uses noon Dubai time for an earlier day", () => {
    expect(paidAtFor("2026-12-20", now)).toBe("2026-12-20T08:00:00.000Z");
  });

  it("refuses the future, over a year ago and dates that don't exist", () => {
    expect(paidAtFor("2026-12-24", now)).toBeNull();
    expect(paidAtFor("2025-12-01", now)).toBeNull();
    expect(paidAtFor("2026-02-30", now)).toBeNull();
    expect(paidAtFor("23/12/2026", now)).toBeNull();
  });
});
