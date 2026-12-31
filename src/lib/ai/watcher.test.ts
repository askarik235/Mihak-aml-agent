import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SocketLike } from "@/lib/ai/session";

// Fake database: answers each function by name, remembers what was sent.
const fake = vi.hoisted(() => ({
  calls: [] as { name: string; args: Record<string, unknown> }[],
  answers: {} as Record<string, { data?: unknown; error: { code: string } | null }>,
  cashierSays: [] as (string | null)[],
  env: { NAPSTER_API_KEY: "x".repeat(30), NAPSTER_AGENT_ID: "agent_1" } as object | null,
  alerts: [] as string[][],
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({
  supabaseAdmin: () => ({
    rpc: async (name: string, args: Record<string, unknown>) => {
      fake.calls.push({ name, args });
      if (name === "read_ai_answer") return { data: fake.cashierSays.shift() ?? null, error: null };
      return fake.answers[name] ?? { data: null, error: null };
    },
  }),
}));
vi.mock("@/lib/env", () => ({ aiEnv: () => fake.env }));
vi.mock("@/lib/ai/alerts", () => ({
  alertOfficer: async (...args: string[]) => void fake.alerts.push(args),
}));

import { startAiReview, watchReview } from "@/lib/ai/watcher";

const REVIEW = "00000000-0000-4000-8000-00000000a1a1";
const CASE = "00000000-0000-4000-8000-000000000001";
const context = (action = "PROCEED") => ({
  case: { id: CASE, opened_at: "2026-12-22T08:00:00Z" },
  document: { full_name: "AMINA HASSAN", mrz_name: "HASSAN<<AMINA", nationality: "UTO", date_of_birth: "1990-01-01", expiry_date: "2031-01-01" },
  decision: { action, cdd: "OK", screening: "CLEAR", report: "NOT_REQUIRED", report_due_date: null, reasons: [], rule_result: { linked_cash_total_aed: 54000 }, decided_at: "2026-12-22T09:00:00Z" },
  screening: { outcome: "CLEAR", candidates: [] },
  payments: [
    { this_visit: false, amount_fils: 3_000_000, method: "cash", paid_at: "2026-12-15T09:00:00Z" },
    { this_visit: true, amount_fils: 2_400_000, method: "cash", paid_at: "2026-12-22T09:00:00Z" },
  ],
  history: [],
});

// Plays the agent: on our first message, makes the given tool calls in order
// and hands back each answer.
function scriptedAgent(calls: [string, unknown][], answers: unknown[], impatient = false): () => Promise<SocketLike> {
  return async () => {
    const listeners: Record<string, ((e: { data?: unknown }) => void)[]> = {};
    const emit = (type: string, msg?: object) =>
      listeners[type]?.forEach((fn) => fn({ data: msg && JSON.stringify(msg) }));
    let next = 0;
    let started = 0; // our first message is the start, later ones are news
    const socket: SocketLike = {
      addEventListener: (type, fn) => void (listeners[type] ??= []).push(fn),
      close: () => {},
      send: (raw) => {
        const msg = JSON.parse(raw);
        if (msg.type === "send_function_output") answers.push(msg.data.output);
        if (msg.type === "send_message" && started++ > 0) answers.push(msg.data.text);
        if (msg.data.output?.asked && !impatient) return; // waits for the answer
        if (msg.data.output?.saved === false && msg.data.output.reason) return; // told to wait
        if (next < calls.length && (msg.type === "send_message" || msg.type === "send_function_output")) {
          const [name, args] = calls[next];
          next += 1;
          setTimeout(() => emit("message", { event: "function_implicitly_called", data: { call_id: `c${next}`, name, arguments: args } }));
        }
      },
    };
    setTimeout(() => emit("message", { event: "avatar_state_changed", data: { state: "ready" } }));
    return socket;
  };
}

const opinion = {
  risk: "high",
  recommendation: "escalate",
  summary: "Two cash payments total AED 54,000 within a week.",
  evidence: ["AED 30,000 on 15 Dec", "AED 24,000 on 22 Dec"],
  draft_note: "Possible structuring; ask for source of funds.",
};

beforeEach(() => {
  fake.calls = [];
  fake.alerts = [];
  fake.env = { NAPSTER_API_KEY: "x".repeat(30), NAPSTER_AGENT_ID: "agent_1" };
  fake.answers = {
    start_ai_review: { data: REVIEW, error: null },
    load_ai_context: { data: context(), error: null },
    load_connected_customers: { data: [], error: null },
    load_memories: { data: [], error: null },
    ai_ask_cashier: { data: "q-1", error: null },
  };
  fake.cashierSays = [];
});

const run = (calls: [string, unknown][], answers: unknown[] = [], impatient = false) =>
  watchReview(REVIEW, { connect: scriptedAgent(calls, answers, impatient), answerWaitMs: 400, pollMs: 5 });
const steps = () =>
  fake.calls.filter((c) => c.name === "log_ai_step").map((c) => `${c.args.p_tool}: ${c.args.p_finding}`);
const saved = () => fake.calls.find((c) => c.name === "finish_ai_review")?.args.p_opinion;
const low = { ...opinion, risk: "low", recommendation: "proceed" };

describe("watchReview", () => {
  it("holds a split sale by code when the AI breaks down half way", async () => {
    const twin = { full_name: "AMINAH HASSAN", mrz_name: "HASSAN<<AMINAH", date_of_birth: "1990-01-01", nationality: "UTO", escalated: false, cash: [{ amount_fils: 2_900_000, paid_at: "2026-12-21T09:00:00Z" }] };
    fake.answers.load_connected_customers = { data: [twin], error: null };
    const dies = async () => {
      throw new Error("Napster connection failed: 503");
    };
    await watchReview(REVIEW, { connect: dies });
    const names = fake.calls.map((c) => c.name);
    // The hold comes first: a finished review can't place one any more.
    expect(names.indexOf("ai_place_hold")).toBeLessThan(names.indexOf("finish_ai_review"));
    expect(fake.calls.find((c) => c.name === "ai_place_hold")?.args.p_evidence).toContain("AMINAH HASSAN");
    expect(fake.alerts).toEqual([[REVIEW, CASE]]);

    fake.calls = [];
    fake.answers.load_connected_customers = { data: [], error: null };
    await watchReview(REVIEW, { connect: dies });
    expect(fake.calls.some((c) => c.name === "ai_place_hold")).toBe(false);
  });

  it("investigates, holds, gives its opinion and alerts the officer", async () => {
    const answers: unknown[] = [];
    await run(
      [
        ["get_case", { why: "See what was bought" }],
        ["place_hold", { reason_code: "STRUCTURING", evidence: "short" }], // too short: gets fixed
        ["place_hold", { reason_code: "STRUCTURING", evidence: "Two cash payments total AED 54,000 in 7 days." }],
        ["submit_opinion", opinion],
      ],
      answers,
    );
    expect(answers[0]).toMatchObject({ leads: [{ lead: expect.stringContaining("just under"), look_closer_with: null }] });
    expect(answers[1]).toEqual({ placed: false, fix: "evidence" });
    expect(answers[2]).toMatchObject({ placed: true });
    expect(answers[3]).toEqual({ saved: true });
    // The case comes from our code, never from the AI.
    const hold = fake.calls.filter((c) => c.name === "ai_place_hold");
    expect(hold.map((c) => c.args)).toEqual([{ p_ai_review_id: REVIEW, p_reason_code: "STRUCTURING", p_evidence: expect.any(String) }]);
    expect(saved()).toEqual(opinion);
    expect(fake.alerts).toEqual([[REVIEW, CASE]]);
    // The officer sees every step, with the AI's reason where it gave one.
    expect(steps()).toEqual([
      "get_case: Read the case: 1 payment today, AED 54,000.00 cash in 30 days. 1 lead to follow.",
      "place_hold: Put the sale on hold for the compliance officer.",
      "submit_opinion: Gave its opinion: high risk.",
    ]);
    expect(fake.calls.find((c) => c.name === "log_ai_step")?.args.p_why).toBe("See what was bought");
  });

  it("asks the cashier, waits, and goes on with the answer", async () => {
    fake.cashierSays = [null, null, "OTHER"];
    const answers: unknown[] = [];
    await run([["get_case", {}], ["ask_cashier", { question: "WHO_ARE_YOU" }], ["ask_cashier", { question: "PURCHASE_FOR" }], ["submit_opinion", low]], answers);
    expect(answers[1]).toEqual({ asked: false, fix: "question" });
    expect(answers[2]).toMatchObject({ asked: true }); // at once: Napster gives a tool 10 seconds
    expect(answers[3]).toContain('The cashier answered: "For someone else"');
    expect(steps()).toContain("cashier_answer: The cashier answered: For someone else.");
    expect(saved()).toMatchObject({ risk: "low" });
  });

  it("stops waiting for a cashier who doesn't answer, and closes the question", async () => {
    const answers: unknown[] = [];
    await run([["get_case", {}], ["ask_cashier", { question: "PHOTO_MATCH" }], ["submit_opinion", low]], answers);
    expect(answers[2]).toContain("did not answer in time");
    const reads = fake.calls.filter((c) => c.name === "read_ai_answer").map((c) => c.args.p_close);
    expect(reads.at(-1)).toBe(true);
    expect(reads.slice(0, -1)).not.toContain(true);
    expect(saved()).toMatchObject({ risk: "low" });
  });

  it("can't decide anything while the cashier's answer is still coming", async () => {
    fake.cashierSays = [null, null, null, "YES"];
    const answers: unknown[] = [];
    const hold = ["place_hold", { reason_code: "STRUCTURING", evidence: "Two cash payments in 7 days." }] as [string, unknown];
    await run([["get_case", {}], ["ask_cashier", { question: "PHOTO_MATCH" }], hold, ["submit_opinion", low], ["submit_opinion", low]], answers, true);
    const refused = answers.filter((a) => JSON.stringify(a).includes("still coming"));
    expect(refused).toHaveLength(2);
    expect(answers.at(-1)).toEqual({ saved: true });
    expect(fake.calls.some((c) => c.name === "ai_place_hold")).toBe(false);
  });

  it("sends an opinion back once when a lead was never opened", async () => {
    fake.answers.load_ai_context = { data: { ...context("PAUSE_FOR_REVIEW"), screening: { outcome: "POSSIBLE_MATCH", candidates: [{ listedName: "SOMEONE" }] } }, error: null };
    const answers: unknown[] = [];
    await run([["get_case", {}], ["submit_opinion", opinion], ["get_screening", {}], ["submit_opinion", opinion]], answers);
    expect(answers[1]).toEqual({ saved: false, fix: "Not finished: first use get_screening, then submit again." });
    expect(answers[3]).toEqual({ saved: true });
  });

  it("never lets a possible sanctions match be called low risk", async () => {
    const c = context("PAUSE_FOR_REVIEW");
    fake.answers.load_ai_context = { data: { ...c, decision: { ...c.decision, screening: "POSSIBLE_MATCH" } }, error: null };
    const answers: unknown[] = [];
    await run([["get_case", {}], ["submit_opinion", low], ["submit_opinion", low]], answers); // it insists
    expect(answers[1]).toMatchObject({ saved: false, fix: expect.stringContaining('risk "medium"') });
    expect(saved()).toMatchObject({ risk: "medium", recommendation: "review" });
    expect(steps().at(-1)).toContain("Mihak's code raised it to medium risk, because there is a possible sanctions match");
  });

  const order = (n: number, about: object | null = null) => ({
    id: `00000000-0000-4000-8000-0000000000e${n}`, kind: "ORDER", text: `condition ${n} is met`, kept_at: "2026-12-25T08:00:00Z",
    kept_by: "Fatima", settled: false, about,
  });
  const nadia = { name: "NADIA FALCONER", date_of_birth: "1988-09-17", this_customer: true, officer_said_different_person: false };
  const orderHolds = () => fake.calls.filter((c) => c.name === "ai_hold_for_orders").map((c) => c.args);

  it("holds when the AI says a standing order applies, and tells the officer", async () => {
    fake.answers.load_memories = { data: [order(1), order(2)], error: null };
    const answers: unknown[] = [];
    const yes = { order: "O1", applies: true, because: "O1 is met: paid twice today." };
    await run(
      [
        ["get_case", {}], ["submit_opinion", low], // no verdict yet: sent back
        ["recall_orders", {}],
        ["judge_orders", { verdicts: [yes] }], // O2 forgotten: sent back
        ["judge_orders", { verdicts: [yes, { order: "O2", applies: "false", because: "Not met." }] }],
        ["submit_opinion", { ...low, summary: "Held because of order O1." }], ["submit_opinion", { ...low, summary: "Held because of order O1." }],
      ],
      answers,
    );
    // Code adds up the facts: 24,000 of today's cash, the rest was last week.
    expect(answers[2]).toMatchObject({ facts_added_up_by_code: { cash_in_this_visit: "AED 24,000.00", not_cash_in_this_visit: "AED 0.00", cash_in_earlier_visits_on_the_same_day: "AED 0.00" } });
    expect(answers[1]).toMatchObject({ saved: false, fix: expect.stringContaining("recall_orders") });
    expect(answers[3]).toMatchObject({ saved: false, fix: expect.stringContaining("Missing: O2") });
    expect(answers[4]).toMatchObject({ saved: true, sale_on_hold: true });
    expect(orderHolds()).toEqual([{
      p_ai_review_id: REVIEW, p_memory_ids: [order(1).id],
      p_evidence: "Fatima's standing order of 25 Dec 2026: “Hold the sale if condition 1 is met.”\nThe standing order is met: paid twice today.",
    }]);
    // A held sale can't be called low risk.
    expect(saved()).toMatchObject({ risk: "medium", recommendation: "review", summary: "Held because of the standing order." });
    expect(fake.alerts).toEqual([[REVIEW, CASE]]);
  });

  it("doesn't hold when no order applies, or the order already stopped this sale", async () => {
    fake.answers.load_memories = { data: [order(1), { ...order(2), settled: true }], error: null };
    const answers: unknown[] = [];
    await run([["get_case", {}], ["recall_orders", {}], ["judge_orders", { verdicts: [{ order: "O1", applies: false, because: "Not met." }] }], ["submit_opinion", low]], answers);
    expect(JSON.stringify(answers[1])).not.toContain("condition 2");
    expect(answers[3]).toEqual({ saved: true });
    expect(orderHolds()).toEqual([]);
    expect(fake.alerts).toEqual([]);
  });

  it("never drops an order silently when the AI breaks down or won't judge it", async () => {
    fake.answers.load_memories = { data: [order(1), order(2, nadia)], error: null };
    await watchReview(REVIEW, { connect: async () => { throw new Error("503"); } });
    // The order about this very customer stops the sale; the other one is reported.
    expect(orderHolds()).toEqual([{ p_ai_review_id: REVIEW, p_memory_ids: [order(2).id], p_evidence: expect.stringContaining("Mihak's code paused the sale") }]);
    expect(steps()[0]).toContain("The AI didn't check 2 standing orders");
    const names = fake.calls.map((c) => c.name);
    expect(names.indexOf("ai_hold_for_orders")).toBeLessThan(names.indexOf("finish_ai_review"));
    expect(fake.alerts).toEqual([[REVIEW, CASE]]);

    fake.calls = [];
    await run([["get_case", {}], ["recall_orders", {}], ["submit_opinion", low], ["submit_opinion", low], ["submit_opinion", low]]);
    expect(orderHolds()).toHaveLength(1);
    expect(saved()).toMatchObject({ risk: "medium" });
  });

  it("doesn't alert when the code proceeded and the AI saw nothing", async () => {
    await run([["get_case", {}], ["submit_opinion", low]]);
    expect(fake.alerts).toEqual([]);
  });

  it("starts once per check", async () => {
    expect(await startAiReview("d")).toBe(REVIEW);
    expect(fake.calls[0]).toMatchObject({ name: "start_ai_review", args: { p_model: "napster:gpt-5.4-mini", p_prompt_version: "investigator-v5" } });
    fake.answers.start_ai_review = { data: null, error: null };
    expect(await startAiReview("d")).toBeNull();
  });

  it("retries once when Napster says too many requests, then gives up", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 429, headers: { "retry-after": "0.01" } }));
    vi.stubGlobal("fetch", fetchMock);
    await watchReview(REVIEW);
    vi.unstubAllGlobals();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fake.calls.at(-1)).toMatchObject({ name: "finish_ai_review", args: { p_status: "failed", p_failure: "error" } });
  });

  it("records 'not_configured' without Napster settings", async () => {
    fake.env = null;
    await watchReview(REVIEW);
    expect(fake.calls[0]).toMatchObject({ name: "finish_ai_review", args: { p_status: "failed", p_failure: "not_configured" } });
  });

  it("records a failure, and still alerts, when the session breaks on a paused sale", async () => {
    fake.answers.load_ai_context = { data: context("PAUSE_FOR_REVIEW"), error: null };
    await watchReview(REVIEW, {
      connect: async () => {
        throw new Error("Napster connection failed: 503");
      },
    });
    expect(fake.calls.at(-1)).toMatchObject({ name: "finish_ai_review", args: { p_status: "failed", p_failure: "error" } });
    expect(fake.alerts).toEqual([[REVIEW, CASE]]);
  });
});
