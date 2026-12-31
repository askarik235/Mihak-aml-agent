// "Ask Mihak": the tools the AI picks from when the officer asks something.
// Every tool returns the data for the AI and a "finding" for the officer: one
// plain sentence written by OUR code, so the step list is true whatever the AI
// claims. The data source is bound to the officer's own shop before the AI
// starts, and the AI only ever sees short names like S1 (a sale) and C1 (a
// customer) that our code hands out: it can't reach anything it wasn't shown.
import { z } from "zod";
import { showDate } from "@/app/case/format";
import { ACTION, ADVICE, HOLD_REASON, METHOD, RISK } from "@/app/labels";
import type { Memory } from "@/lib/ai/memory";
import { cleanMemory, memoryText, type MemoryKind } from "@/lib/ai/memory-text";
import { cashPatterns, connectionsOf, groupPeople, windowCash, type CashPerson, type CashRow, type LinkAnswer } from "@/lib/ai/shop-cash";
import { describeIssues, HOLD_REASONS, when } from "@/lib/ai/tools";
import { formatFils } from "@/lib/cases/money";
import type { QueueItem, Watching } from "@/lib/cases/review";
import type { CustomerHistory, CustomerHit } from "@/lib/customers/customers";
import { dueLabel, type ReportStage } from "@/lib/reports/dpmsr";
import type { ReportItem } from "@/lib/reports/reports";
import { RULES, SIGNALS } from "@/lib/rules/config";
import { dubaiDate } from "@/lib/rules/decide";
import type { ScreeningInput, ScreeningResult } from "@/lib/screening/screen";

export type OpenSale = { caseId: string; customerId: string | null; customer: string | null; openedBy: string; checked: boolean; onHold: boolean };
export type HoldResult = "PLACED" | "ALREADY_ON_HOLD" | "ALREADY_DECIDED" | "NOT_CHECKED_YET" | "NOT_OPEN";

/** Everything the tools can read, already limited to one shop. */
export type ShopData = {
  waiting(): Promise<QueueItem[]>;
  aiAtWork(): Promise<Watching[]>;
  reports(): Promise<ReportItem[]>;
  openSales(): Promise<OpenSale[]>;
  findCustomers(typed: string): Promise<CustomerHit[]>;
  customerOfSale(caseId: string): Promise<string | null>;
  history(customerId: string): Promise<CustomerHistory | null>;
  cash(since: Date): Promise<{ rows: CashRow[]; answers: LinkAnswer[] }>;
  screen(input: ScreeningInput): ScreeningResult;
  hold(caseId: string, reason: string, evidence: string): Promise<HoldResult>;
  memories(): Promise<Memory[]>;
  /** This officer's earlier questions with their answers, newest first. */
  earlier(): Promise<{ askedAt: string; question: string; answer: string }[]>;
  remember(kind: MemoryKind, text: string, customerId: string | null): Promise<"PROPOSED" | "TOO_MANY">;
};

export type Page = "review" | "report" | "customer";
export type AnswerLink = { page: Page; id: string; label: string };
// No finding: nothing new happened, so nothing for the officer's step list.
export type Step = { output: unknown; finding: string | null };

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_VISITS = 8;
const aed = (fils: number) => `AED ${formatFils(fils)}`;
const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const names = (list: (string | null)[]) => {
  const all = [...new Set(list.map((n) => n ?? "a customer without a passport yet"))];
  return all.slice(0, 5).join(", ") + (all.length > 5 ? ` and ${all.length - 5} more` : "");
};
const STAGE: Record<ReportStage, string> = {
  TO_SUBMIT: "to file on goAML",
  OPEN: "the sale isn't finished, so the numbers can still change",
  NOT_SOLD: "the sale didn't go ahead: the officer decides whether to file (not confirmed by an expert yet)",
  SUBMITTED: "filed on goAML",
};
const HELD: Record<Exclude<HoldResult, "PLACED">, string> = {
  ALREADY_ON_HOLD: "it is already on hold",
  ALREADY_DECIDED: "a compliance officer already decided on it",
  NOT_CHECKED_YET: "it has no check yet. The cashier has to run the checks first",
  NOT_OPEN: "it is already finished",
};

