import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";

// Who gets past the first filter, and what the browser may keep.
const fake = vi.hoisted(() => ({ claims: async (): Promise<unknown> => ({ data: null }) }));
vi.mock("@/lib/env", () => ({ serverEnv: () => ({ SUPABASE_URL: "https://x.test", SUPABASE_PUBLISHABLE_KEY: "k" }) }));
vi.mock("@supabase/ssr", () => ({ createServerClient: () => ({ auth: { getClaims: () => fake.claims() } }) }));

const { proxy } = await import("@/proxy");
const visit = (path: string) => proxy(new NextRequest(`https://mihak.test${path}`));
beforeEach(() => void (fake.claims = async () => ({ data: null })));

it("sends visitors to the login page, also when their token is so broken that checking it throws", async () => {
  expect((await visit("/review")).headers.get("location")).toBe("https://mihak.test/login?next=%2Freview");
  fake.claims = async () => { throw new Error("Invalid alg claim"); };
  expect((await visit("/review")).headers.get("location")).toBe("https://mihak.test/login?next=%2Freview");
  expect((await visit("/login")).status).toBe(200);
});

it("lets no browser store a page with customer details", async () => {
  fake.claims = async () => ({ data: { claims: { sub: "someone" } } });
  expect((await visit("/customers/1")).headers.get("cache-control")).toBe("private, no-store");
});
