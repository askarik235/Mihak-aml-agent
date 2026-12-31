// The AI's reading tools. Each gives the AI its data and gives the officer a
// "finding": one plain sentence written by OUR code, so the step list on the
// review page is always true, whatever the AI claims. The case is fixed by our
// code: no tool takes a case or customer id.
import { z } from "zod";
import { findConnections, type OtherCustomer } from "@/lib/ai/connected";
import { standingOrders } from "@/lib/ai/orders";
import { linkedCash, readTools, signalsFor, when, type AiContext } from "@/lib/ai/tools";
import { formatFils } from "@/lib/cases/money";
import { RULES } from "@/lib/rules/config";
import { jaroWinkler } from "@/lib/screening/jaro-winkler";
import { matchTokens } from "@/lib/screening/normalise";
import type { ScreeningInput, ScreeningResult } from "@/lib/screening/screen";

export type Reading = { output: unknown; finding: string };
export const MAX_SEARCHES = 4;

const aed = (fils: number) => `AED ${formatFils(fils)}`;
const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const searchSchema = z.object({ name: z.string().trim().min(3).max(100) });

export function investigation(
  ctx: AiContext,
  others: OtherCustomer[],
  screen: (input: ScreeningInput) => ScreeningResult,
  orders: ReturnType<typeof standingOrders> = standingOrders([]),
) {
  const read = readTools(ctx);
  const signals = signalsFor(ctx);
  const ownCash = linkedCash(ctx);
  const connections = findConnections(ctx.document, ownCash, others);
  const searched = new Set<string>();
  const used = new Set<string>();

  // What code already noticed, each with the tool that looks closer.
  const listed = ctx.screening && ctx.screening.outcome !== "CLEAR";
  const leads = [
    ...signals.map((s) => ({ lead: s.detail, look_closer_with: s.code === "ESCALATED_BEFORE" ? "customer_history" : null })),
    ...(listed ? [{ lead: "The sanctions screening found a similar listed person.", look_closer_with: "get_screening" }] : []),
    ...(connections.found.length > 0
      ? [{
          lead: `${count(connections.found.length, "other customer")} of this shop may be connected to this one.`,
          look_closer_with: "find_connected_customers",
        }]
      : []),
  ];

  const tools: Record<string, (args: unknown) => Reading> = {
    get_case: () => ({
      output: { ...(read.get_case() as object), leads: [...leads, ...orders.leads] },
      finding:
        `Read the case: ${count(ctx.payments.filter((p) => p.this_visit).length, "payment")} today, ` +
        `${aed(ownCash.reduce((s, p) => s + p.amount_fils, 0))} cash in ${RULES.linkedPaymentWindowDays} days. ` +
        (leads.length > 0 ? `${count(leads.length, "lead")} to follow.` : "Nothing unusual at first sight."),
    }),
    recall_orders: () => orders.recall(),
    get_screening: () => {
      const names = (ctx.screening?.candidates ?? []) as { listedName?: string }[];
      return {
        output: read.get_screening(),
        finding: names.length > 0
          ? `Compared the customer with ${count(names.length, "close list entry").replace("entrys", "entries")}: ${names.map((n) => n.listedName).join("; ")}.`.slice(0, 600)
          : "Looked at the screening result: no list entry came close.",
      };
    },
    customer_history: () => {
      const stopped = ctx.history.filter((h) => h.review === "ESCALATED" || h.action === "STOP_AND_ESCALATE").length;
      return {
        output: read.customer_history(),
        finding: ctx.history.length === 0
          ? "Looked for earlier visits: this is the customer's first."
          : `Looked at ${count(ctx.history.length, "earlier visit")}: ${stopped === 0 ? "none" : stopped} stopped or escalated.`,
      };
    },
    // The same screening code as the real check, with another spelling. A
    // result here is a lead for the officer; it never changes the decision.
    search_lists: (args) => {
      const input = searchSchema.safeParse(args);
      if (!input.success || !ctx.document) return { output: { error: "Give a name of 3 to 100 letters." }, finding: "Tried a list search without a usable name." };
      const name = input.data.name.replace(/[^\p{L}\p{M}' -]/gu, " ").replace(/\s+/g, " ").trim().toUpperCase();
      const own = matchTokens(`${ctx.document.full_name} ${(ctx.document.mrz_name ?? "").replaceAll("<", " ")}`);
      if (!matchTokens(name).some((t) => own.some((o) => jaroWinkler(t, o) >= 0.8))) {
        return { output: { error: "Only search spellings of this customer's own name." }, finding: `Didn't search “${name}”: it isn't a spelling of the customer's name.` };
      }
      // Searching a listed person's own spelling always scores 100: it would
      // look like proof and be none.
      const candidates = (ctx.screening?.candidates ?? []) as { listedName?: string; matchedName?: string }[];
      const key = matchTokens(name).sort().join(" ");
      if (candidates.some((c) => [c.listedName, c.matchedName].some((n) => n && matchTokens(n).sort().join(" ") === key))) {
        return { output: { error: "That is the listed person's own spelling, so it proves nothing. Compare the dates and nationality instead." }, finding: `Didn't search “${name}”: that is the listed person's own spelling.` };
      }
      if (!searched.has(name) && searched.size >= MAX_SEARCHES) {
        return { output: { error: `At most ${MAX_SEARCHES} searches. Work with what you have.` }, finding: "Reached the limit for list searches." };
      }
      searched.add(name);
      const r = screen({
        fullName: name,
        dateOfBirth: ctx.document.date_of_birth ?? undefined,
        nationality: ctx.document.nationality ?? undefined,
      });
      return {
        output: { searched: name, outcome: r.outcome, closest_list_entries: r.candidates },
        finding: r.candidates.length > 0
          ? `Searched the lists for “${name}”: closest is ${r.candidates[0].listedName} (score ${Math.round(r.candidates[0].score.total * 100)} of 100).`
          : `Searched the lists for “${name}”: nobody close.`,
      };
    },
    find_connected_customers: () => ({
      output: {
        connected: connections.found.map(({ person, reason, samePersonLikely }) => ({
          name: person.full_name,
          date_of_birth: person.date_of_birth ?? null,
          nationality: person.nationality ?? null,
          why_connected: reason,
          same_person_likely: samePersonLikely,
          escalated_before: person.escalated,
          cash_payments: person.cash.map((p) => ({ amount: aed(p.amount_fils), paid_at: when(p.paid_at) })),
        })),
        together: {
          cash: aed(connections.combinedFils),
          payments: connections.combinedPayments,
          window_days: RULES.linkedPaymentWindowDays,
          reaches_limit_only_together: connections.overLimitTogether,
        },
        note: "The code's cash rule counts one passport at a time, so it does not see this. A shared name or birthday is a lead, not proof.",
      },
      finding: connections.found.length === 0
        ? "Looked for connected customers: none found."
        : `Found ${count(connections.found.length, "possibly connected customer")}: ` +
          `${connections.found.slice(0, 3).map((c) => `${c.person.full_name} (${c.reason})`).join("; ")}. ` +
          `Together: ${aed(connections.combinedFils)} cash in ${count(connections.combinedPayments, "payment")}.`,
    }),
  };

  return {
    signals,
    overLimitTogether: connections.overLimitTogether,
    /** For a hold placed by code when the AI breaks down before looking. */
    splitEvidence:
      `The AI could not finish, so Mihak's code paused this sale. Connected customers together paid ${aed(connections.combinedFils)} ` +
      `cash in ${count(connections.combinedPayments, "payment")} within ${RULES.linkedPaymentWindowDays} days: ` +
      `${connections.found.slice(0, 3).map((c) => `${c.person.full_name} (${c.reason})`).join("; ")}.`,
    toolNames: Object.keys(tools),
    run(name: string, args: unknown): Reading {
      used.add(name);
      return tools[name](args);
    },
    /** Leads code found that the AI hasn't opened yet. */
    unopened(): string[] {
      const needed = ["get_case", ...[...leads, ...orders.leads].map((l) => l.look_closer_with)];
      return [...new Set(needed)].filter((t): t is string => t !== null && !used.has(t));
    },
  };
}