// ---------- Passport numbers never go to the AI ----------

const ID_NUMBER = new RegExp(
  [
    "\\b784-?\\d{4}-?\\d{7}-?\\d\\b", // Emirates ID
    "\\b(?!AED)[A-Z]{1,3}\\d{5,9}\\b", // most passports: K1234567
    "\\b\\d{8,9}\\b",
    // Letters and digits mixed, with 4 digits or more: France 15CK12345, Germany
    // C01X00T47. Not amounts (55000AED) and not dates (27DEC2026).
    "\\b(?!AED|\\d+(?:AED|DHS)\\b|\\d{1,2}(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)\\d+\\b)(?=\\d*[A-Z])(?=(?:[A-Z]*\\d){4})[A-Z\\d]{7,9}\\b",
    // Only digits, and short or with a space: could be an amount, so only after "passport".
    "(?<=\\bpassport(?: number| no\\.?)?:? )(?:\\d{2} \\d{6,7}|\\d{6,7})\\b",
  ].join("|"),
  "gi",
);
export const hideNumbers = (text: string) => text.replace(ID_NUMBER, "(ID number hidden)");

/** "Who is K70925513?" -> "Who is [passport 1]?", and the real number to search with. */
export function takeOutNumbers(question: string): { text: string; numbers: string[] } {
  const numbers: string[] = [];
  const text = question.replace(ID_NUMBER, (n) => {
    if (!numbers.includes(n)) numbers.push(n);
    return `[passport ${numbers.indexOf(n) + 1}]`;
  });
  return { text, numbers };
}

// ---------- Short names for sales and customers ----------

export class Refs {
  private ids: Record<"S" | "C", { id: string; name: string | null }[]> = { S: [], C: [] };
  private add(kind: "S" | "C", id: string, name: string | null) {
    const list = this.ids[kind];
    let i = list.findIndex((x) => x.id === id);
    if (i < 0) i = list.push({ id, name }) - 1;
    list[i].name ??= name;
    return `${kind}${i + 1}`;
  }
  sale = (id: string, name: string | null) => this.add("S", id, name);
  customer = (id: string, name: string | null) => this.add("C", id, name);
  get(ref: string): { kind: "S" | "C"; id: string; name: string | null } | null {
    const m = /^([SC])(\d{1,3})$/.exec(ref.trim().toUpperCase());
    const hit = m && this.ids[m[1] as "S" | "C"][Number(m[2]) - 1];
    return hit ? { kind: m[1] as "S" | "C", ...hit } : null;
  }
  /** Refs of ours that ended up in a text for the officer. */
  usedIn = (text: string) => [...new Set(text.match(/\b[SC]\d{1,3}\b/g) ?? [])].filter((r) => this.get(r) !== null);
}

// ---------- The tools ----------

const refInput = z.object({ who: z.string().trim().max(10) });
const findInput = z.object({ name: z.string().trim().min(2).max(100) });
const daysInput = z.object({ days: z.coerce.number().int().min(1).max(90) });
const listInput = z.object({
  name: z.string().trim().min(3).max(100),
  date_of_birth: z.iso.date().optional().catch(undefined),
  nationality: z.string().regex(/^[A-Z]{3}$/).optional().catch(undefined),
});
const holdInput = z.object({
  sale: z.string().trim().max(10),
  reason: z.enum(HOLD_REASONS),
  evidence: z.string().trim().min(10).max(1000),
});
const recallInput = z.object({ about: z.string().trim().max(200).nullish() });
const rememberInput = z.object({
  kind: z.enum(["order", "note"]),
  text: z.string().trim().min(5).max(400),
  about: z.string().trim().max(10).nullish(),
});
const EARLIER_SHOWN = 5;
const NO_REF = { output: { error: "Unknown. Use a sale (like S1) or customer (like C1) from an earlier tool result." }, finding: "Tried to open a record that wasn't in any result." };

