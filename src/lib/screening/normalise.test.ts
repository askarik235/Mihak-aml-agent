import { describe, expect, it } from "vitest";
import { cleanName, foldToken, matchTokens, nameTokens } from "@/lib/screening/normalise";

describe("cleanName", () => {
  it("removes accents, punctuation and case", () => {
    expect(cleanName("  José  Müller-Øster ")).toBe("JOSE MULLER OSTER");
    expect(cleanName("Straße Łukasz Yıldız")).toBe("STRASSE LUKASZ YILDIZ");
    expect(cleanName("Qa'ida")).toBe("QAIDA");
  });

  it("turns MRZ separators into spaces", () => {
    expect(cleanName("ERIKSSON<<ANNA<MARIA")).toBe("ERIKSSON ANNA MARIA");
  });
});

describe("nameTokens", () => {
  it("maps transliteration variants to one spelling", () => {
    expect(nameTokens("Mohamed Hussain")).toEqual(["MOHAMMED", "HUSSEIN"]);
    expect(nameTokens("Muhammad Husayn")).toEqual(["MOHAMMED", "HUSSEIN"]);
    expect(nameTokens("Yusuf Khaled")).toEqual(["YOUSEF", "KHALID"]);
  });

  it("merges ABD AL / ABDEL into ABDUL", () => {
    expect(nameTokens("Ahmed Abd al-Jaleel")).toEqual(["AHMED", "ABDUL", "JALEEL"]);
    expect(nameTokens("Ahmad Abdel Jaleel")).toEqual(["AHMED", "ABDUL", "JALEEL"]);
  });

  it("keeps particles (they are weighted low later, not deleted)", () => {
    expect(nameTokens("Abu Bakr al-Baghdadi")).toEqual(["ABU", "BAKR", "AL", "BAGHDADI"]);
  });

  it("splits a glued article so both spellings match", () => {
    expect(nameTokens("AL-HASNAWI")).toEqual(["AL", "HASNAWI"]);
    expect(nameTokens("ALHASNAWI")).toEqual(["AL", "HASNAWI"]);
  });

  it("leaves short AL- names alone", () => {
    expect(nameTokens("Ali Alaa")).toEqual(["ALI", "ALAA"]);
  });
});

describe("foldToken / matchTokens", () => {
  it("folds spellings of the same sound together", () => {
    expect(foldToken("KAREEM")).toBe(foldToken("KARIM"));
    expect(foldToken("YOUNIS")).toBe(foldToken("YUNIS"));
    expect(foldToken("NASSER")).toBe("NASER");
    expect(foldToken("ZAKY")).toBe(foldToken("ZAKI"));
  });

  it("keeps different names different", () => {
    expect(foldToken("SALEH")).not.toBe(foldToken("SALEM"));
    expect(foldToken("OMAR")).not.toBe(foldToken("AMER"));
  });

  it("leaves particles recognisable", () => {
    for (const p of ["AL", "BIN", "ABU", "IBN"]) expect(foldToken(p)).toBe(p);
  });

  it("is what screening compares", () => {
    expect(matchTokens("Kareem al-Hasnaoui")).toEqual(matchTokens("Karim Alhasnaoui"));
  });
});
