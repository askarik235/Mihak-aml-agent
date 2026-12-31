import { describe, expect, it } from "vitest";
import type { RuleResult } from "@/lib/rules/cash-rule";
import { decide, dubaiDate, type DecideInput } from "@/lib/rules/decide";
import type { Outcome, ScreeningResult } from "@/lib/screening/screen";
import type { IdDocument } from "@/lib/types";

// Invented customer; every test changes only what it is about.
const ID: IdDocument = {
  fullName: "Test Customer",
  nationality: "UTO",
  dateOfBirth: "1985-04-01",
  documentType: "passport",
  documentNumber: "X1234567",
  expiryDate: "2030-01-01",
  mrzValid: true,
};

const rule = (reportRequired: boolean, linkedPaymentCount = 1): RuleResult => ({
  reportRequired,
  linkedCashTotalAed: reportRequired ? 60_000 : 20_000,
  linkedPaymentCount,
  windowDays: 30,
});

const screened = (outcome: Outcome): ScreeningResult => ({
  outcome,
  listVersions: [{ source: "UN", version: "test" }],
  candidates: [],
});

// 18 Dec 2026, 10:00 in Dubai.
const NOW = new Date("2026-12-18T06:00:00Z");

const run = (over: Partial<DecideInput> = {}) =>
  decide({ id: ID, rule: rule(false), screening: screened("CLEAR"), now: NOW, ...over });

describe("decide: one test per action", () => {
  it("clear, valid ID, below threshold -> PROCEED with nothing to note", () => {
    expect(run()).toEqual({
      cdd: "OK",
      screening: "CLEAR",
      report: "NOT_REQUIRED",
      action: "PROCEED",
      reasons: [],
      unverified: [],
    });
  });

  it("MATCH -> STOP_AND_ESCALATE", () => {
    const d = run({ screening: screened("MATCH") });
    expect(d.action).toBe("STOP_AND_ESCALATE");
    expect(d.reasons).toEqual(["SCREENING_MATCH"]);
  });

  it("POSSIBLE_MATCH -> PAUSE_FOR_REVIEW", () => {
    expect(run({ screening: screened("POSSIBLE_MATCH") }).action).toBe("PAUSE_FOR_REVIEW");
  });

  it("MRZ mismatch -> PAUSE_FOR_REVIEW (possible forgery needs a person)", () => {
    const d = run({ id: { ...ID, mrzValid: false } });
    expect(d).toMatchObject({ cdd: "MRZ_MISMATCH", action: "PAUSE_FOR_REVIEW" });
  });

  it("expired ID -> NEED_DOCUMENT", () => {
    const d = run({ id: { ...ID, expiryDate: "2026-12-17" } });
    expect(d).toMatchObject({ cdd: "ID_EXPIRED", action: "NEED_DOCUMENT", reasons: ["CDD_ID_EXPIRED"] });
  });

  it("unreadable ID -> NOT_SCREENED + NEED_DOCUMENT, never CLEAR", () => {
    const d = run({ id: null, screening: null });
    expect(d).toMatchObject({ cdd: "ID_UNREADABLE", screening: "NOT_SCREENED", action: "NEED_DOCUMENT" });
    expect(d.reasons).toEqual(["CDD_ID_UNREADABLE", "SCREENING_NOT_SCREENED"]);
  });
});

describe("decide: the most serious answer wins", () => {
  it("MATCH beats an expired ID", () => {
    const d = run({ id: { ...ID, expiryDate: "2020-01-01" }, screening: screened("MATCH") });
    expect(d.action).toBe("STOP_AND_ESCALATE");
    expect(d.reasons).toEqual(["SCREENING_MATCH", "CDD_ID_EXPIRED"]); // both kept for the reviewer
  });

  it("POSSIBLE_MATCH beats an expired ID", () => {
    const d = run({ id: { ...ID, expiryDate: "2020-01-01" }, screening: screened("POSSIBLE_MATCH") });
    expect(d.action).toBe("PAUSE_FOR_REVIEW");
  });

  it("MRZ mismatch outranks expiry within cdd", () => {
    expect(run({ id: { ...ID, mrzValid: false, expiryDate: "2020-01-01" } }).cdd).toBe("MRZ_MISMATCH");
  });

  it("a DPMSR never changes the action", () => {
    const d = run({ rule: rule(true) });
    expect(d).toMatchObject({ action: "PROCEED", report: "DPMSR_REQUIRED", reasons: ["DPMSR_REQUIRED"] });
  });
});

describe("decide: dates on the Dubai calendar", () => {
  it("an ID is valid through its expiry date", () => {
    expect(run({ id: { ...ID, expiryDate: "2026-12-18" } }).cdd).toBe("OK");
    expect(run({ id: { ...ID, expiryDate: "2026-12-17" } }).cdd).toBe("ID_EXPIRED");
  });

  it("uses the Dubai date, not UTC, near midnight", () => {
    // 21:30 UTC on 17 Dec is already 01:30 on 18 Dec in Dubai.
    const lateNight = new Date("2026-12-17T21:30:00Z");
    expect(dubaiDate(lateNight)).toBe("2026-12-18");
    expect(run({ now: lateNight, id: { ...ID, expiryDate: "2026-12-17" } }).cdd).toBe("ID_EXPIRED");
  });

  it("due date = Dubai transaction date + deadline, across a year end", () => {
    const d = run({ rule: rule(true), now: new Date("2026-12-25T08:00:00Z") });
    expect(d.reportDueDate).toBe("2027-01-08");
  });

  it("no report -> no due date", () => {
    expect(run().reportDueDate).toBeUndefined();
  });

  it("a malformed expiry date counts as unreadable", () => {
    expect(run({ id: { ...ID, expiryDate: "2026-02-31" } }).cdd).toBe("ID_UNREADABLE");
  });
});

describe("decide: honesty", () => {
  it("lists the VERIFY values the decision relied on", () => {
    expect(run({ rule: rule(true) }).unverified).toEqual(["dpmsrDeadlineDays"]);
    expect(run({ rule: rule(true, 3) }).unverified).toEqual(["linkedPaymentWindowDays", "dpmsrDeadlineDays"]);
    expect(run({ rule: rule(false, 2) }).unverified).toEqual(["linkedPaymentWindowDays"]);
  });

  it("refuses to decide when a readable ID was not screened", () => {
    expect(() => run({ screening: null })).toThrow(/not screened/);
  });
});
