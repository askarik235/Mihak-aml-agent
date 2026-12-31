// Downloads the UN Consolidated List and the UAE Local Terrorist List (via
// OpenSanctions, one format for both) and writes a compact snapshot of the
// INDIVIDUALS to data/lists/sanctions.json.
//
// Run:  npm run lists:import   then commit the snapshot; it deploys with the app.
// Why a committed snapshot: screening then runs in memory (fast, no DB call)
// and every result can name the exact list version it used.
//
// Data: OpenSanctions, CC BY-NC 4.0. Free for this prototype; screening for a
// real business is commercial use and needs a licence or the official files.

import { mkdir, writeFile } from "node:fs/promises";

const SOURCES = [
  { source: "UN", dataset: "un_sc_sanctions", minPeople: 500 },
  { source: "UAE_LOCAL", dataset: "ae_local_terrorists", minPeople: 100 },
];
const BASE = "https://data.opensanctions.org/datasets/latest";
const OUT = new URL("../data/lists/sanctions.json", import.meta.url);

const LATIN = /^[\p{Script=Latin}\p{N}\p{P}\p{Zs}'`-]+$/u;

async function getText(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  return res.text();
}

// Matching runs on Latin script only in v1 (IDs and MRZs are Latin); the
// Arabic-script names are skipped, not lost: the source still has them.
function latinNames(values = []) {
  return values.map((v) => v.trim()).filter((v) => v && LATIN.test(v));
}

function documentNumbers(p) {
  const raw = [
    ...(p.passportNumber ?? []),
    ...(p.idNumber ?? []),
    ...(p.identification ?? []).flatMap((i) => i.properties?.number ?? []),
  ];
  // Same normalisation as screening: letters and digits only, upper case.
  const cleaned = raw.map((n) => n.toUpperCase().replace(/[^A-Z0-9]/g, ""));
  return [...new Set(cleaned.filter((n) => n.length >= 5))];
}

function toPerson(source, entity) {
  const p = entity.properties;
  const sanction = (p.sanctions ?? [])[0]?.properties ?? {};
  const names = [
    ...latinNames(p.name).map((text) => ({ text, kind: "name" })),
    ...latinNames(p.alias).map((text) => ({ text, kind: "alias" })),
    ...latinNames(p.weakAlias).map((text) => ({ text, kind: "weak" })),
  ];
  if (names.length === 0) return null;
  return {
    source,
    // UN entries have an official reference (e.g. "QDi.123"); others don't.
    refId: sanction.unscId?.[0] ?? sanction.authorityId?.[0] ?? entity.id,
    openSanctionsId: entity.id,
    caption: entity.caption,
    names,
    birthDates: [...new Set(p.birthDate ?? [])],
    nationalities: [...new Set([...(p.nationality ?? []), ...(p.citizenship ?? [])])],
    documentNumbers: documentNumbers(p),
  };
}

async function importSource({ source, dataset, minPeople }) {
  const index = JSON.parse(await getText(`${BASE}/${dataset}/index.json`));
  const lines = (await getText(`${BASE}/${dataset}/targets.nested.json`)).split("\n").filter(Boolean);
  const persons = lines.map((l) => JSON.parse(l)).filter((e) => e.schema === "Person");
  const people = persons.map((e) => toPerson(source, e)).filter(Boolean);
  // People listed only in Arabic script can't be screened in v1: count them
  // so the gap is visible in the snapshot instead of silent.
  const skippedNoLatinName = persons.length - people.length;

  // A half-downloaded or changed feed must not silently shrink the list.
  if (people.length < minPeople) {
    throw new Error(`${dataset}: only ${people.length} people (expected >= ${minPeople}); aborting`);
  }
  console.log(`${source}: ${people.length} people (${skippedNoLatinName} without a Latin-script name), version ${index.version}`);
  return {
    meta: { source, dataset, version: index.version, lastChange: index.last_change, skippedNoLatinName },
    people,
  };
}

const results = [];
for (const s of SOURCES) results.push(await importSource(s));

const snapshot = {
  generatedAt: new Date().toISOString(),
  attribution: "Sanctions data: OpenSanctions (opensanctions.org), CC BY-NC 4.0",
  sources: results.map((r) => r.meta),
  people: results.flatMap((r) => r.people),
};

await mkdir(new URL(".", OUT), { recursive: true });
await writeFile(OUT, JSON.stringify(snapshot) + "\n", "utf8");
console.log(`Wrote ${snapshot.people.length} people to data/lists/sanctions.json`);
