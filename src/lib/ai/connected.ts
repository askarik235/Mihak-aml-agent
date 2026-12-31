// Do other customers of the shop belong with this one? Code compares them, so
// the reasons and the sums are always right; the AI decides what they mean.
// A connection is a lead, never proof: people do share names and birthdays.
import { CONNECTED, RULES } from "@/lib/rules/config";
import { isParticle, matchTokens } from "@/lib/screening/normalise";
import { nameScore } from "@/lib/screening/screen";

export type Person = {
  full_name: string;
  mrz_name?: string | null;
  date_of_birth?: string | null;
  nationality?: string | null;
};
type Cash = { amount_fils: number; paid_at: string };
export type OtherCustomer = Person & { escalated: boolean; cash: Cash[] };

export type Connection = { person: OtherCustomer; reason: string; samePersonLikely: boolean };
export type Connections = {
  found: Connection[];
  // This customer's cash plus that of everyone found, within the window.
  combinedFils: number;
  combinedPayments: number;
  // Together at or over the reporting limit, though this customer alone isn't.
  overLimitTogether: boolean;
};

const weight = (token: string) => (isParticle(token) ? 0.1 : 1);
const similarity = (a: string, b: string) => nameScore(matchTokens(a), matchTokens(b), weight).similarity;
// "HASSAN<<AMINA<ROSE" -> "HASSAN": the only place an ID marks the family name.
const familyName = (p: Person) => {
  const surname = p.mrz_name?.includes("<<") ? p.mrz_name.split("<<")[0].replaceAll("<", " ") : "";
  return matchTokens(surname).filter((t) => !isParticle(t)).join(" ");
};
const DAY_MS = 24 * 60 * 60 * 1000;

/** One person with two passports? A question for the officer, never an answer. */
export function samePersonLikely(a: Person, b: Person): boolean {
  const sameBirthday = !!a.date_of_birth && a.date_of_birth === b.date_of_birth;
  return sameBirthday && similarity(a.full_name, b.full_name) >= CONNECTED.sameBirthdayNameMin;
}

function connection(self: Person, ownCash: Cash[], other: OtherCustomer): Omit<Connection, "person"> | null {
  if (samePersonLikely(self, other)) {
    return { reason: "same date of birth and a similar name, on a different passport", samePersonLikely: true };
  }
  if (other.cash.length === 0) return null;
  if (similarity(self.full_name, other.full_name) >= CONNECTED.sameNameMin) {
    return { reason: "almost the same name, but a different date of birth", samePersonLikely: false };
  }
  const close = other.cash.some((o) =>
    ownCash.some((p) => Math.abs(Date.parse(p.paid_at) - Date.parse(o.paid_at)) <= CONNECTED.familyDays * DAY_MS),
  );
  const family = familyName(self);
  if (close && family && family === familyName(other)) {
    return { reason: `same family name, and both paid cash within ${CONNECTED.familyDays} days`, samePersonLikely: false };
  }
  return null;
}

/** `ownCash`: this customer's cash inside the linking window. */
export function findConnections(self: Person | null, ownCash: Cash[], others: OtherCustomer[]): Connections {
  const found = self
    ? others.flatMap((person) => {
        const c = connection(self, ownCash, person);
        return c ? [{ person, ...c }] : [];
      })
    : [];
  found.sort((a, b) => Number(b.samePersonLikely) - Number(a.samePersonLikely));
  const sum = (cash: Cash[]) => cash.reduce((total, p) => total + p.amount_fils, 0);
  const own = sum(ownCash);
  const theirs = found.flatMap((f) => f.person.cash);
  const limit = RULES.cashThresholdAed * 100;
  return {
    found,
    combinedFils: own + sum(theirs),
    combinedPayments: ownCash.length + theirs.length,
    overLimitTogether: own < limit && theirs.length > 0 && own + sum(theirs) >= limit,
  };
}
