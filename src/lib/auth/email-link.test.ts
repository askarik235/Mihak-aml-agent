import { beforeEach, describe, expect, it, vi } from "vitest";

const CASE = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const CODE = "a".repeat(56);

const fake = vi.hoisted(() => ({
  officers: [] as { id: string }[],
  role: null as string | null,
  linkError: null as { code: string } | null,
  otpError: null as { code: string } | null,
  linkFor: [] as unknown[],
  filters: [] as unknown[][],
  otp: [] as unknown[],
  signedOut: [] as unknown[],
  mayTry: true,
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/login-limit", () => ({ mayTryEmailLink: async () => fake.mayTry, mayTryLogin: async () => fake.mayTry }));
vi.mock("@/lib/supabase/server", () => ({
  supabaseAdmin: () => ({
    from: (table: string) => {
      const query = {
        select: () => query,
        eq: (...args: unknown[]) => (fake.filters.push([table, ...args]), query),
        single: async () => ({ data: { shop_id: "shop-1" }, error: null }),
        limit: async () => ({ data: fake.officers, error: null }),
        maybeSingle: async () => ({ data: fake.role && { role: fake.role }, error: null }),
      };
      return query;
    },
    auth: {
      admin: {
        getUserById: async () => ({ data: { user: { email: "officer@mihak.test" } }, error: null }),
        generateLink: async (args: unknown) => {
          fake.linkFor.push(args);
          return fake.linkError
            ? { data: null, error: fake.linkError }
            : { data: { properties: { hashed_token: CODE } }, error: null };
        },
      },
    },
  }),
}));
vi.mock("@/lib/supabase/auth", () => ({
  supabaseAuth: async () => ({
    auth: {
      verifyOtp: async (args: unknown) => {
        fake.otp.push(args);
        return fake.otpError ? { data: { user: null }, error: fake.otpError } : { data: { user: { id: USER } }, error: null };
      },
      signOut: async (args: unknown) => void fake.signedOut.push(args),
    },
  }),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
}));

const { officerLink } = await import("@/lib/auth/email-link");
const { parseEmailLinkHash } = await import("@/lib/auth/login");
const { signInFromEmail } = await import("@/app/login/actions");

beforeEach(() => {
  Object.assign(fake, {
    officers: [{ id: USER }], role: "compliance_officer", linkError: null, otpError: null,
    linkFor: [], filters: [], otp: [], signedOut: [], mayTry: true,
  });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("officerLink", () => {
  it("puts the code after the #, for this shop's officer", async () => {
    const link = await officerLink(CASE, "https://app.test");
    expect(link).toEqual({ url: `https://app.test/login/email#${CASE}.${CODE}`, signsIn: true });
    expect(fake.linkFor).toEqual([{ type: "magiclink", email: "officer@mihak.test" }]);
    expect(fake.filters).toContainEqual(["staff", "role", "compliance_officer"]);
    expect(fake.filters).toContainEqual(["staff", "shop_id", "shop-1"]);
  });

  it.each([[[]], [[{ id: USER }, { id: CASE }]]])("never guesses who to sign in (%j)", async (officers) => {
    fake.officers = officers;
    expect(await officerLink(CASE, "https://app.test")).toEqual({ url: `https://app.test/review/${CASE}`, signsIn: false });
    expect(fake.linkFor).toEqual([]);
  });

  it("still gives a plain link when Supabase can't make a code", async () => {
    fake.linkError = { code: "unexpected_failure" };
    expect(await officerLink(CASE, "https://app.test")).toEqual({ url: `https://app.test/review/${CASE}`, signsIn: false });
  });
});

describe("parseEmailLinkHash", () => {
  it("reads our own format", () => {
    expect(parseEmailLinkHash(`#${CASE}.${CODE}`)).toEqual({ caseId: CASE, code: CODE });
  });
  it.each(["", "#", `#${CASE}`, `#${CASE}.short`, `#//evil.com.${CODE}`, `#${CASE}.${CODE}.x`, `#${CASE}.${"a".repeat(500)}`, null])(
    "refuses %j", (hash) => expect(parseEmailLinkHash(hash)).toBeNull(),
  );
});

describe("signInFromEmail", () => {
  it("signs an officer in and opens the case", async () => {
    await expect(signInFromEmail(`#${CASE}.${CODE}`)).rejects.toThrow(`REDIRECT /review/${CASE}`);
    expect(fake.otp).toEqual([{ type: "magiclink", token_hash: CODE }]);
    expect(fake.signedOut).toEqual([]);
  });
  it.each(["staff", null])("ends the session again for role %j", async (role) => {
    fake.role = role;
    await expect(signInFromEmail(`#${CASE}.${CODE}`)).rejects.toThrow("REDIRECT");
    expect(fake.signedOut).toEqual([{ scope: "local" }]);
  });
  it("sends a used or expired code on to the case, which asks for the password", async () => {
    fake.otpError = { code: "otp_expired" };
    await expect(signInFromEmail(`#${CASE}.${CODE}`)).rejects.toThrow(`REDIRECT /review/${CASE}`);
  });
  it("leaves the code alone after too many presses, and opens the case without signing in", async () => {
    fake.mayTry = false;
    await expect(signInFromEmail(`#${CASE}.${CODE}`)).rejects.toThrow(`REDIRECT /review/${CASE}`);
    expect(fake.otp).toEqual([]);
  });
  it("doesn't try a link that isn't ours", async () => {
    await expect(signInFromEmail("#nonsense")).rejects.toThrow("REDIRECT /login");
    expect(fake.otp).toEqual([]);
  });
});
