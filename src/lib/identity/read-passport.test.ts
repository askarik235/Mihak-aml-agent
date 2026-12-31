import { describe, expect, it } from "vitest";
import { mrzCheckDigit } from "@/lib/identity/mrz";
import { readPassport } from "@/lib/identity/read-passport";

// Invented people, fictional state "Utopia" (UTO).
const NOW = new Date("2026-12-20T00:00:00Z");

type P = { surname: string; given: string; number?: string; dob?: string; expiry?: string; state?: string; nat?: string };

/** Coded lines with correct check digits. */
function mrz({ surname, given, number = "X12Z45678", dob = "910314", expiry = "310313", state = "UTO", nat = state }: P) {
  const pad = (s: string, n: number) => s.replace(/ /g, "<").padEnd(n, "<").slice(0, n);
  const num = pad(number, 9);
  const a = num + mrzCheckDigit(num);
  const b = dob + mrzCheckDigit(dob);
  const c = expiry + mrzCheckDigit(expiry);
  const p = "<".repeat(14) + "0";
  return [pad(`P<${pad(state, 3)}${surname}<<${given}`, 44), `${a}${pad(nat, 3)}${b}F${c}${p}${mrzCheckDigit(a + b + c + p)}`];
}

const PRINTED = [
  "UTOPIA PASSPORT SPECIMEN", "Passport No.", "X12Z45678", "Surname", "SPECIMEN", "Given names", "AMINA ROSE",
  "Nationality", "UTOPIAN", "Date of birth", "14/03/1991", "Sex", "F", "Date of expiry", "13/03/2031",
];
const AMINA = mrz({ surname: "SPECIMEN", given: "AMINA ROSE" });
const scan = (printed: string[], coded: string[]) => [...printed, ...coded].join("\n");
const swap = (from: string, to: string) => PRINTED.map((l) => (l === from ? to : l));
const read = (...scans: string[]) => readPassport(scans, NOW);
const reason = (...scans: string[]) => {
  const r = read(...scans);
  return r.status === "READ" ? "READ" : r.reason;
};

describe("readPassport: a good scan", () => {
  it("returns the verified details", () => {
    expect(read(scan(PRINTED, AMINA))).toEqual({
      status: "READ",
      document: {
        documentType: "passport",
        fullName: "AMINA ROSE SPECIMEN",
        mrzName: "SPECIMEN<<AMINA<ROSE",
        nationality: "UTO",
        dateOfBirth: "1991-03-14",
        documentNumber: "X12Z45678",
        expiryDate: "2031-03-13",
        mrzValid: true,
      },
    });
  });

  it("copes with harmless scanner noise", () => {
    const [l1, l2] = AMINA;
    expect(reason(scan(PRINTED, [l1.slice(0, -4), l2]))).toBe("READ"); // filler miscounted
    expect(reason(scan(PRINTED, [l1.replace(/<</g, "«"), l2]))).toBe("READ"); // arrows as quotes
    expect(reason(scan(PRINTED, [l1.replace("UTO", "UT0"), l2.replace("UTO", "UT0")]))).toBe("READ"); // 0 in a letters-only spot
    expect(reason(scan(swap("AMINA ROSE", "AMINAROSE"), AMINA))).toBe("READ"); // lost space
    expect(reason(scan(swap("X12Z45678", "Passport No. X12Z45678"), AMINA))).toBe("READ"); // label on the same line
  });

  it("reads the usual printed date styles", () => {
    for (const d of ["14.03.1991", "1991-03-14", "14 MAR 1991", "14 MAR/MARS 1991", "14 Mar 91"]) {
      expect(reason(scan(swap("14/03/1991", d), AMINA)), d).toBe("READ");
    }
  });

  it("combines attempts: coded lines from one scan, print from another", () => {
    expect(reason(PRINTED.join("\n"), AMINA.join("\n"))).toBe("READ");
  });

  it("handles umlauts, one-letter Germany and people with a single name", () => {
    const german = mrz({ surname: "MUELLER", given: "JOERG", state: "D" });
    const r = read(scan([...PRINTED, "MÜLLER", "JÖRG"], german));
    expect(r.status === "READ" && r.document).toMatchObject({ fullName: "JOERG MUELLER", nationality: "DEU" });
    expect(reason(scan([...PRINTED, "SUKARNOTEST"], mrz({ surname: "SUKARNOTEST", given: "" })))).toBe("READ");
  });

  it("takes the full name from the print when the coded name is cut off", () => {
    const long = { surname: "AL SPECIMENI", given: "ABDULRAHMAN MOHAMMED KHALIFA SULTAN" };
    const printed = [...PRINTED, long.surname, long.given];
    const r = read(scan(printed, mrz(long)));
    expect(r.status === "READ" && r.document.fullName).toBe(`${long.given} ${long.surname}`);
    expect(reason(scan(PRINTED, mrz(long)))).toBe("PRINTED_MISMATCH");
  });
});

