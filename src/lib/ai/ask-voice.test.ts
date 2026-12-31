import { beforeEach, describe, expect, it, vi } from "vitest";

// The daily limit on voice: it guards the AI credit, so it must hold even
// when something goes wrong.
const fake = vi.hoisted(() => ({
  used: 0 as number | null,
  answer: "All clear." as string | null,
  logged: [] as { shopId: string; event: { actor: string; event: string; data: unknown } }[],
  filters: {} as Record<string, unknown>,
  opened: 0,
  logBroken: false,
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/env", () => ({ aiEnv: () => ({ NAPSTER_API_KEY: "k", NAPSTER_AGENT_ID: "a" }) }));
vi.mock("@/lib/ai/napster", () => ({ openNapsterSocket: async () => ((fake.opened += 1), {}) }));
vi.mock("@/lib/ai/voice", () => ({ hear: async () => "what needs me today", speak: () => new ReadableStream(), spokenText: (t: string) => t }));
vi.mock("@/lib/audit/append", () => ({
  appendAudit: async (shopId: string, event: never) => {
    if (fake.logBroken) throw new Error("log is down");
    fake.logged.push({ shopId, event });
  },
}));
vi.mock("@/lib/supabase/server", () => ({
  supabaseAdmin: () => ({
    from: (table: string) => {
      const q = {
        select: () => q,
        eq: (k: string, v: unknown) => ((fake.filters[`${table}.${k}`] = v), q),
        in: () => q,
        maybeSingle: async () => ({ data: { answer: fake.answer }, error: null }),
        gt: async () => ({ count: fake.used, error: fake.used === null ? { code: "XX000" } : null }),
      };
      return q;
    },
  }),
}));

const { DAILY_VOICE_LIMIT, hearOfficer, sayAnswer } = await import("@/lib/ai/ask-voice");
const officer = { staffId: "officer-1", shopId: "shop-1" };

beforeEach(() => Object.assign(fake, { used: 0, answer: "All clear.", logged: [], filters: {}, opened: 0, logBroken: false }));

describe("the daily voice limit", () => {
  it("counts each press for the shop, without any words", async () => {
    expect(await sayAnswer(officer, "q")).toBeInstanceOf(ReadableStream);
    expect(await hearOfficer(officer, new Uint8Array(2))).toBe("what needs me today");
    expect(fake.logged).toEqual([
      { shopId: "shop-1", event: { actor: "staff:officer-1", event: "ai_output", data: { kind: "voice_listen" } } },
      { shopId: "shop-1", event: { actor: "staff:officer-1", event: "ai_output", data: { kind: "voice_speak" } } },
    ]);
    expect(fake.filters).toMatchObject({ "audit_log.shop_id": "shop-1", "officer_questions.officer_id": "officer-1" });
  });

  it("allows the last press and refuses the next, before Napster is opened", async () => {
    fake.used = DAILY_VOICE_LIMIT - 1;
    expect(await sayAnswer(officer, "q")).toBeInstanceOf(ReadableStream);
    fake.used = DAILY_VOICE_LIMIT;
    fake.opened = 0;
    expect(await sayAnswer(officer, "q")).toBe("DAILY_LIMIT");
    expect(await hearOfficer(officer, new Uint8Array(2))).toBeNull();
    expect(fake.opened).toBe(0);
    expect(fake.logged).toHaveLength(1);
  });

  it("stays silent when it can't count or can't log", async () => {
    fake.used = null;
    await expect(sayAnswer(officer, "q")).rejects.toThrow("Voice count failed");
    fake.used = 0;
    fake.logBroken = true;
    await expect(hearOfficer(officer, new Uint8Array(2))).rejects.toThrow("log is down");
    expect(fake.opened).toBe(0);
  });

  it("doesn't count a question without an answer", async () => {
    fake.answer = null;
    expect(await sayAnswer(officer, "q")).toBe("NO_ANSWER");
    expect(fake.logged).toHaveLength(0);
  });
});
