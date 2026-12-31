// Machine Readable Zone (ICAO Doc 9303) parsing and check-digit validation.
//
// Why: the scanner reads the ID, then this deterministic code verifies
// what it read. A misread digit almost always breaks a check digit, so we
// catch OCR mistakes before they reach screening or a report.
// Supports TD3 (passports: 2 lines x 44) and TD1 (ID cards: 3 lines x 30).

export type MrzFields = {
  format: "TD3" | "TD1";
  documentCode: string; // e.g. "P", "I", "ID"
  issuingState: string; // ISO alpha-3, e.g. "UTO"
  documentNumber: string;
  nationality: string;
  dateOfBirth: string; // YYYY-MM-DD
  sex: "M" | "F" | "X";
  expiryDate: string; // YYYY-MM-DD
  surname: string;
  givenNames: string;
  // Raw name exactly as in the MRZ, e.g. "ERIKSSON<<ANNA<MARIA". Truncated
  // for long names, so screening must also use the printed name.
  rawName: string;
};

export type MrzChecks = {
  documentNumber: boolean;
  dateOfBirth: boolean;
  expiryDate: boolean;
  personalNumber?: boolean; // TD3 only
  composite: boolean;
};

export type MrzResult =
  | { ok: true; fields: MrzFields; checks: MrzChecks; valid: boolean }
  | { ok: false; reason: string };

/** ICAO 9303 check digit: weights 7,3,1 repeating; 0-9 as-is, A-Z = 10-35, '<' = 0. */
export function mrzCheckDigit(field: string): number {
  const weights = [7, 3, 1];
  let sum = 0;
  for (let i = 0; i < field.length; i++) {
    sum += charValue(field[i]) * weights[i % 3];
  }
  return sum % 10;
}

function charValue(c: string): number {
  if (c >= "0" && c <= "9") return c.charCodeAt(0) - 48;
  if (c >= "A" && c <= "Z") return c.charCodeAt(0) - 55;
  if (c === "<") return 0;
  throw new Error(`Invalid MRZ character: ${c}`);
}

// A check-digit position may be '<' when its field is empty (e.g. no
// personal number); ICAO treats that like 0.
function digitMatches(field: string, checkChar: string): boolean {
  const expected = mrzCheckDigit(field);
  if (checkChar === "<") return expected === 0;
  return checkChar === String(expected);
}

/** Parse and validate MRZ text (lines separated by newlines). Pure: `now` only decides the birth century. */
export function checkMrz(text: string, now: Date = new Date()): MrzResult {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim().toUpperCase())
    .filter((l) => l.length > 0);

  // Don't "repair" OCR output (e.g. spaces, O vs 0): fixing it here could
  // turn a misread into a confident wrong value. Reject and let a human look.
  if (lines.some((l) => !/^[A-Z0-9<]+$/.test(l))) {
    return { ok: false, reason: "MRZ contains characters other than A-Z, 0-9 and <" };
  }
  if (lines.length === 2 && lines.every((l) => l.length === 44)) return parseTd3(lines, now);
  if (lines.length === 3 && lines.every((l) => l.length === 30)) return parseTd1(lines, now);
  return { ok: false, reason: "Not a TD3 (2x44) or TD1 (3x30) MRZ" };
}

function parseTd3([l1, l2]: string[], now: Date): MrzResult {
  const docNumber = l2.slice(0, 9);
  const dob = l2.slice(13, 19);
  const expiry = l2.slice(21, 27);
  const personal = l2.slice(28, 42);
  const checks: MrzChecks = {
    documentNumber: digitMatches(docNumber, l2[9]),
    dateOfBirth: digitMatches(dob, l2[19]),
    expiryDate: digitMatches(expiry, l2[27]),
    personalNumber: digitMatches(personal, l2[42]),
    composite: digitMatches(l2.slice(0, 10) + l2.slice(13, 20) + l2.slice(21, 43), l2[43]),
  };
  return build("TD3", {
    documentCode: l1.slice(0, 2),
    issuingState: l1.slice(2, 5),
    documentNumber: docNumber,
    nationality: l2.slice(10, 13),
    sex: l2[20],
    dob,
    expiry,
    rawName: l1.slice(5, 44),
  }, checks, now);
}

function parseTd1([l1, l2, l3]: string[], now: Date): MrzResult {
  const docNumber = l1.slice(5, 14);
  const dob = l2.slice(0, 6);
  const expiry = l2.slice(8, 14);
  const checks: MrzChecks = {
    documentNumber: digitMatches(docNumber, l1[14]),
    dateOfBirth: digitMatches(dob, l2[6]),
    expiryDate: digitMatches(expiry, l2[14]),
    composite: digitMatches(l1.slice(5, 30) + l2.slice(0, 7) + l2.slice(8, 15) + l2.slice(18, 29), l2[29]),
  };
  return build("TD1", {
    documentCode: l1.slice(0, 2),
    issuingState: l1.slice(2, 5),
    documentNumber: docNumber,
    nationality: l2.slice(15, 18),
    sex: l2[7],
    dob,
    expiry,
    rawName: l3,
  }, checks, now);
}

type RawFields = {
  documentCode: string;
  issuingState: string;
  documentNumber: string;
  nationality: string;
  sex: string;
  dob: string;
  expiry: string;
  rawName: string;
};

function build(format: "TD3" | "TD1", raw: RawFields, checks: MrzChecks, now: Date): MrzResult {
  const dateOfBirth = toIsoDate(raw.dob, "birth", now);
  const expiryDate = toIsoDate(raw.expiry, "expiry", now);
  if (!dateOfBirth || !expiryDate) return { ok: false, reason: "MRZ date is not a real calendar date" };

  const name = raw.rawName.replace(/<+$/, "");
  const [surname, given = ""] = name.split("<<");
  const sex = raw.sex === "<" ? "X" : raw.sex;
  if (sex !== "M" && sex !== "F" && sex !== "X") return { ok: false, reason: "MRZ sex field is invalid" };

  return {
    ok: true,
    fields: {
      format,
      documentCode: clean(raw.documentCode),
      issuingState: clean(raw.issuingState),
      documentNumber: clean(raw.documentNumber),
      nationality: clean(raw.nationality),
      dateOfBirth,
      sex,
      expiryDate,
      surname: surname.replace(/</g, " ").trim(),
      givenNames: given.replace(/</g, " ").trim(),
      rawName: name,
    },
    checks,
    valid: Object.values(checks).every(Boolean),
  };
}

const clean = (s: string) => s.replace(/</g, "").trim();

// MRZ dates are YYMMDD, so the century is a guess. Birth dates can't be in
// the future, so a year after this year means 19xx. Expiry dates are taken as
// 20xx (valid until 2100; a 1990s expiry would be long expired either way).
function toIsoDate(yymmdd: string, kind: "birth" | "expiry", now: Date): string | null {
  if (!/^\d{6}$/.test(yymmdd)) return null;
  const yy = Number(yymmdd.slice(0, 2));
  const mm = Number(yymmdd.slice(2, 4));
  const dd = Number(yymmdd.slice(4, 6));
  const thisYy = now.getUTCFullYear() % 100;
  const year = kind === "expiry" ? 2000 + yy : yy > thisYy ? 1900 + yy : 2000 + yy;

  const d = new Date(Date.UTC(year, mm - 1, dd));
  if (d.getUTCMonth() !== mm - 1 || d.getUTCDate() !== dd) return null; // e.g. 31 Feb
  return d.toISOString().slice(0, 10);
}