describe("readPassport: refuses instead of guessing", () => {
  it("no passport lines", () => {
    expect(reason("")).toBe("NO_CODED_LINES");
    expect(reason(PRINTED.join("\n"))).toBe("NO_CODED_LINES");
    expect(readPassport([], NOW)).toEqual({ status: "UNREADABLE", reason: "NO_CODED_LINES" });
  });

  it("a misread digit", () => {
    expect(reason(scan(PRINTED, [AMINA[0], AMINA[1].replace("910314", "910814")]))).toBe("CHECK_DIGITS");
  });

  it("misread names, which no check digit covers", () => {
    const g = mrz({ surname: "GUILLTEST", given: "AMINA ROSE" });
    expect(reason(scan(swap("SPECIMEN", "QUILLTEST"), g))).toBe("PRINTED_MISMATCH");
  });

  it("P read as F in the number, which the check digit misses", () => {
    const f = mrz({ surname: "SPECIMEN", given: "AMINA ROSE", number: "F70011283" });
    expect(mrzCheckDigit("F70011283")).toBe(mrzCheckDigit("P70011283"));
    expect(reason(scan(swap("X12Z45678", "P70011283"), f))).toBe("PRINTED_MISMATCH");
  });

  it("a short name hidden inside another word", () => {
    expect(reason(scan(PRINTED, mrz({ surname: "LI", given: "AMINA ROSE" })))).toBe("PRINTED_MISMATCH");
  });

  it("the coded line itself never counts as the printed number", () => {
    const noNumber = swap("X12Z45678", "X12Z45678" + AMINA[1].slice(9, 30).replace(/</g, ""));
    expect(reason(scan(noNumber, AMINA))).toBe("PRINTED_MISMATCH");
  });

  it("an altered printed birth date or expiry date", () => {
    expect(reason(scan(swap("14/03/1991", "14/03/1981"), AMINA))).toBe("PRINTED_MISMATCH");
    expect(reason(scan(swap("13/03/2031", "13/03/2035"), AMINA))).toBe("PRINTED_MISMATCH");
  });

  it("an impossible or inconsistent nationality", () => {
    expect(reason(scan(PRINTED, mrz({ surname: "SPECIMEN", given: "AMINA ROSE", state: "QQQ" })))).toBe("PRINTED_MISMATCH");
    expect(reason(scan(PRINTED, mrz({ surname: "SPECIMEN", given: "AMINA ROSE", nat: "ARE" })))).toBe("PRINTED_MISMATCH");
  });

  it("two different valid answers", () => {
    const other = mrz({ surname: "SPECIMEN", given: "AMINA ROSE", number: "X99Z45678" });
    expect(reason(scan(PRINTED, AMINA), scan(swap("X12Z45678", "X99Z45678"), other))).toBe("CONFLICT");
  });
});
