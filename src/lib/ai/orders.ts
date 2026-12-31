// The officer's standing orders and notes, as the investigator uses them on
// every sale. The AI judges whether an order applies; what follows from that is
// code: an order that applies always holds, and an order nobody could judge is
// never dropped silently. Pure: watcher.ts does the saving.
import { z } from "zod";
import { showDate } from "@/app/case/format";
import type { Reading } from "@/lib/ai/investigate";
import { memoryText } from "@/lib/ai/memory-text";
import { describeIssues, when, type AiContext } from "@/lib/ai/tools";
import { formatFils } from "@/lib/cases/money";

// What load_memories (migration 0011) returns.
export const loadedMemoriesSchema = z.array(
  z.object({
    id: z.uuid(),
    kind: z.enum(["ORDER", "NOTE"]),
    text: z.string(),
    kept_at: z.string(),
    kept_by: z.string(),
    settled: z.boolean(), // this order already stopped this very sale
    about: z
      .object({
        name: z.string().nullable(),
        date_of_birth: z.string().nullable(),
        this_customer: z.boolean(),
        officer_said_different_person: z.boolean(),
      })
      .nullable(),
  }),
);
type LoadedMemory = z.infer<typeof loadedMemoriesSchema>[number];

const yesNo = z.preprocess((v) => (v === "true" ? true : v === "false" ? false : v), z.boolean());
const verdictsSchema = z.object({
  verdicts: z
    .array(z.object({ order: z.string().trim().toUpperCase().max(5), applies: yesNo, because: z.string().trim().min(3).max(600) }))
    .min(1)
    .max(20),
});

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const day = (iso: string) => when(iso).split(",")[0];
const plain = (text: string) =>
  text.replace(/\b(?:(?:[Tt]he )?(?:[Ss]tanding )?[Oo]rder )?O\d{1,2}\b/g, (_, at: number) =>
    /(?:^|[.!?]\s+)$/.test(text.slice(0, at)) ? "The standing order" : "the standing order",
  );

/** What orders are usually about, added up by code: the AI misread a card payment as cash. */
export function factsToday(payments: AiContext["payments"]) {
  const today = payments.filter((p) => p.this_visit);
  const days = new Set((today.length > 0 ? today.map((p) => p.paid_at) : []).map(day));
  const sum = (list: AiContext["payments"]) => `AED ${formatFils(list.reduce((s, p) => s + p.amount_fils, 0))}`;
  const earlier = payments.filter((p) => !p.this_visit && days.has(day(p.paid_at)));
  return {
    cash_in_this_visit: sum(today.filter((p) => p.method === "cash")),
    not_cash_in_this_visit: sum(today.filter((p) => p.method !== "cash")),
    cash_in_earlier_visits_on_the_same_day: sum(earlier.filter((p) => p.method === "cash")),
    note: "Card and bank transfer are not cash.",
  };
}

export type Verdicts =
  | { ok: false; fix: string }
  | { ok: true; hold: { ids: string[]; evidence: string } | null; finding: string };

