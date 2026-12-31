import { describe, expect, it } from "vitest";
import { checkMrz, mrzCheckDigit } from "@/lib/identity/mrz";

// ICAO Doc 9303 specimen documents for the fictional state "Utopia" (UTO).
// Synthetic by design: safe to commit and to use in the demo.
const TD3 = [
  "P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<",
  "L898902C36UTO7408122F1204159ZE184226B<<<<<10",
].join("\n");

const TD1 = [
  "I<UTOD231458907<<<<<<<<<<<<<<<",
  "7408122F1204159UTO<<<<<<<<<<<6",
  "ERIKSSON<<ANNA<MARIA<<<<<<<<<<",
].join("\n");

const NOW = new Date("2026-12-20T00:00:00Z");

// Replace one character at a position, to simulate an OCR misread.
function misread(text: string, line: number, pos: number, ch: string): string {
  const lines = text.split("\n");
  lines[line] = lines[line].slice(0, pos) + ch + lines[line].slice(pos + 1);
  return lines.join("\n");
}

describe("mrzCheckDigit", () => {
  it("matches the ICAO specimen check digits", () => {
    expect(mrzCheckDigit("L898902C3")).toBe(6);
    expect(mrzCheckDigit("740812")).toBe(2);
    expect(mrzCheckDigit("120415")).toBe(9);
    expect(mrzCheckDigit("ZE184226B<<<<<")).toBe(1);
  });
});

describe("checkMrz: passport (TD3)", () => {
  it("parses and validates the ICAO specimen", () => {
    const r = checkMrz(TD3, NOW);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.valid).toBe(true);
    expect(r.fields).toMatchObject({
      format: "TD3",
      documentCode: "P",
      issuingState: "UTO",
      documentNumber: "L898902C3",
      nationality: "UTO",
      dateOfBirth: "1974-08-12",
      sex: "F",
      expiryDate: "2012-04-15",
      surname: "ERIKSSON",
      givenNames: "ANNA MARIA",
    });
  });

  it("catches a misread birth date digit", () => {
    const r = checkMrz(misread(TD3, 1, 16, "9"), NOW); // 740812 -> 740912
    expect(r.ok).toBe(true); // still parses...
    expect(r.ok && r.checks.dateOfBirth).toBe(false); // ...but the check digit fails
    expect(r.ok && r.valid).toBe(false);
  });

  it("catches O read as 0 in the document number", () => {
    const r = checkMrz(misread(TD3, 1, 1, "O"), NOW); // L898... -> LO98...
    expect(r.ok).toBe(true);
    expect(r.ok && r.checks.documentNumber).toBe(false);
    expect(r.ok && r.valid).toBe(false);
  });

  it("catches a change that only the composite digit covers", () => {
    // Personal number changed together with its own check digit: the field
    // checks pass, but the composite over the whole line fails.
    let t = misread(TD3, 1, 28, "X");
    const personal = t.split("\n")[1].slice(28, 42);
    t = misread(t, 1, 42, String(mrzCheckDigit(personal)));
    const r = checkMrz(t, NOW);
    expect(r.ok && r.checks.personalNumber).toBe(true);
    expect(r.ok && r.checks.composite).toBe(false);
  });
});

describe("checkMrz: ID card (TD1)", () => {
  it("parses and validates the ICAO specimen", () => {
    const r = checkMrz(TD1, NOW);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.valid).toBe(true);
    expect(r.fields).toMatchObject({
      format: "TD1",
      documentNumber: "D23145890",
      nationality: "UTO",
      dateOfBirth: "1974-08-12",
      expiryDate: "2012-04-15",
      surname: "ERIKSSON",
      givenNames: "ANNA MARIA",
    });
  });

  it("catches a misread expiry date", () => {
    const r = checkMrz(misread(TD1, 1, 9, "3"), NOW); // 120415 -> 120315
    expect(r.ok).toBe(true);
    expect(r.ok && r.checks.expiryDate).toBe(false);
  });
});

describe("checkMrz: input handling", () => {
  it("accepts lowercase, Windows line endings and surrounding blank lines", () => {
    const messy = "\r\n" + TD3.toLowerCase().replace("\n", "\r\n") + "\r\n";
    const r = checkMrz(messy, NOW);
    expect(r.ok && r.valid).toBe(true);
  });

  it("rejects wrong shapes and characters instead of guessing", () => {
    expect(checkMrz("P<UTO", NOW).ok).toBe(false);
    expect(checkMrz(TD3.replace("ERIKSSON", "ERIK SON"), NOW).ok).toBe(false);
  });

  it("rejects impossible dates like 31 February", () => {
    // 740812 -> 740231 (positions 16-18 of line 2)
    const r = checkMrz(misread(misread(misread(TD3, 1, 16, "2"), 1, 17, "3"), 1, 18, "1"), NOW);
    expect(r).toEqual({ ok: false, reason: "MRZ date is not a real calendar date" });
  });

  it("puts birth years up to this year in the 2000s, later ones in the 1900s", () => {
    // 740812 -> 050812. Check digits break, but the date still parses.
    const r = checkMrz(misread(misread(TD3, 1, 13, "0"), 1, 14, "5"), NOW);
    expect(r.ok && r.fields.dateOfBirth).toBe("2005-08-12");
    const old = checkMrz(TD3, NOW); // 74 > 26
    expect(old.ok && old.fields.dateOfBirth).toBe("1974-08-12");
  });
});
