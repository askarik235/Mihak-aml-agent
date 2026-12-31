import snapshot from "../../../data/lists/sanctions.json";
import { buildIndex, screenPerson, type ListSnapshot, type SanctionsIndex, type ScreeningInput } from "@/lib/screening/screen";

// The committed list snapshot, prepared once per server instance (~50 ms)
// and then reused: screening needs no database call.
let index: SanctionsIndex | undefined;

export function sanctionsIndex(): SanctionsIndex {
  index ??= buildIndex(snapshot as ListSnapshot);
  return index;
}

/** Screen one person against the current UN + UAE list snapshot. */
export const screenAgainstLists = (input: ScreeningInput) => screenPerson(input, sanctionsIndex());

export const LIST_ATTRIBUTION = (snapshot as ListSnapshot).attribution;
