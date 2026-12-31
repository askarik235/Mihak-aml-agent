import countries from "i18n-iso-countries";
import { SCREENING } from "@/lib/rules/config";
import { jaroWinkler } from "@/lib/screening/jaro-winkler";
import { isParticle, matchTokens } from "@/lib/screening/normalise";

// ---------- List snapshot (written by scripts/import-lists.mjs) ----------

export type ListSource = "UN" | "UAE_LOCAL";

export type ListPerson = {
  source: ListSource;
  refId: string;
  openSanctionsId: string;
  caption: string;
  names: { text: string; kind: "name" | "alias" | "weak" }[];
  birthDates: string[]; // "YYYY-MM-DD" or "YYYY"
  nationalities: string[]; // ISO alpha-2, lower case
  documentNumbers: string[]; // upper case, letters and digits only
};

export type ListSnapshot = {
  generatedAt: string;
  attribution: string;
  sources: { source: ListSource; version: string }[];
  people: ListPerson[];
};

// ---------- Input and output (docs/TOOLS.md section 2.4) ----------

export type ScreeningInput = {
  fullName: string; // as printed on the ID
  mrzName?: string; // from the MRZ; screened too, because it may be truncated
  dateOfBirth?: string; // YYYY-MM-DD
  nationality?: string; // ISO alpha-3 as in the MRZ, e.g. "ARE"
  documentNumber?: string;
};

export type Outcome = "CLEAR" | "POSSIBLE_MATCH" | "MATCH";
type DobCheck = "match" | "year_match" | "close" | "contradicts" | "unknown";
type NationalityCheck = "match" | "mismatch" | "unknown";

export type Candidate = {
  source: ListSource;
  refId: string;
  listedName: string; // the list's main name
  matchedName: string; // the name or alias that scored best
  outcome: Outcome;
  score: { name: number; dob: number; nationality: number; total: number };
  dobCheck: DobCheck;
  nationalityCheck: NationalityCheck;
  documentMatch: boolean;
  commonNameOnly: boolean; // only very common name parts matched
  listedDob: string[];
  listedNationalities: string[];
};

export type ScreeningResult = {
  outcome: Outcome;
  listVersions: { source: ListSource; version: string }[];
  candidates: Candidate[]; // top 3, most serious first, for the reviewer
};

// ---------- Prepared index (built once per server instance) ----------

type PreparedName = { text: string; kind: "name" | "alias" | "weak"; tokens: string[] };
type PreparedPerson = ListPerson & { prepared: PreparedName[] };

export type SanctionsIndex = {
  listVersions: { source: ListSource; version: string }[];
  people: PreparedPerson[];
  weight: (token: string) => number;
};

export function buildIndex(snapshot: ListSnapshot): SanctionsIndex {
  const people: PreparedPerson[] = snapshot.people.map((p) => ({
    ...p,
    prepared: p.names.map((n) => ({ ...n, tokens: matchTokens(n.text) })),
  }));

  // How many listed people use each name part: common parts (MOHAMMED, ALI)
  // say little about identity, rare ones say a lot.
  const peopleWithToken = new Map<string, number>();
  for (const p of people) {
    for (const t of new Set(p.prepared.flatMap((n) => n.tokens))) {
      peopleWithToken.set(t, (peopleWithToken.get(t) ?? 0) + 1);
    }
  }
  // Scaled to 0..1 so thresholds mean the same on a small test list and on
  // the real one: 1 = a part only one listed person has.
  const total = people.length;
  const rarest = Math.log(1 + total / 2);
  const weight = (token: string) =>
    isParticle(token)
      ? SCREENING.particleWeight
      : Math.min(1, Math.log(1 + total / (1 + (peopleWithToken.get(token) ?? 0))) / rarest);

  return {
    listVersions: snapshot.sources.map(({ source, version }) => ({ source, version })),
    people,
    weight,
  };
}

// ---------- Scoring ----------

/** How much of A's (weighted) name parts find a close part in B. */
function coverage(a: string[], b: string[], weight: (t: string) => number) {
  const used = new Set<number>();
  let totalWeight = 0;
  let matchedWeight = 0;

  // Heaviest (rarest) parts first, so they get first pick of partners.
  const ordered = [...a].sort((x, y) => weight(y) - weight(x));
  for (const tokenA of ordered) {
    const w = weight(tokenA);
    totalWeight += w;
    let best = 0;
    let bestIndex = -1;
    b.forEach((tokenB, j) => {
      if (used.has(j)) return;
      const s = tokenA === tokenB ? 1 : jaroWinkler(tokenA, tokenB);
      if (s > best) {
        best = s;
        bestIndex = j;
      }
    });
    if (best >= SCREENING.tokenMinSimilarity) {
      matchedWeight += w * best;
      used.add(bestIndex);
    }
  }
  return { share: totalWeight === 0 ? 0 : matchedWeight / totalWeight, matchedWeight };
}

/**
 * Name similarity 0..1, independent of word order, plus how much rarity the
 * matched parts carry ("information"). Leans on how fully the shorter name
 * is covered, because IDs often leave out middle names that lists include.
 */
