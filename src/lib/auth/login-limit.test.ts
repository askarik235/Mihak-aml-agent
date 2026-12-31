import { beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({
  address: "1.2.3.4" as string | null,
  answer: { data: true as unknown, error: null as { code: string } | null },
  calls: [] as { p_email_key: string; p_ip_key: string }[],
}));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => ({ get: () => fake.address }) }));
vi.mock("@/lib/env", () => ({ serverEnv: () => ({ SUPABASE_SECRET_KEY: "k" }) }));
vi.mock("@/lib/supabase/server", () => ({
  supabaseAdmin: () => ({
    rpc: async (_name: string, args: { p_email_key: string; p_ip_key: string }) => (fake.calls.push(args), fake.answer),
  }),
}));

const { mayTryEmailLink, mayTryLogin } = await import("@/lib/auth/login-limit");

beforeEach(() => {
  fake.address = "1.2.3.4";
  fake.answer = { data: true, error: null };
  fake.calls.length = 0;
});

describe("login limit", () => {
  it("counts the email button apart from every login, but on the same address", async () => {
    await mayTryEmailLink();
    await mayTryLogin("officer@mihak.test");
    expect(fake.calls[0].p_email_key).not.toBe(fake.calls[1].p_email_key);
    expect(fake.calls[0].p_ip_key).toBe(fake.calls[1].p_ip_key);
  });

  it("says no when the database says no", async () => {
    fake.answer = { data: false, error: null };
    expect(await mayTryEmailLink()).toBe(false);
    expect(await mayTryLogin("officer@mihak.test")).toBe(false);
  });

  it("stores scrambled codes only, and one per person however the email is typed", async () => {
    await mayTryLogin("Officer@Mihak.test");
    await mayTryLogin("officer@mihak.test");
    expect(fake.calls[0]).toEqual(fake.calls[1]);
    expect(fake.calls[0].p_email_key).toMatch(/^[0-9a-f]{64}$/);
    expect(fake.calls[0].p_ip_key).toMatch(/^[0-9a-f]{64}$/);
  });

  it("doesn't lock the shop out when the counter is broken", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    fake.answer = { data: null, error: { code: "XX000" } };
    expect(await mayTryLogin("officer@mihak.test")).toBe(true);
  });
});
