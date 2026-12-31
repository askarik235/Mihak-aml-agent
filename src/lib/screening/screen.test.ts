import { describe, expect, it } from "vitest";
import { FIXTURE } from "@/lib/screening/fixture";
import { buildIndex, screenPerson, type ScreeningInput } from "@/lib/screening/screen";

const index = buildIndex(FIXTURE);
const screen = (input: ScreeningInput) => screenPerson(input, index);
const top = (input: ScreeningInput) => screen(input).candidates[0];

const HASNAWI = "Ahmed Abd al-Jaleel al-Hasnawi";

describe("screenPerson", () => {
  it("exact name + exact date of birth -> MATCH, with list versions", () => {
    const r = screen({ fullName: HASNAWI, dateOfBirth: "1970-03-15", nationality: "LBY" });
    expect(r.outcome).toBe("MATCH");
    expect(r.candidates[0]).toMatchObject({ refId: "QDi.001", dobCheck: "match", nationalityCheck: "match" });
    expect(r.listVersions).toEqual([
      { source: "UN", version: "test-un-1" },
      { source: "UAE_LOCAL", version: "test-uae-1" },
    ]);
  });

  it("a name alone is never MATCH, only POSSIBLE_MATCH", () => {
    expect(screen({ fullName: HASNAWI }).outcome).toBe("POSSIBLE_MATCH");
  });

  it("finds transliteration variants", () => {
    const r = screen({ fullName: "Ahmad Abdel Jalil Alhasnaoui", dateOfBirth: "1970-03-15" });
    expect(r.outcome).toBe("MATCH");
    expect(r.candidates[0].refId).toBe("QDi.001");
  });

  it("finds swapped name order and shortened names", () => {
    expect(top({ fullName: "Al-Hasnawi Ahmed Abd al-Jaleel" })).toMatchObject({ refId: "QDi.001", outcome: "POSSIBLE_MATCH" });
    expect(top({ fullName: "Ahmed Al-Hasnawi" })).toMatchObject({ refId: "QDi.001", outcome: "POSSIBLE_MATCH" });
  });

  it("a different date of birth lowers the score", () => {
    const same = top({ fullName: "Ahmed Al-Hasnawi" });
    const different = top({ fullName: "Ahmed Al-Hasnawi", dateOfBirth: "1992-05-01" });
    expect(different.dobCheck).toBe("contradicts");
    expect(different.score.total).toBeLessThan(same.score.total);
    expect(different.outcome).toBe("CLEAR"); // partial name + wrong DOB
    // ...but an exact full name still goes to a human: lists contain errors.
    expect(screen({ fullName: HASNAWI, dateOfBirth: "1992-05-01" }).outcome).toBe("POSSIBLE_MATCH");
  });

  it("the same ID number gives MATCH with a partly matching name", () => {
    const c = top({ fullName: "Ahmed Hasnawi", documentNumber: "543 906-12" });
    expect(c).toMatchObject({ refId: "QDi.001", outcome: "MATCH", documentMatch: true });
  });

  it("the same ID number under a different name goes to review", () => {
    expect(top({ fullName: "John Smith", documentNumber: "54390612" })).toMatchObject({
      refId: "QDi.001",
      outcome: "POSSIBLE_MATCH",
      documentMatch: true,
    });
  });

  it("a name of only common parts needs the date of birth to agree", () => {
    const nameOnly = screen({ fullName: "Mohamed Ali" });
    expect(nameOnly.outcome).toBe("CLEAR");
    expect(nameOnly.candidates[0]).toMatchObject({ refId: "QDi.002", commonNameOnly: true });

    const withDob = screen({ fullName: "Mohamed Ali", dateOfBirth: "1975-02-02" });
    expect(withDob.outcome).toBe("POSSIBLE_MATCH"); // never MATCH on common parts
  });

  it("someone not on the list is CLEAR with no candidates", () => {
    expect(screen({ fullName: "John Smith", dateOfBirth: "1985-07-01", nationality: "GBR" })).toMatchObject({
      outcome: "CLEAR",
      candidates: [],
    });
  });

  it("also screens the MRZ name", () => {
    const r = screen({ fullName: "A. Hasnawi", mrzName: "AL<HASNAWI<<AHMED<ABD<AL<JALEEL", dateOfBirth: "1970-03-15" });
    expect(r.outcome).toBe("MATCH");
  });

  it("nationality nudges the score a little, both ways", () => {
    const match = top({ fullName: "Karim Bensalem", nationality: "DZA" });
    const mismatch = top({ fullName: "Karim Bensalem", nationality: "ARE" });
    expect(match.score.nationality).toBeGreaterThan(0);
    expect(mismatch.score.nationality).toBeLessThan(0);
    expect(mismatch.outcome).toBe("POSSIBLE_MATCH"); // nationality alone never clears
  });

  it("a birth year on the list counts as partial agreement", () => {
    expect(top({ fullName: "Tariq Bakrawi", dateOfBirth: "1981-09-09" }).dobCheck).toBe("year_match");
  });

  it("scores weak aliases lower than real names", () => {
    const weak = top({ fullName: "Qarmoush" });
    expect(weak.matchedName).toBe("QARMOUSH");
    expect(weak.score.name).toBeLessThan(1);
  });

  it("returns at most 3 candidates, most serious first", () => {
    const r = screen({ fullName: "Mohammed", documentNumber: "54390612" });
    expect(r.candidates.length).toBeLessThanOrEqual(3);
    expect(r.candidates[0].documentMatch).toBe(true);
  });

  it("is deterministic", () => {
    const input = { fullName: "Kareem Ben Salem", dateOfBirth: "1980-01-01" };
    expect(screen(input)).toEqual(screen(input));
  });
});
