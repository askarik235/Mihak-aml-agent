import { createServerClient } from "@supabase/ssr";
import { afterEach, describe, expect, it, vi } from "vitest";

// Runs a real @supabase/ssr login against a fake Auth server and captures the
// session cookie it would set. Catches the library's httpOnly: false default
// coming back, e.g. after an upgrade.
async function cookiesSetAtLogin() {
  const { AUTH_COOKIE_OPTIONS } = await import("@/lib/supabase/auth-cookies");
  const set: { name: string; options: Record<string, unknown> }[] = [];
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const fakeAuthServer: typeof fetch = async () =>
    Response.json({
      access_token: `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub: "test-user", exp })}.${b64({ fake: 1 })}`,
      refresh_token: "fake-refresh",
      token_type: "bearer",
      expires_in: 3600,
      expires_at: exp,
      user: { id: "test-user", aud: "authenticated", app_metadata: {}, user_metadata: {}, created_at: "2026-12-19" },
    });

  const supabase = createServerClient("https://example.supabase.co", "sb_publishable_FAKE", {
    cookieOptions: AUTH_COOKIE_OPTIONS,
    global: { fetch: fakeAuthServer },
    cookies: {
      getAll: () => [],
      setAll: (list) => void set.push(...list.map(({ name, options }) => ({ name, options }))),
    },
  });
  const { error } = await supabase.auth.signInWithPassword({ email: "a@mihak.test", password: "x" });
  expect(error).toBeNull();
  await vi.waitFor(() => expect(set.length).toBeGreaterThan(0));
  return set;
}

describe("session cookie", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("can't be read by page scripts and isn't sent by other sites' forms", async () => {
    for (const c of await cookiesSetAtLogin()) {
      expect(c.options).toMatchObject({ httpOnly: true, sameSite: "lax", path: "/" });
    }
  });

  it("is sent over HTTPS only in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.resetModules();
    for (const c of await cookiesSetAtLogin()) expect(c.options.secure).toBe(true);
  });
});
