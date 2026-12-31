// Turns the scanner's raw text into a verified passport, or says why not.
//
// The scanner (OCR) only reads. This code decides whether to believe it:
//   1. The coded lines (MRZ) at the bottom must pass their check digits.
//   2. The same values must also be PRINTED in the upper part of the page.
// Rule 2 exists because check digits don't cover the name at all and miss
// some misreads (P and F give the same digit). Two different fonts being
// misread in the same way is very unlikely. If the rules don't hold, the
// answer is "take a new photo", never a guess.
//
// Pure: runs in the browser (is another scan needed?) and again on the
// server, whose answer is the one that counts.
import countries from "i18n-iso-countries";
import { checkMrz, type MrzFields } from "@/lib/identity/mrz";
import { cleanName } from "@/lib/screening/normalise";
import type { IdDocument } from "@/lib/types";

export type UnreadableReason =
  | "NO_CODED_LINES" // no passport lines found: wrong page, cut off, or blurry
  | "CHECK_DIGITS" // lines found, but misread somewhere
  | "PRINTED_MISMATCH" // lines fine, but the printed details don't confirm them
  | "CONFLICT"; // two scans gave two different valid answers

export type PassportReading =
  | { status: "READ"; document: IdDocument }
  | { status: "UNREADABLE"; reason: UnreadableReason };

const LINE = 44;

/** `scans`: the text of each scan of the same photo, one string per attempt. */
export function readPassport(scans: readonly string[], now: Date = new Date()): PassportReading {
  const lines = scans.map((s) => s.split(/\r?\n/).map(fixArrows).filter((l) => l.trim()));
  const candidates = new Set(lines.flatMap(codedLinePairs));
  if (candidates.size === 0) return unreadable("NO_CODED_LINES");

  const printed = lines.map((ls) => ls.filter((l) => !l.includes("<")));
  const confirmed = new Map<string, IdDocument>();
  let digitsOk = false;

  for (const mrz of candidates) {
    const r = checkMrz(mrz, now);
    if (!r.ok || !r.valid) continue;
    digitsOk = true;
    const document = confirmWithPrint(r.fields, printed);
    if (document) confirmed.set(JSON.stringify(document), document);
  }

  if (confirmed.size > 1) return unreadable("CONFLICT");
  const [document] = confirmed.values();
  if (document) return { status: "READ", document };
  return unreadable(digitsOk ? "PRINTED_MISMATCH" : "CHECK_DIGITS");
}

const unreadable = (reason: UnreadableReason): PassportReading => ({ status: "UNREADABLE", reason });

// ---------------------------------------------------------------------------
// Finding the coded lines
// ---------------------------------------------------------------------------

// OCR often reads '<' as a look-alike arrow or quote mark.
const fixArrows = (line: string) =>
  line.toUpperCase().replace(/[«《≪]/g, "<<").replace(/[‹〈＜≤]/g, "<");

/** Every "P..." line followed by another long line, each brought to 44 characters. */
function codedLinePairs(lines: readonly string[]): string[] {
  const long = lines
    .map((l) => l.replace(/\s/g, ""))
    .filter((l) => /^[A-Z0-9<]{36,50}$/.test(l) && l.includes("<"))
    .map(fitFiller);
  const pairs: string[] = [];
  for (let i = 0; i + 1 < long.length; i++) {
    if (!long[i].startsWith("P") || long[i].length !== LINE || long[i + 1].length !== LINE) continue;
    pairs.push(`${onlyLetters(long[i], 0, LINE)}\n${fixDigitPositions(long[i + 1])}`);
  }
  return pairs;
}

// A run of '<' only fills space, and OCR often miscounts it. Adjusting the
// longest run is safe: it carries no information, and the check digits sit
// after it, so a wrong repair still fails.
function fitFiller(line: string): string {
  const missing = LINE - line.length;
  if (missing === 0) return line;
  const run = [...line.matchAll(/<{2,}/g)].sort((a, b) => b[0].length - a[0].length)[0];
  if (!run || run[0].length + missing < 1) return line;
  return line.slice(0, run.index) + "<".repeat(run[0].length + missing) + line.slice(run.index + run[0].length);
}

// ICAO 9303 fixes which positions are letters and which are digits, so there
// a 0/O mix-up has only one possible meaning. The document number can hold
// both, so it is never touched.
const TO_LETTER: Record<string, string> = { 0: "O", 1: "I", 2: "Z", 5: "S", 8: "B" };
const TO_DIGIT: Record<string, string> = { O: "0", Q: "0", D: "0", I: "1", L: "1", Z: "2", S: "5", B: "8" };

const mapRange = (l: string, from: number, to: number, map: Record<string, string>) =>
  l.slice(0, from) + [...l.slice(from, to)].map((c) => map[c] ?? c).join("") + l.slice(to);
