// Pure login helpers (no Next.js, no database), so they are unit-tested.
import { z } from "zod";

// The only error the login form ever shows: it must not reveal whether an
// email exists or whether an account is staff.
export const LOGIN_ERROR = "Email or password is wrong.";
// Says nothing about the account either: made-up emails get it too.
export const TOO_MANY_TRIES = "Too many tries. Wait 15 minutes, then try again.";

export const loginSchema = z.object({
  email: z.email().max(254),
  password: z.string().min(1).max(200),
});

/**
 * Where to go after login. Only paths on this site: "//evil.com" or
 * "/\evil.com" would make the browser leave our domain (open redirect).
 */
export function safeNextPath(next: unknown): string {
  if (typeof next !== "string") return "/";
  const ok = next.startsWith("/") && !next.startsWith("//") && !next.includes("\\") && !/[\u0000-\u001f]/.test(next);
  if (!ok || next.startsWith("/login")) return "/";
  return next;
}

export type StaffRole = "staff" | "compliance_officer";

export type StaffSession = {
  staffId: string;
  shopId: string;
  shopName: string;
  displayName: string;
  role: StaffRole;
};

const staffRowSchema = z.object({
  id: z.uuid(),
  shop_id: z.uuid(),
  display_name: z.string(),
  role: z.enum(["staff", "compliance_officer"]),
  shops: z.object({ name: z.string() }),
});

/** Database row (staff joined with its shop) -> the session the app uses. */
export function toStaffSession(row: unknown): StaffSession {
  const r = staffRowSchema.parse(row);
  return { staffId: r.id, shopId: r.shop_id, shopName: r.shops.name, displayName: r.display_name, role: r.role };
}

export const ROLE_LABEL: Record<StaffRole, string> = {
  staff: "cashier",
  compliance_officer: "compliance officer",
};

// The part after "#" in the alert email's link: "<case id>.<one-time code>".
export const emailLinkHash = (caseId: string, code: string) => `${caseId}.${code}`;

const emailLinkSchema = z.tuple([z.uuid(), z.string().regex(/^[A-Za-z0-9_-]{20,200}$/)]);

/** Reads that part back. Null for anything that isn't exactly our format. */
export function parseEmailLinkHash(hash: unknown): { caseId: string; code: string } | null {
  if (typeof hash !== "string" || hash.length > 300) return null;
  const parsed = emailLinkSchema.safeParse(hash.replace(/^#/, "").split("."));
  return parsed.success ? { caseId: parsed.data[0], code: parsed.data[1] } : null;
}
