// What the officer typed -> what to look for. Pure, so it's tested.
// Everything but letters, digits and spaces is dropped, so no search
// wildcards or query syntax can get through to the database.
export const MAX_HITS = 50;

export type CustomerQuery = { by: "name"; words: string[] } | { by: "document"; prefix: string } | { by: "newest" };

export function parseCustomerQuery(typed: string): CustomerQuery {
  const clean = typed.normalize("NFKC").toUpperCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim().slice(0, 100);
  if (!clean) return { by: "newest" };
  // Names have no digits; passport numbers nearly always do.
  if (/\d/.test(clean)) return { by: "document", prefix: clean.replaceAll(" ", "") };
  return { by: "name", words: clean.split(" ").slice(0, 6) };
}
