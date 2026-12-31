import { describe, expect, it } from "vitest";
import { loginSchema, safeNextPath, toStaffSession } from "@/lib/auth/login";

describe("safeNextPath", () => {
  it("keeps paths on this site", () => {
    expect(safeNextPath("/")).toBe("/");
    expect(safeNextPath("/cases/42?tab=review")).toBe("/cases/42?tab=review");
  });

  it.each([
    ["//evil.com", "protocol-relative URL"],
    ["/\\evil.com", "backslash trick"],
    ["https://evil.com", "absolute URL"],
    ["javascript:alert(1)", "script URL"],
    ["/\nset-cookie", "control character"],
    ["/login", "back to login"],
    ["", "empty"],
  ])("refuses %j (%s)", (input) => {
    expect(safeNextPath(input)).toBe("/");
  });

  it("refuses non-strings (missing or repeated form field)", () => {
    expect(safeNextPath(null)).toBe("/");
    expect(safeNextPath(undefined)).toBe("/");
  });
});

describe("loginSchema", () => {
  it("accepts an email and a password", () => {
    expect(loginSchema.safeParse({ email: "cashier@mihak.test", password: "x" }).success).toBe(true);
  });

  it("rejects missing or malformed input before calling Supabase", () => {
    expect(loginSchema.safeParse({ email: "not-an-email", password: "x" }).success).toBe(false);
    expect(loginSchema.safeParse({ email: "cashier@mihak.test", password: "" }).success).toBe(false);
    expect(loginSchema.safeParse({ email: null, password: null }).success).toBe(false);
    expect(loginSchema.safeParse({ email: "a@b.co", password: "x".repeat(201) }).success).toBe(false);
  });
});

describe("toStaffSession", () => {
  const row = {
    id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
    shop_id: "00000000-0000-4000-8000-000000000001",
    display_name: "Fatima",
    role: "compliance_officer",
    shops: { name: "Demo Gold Souk Shop (synthetic)" },
  };

  it("maps the staff row and its shop", () => {
    expect(toStaffSession(row)).toEqual({
      staffId: row.id,
      shopId: row.shop_id,
      shopName: "Demo Gold Souk Shop (synthetic)",
      displayName: "Fatima",
      role: "compliance_officer",
    });
  });

  it("refuses an unknown role instead of guessing", () => {
    expect(() => toStaffSession({ ...row, role: "admin" })).toThrow();
  });
});
