// The shop's recent cash, per person instead of per passport, and what code
// notices in it. Pure and tested: the AI decides what to look at, but every
// sum and every "just under the limit" comes from here.
import { findConnections, type OtherCustomer } from "@/lib/ai/connected";
import { findSignals, type Signal } from "@/lib/ai/signals";
import { RULES } from "@/lib/rules/config";

const DAY_MS = 24 * 60 * 60 * 1000;

export type CashRow = {
  customerId: string;
  saleId: string;
  amountFils: number;
  paidAt: string;
  escalated: boolean; // an officer escalated this sale
  document: { full_name: string; mrz_name: string | null; nationality: string; date_of_birth: string };
};
/** An officer's newest answer about two passports. */
export type LinkAnswer = { a: string; b: string; same: boolean };

export type CashPerson = OtherCustomer & { customerId: string; allIds: string[]; saleIds: string[] };

/** One entry per person: passports an officer linked count as one. */
export function groupPeople(rows: CashRow[], answers: LinkAnswer[]): CashPerson[] {
  const leader = new Map<string, string>();
  const find = (id: string): string => {
    const up = leader.get(id);
    return up === undefined || up === id ? id : find(up);
  };
  for (const l of answers) if (l.same) leader.set(find(l.a), find(l.b));

  const people = new Map<string, CashPerson>();
  // Newest first, so the name shown is the newest one.
  for (const r of rows.toSorted((x, y) => y.paidAt.localeCompare(x.paidAt))) {
    const key = find(r.customerId);
    const p = people.get(key) ?? { ...r.document, customerId: r.customerId, allIds: [], saleIds: [], escalated: false, cash: [] };
    if (!p.allIds.includes(r.customerId)) p.allIds.push(r.customerId);
    if (!p.saleIds.includes(r.saleId)) p.saleIds.push(r.saleId);
    p.escalated ||= r.escalated;
    p.cash.push({ amount_fils: r.amountFils, paid_at: r.paidAt });
    people.set(key, p);
  }
  return [...people.values()];
}

/** The person's cash in the counting window before their newest payment. */
export const windowCash = (p: CashPerson) => {
  const end = Math.max(...p.cash.map((c) => Date.parse(c.paid_at)));
  const start = end - RULES.linkedPaymentWindowDays * DAY_MS;
  return p.cash.filter((c) => Date.parse(c.paid_at) >= start);
};

/** Everyone else, minus people the officer already said are different. */
export function connectionsOf(person: CashPerson, people: CashPerson[], answers: LinkAnswer[]) {
  const own = windowCash(person);
  const end = Math.max(...own.map((c) => Date.parse(c.paid_at)));
  const start = end - RULES.linkedPaymentWindowDays * DAY_MS;
  const strangers = new Set(
    answers.filter((l) => !l.same).flatMap((l) => (person.allIds.includes(l.a) ? [l.b] : person.allIds.includes(l.b) ? [l.a] : [])),
  );
  const others = people
    .filter((o) => o !== person && !o.allIds.some((id) => strangers.has(id)))
    .map((o) => ({ ...o, cash: o.cash.filter((c) => Date.parse(c.paid_at) >= start && Date.parse(c.paid_at) <= end + DAY_MS) }));
  return findConnections(person, own, others);
}

export type Pattern = { person: CashPerson; totalFils: number; payments: number; signals: Signal[]; connectedWith: CashPerson[] };

/** People who paid cash since `from` and stand out, biggest total first. */
export function cashPatterns(people: CashPerson[], answers: LinkAnswer[], from: Date): Pattern[] {
  const recent = people.filter((p) => p.cash.some((c) => Date.parse(c.paid_at) >= from.getTime()));
  return recent
    .map((person) => {
      const cash = windowCash(person);
      const newest = Math.max(...cash.map((c) => Date.parse(c.paid_at)));
      const signals = findSignals({
        payments: cash.map((c) => ({ thisVisit: Date.parse(c.paid_at) === newest, amountFils: c.amount_fils, method: "cash", paidAt: c.paid_at })),
        idExpiryDate: null,
        history: [], // escalated before is not a pattern in the cash
      });
      const connected = connectionsOf(person, people, answers);
      return {
        person,
        totalFils: cash.reduce((s, c) => s + c.amount_fils, 0),
        payments: cash.length,
        signals,
        // Only worth raising here when together they pass the limit.
        connectedWith: connected.overLimitTogether ? connected.found.map((f) => f.person as CashPerson) : [],
      };
    })
    .filter((p) => p.signals.length > 0 || p.connectedWith.length > 0)
    .sort((a, b) => b.totalFils - a.totalFils);
}
