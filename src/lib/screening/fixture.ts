// Small made-up list for unit tests: predictable, unlike the real snapshot.
// All names are invented. Filler people copy the real lists' proportions
// (MOHAMMED ~25%, AHMED and ALI ~10%) so the rarity weighting behaves as it
// does on the real lists.
import type { ListPerson, ListSnapshot } from "@/lib/screening/screen";

function person(refId: string, name: string, extra: Partial<ListPerson> = {}): ListPerson {
  return {
    source: "UN",
    refId,
    openSanctionsId: `os-${refId}`,
    caption: name,
    names: [{ text: name, kind: "name" }],
    birthDates: [],
    nationalities: [],
    documentNumbers: [],
    ...extra,
  };
}

// Family names that look like nothing real ("QXAB", "QXAC"...), so they never
// fuzzy-match a test customer.
const fillerFamilyName = (i: number) =>
  "QX" + String.fromCharCode(65 + Math.floor(i / 26)) + String.fromCharCode(65 + (i % 26));
const FILLER_FIRST = [
  ...Array(15).fill("MOHAMMED"),
  ...Array(5).fill("AHMED"),
  ...Array(5).fill("ALI"),
  ...Array(3).fill("HASSAN"),
  ...Array(3).fill("OMAR"),
  ...Array(3).fill("IBRAHIM"),
  ...Array(6).fill("YOUSEF"),
  ...Array(10).fill("ZORAN"),
];
const filler = FILLER_FIRST.map((first, i) => person(`F.${i}`, `${first} ${fillerFamilyName(i)}`));

export const FIXTURE: ListSnapshot = {
  generatedAt: "2026-12-18T00:00:00Z",
  attribution: "test fixture",
  sources: [
    { source: "UN", version: "test-un-1" },
    { source: "UAE_LOCAL", version: "test-uae-1" },
  ],
  people: [
    person("QDi.001", "AHMED ABD AL-JALEEL AL-HASNAWI", {
      birthDates: ["1970-03-15"],
      nationalities: ["ly"],
      documentNumbers: ["54390612"],
    }),
    // Only very common name parts: must not flag on the name alone.
    person("QDi.002", "ALI MOHAMMED", { birthDates: ["1975-02-02"], nationalities: ["iq"] }),
    person("QDi.003", "TARIQ BAKRAWI", {
      names: [
        { text: "TARIQ BAKRAWI", kind: "name" },
        { text: "TARIQ BAKRAWI SALEM", kind: "alias" },
        { text: "QARMOUSH", kind: "weak" },
      ],
      birthDates: ["1981"],
    }),
    person("UAE.4", "KARIM BENSALEM", {
      source: "UAE_LOCAL",
      birthDates: ["1980-01-01"],
      nationalities: ["dz"],
    }),
    ...filler,
  ],
};
