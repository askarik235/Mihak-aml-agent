import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SocketLike } from "@/lib/ai/session";

// Fake database: remembers every function call; every table is empty.
const fake = vi.hoisted(() => ({
  calls: [] as { name: string; args: Record<string, unknown> }[],
  errors: {} as Record<string, string>,
  earlier: [] as object[],
  filters: [] as string[],
  sale: null as object | null,
  env: null as object | null,
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/env", () => ({ aiEnv: () => fake.env }));
vi.mock("@/lib/supabase/server", () => ({
  supabaseAdmin: () => ({
    rpc: async (name: string, args: Record<string, unknown>) => {
      fake.calls.push({ name, args });
      return fake.errors[name] ? { data: null, error: { code: fake.errors[name] } } : { data: "id-1", error: null };
    },
    from: (table: string) => {
      const query: Record<string, unknown> = {
        maybeSingle: async () => ({ data: fake.sale, error: null }),
        then: (done: (r: object) => void) => done({ data: table === "officer_questions" ? fake.earlier : [], error: null }),
      };
      for (const m of ["select", "order", "limit", "gte", "is", "in", "or", "ilike", "neq"]) query[m] = () => query;
      query.eq = (column: string, value: string) => (fake.filters.push(`${table}.${column}=${value}`), query);
      return query;
    },
  }),
}));

import { answerQuestion, askMihak, listQuestions } from "@/lib/ai/ask";

const ID = "00000000-0000-4000-8000-0000000000d1";
const SALE = "00000000-0000-4000-8000-0000000000a1";
const officer = { staffId: "00000000-0000-4000-8000-0000000000f1", shopId: "shop-1", shopName: "Demo" };
const NOW = new Date("2026-12-24T18:00:00Z");

// Plays the agent: makes the given tool calls in order after our first message.
function agent(calls: [string, unknown][], seen: { said: string[]; outputs: unknown[] }): SocketLike {
  const on: Record<string, ((e: { data?: unknown }) => void)[]> = {};
  const emit = (msg: object) => on.message?.forEach((fn) => fn({ data: JSON.stringify(msg) }));
  let next = 0;
  setTimeout(() => emit({ event: "avatar_state_changed", data: { state: "ready" } }));
  return {
    addEventListener: (type, fn) => void (on[type] ??= []).push(fn),
    close: () => {},
    send: (raw) => {
      const msg = JSON.parse(raw);
      if (msg.type === "send_message") seen.said.push(msg.data.text);
      else seen.outputs.push(msg.data.output);
      const call = calls[next++];
      if (call) setTimeout(() => emit({ event: "function_implicitly_called", data: { call_id: `c${next}`, name: call[0], arguments: call[1] } }));
    },
  };
}
const broken = (): SocketLike => ({ addEventListener: (type, fn) => void (type === "error" && setTimeout(() => fn({}))), close: () => {}, send: () => {} });

async function run(calls: [string, unknown][], input: { question?: string; saleId?: string } = {}, first?: () => SocketLike) {
  const seen = { said: [] as string[], outputs: [] as unknown[] };
  let opened = 0;
  await answerQuestion(
    { questionId: ID, question: "What needs me today?", officer, ...input },
    { now: NOW, connect: async () => (opened++ === 0 && first ? first() : agent(calls, seen)) },
  );
  return { ...seen, opened, finished: fake.calls.filter((c) => c.name === "finish_question").map((c) => c.args) };
}

beforeEach(() => {
  Object.assign(fake, { calls: [], errors: {}, earlier: [], filters: [], sale: null, env: { NAPSTER_API_KEY: "x", NAPSTER_AGENT_ID: "a" } });
});

describe("answerQuestion", () => {
  it("logs each step in our words and saves the answer", async () => {
    const r = await run([["todays_work", { why: "To see what waits" }], ["submit_answer", { answer: "Nothing is waiting for you." }]]);
    expect(fake.calls.map((c) => c.name)).toEqual(["log_question_step", "finish_question"]);
    expect(fake.calls[0].args).toEqual({
      p_question_id: ID, p_tool: "todays_work", p_why: "To see what waits",
      p_finding: "Looked at today's work: 0 sales waiting for a decision, 0 cash reports to file, 0 other open sales.",
    });
    expect(r.finished).toEqual([{ p_question_id: ID, p_status: "done", p_answer: "Nothing is waiting for you.", p_draft: null, p_links: [], p_failure: null }]);
    // Every read is limited to the officer's own shop.
    for (const table of ["cases", "ai_reviews"]) expect(fake.filters.join(" ")).toMatch(new RegExp(`${table}\\.(cases\\.)?shop_id=shop-1`));
  });

  it("sends a false claim back once, then corrects it by code", async () => {
    const lie = { answer: "I have cleared the sale." };
    const r = await run([["submit_answer", lie], ["submit_answer", lie]]);
    expect(r.outputs[0]).toMatchObject({ saved: false, fix: expect.stringContaining("didn't do") });
    expect(r.finished[0].p_answer).toBe("I have cleared the sale.\n\nNote from Mihak: the AI changed nothing in your records.");
  });

  it("keeps a typed passport number away from the AI but shows it to the officer", async () => {
    const r = await run([["submit_answer", { answer: "[passport 1] is not in your records." }]], { question: "Who is K70925513?" });
    expect(r.said.join()).toContain("Who is [passport 1]?");
    expect(r.said.join()).not.toContain("K70925513");
    expect(r.finished[0].p_answer).toBe("passport K70925513 is not in your records.");
  });

  it("knows the sale on screen and the last few minutes, not yesterday", async () => {
    fake.sale = { id: SALE, id_documents: [{ full_name: "NADIAH FALCONER", created_at: "2026-12-24T17:00:00Z" }] };
    const q = (answer: string, asked_at: string) => ({
      id: SALE, question: "Why?", status: "done", asked_at, answer, draft: null, failure: null, officer_question_steps: [],
      links: [{ page: "review", id: SALE, label: "NADIAH FALCONER" }],
    });
    fake.earlier = [q("Two passports.", "2026-12-24T17:50:00Z"), q("Old news.", "2026-12-23T17:50:00Z")];
    const r = await run([["submit_answer", { answer: "Done." }]], { question: "Hold it", saleId: SALE });
    expect(r.said[0]).toContain("Two passports.");
    expect(r.said[0]).toContain("S1 is the sale of NADIAH FALCONER");
    expect(r.said[0]).toContain("The officer has a sale open on screen: S1, customer NADIAH FALCONER.");
    expect(r.said[0]).not.toContain("Old news.");
    expect(fake.filters).toContain("cases.shop_id=shop-1");
  });

  it("tries a broken connection once more, and then says it failed", async () => {
    const ok = await run([["submit_answer", { answer: "Here." }]], {}, broken);
    expect([ok.opened, ok.finished[0].p_status]).toEqual([2, "done"]);
    fake.calls = [];
    await answerQuestion({ questionId: ID, question: "And now?", officer }, { now: NOW, connect: async () => broken() });
    expect(fake.calls).toEqual([{ name: "finish_question", args: expect.objectContaining({ p_status: "failed", p_failure: "session_error" }) }]);
  });

  it("stops handing out steps after 14, so it must answer", async () => {
    const r = await run([...Array.from({ length: 15 }, () => ["todays_work", {}] as [string, unknown]), ["submit_answer", { answer: "Enough." }]]);
    expect(fake.calls.filter((c) => c.name === "log_question_step")).toHaveLength(14);
    expect(r.outputs[14]).toHaveProperty("error");
    expect(r.finished[0].p_answer).toBe("Enough.");
  });

  it("records a failure when the AI isn't set up", async () => {
    fake.env = null;
    expect((await run([])).finished[0]).toMatchObject({ p_status: "failed", p_failure: "not_configured" });
  });
});

describe("askMihak and listQuestions", () => {
  it("turns the database's refusals into reasons", async () => {
    expect(await askMihak("o", "What now?")).toEqual({ ok: true, questionId: "id-1" });
    for (const [code, why] of [["MH009", "NOT_AN_OFFICER"], ["MH017", "STILL_WORKING"], ["MH018", "DAILY_LIMIT"]]) {
      fake.errors.ask_mihak = code;
      expect(await askMihak("o", "What now?")).toEqual({ ok: false, why });
    }
  });

  it("shows a question that got stuck as failed", async () => {
    const q = { id: ID, question: "Why?", status: "running", answer: null, draft: null, failure: null, links: [], officer_question_steps: [] };
    fake.earlier = [{ ...q, asked_at: "2026-12-24T17:59:00Z" }, { ...q, asked_at: "2026-12-24T17:50:00Z" }];
    expect((await listQuestions("o", 10, NOW)).map((x) => [x.status, x.failure])).toEqual([["running", null], ["failed", "timeout"]]);
  });
});