const onlyLetters = (l: string, from: number, to: number) => mapRange(l, from, to, TO_LETTER);
const onlyDigits = (l: string, from: number, to: number) => mapRange(l, from, to, TO_DIGIT);

function fixDigitPositions(l2: string): string {
  let l = onlyDigits(l2, 9, 10); // document number's check digit
  l = onlyLetters(l, 10, 13); // nationality
  l = onlyDigits(l, 13, 20); // birth date + check digit
  return onlyDigits(l, 21, 28); // expiry date + check digit
}

// ---------------------------------------------------------------------------
// Confirming them with the printed details
// ---------------------------------------------------------------------------

const alnum = (s: string) => cleanAccents(s).replace(/[^A-Z0-9]/g, "");
const cleanAccents = (s: string) => s.normalize("NFKD").replace(/\p{M}/gu, "").toUpperCase();

function confirmWithPrint(f: MrzFields, scans: readonly string[][]): IdDocument | null {
  if (!f.documentCode.startsWith("P")) return null;
  const nationality = countryCode(f.nationality);
  // The nationality has no check digit either, but it is coded twice: on
  // line 1 as the issuing state. Rare documents where they differ (e.g.
  // refugee travel documents) go to "new photo", i.e. to a human.
  if (!nationality || nationality !== countryCode(f.issuingState)) return null;

  const all = scans.flat();
  if (!all.some((l) => hasToken(l, f.documentNumber))) return null;
  if (!all.some((l) => hasDate(l, f.dateOfBirth))) return null;
  if (!all.some((l) => hasDate(l, f.expiryDate))) return null;

  const surname = f.surname && printedName(f.surname, scans, false);
  // 39 characters used up = the coded name may be cut off, so take the rest
  // from the printed line. Common with long Arabic names.
  const cutOff = f.rawName.length >= 39;
  const given = f.givenNames && printedName(f.givenNames, scans, cutOff);
  if (!surname || given === null) return null;
  if (cutOff && !given) return null; // surname itself cut off: not supported

  return {
    documentType: "passport",
    fullName: [given, surname].filter(Boolean).join(" "),
    mrzName: f.rawName,
    nationality,
    dateOfBirth: f.dateOfBirth,
    documentNumber: f.documentNumber,
    expiryDate: f.expiryDate,
    mrzValid: true,
  };
}

// ICAO codes for nationality that are not ISO countries: stateless, refugee,
// unspecified, British variants, Kosovo, and UTO, the fictional specimen state.
const ICAO_ONLY = new Set(["XXA", "XXB", "XXC", "XXX", "GBD", "GBN", "GBO", "GBP", "GBS", "RKS", "UTO"]);

function countryCode(code: string): string | null {
  if (code === "D") return "DEU"; // Germany's one-letter ICAO code
  return ICAO_ONLY.has(code) || (code.length === 3 && countries.alpha3ToAlpha2(code)) ? code : null;
}

// Whole word only: coded line 2 also starts with the document number (plus a
// check digit), and that must never count as the printed confirmation.
function hasToken(line: string, value: string): boolean {
  return alnum(line) === value || cleanAccents(line).split(/[^A-Z0-9]+/).includes(value);
}

/**
 * The name as printed, or null if no printed line confirms it. The line must
 * hold the whole name as words ("LI" must not be confirmed by "NATIONALITY").
 * Long names may run over two lines. OCR sometimes drops the spaces.
 */
function printedName(name: string, scans: readonly string[][], cutOff: boolean): string | null {
  const wanted = name.replace(/ /g, "");
  for (const lines of scans) {
    for (let i = 0; i < lines.length; i++) {
      for (const text of [lines[i], `${lines[i]} ${lines[i + 1] ?? ""}`]) {
        for (const printed of new Set([cleanName(text), cleanName(spellOut(text))])) {
          const joined = printed.replace(/ /g, "");
          if (cutOff ? joined.startsWith(wanted) : joined === wanted || ` ${printed} `.includes(` ${name} `)) {
            return cutOff ? printed : name;
          }
        }
      }
    }
  }
  return null;
}

// Passports code these letters as two: MÜLLER is printed, MUELLER is coded.
const SPELLED: Record<string, string> = { Ä: "AE", Ö: "OE", Ü: "UE", Ø: "OE", Å: "AA" };
const spellOut = (s: string) => s.toUpperCase().normalize("NFC").replace(/[ÄÖÜØÅ]/g, (c) => SPELLED[c]);

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

/** 14/03/1991, 14.03.1991, 1991-03-14, 14 MAR 1991, 14 MAR/MARS 91... */
function hasDate(line: string, iso: string): boolean {
  const [y, m, d] = iso.split("-");
  const text = alnum(line);
  if (text.includes(d + m + y) || text.includes(y + m + d)) return true;
  const year = `(${y}|${y.slice(2)})`;
  return new RegExp(`(^|\\D)${d}${MONTHS[Number(m) - 1]}[A-Z]{0,14}${year}(\\D|$)`).test(text);
}