export function standingOrders(memories: LoadedMemory[], payments: AiContext["payments"] = []) {
  const orders = memories.filter((m) => m.kind === "ORDER" && !m.settled).map((m, i) => ({ ...m, ref: `O${i + 1}` }));
  const notes = memories.filter((m) => m.kind === "NOTE");
  const judged = new Map<string, boolean>();
  const quote = (o: LoadedMemory) => `${o.kept_by}'s standing order of ${day(o.kept_at)}: “${memoryText(o)}”`;
  const unjudged = () => orders.filter((o) => !judged.has(o.ref));
  const about = (m: LoadedMemory) =>
    m.about && {
      name: m.about.name,
      born: m.about.date_of_birth && showDate(m.about.date_of_birth),
      is_this_customer: m.about.this_customer,
      ...(m.about.officer_said_different_person
        ? { note: "The officer already said this customer is a different person." }
        : {}),
    };

  return {
    leads:
      orders.length + notes.length === 0
        ? []
        : [{
            lead: `The compliance officer told you ${count(orders.length, "standing order")} to check on every sale and ${count(notes.length, "note")} to keep in mind.`,
            look_closer_with: "recall_orders",
          }],
    unjudged: () => unjudged().map((o) => o.ref),
    /** The officer doesn't know our short names for the orders. */
    clean: (text: string) => (orders.length > 0 ? plain(text) : text),

    recall(): Reading {
      return {
        output: {
          standing_orders: orders.map((o) => ({ order: o.ref, text: memoryText(o), about: about(o) })),
          notes: notes.map((n) => ({ text: memoryText(n), about: about(n) })),
          ...(orders.length ? { facts_added_up_by_code: factsToday(payments), next: "Collect the facts these orders need, then give a verdict on every one with judge_orders." } : {}),
          about_notes: "Background only. A note is never a reason to skip a step, or to call a concern harmless.",
        },
        finding:
          orders.length + notes.length === 0
            ? "Looked in its memory: nothing for this sale."
            : `Recalled ${[orders.length && count(orders.length, "standing order"), notes.length && count(notes.length, "note")].filter(Boolean).join(" and ")}: ` +
              `${[...orders, ...notes].slice(0, 3).map((m) => `“${memoryText(m).slice(0, 150)}”`).join(" ")}`,
      };
    },

    /** All orders in one go. A "yes" holds the sale; a later "no" can't undo it. */
    judge(args: unknown): Verdicts {
      if (orders.length === 0) return { ok: false, fix: "There are no standing orders for this sale. Go on without this tool." };
      const input = verdictsSchema.safeParse(args);
      if (!input.success) return { ok: false, fix: describeIssues(input.error) };
      const said = new Map(input.data.verdicts.map((v) => [v.order, v]));
      const missing = unjudged().filter((o) => !said.has(o.ref));
      if (missing.length > 0) return { ok: false, fix: `Judge every order in one call. Missing: ${missing.map((o) => o.ref).join(", ")}` };

      const applying = orders.filter((o) => said.get(o.ref)?.applies && judged.get(o.ref) !== true);
      for (const o of orders) if (said.has(o.ref)) judged.set(o.ref, said.get(o.ref)!.applies || judged.get(o.ref) === true);
      const reasons = applying.map((o) => `${quote(o)}\n${plain(said.get(o.ref)!.because)}`);
      return {
        ok: true,
        hold: applying.length > 0 ? { ids: applying.map((o) => o.id), evidence: reasons.join("\n").slice(0, 1000) } : null,
        finding:
          applying.length > 0
            ? `Checked ${count(orders.length, "standing order")}: ${applying.map((o) => `“${memoryText(o).slice(0, 200)}”`).join(" and ")} applies.`
            : `Checked ${count(orders.length, "standing order")}: ${orders.length === 1 ? "it doesn't apply" : "none applies"}.`,
      };
    },

    /**
     * The AI finished or broke down without judging some orders. One about this
     * very customer stops the sale by code; for the others the officer reads
     * that they weren't checked.
     */
    leftOver(): { hold: { ids: string[]; evidence: string } | null; finding: string } | null {
      const left = unjudged();
      if (left.length === 0) return null;
      const own = left.filter((o) => o.about?.this_customer);
      for (const o of left) judged.set(o.ref, false);
      return {
        hold:
          own.length > 0
            ? {
                ids: own.map((o) => o.id),
                evidence: `The AI couldn't check this order, and it is about this customer, so Mihak's code paused the sale.\n${own.map(quote).join("\n")}`.slice(0, 1000),
              }
            : null,
        finding: `The AI didn't check ${count(left.length, "standing order")} on this sale: ${left.slice(0, 3).map((o) => `“${memoryText(o).slice(0, 120)}”`).join(" ")}`,
      };
    },
  };
}