export function askTools(data: ShopData, refs: Refs, options: { now: Date; numbers?: string[] }) {
  const { now } = options;
  const today = dubaiDate(now);
  const filesRead = new Set<string>();
  let evidenceSentBack = false;
  let suggestions = 0;
  let cashCache: ReturnType<ShopData["cash"]> | undefined;
  // One wide read, reused: a question often looks at the same cash twice.
  const loadCash = async () => {
    const { rows, answers } = await (cashCache ??= data.cash(new Date(now.getTime() - 120 * DAY_MS)));
    return { people: groupPeople(rows, answers), answers };
  };
  const personOut = (p: CashPerson) => ({
    customer: refs.customer(p.customerId, p.full_name),
    name: p.full_name,
    born: showDate(p.date_of_birth ?? ""),
    cash_payments: windowCash(p).map((c) => ({ amount: aed(c.amount_fils), paid_at: when(c.paid_at) })),
  });
  const reportOut = (r: ReportItem) => ({
    sale: refs.sale(r.caseId, r.customer),
    customer: r.customer,
    cash_total: `AED ${r.totalAed.toLocaleString("en-US")}`,
    state: STAGE[r.stage],
    ...(r.stage === "SUBMITTED" ? {} : { deadline: `${showDate(r.dueDate)}, ${dueLabel(r.dueDate, today)} (deadline not yet confirmed)` }),
  });

  const tools: Record<string, (args: unknown) => Promise<Step>> = {
    todays_work: async () => {
      const [waiting, busy, reports, open] = await Promise.all([data.waiting(), data.aiAtWork(), data.reports(), data.openSales()]);
      const toFile = reports.filter((r) => r.stage === "TO_SUBMIT");
      const undecided = reports.filter((r) => r.stage === "NOT_SOLD");
      const running = open.filter((o) => !waiting.some((w) => w.caseId === o.caseId));
      return {
        output: {
          waiting_for_your_decision: waiting.map((w) => ({
            sale: refs.sale(w.caseId, w.customer),
            customer: w.customer,
            why: w.stop ? "possible listed person, the sale must stop" : w.held ? "the AI put it on hold" : "a name close to a sanctions list entry",
            waiting_since: when(w.decidedAt),
          })),
          cash_reports_to_file: toFile.map(reportOut),
          cash_reports_where_the_sale_did_not_go_ahead: undecided.slice(0, 10).map(reportOut),
          other_open_sales_at_the_counter: running.map((o) => ({
            sale: refs.sale(o.caseId, o.customer),
            customer: o.customer,
            cashier: o.openedBy,
            checked: o.checked,
          })),
          ai_is_investigating_now: busy.map((b) => b.customer),
        },
        finding:
          `Looked at today's work: ${count(waiting.length, "sale")} waiting for a decision${waiting.length ? ` (${names(waiting.map((w) => w.customer))})` : ""}, ` +
          `${count(toFile.length, "cash report")} to file${toFile.length ? ` (${names(toFile.map((r) => r.customer))})` : ""}, ` +
          `${count(running.length, "other open sale")}.`,
      };
    },

    find_customer: async (args) => {
      const input = findInput.safeParse(args);
      if (!input.success) return { output: { error: "Give a name of at least 2 letters." }, finding: "Tried to find a customer without a name." };
      const typed = /passport (\d+)/i.exec(input.data.name);
      const number = typed ? options.numbers?.[Number(typed[1]) - 1] : undefined;
      const hits = (await data.findCustomers(number ?? input.data.name)).slice(0, 10);
      return {
        output: {
          found: hits.map((h) => ({ customer: refs.customer(h.customerId, h.name), name: h.name, nationality: h.nationality, last_seen: when(h.lastSeen) })),
          ...(hits.length === 0 && !number ? { tip: "Nobody has every word in their name. Try one word, or another spelling." } : {}),
        },
        finding: `Searched the customers for ${number ? "that passport number" : `“${input.data.name}”`}: ${hits.length ? `found ${names(hits.map((h) => h.name))}` : "nobody"}.`,
      };
    },

    customer_file: async (args) => {
      const input = refInput.safeParse(args);
      const ref = input.success ? refs.get(input.data.who) : null;
      if (!ref) return NO_REF;
      const id = ref.kind === "C" ? ref.id : await data.customerOfSale(ref.id);
      if (id && filesRead.has(id)) return { output: { note: "You already have this customer's file: see the earlier result." }, finding: null };
      if (id) filesRead.add(id);
      const [h, reports, memories] = await Promise.all([id ? data.history(id) : null, data.reports(), data.memories()]);
      if (!id || !h) return { output: { error: "This sale has no passport yet, so there is no customer file." }, finding: "Opened a sale that has no passport yet." };
      const docs = h.visits.flatMap((v) => v.id_documents.slice(-1));
      const name = docs[0]?.full_name ?? ref.name;
      const person = [id, ...h.links.filter((l) => l.same).map((l) => l.customerId)];
      const told = memories.filter((m) => m.status === "active" && m.about && person.includes(m.about.customerId));
      return {
        output: {
          customer: refs.customer(id, name),
          name,
          born: docs[0] ? showDate(docs[0].date_of_birth) : null,
          passport_valid_until: docs[0] ? showDate(docs[0].expiry_date) : null,
          other_passports: h.links.map((l) => ({
            customer: refs.customer(l.customerId, l.name),
            name: l.name,
            officer_said: l.same
              ? "same person: cash counts together"
              : "a different person: not a red flag any more, whatever an earlier AI opinion says",
            by: h.staff.get(l.by) ?? "an officer",
            on: when(l.at),
          })),
          ...(told.length ? { the_officer_told_you_to_remember: told.map(memoryOut) } : {}),
          visits_newest_first: h.visits.slice(0, MAX_VISITS).map((v) => visitOut(v, name, h.staff, reports)),
          ...(h.visits.length > MAX_VISITS ? { older_visits_not_shown: h.visits.length - MAX_VISITS } : {}),
        },
        finding: `Read the file of ${name}: ${count(h.visits.length, "visit")}, ${count(h.visits.reduce((n, v) => n + v.holds.length, 0), "AI hold")}, ${count(h.links.filter((l) => l.same).length, "other passport")}.`,
      };
    },

    look_for_connections: async (args) => {
      const input = refInput.safeParse(args);
      const ref = input.success ? refs.get(input.data.who) : null;
      if (!ref) return NO_REF;
      const id = ref.kind === "C" ? ref.id : await data.customerOfSale(ref.id);
      const { people, answers } = await loadCash();
      const person = people.find((p) => id !== null && p.allIds.includes(id));
      if (!person) return { output: { note: "This customer paid no cash in the last 120 days, so there is nothing to connect." }, finding: `Looked for people connected to ${ref.name ?? "that customer"}: no recent cash to compare.` };
      const c = connectionsOf(person, people, answers);
      return {
        output: {
          about: { ...personOut(person), passports_counted: person.allIds.length },
          connected: c.found.map((f) => ({ ...personOut(f.person as CashPerson), why_connected: f.reason, probably_the_same_person: f.samePersonLikely })),
          together: { cash: aed(c.combinedFils), payments: c.combinedPayments, within_days: RULES.linkedPaymentWindowDays, over_the_limit_only_together: c.overLimitTogether },
          note: "A shared name or birthday is a lead, not proof. Only the officer can say that two passports are one person, on the review page of an open sale.",
        },
        finding: c.found.length
          ? `Found ${count(c.found.length, "possibly connected customer")} for ${person.full_name}: ${names(c.found.map((f) => f.person.full_name))}. Together ${aed(c.combinedFils)} cash.`
          : `Looked for people connected to ${person.full_name}: nobody.`,
      };
    },

    cash_patterns: async (args) => {
      const input = daysInput.safeParse(args);
      if (!input.success) return { output: { error: "Give days as a whole number from 1 to 90." }, finding: "Tried to look at the cash without a usable period." };
      const { days } = input.data;
      const from = new Date(now.getTime() - days * DAY_MS);
      const { people, answers } = await loadCash();
      const inPeriod = people.map((p) => p.cash.filter((c) => Date.parse(c.paid_at) >= from.getTime())).filter((c) => c.length > 0);
      const payments = inPeriod.flat();
      const total = payments.reduce((s, c) => s + c.amount_fils, 0);
      const found = cashPatterns(people, answers, from);
      return {
        output: {
          period: `last ${count(days, "day")}`,
          all_cash: { total: aed(total), payments: payments.length, customers: inPeriod.length },
          just_under_the_limit: found.filter((f) => f.signals.some((s) => s.code === "NEAR_THRESHOLD")).map((f) => f.person.full_name),
          just_under_means: `from ${aed(RULES.cashThresholdAed * SIGNALS.nearThresholdShare * 100)} up to the limit of ${aed(RULES.cashThresholdAed * 100)}`,
          stands_out: found.slice(0, 15).map((f) => ({
            ...personOut(f.person),
            total_cash: aed(f.totalFils),
            escalated_before: f.person.escalated,
            what_code_noticed: f.signals.map((s) => s.detail),
            ...(f.connectedWith.length
              ? { over_the_limit_together_with: f.connectedWith.map((p) => ({ customer: refs.customer(p.customerId, p.full_name), name: p.full_name })) }
              : {}),
          })),
          note: `Totals per person count ${RULES.linkedPaymentWindowDays} days back from their newest payment. Unusual is not the same as wrong.`,
        },
        finding: `Went through the cash of the last ${count(days, "day")}: ${aed(total)} in ${count(payments.length, "payment")}. ${found.length ? `Stands out: ${names(found.map((f) => f.person.full_name))}.` : "Nobody stands out."}`,
      };
    },

    check_sanctions_lists: async (args) => {
      const input = listInput.safeParse(args);
      if (!input.success) return { output: { error: "Give a name of 3 to 100 letters." }, finding: "Tried a list search without a usable name." };
      const r = data.screen({ fullName: input.data.name, dateOfBirth: input.data.date_of_birth, nationality: input.data.nationality });
      const top = r.candidates[0];
      return {
        output: { searched: input.data, outcome: r.outcome.replace("_", " ").toLowerCase(), closest_list_entries: r.candidates, lists: "UN list and UAE local list" },
        finding: top
          ? `Searched the sanctions lists for “${input.data.name}”: closest is ${top.listedName} (score ${Math.round(top.score.total * 100)} of 100).`
          : `Searched the sanctions lists for “${input.data.name}”: nobody close.`,
      };
    },

    hold_sale: async (args) => {
      const input = holdInput.safeParse(args);
      if (!input.success) return { output: { placed: false, fix: describeIssues(input.error) }, finding: "Tried to place a hold with details missing." };
      const ref = refs.get(input.data.sale);
      if (ref?.kind !== "S") return { output: { placed: false, fix: "sale: use a sale like S1 from an earlier result" }, finding: "Tried to hold a sale that wasn't in any result." };
      const used = refs.usedIn(input.data.evidence);
      if (used.length && !evidenceSentBack) {
        evidenceSentBack = true;
        return { output: { placed: false, fix: `The officer reads the evidence and doesn't know ${used.join(", ")}. Say it without them, then try again.` }, finding: null };
      }
      const result = await data.hold(ref.id, input.data.reason, cleanText(input.data.evidence, refs));
      filesRead.clear(); // the file has changed: it may be read again
      const whose = ref.name ? `${ref.name}'s sale` : "the sale";
      return result === "PLACED"
        ? { output: { placed: true, note: "The sale is paused until a compliance officer reviews it." }, finding: `Put ${whose} on hold: ${HOLD_REASON[input.data.reason].toLowerCase()}.` }
        : { output: { placed: false, reason: `Not placed: ${HELD[result]}.` }, finding: `Didn't hold ${whose}: ${HELD[result]}.` };
    },

    // Everything kept, and what this officer talked about before. The words of
    // the search only choose which earlier conversations come along.
    recall_memory: async (args) => {
      const about = recallInput.safeParse(args).data?.about ?? "";
      const [memories, earlier] = await Promise.all([data.memories(), data.earlier()]);
      const of = (kind: MemoryKind) => memories.filter((m) => m.status === "active" && m.kind === kind);
      const words = [...new Set(about.toLowerCase().match(/\p{L}{3,}/gu) ?? [])];
      const score = (text: string) => words.filter((w) => text.toLowerCase().includes(w)).length;
      const found = earlier
        .map((e) => ({ e, score: score(`${e.question} ${e.answer}`) }))
        .filter((x) => words.length === 0 || x.score > 0)
        .sort((a, b) => b.score - a.score) // stable: the newest first among equals
        .slice(0, EARLIER_SHOWN)
        .map((x) => x.e);
      const orders = of("ORDER");
      const notes = of("NOTE");
      return {
        output: {
          standing_orders: orders.map(memoryOut),
          notes: notes.map(memoryOut),
          suggested_but_not_kept_yet: memories.filter((m) => m.status === "proposed").slice(0, 5).map((m) => memoryText(m)),
          earlier_conversations: found.map((e) => ({ when: when(e.askedAt), officer_asked: e.question, you_answered: e.answer.slice(0, 500) })),
          note: "Earlier answers were true then. Look again if it matters now. To change or stop an order, the officer uses the page Mihak's memory: you can't.",
        },
        finding: `Looked in its memory: ${count(orders.length, "standing order")}, ${count(notes.length, "note")}, ${count(found.length, "earlier conversation")}${words.length ? ` about “${about.slice(0, 80)}”` : ""}.`,
      };
    },

    remember: async (args) => {
      const input = rememberInput.safeParse(args);
      if (!input.success) return { output: { suggested: false, fix: describeIssues(input.error) }, finding: null };
      const kind: MemoryKind = input.data.kind === "order" ? "ORDER" : "NOTE";
      const ref = input.data.about ? refs.get(input.data.about) : null;
      if (input.data.about && !ref) return { output: { suggested: false, fix: "about: use a customer like C1 from an earlier result, or leave it out" }, finding: null };
      const customerId = !ref ? null : ref.kind === "C" ? ref.id : await data.customerOfSale(ref.id);
      const text = cleanMemory(kind, cleanText(input.data.text, refs));
      // The investigator never sees passport numbers, so it couldn't follow one.
      if (/\[?passport \d+\]?|ID number hidden/i.test(text)) {
        return { output: { suggested: false, fix: "No passport numbers. Find the customer with find_customer, name them in the text and give them as about" }, finding: null };
      }
      if (text.length < 5 || text.length > 300) return { output: { suggested: false, fix: "text: 5 to 300 characters" }, finding: null };
      const same = (await data.memories()).find((m) => m.status === "active" && m.kind === kind && m.text.toLowerCase() === text.toLowerCase());
      if (same) return { output: { suggested: false, reason: "You already keep exactly this in memory." }, finding: `Already in memory: “${memoryText(same)}”` };
      if ((await data.remember(kind, text, customerId)) === "TOO_MANY") {
        return { output: { suggested: false, reason: "At most 3 things to remember per question." }, finding: null };
      }
      suggestions += 1;
      return {
        output: {
          suggested: true,
          the_officer_sees: memoryText({ kind, text }),
          note: "It is only a suggestion. It starts when the officer presses Keep, right under your answer. Say that, and don't say that it is saved.",
        },
        finding: `Suggested a ${kind === "ORDER" ? "standing order" : "note"}: “${memoryText({ kind, text })}”`,
      };
    },
  };

  function memoryOut(m: Memory) {
    return {
      text: memoryText(m),
      ...(m.about ? { about: { customer: refs.customer(m.about.customerId, m.about.name), name: m.about.name } } : {}),
      kept_by: m.kept?.by,
      since: m.kept && when(m.kept.at),
      ...(m.kind === "ORDER"
        ? { sales_it_stopped: m.stopped.slice(0, 5).map((s) => ({ sale: refs.sale(s.caseId, s.customer), customer: s.customer, on: when(s.at) })) }
        : {}),
    };
  }

  function visitOut(v: CustomerHistory["visits"][number], name: string | null, staff: CustomerHistory["staff"], reports: ReportItem[]) {
    const d = v.decisions.at(-1);
    // The AI may have looked at an earlier check than the newest one.
    const ai = v.decisions.flatMap((x) => (x.ai_reviews?.status === "done" ? [x.ai_reviews] : [])).at(-1);
    const review = v.decisions.flatMap((x) => x.reviews).at(-1);
    const report = reports.find((r) => r.caseId === v.id);
    return {
      sale: refs.sale(v.id, name),
      opened: when(v.opened_at),
      state: v.status === "open" ? "open at the counter" : "finished",
      payments: v.payments.map((p) => `${aed(p.amount_fils)} ${METHOD[p.method]}, ${when(p.paid_at)}${p.voided_at ? " (cancelled)" : ""}`),
      code_decided: d
        ? {
            result: ACTION[d.action],
            sanctions_check: d.screening.replace("_", " ").toLowerCase(),
            cash_counted: `AED ${d.rule_result.linked_cash_total_aed.toLocaleString("en-US")} in ${count(d.rule_result.linked_payment_count, "payment")}`,
          }
        : "not checked yet",
      ai_opinion: ai?.risk && ai.recommendation ? { risk: RISK[ai.risk], advice: ADVICE[ai.recommendation], summary: ai.summary } : null,
      ai_holds: v.holds.map((x) => ({
        reason: HOLD_REASON[x.reason_code] ?? "other",
        evidence: x.evidence,
        placed: when(x.placed_at),
        state: x.resolution ? `ended: ${x.resolution.toLowerCase()} by an officer` : "still pausing the sale",
      })),
      officer_decision: review
        ? { decision: review.disposition.toLowerCase(), reason: review.reason, by: staff.get(review.reviewer_id) ?? "an officer", on: when(review.created_at) }
        : null,
      cash_report: report ? reportOut(report) : "not needed",
    };
  }

  return {
    toolNames: Object.keys(tools),
    suggestions: () => suggestions,
    run: async (name: string, args: unknown): Promise<Step> => {
      const step = await tools[name](args);
      // Whatever a text in the records may hold, no ID number leaves with it.
      return { output: JSON.parse(hideNumbers(JSON.stringify(step.output))), finding: step.finding?.slice(0, 600) ?? null };
    },
  };
}

