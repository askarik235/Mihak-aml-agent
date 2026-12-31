// Every legal threshold and deadline Mihak relies on lives here, so a wrong
// value can be fixed in one place. Source: the `aml-rules` skill.
// VERIFY = from secondary sources; never present it as confirmed in UI or pitch.

export const RULES = {
  // DPMSR trigger: cash from an individual at or above this amount (AED).
  // Source: UAE FIU goAML guidance. Comparison is ">=", not ">".
  cashThresholdAed: 55_000,

  // Linked payments: cash from the same customer within this many days is
  // summed (anti-structuring). Mihak design choice, not a stated legal window.
  // VERIFY with a compliance expert.
  linkedPaymentWindowDays: 30,

  // DPMSR filing deadline after the transaction. VERIFY.
  dpmsrDeadlineDays: 14,

  // Keep CDD, screening and transaction records this long.
  recordRetentionYears: 5,
} as const;

// Screening tuning values (NOT legal facts): chosen and checked with the
// tests in src/lib/screening/. Change them only together with those tests.
export const SCREENING = {
  // Two name parts count as "the same" from this Jaro-Winkler score.
  tokenMinSimilarity: 0.9,
  // Name parts are weighted 0..1 by how rare they are on the lists (1 = a
  // part only one listed person has). On the real lists MOHAMMED is ~0.25,
  // ALI ~0.4. Particles (AL, BIN, ABU...) get this fixed low weight.
  particleWeight: 0.1,
  // The score leans on how fully the SHORTER name is covered (IDs often
  // leave out middle names), with some weight on the longer one.
  shorterNameWeight: 0.7,
  // Matched name parts must add up to this much rarity to flag on the name
  // alone: "MOHAMMED ALI" is ~0.65, "MOHAMMED + a rare family name" ~1.25.
  // Below it, the date of birth must agree too before anything is flagged.
  minNameInformation: 1.2,
  // OpenSanctions "weak" aliases are low-quality names: score them lower.
  weakAliasFactor: 0.9,

  possibleMatchMin: 0.8, // total score -> POSSIBLE_MATCH (human review)
  matchNameMin: 0.92, // name score needed for MATCH, together with exact DOB
  documentMatchNameMin: 0.7, // name score needed when the ID number matches
  candidateMin: 0.65, // show near-misses to the reviewer from this total

  adjust: {
    dobMatch: 0.05,
    dobYearMatch: 0.02,
    dobContradicts: -0.15, // lowers, never clears on its own: lists have errors
    nationalityMatch: 0.02,
    nationalityMismatch: -0.03,
  },
} as const;

// Red-flag signals for the AI watcher (src/lib/ai/signals.ts). Mihak design
// choices, NOT legal thresholds: they only point the AI at patterns worth a
// look, and the AI can at most pause a sale for a person to decide.
export const SIGNALS = {
  // Linked cash at or above this share of the threshold, but below it.
  nearThresholdShare: 0.8, // AED 44,000 to 54,999.99
  // This many cash payments within the linking window.
  manyCashPayments: 3,
  // The passport runs out within this many days of the sale.
  idExpiringDays: 30,
} as const;

// When another customer may belong with this one (src/lib/ai/connected.ts).
// Mihak design choices: they only give the AI a lead to look into.
export const CONNECTED = {
  sameBirthdayNameMin: 0.75, // name similarity needed with the same date of birth
  sameNameMin: 0.95, // name similarity needed without it
  familyDays: 3, // same family name and cash within this many days
} as const;

// Which facts are still unconfirmed, so UI and reports can label them.
export const UNVERIFIED: ReadonlyArray<keyof typeof RULES> = [
  "linkedPaymentWindowDays",
  "dpmsrDeadlineDays",
];
