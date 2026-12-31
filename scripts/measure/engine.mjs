// Runs one invented sale through the app's OWN code and the REAL AI, with a
// pretend database in memory: nothing is read from or written to Supabase, no
// email goes out. Used by run.mjs (npm run measure).
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const DB = (globalThis.__mihakMeasure = { rpc: null, alerts: new Set() });
const stub = (code) => ({ url: `data:text/javascript,${encodeURIComponent(code)}`, shortCircuit: true });
registerHooks({
  resolve(name, context, next) {
    if (name === "server-only") return stub("");
    if (name === "@/lib/supabase/server") return stub("export const supabaseAdmin = () => ({ rpc: (n, a) => globalThis.__mihakMeasure.rpc(n, a) })");
    if (name === "@/lib/ai/alerts") return stub("export const alertOfficer = async (id) => void globalThis.__mihakMeasure.alerts.add(id)");
    const ours = context.parentURL?.startsWith(pathToFileURL(`${ROOT}src/`).href);
    const path = name.startsWith("@/") ? `${ROOT}src/${name.slice(2)}` : name.startsWith(".") && ours ? fileURLToPath(new URL(name, context.parentURL)) : null;
    if (!path) return next(name, context);
    const url = pathToFileURL(existsSync(`${path}.ts`) ? `${path}.ts` : path).href;
    return path.endsWith(".json") ? { url, format: "json", importAttributes: { type: "json" }, shortCircuit: true } : next(url, context);
  },
});
const load = (path) => import(pathToFileURL(`${ROOT}src/${path}`).href);
const { prepareChecks } = await load("lib/cases/checks.ts");
const { screenAgainstLists } = await load("lib/screening/lists.ts");
const { watchReview } = await load("lib/ai/watcher.ts");

const DAY = 864e5;
// Noon in Dubai, so "an hour ago" is always the same day.
const NOON = Date.parse(`${new Date(Date.now() + 4 * 36e5).toISOString().slice(0, 10)}T08:00:00Z`);
const at = (daysAgo) => new Date(NOON - daysAgo * DAY).toISOString();
const passport = (p) => ({
  full_name: `${p.given} ${p.family}`.toUpperCase(),
  mrz_name: `${p.family.replaceAll(" ", "<")}<<${p.given.replaceAll(" ", "<")}`.toUpperCase(),
  nationality: p.nationality ?? "UTO",
  date_of_birth: p.born,
  expiry_date: p.expires ?? "2032-06-01",
});
const fils = (aed) => Math.round(aed * 100);

const running = new Map(); // review id -> what the pretend database does for it
DB.rpc = async (name, args) => running.get(args.p_ai_review_id ?? args.p_question_id)(name, args);

/**
 * sale: { customer, today: [[aed, method?]], before?: [[aed, daysAgo]],
 *   visits?: [{ daysAgo, action, review }], others?: [{ ...person, cash: [[aed, daysAgo]], escalated? }],
 *   answers?: { QUESTION: "ANSWER" }, memories?: [{ kind, text, about? }] }
 */
export async function runSale(sale, { connect, answerAfterMs = 2_000 } = {}) {
  const id = randomUUID();
  const { caseId, doc, payments, decision, rule, screening } = ruleOnly(sale);

  // What code decided above is step 1. Step 2: the AI investigates.
  const out = { decision, rule, steps: [], holds: [], opinion: null, failure: null, asked: [] };
  const answers = {
    load_ai_context: () => ({
      case: { id: caseId, opened_at: at(0.01) },
      document: doc,
      decision: { action: decision.action, cdd: decision.cdd, screening: decision.screening, report: decision.report, report_due_date: decision.reportDueDate ?? null, reasons: decision.reasons, rule_result: rule, decided_at: at(0) },
      screening: { outcome: screening.outcome, candidates: screening.candidates },
      payments,
      history: (sale.visits ?? []).map((v) => ({ opened_at: at(v.daysAgo), status: "closed", action: v.action ?? "PROCEED", review: v.review ?? null })),
    }),
    load_connected_customers: () =>
      (sale.others ?? []).map((o) => ({ ...passport(o), escalated: o.escalated ?? false, cash: o.cash.map(([aed, days]) => ({ amount_fils: fils(aed), paid_at: at(days) })) })),
    load_memories: () =>
      (sale.memories ?? []).map((m) => ({
        id: randomUUID(), kind: m.kind, text: m.text, kept_at: at(1), kept_by: "Fatima", settled: false,
        about: m.about ? { name: passport(m.about).full_name, date_of_birth: m.about.born, this_customer: m.about.thisCustomer ?? false, officer_said_different_person: false } : null,
      })),
    log_ai_step: (a) => void out.steps.push({ tool: a.p_tool, why: a.p_why, finding: a.p_finding }),
    ai_ask_cashier: (a) => {
      if (out.asked.length >= 2) return new Error("limit");
      out.asked.push({ code: a.p_question_code, at: Date.now() });
      return id;
    },
    read_ai_answer: () => {
      const q = out.asked.at(-1);
      return Date.now() - q.at < answerAfterMs ? null : (sale.answers?.[q.code] ?? null);
    },
    ai_place_hold: (a) => void out.holds.push({ reason: a.p_reason_code, evidence: a.p_evidence }),
    ai_hold_for_orders: (a) => void out.holds.push({ reason: "STANDING_ORDER", evidence: a.p_evidence }),
    finish_ai_review: (a) => void Object.assign(out, { opinion: a.p_opinion, failure: a.p_failure }),
  };
  running.set(id, async (name, args) => {
    const data = answers[name](args);
    return data instanceof Error ? { data: null, error: { code: "TEST" } } : { data: data ?? null, error: null };
  });

  const started = Date.now();
  await watchReview(id, { ...(connect ? { connect } : {}), answerWaitMs: 8_000 });
  running.delete(id);
  return { ...out, seconds: (Date.now() - started) / 1000, alerted: DB.alerts.delete(id) };
}

/** What code decides on its own: the same function as in the app. */
export function ruleOnly(sale) {
  const caseId = randomUUID();
  const doc = passport(sale.customer);
  const payments = [
    ...(sale.before ?? []).map(([aed, days]) => ({ this_visit: false, amount_fils: fils(aed), method: "cash", paid_at: at(days) })),
    ...sale.today.map(([aed, method = "cash"], i) => ({ this_visit: true, amount_fils: fils(aed), method, paid_at: at((sale.today.length - i) / 1440) })),
  ];
  const checked = prepareChecks(
    {
      case_id: caseId,
      document: { id: randomUUID(), document_type: "passport", ...doc, document_number: "X1234567", mrz_valid: true },
      payments: payments.map((p) => ({ id: randomUUID(), case_id: p.this_visit ? caseId : randomUUID(), amount_fils: p.amount_fils, method: p.method, paid_at: p.paid_at })),
    },
    new Date(NOON),
    screenAgainstLists,
  );
  return { caseId, doc, payments, ...checked };
}