// ---------- The answer ----------

export const answerInput = z.object({
  answer: z.string().trim().min(1).max(3000),
  draft: z.string().trim().max(2000).nullish(),
  draft_for: z.enum(["officer", "customer"]).nullish(),
  links: z.array(z.object({ ref: z.string().max(10), page: z.enum(["review", "report", "customer"]) })).max(8).nullish(),
});

// No tipping-off: the only words Mihak ever has for a customer, whatever is
// asked and whatever the AI wrote.
export const FOR_CUSTOMER = "We need a few minutes to complete a standard check.";
const GREETING = /^\W*(?:dear|hello|hi|good (?:morning|afternoon|evening))\b/i;
const MESSAGE = /\b(?:dear|hello|hi) [A-Z]|message to (?:send|the customer)[^.\n]*:/i;

export function safeDraft(draft: string, draftFor: "officer" | "customer" | null | undefined): string {
  return draft && (draftFor === "customer" || GREETING.test(draft)) ? FOR_CUSTOMER : draft;
}

const DID = /\bI(?:'ve| have|'m| am)? (?:now |just |already )?(?:put|placed|paused|held|holding|stopped)\b/i;
const NEVER = /\bI(?:'ve| have)? (?:now |just |already )?(?:cleared|released|approved|filed|submitted|linked|escalated)\b/i;
// Only the officer's "Keep" saves something, so these are never true.
const SAVED = /\bI(?:'ve| have)? (?:now |just |already )?(?:saved|remembered|noted|memori[sz]ed|set up)\b|\b(?:order|note|rule) (?:is|has been) (?:now )?(?:active|saved|set up|in place)\b/i;
const WILL = /\bI(?:'ll| will) (?:now )?(?:remember|keep (?:that|this|it) in mind|watch|keep an eye)\b/i;
const CODE = /\b[A-Z]{2,}(?:_[A-Z]+)+\b/;

/** What is wrong with the AI's texts, in words it can act on. Empty: fine. */
export function problemsWith(answer: string, draft: string, refs: Refs, holds: number, suggestions = 0): string[] {
  const used = refs.usedIn(`${answer} ${draft}`);
  return [
    ...(used.length ? [`Don't write ${used.join(", ")}: use the customer's name instead`] : []),
    ...(MESSAGE.test(answer.replaceAll(FOR_CUSTOMER, ""))
      ? [`Don't write a message to a customer in the answer. The only words for a customer are: "${FOR_CUSTOMER}"`]
      : []),
    ...(CODE.test(`${answer} ${draft}`) ? ["Use everyday words instead of codes in capital letters"] : []),
    // Not the draft: that is written in the officer's own voice.
    ...(claimsWrong(answer, holds)
      ? ["You say you did something you didn't do. You can only place holds, with hold_sale; everything else is the officer's to do"]
      : []),
    ...(claimsSaved(answer, suggestions)
      ? [suggestions > 0
          ? "It isn't saved yet: say that it starts when the officer presses Keep under your answer"
          : "You didn't suggest anything to remember. Use the remember tool first, or don't say that you will"]
      : []),
  ];
}
const claimsWrong = (answer: string, holds: number) => NEVER.test(answer) || (holds === 0 && DID.test(answer));

const claimsSaved = (answer: string, suggestions: number) => SAVED.test(answer) || (suggestions === 0 && WILL.test(answer));

/** Plain text: our short names become real ones, no markdown, no ID numbers. */
export function cleanText(text: string, refs: Refs): string {
  let t = text.replace(/\*\*|^#+ /gm, "");
  for (const r of refs.usedIn(t)) {
    t = t.replace(new RegExp(`\\s*\\(${r}\\)`, "g"), "").replace(new RegExp(`\\b${r}\\b`, "g"), refs.get(r)?.name ?? "this record");
  }
  return hideNumbers(t).trim();
}

/** "[passport 1]" becomes what the officer typed. Last step: the number stays with us. */
export const putNumbersBack = (text: string, numbers: string[]) =>
  text.replace(/\[?passport (\d+)\]?/gi, (all, n) => (numbers[Number(n) - 1] ? `passport ${numbers[Number(n) - 1]}` : all));

/** The last safety net: a false claim the AI didn't take back gets corrected by code. */
export function cleanAnswer(text: string, refs: Refs, holds: number, suggestions = 0): string {
  const note = !claimsWrong(text, holds)
    ? ""
    : holds === 0
      ? "\n\nNote from Mihak: the AI changed nothing in your records."
      : "\n\nNote from Mihak: the AI only placed a hold. Nothing else was changed.";
  const memory = !claimsSaved(text, suggestions)
    ? ""
    : suggestions > 0
      ? "\n\nNote from Mihak: this starts only when you press Keep below."
      : "\n\nNote from Mihak: nothing was saved in the memory.";
  return cleanText(text, refs).slice(0, 3700) + note + memory;
}

/** The AI's links -> real pages. Only records our code showed it, no duplicates. */
export async function resolveLinks(
  links: { ref: string; page: Page }[],
  refs: Refs,
  customerOfSale: (caseId: string) => Promise<string | null>,
): Promise<AnswerLink[]> {
  const out = new Map<string, AnswerLink>();
  for (const l of links) {
    const ref = refs.get(l.ref);
    if (!ref) continue;
    // A customer has no review or report page of their own: open their file.
    const page: Page = ref.kind === "C" ? "customer" : l.page;
    const id = page === "customer" && ref.kind === "S" ? await customerOfSale(ref.id) : ref.id;
    if (id) out.set(`${page} ${id}`, { page, id, label: ref.name ?? "this sale" });
  }
  return [...out.values()].slice(0, 6);
}