export function nameScore(a: string[], b: string[], weight: (t: string) => number) {
  if (a.length === 0 || b.length === 0) return { similarity: 0, information: 0 };
  const ab = coverage(a, b, weight);
  const ba = coverage(b, a, weight);
  const k = SCREENING.shorterNameWeight;
  return {
    similarity: k * Math.max(ab.share, ba.share) + (1 - k) * Math.min(ab.share, ba.share),
    information: Math.min(ab.matchedWeight, ba.matchedWeight),
  };
}

function checkDob(customerDob: string | undefined, listed: string[]): DobCheck {
  if (!customerDob || listed.length === 0) return "unknown";
  const year = Number(customerDob.slice(0, 4));
  if (listed.includes(customerDob)) return "match";
  if (listed.some((d) => d.length === 4 && Number(d) === year)) return "year_match";
  // Contradicts only if EVERY listed date is more than a year away.
  if (listed.every((d) => Math.abs(Number(d.slice(0, 4)) - year) > 1)) return "contradicts";
  return "close";
}

function checkNationality(alpha3: string | undefined, listed: string[]): NationalityCheck {
  const alpha2 = alpha3 ? countries.alpha3ToAlpha2(alpha3.toUpperCase())?.toLowerCase() : undefined;
  if (!alpha2 || listed.length === 0) return "unknown";
  return listed.includes(alpha2) ? "match" : "mismatch";
}

const cleanDocument = (n?: string) => (n ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const round = (n: number) => Math.round(n * 1000) / 1000;
const SEVERITY: Record<Outcome, number> = { CLEAR: 0, POSSIBLE_MATCH: 1, MATCH: 2 };

/**
 * Screen one person against the lists. Deterministic: the same input and the
 * same list version always give the same result. The AI may explain this
 * result later; it never changes it.
 */
export function screenPerson(input: ScreeningInput, index: SanctionsIndex): ScreeningResult {
  const customerNames = [input.fullName, input.mrzName]
    .filter((n): n is string => !!n && n.trim().length > 0)
    .map(matchTokens)
    .filter((t) => t.length > 0);
  const doc = cleanDocument(input.documentNumber);

  const candidates: Candidate[] = [];
  for (const person of index.people) {
    // Best name/alias of this listed person against any customer name.
    let name = 0;
    let information = 0;
    let matchedName = person.caption;
    for (const listed of person.prepared) {
      const factor = listed.kind === "weak" ? SCREENING.weakAliasFactor : 1;
      for (const tokens of customerNames) {
        const s = nameScore(tokens, listed.tokens, index.weight);
        if (s.similarity * factor > name) {
          name = s.similarity * factor;
          information = s.information;
          matchedName = listed.text;
        }
      }
    }

    const documentMatch = doc.length >= 5 && person.documentNumbers.includes(doc);
    if (name < SCREENING.candidateMin - 0.1 && !documentMatch) continue; // fast skip

    const dobCheck = checkDob(input.dateOfBirth, person.birthDates);
    const nationalityCheck = checkNationality(input.nationality, person.nationalities);
    const a = SCREENING.adjust;
    const dob =
      dobCheck === "match" ? a.dobMatch
      : dobCheck === "year_match" ? a.dobYearMatch
      : dobCheck === "contradicts" ? a.dobContradicts
      : 0;
    const nationality =
      nationalityCheck === "match" ? a.nationalityMatch
      : nationalityCheck === "mismatch" ? a.nationalityMismatch
      : 0;
    const total = Math.min(1, Math.max(0, name + dob + nationality));

    // A name made only of very common parts (MOHAMMED ALI) says little:
    // it needs the date of birth to agree before it counts.
    const commonNameOnly = information < SCREENING.minNameInformation;
    const dobAgrees = dobCheck === "match" || dobCheck === "year_match";

    // A name alone is never enough for MATCH: it needs an exact date of
    // birth or the same ID number. The same ID number under a different name
    // always goes to a person (a shared number is rare; a forged ID is not).
    const outcome: Outcome =
      (documentMatch && name >= SCREENING.documentMatchNameMin) ||
      (name >= SCREENING.matchNameMin && dobCheck === "match" && !commonNameOnly)
        ? "MATCH"
        : documentMatch || (total >= SCREENING.possibleMatchMin && (!commonNameOnly || dobAgrees))
          ? "POSSIBLE_MATCH"
          : "CLEAR";

    if (outcome === "CLEAR" && total < SCREENING.candidateMin && !documentMatch) continue;

    candidates.push({
      source: person.source,
      refId: person.refId,
      listedName: person.caption,
      matchedName,
      outcome,
      score: { name: round(name), dob, nationality, total: round(total) },
      commonNameOnly,
      dobCheck,
      nationalityCheck,
      documentMatch,
      listedDob: person.birthDates,
      listedNationalities: person.nationalities,
    });
  }

  candidates.sort(
    (x, y) => SEVERITY[y.outcome] - SEVERITY[x.outcome] || y.score.total - x.score.total,
  );
  return {
    outcome: candidates[0]?.outcome ?? "CLEAR",
    listVersions: index.listVersions,
    candidates: candidates.slice(0, 3),
  };
}
