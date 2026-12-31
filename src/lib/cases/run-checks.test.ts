import { beforeEach, describe, expect, it, vi } from "vitest";

// Fake database: answers each function by name, remembers what was sent.
const fake = vi.hoisted(() => ({
  calls: [] as { name: string; args: Record<string, unknown> }[],
  answers: {} as Record<string, { data?: unknown; error: { code: string; message: string } | null }>,
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({
  supabaseAdmin: () => ({
    rpc: async (name: string, args: Record<string, unknown>) => {
      fake.calls.push({ name, args });
      return fake.answers[name] ?? { data: null, error: null };
    },
  }),
}));
vi.mock("@/lib/screening/lists", async () => {
  const { FIXTURE } = await import("@/lib/screening/fixture");
  const { buildIndex, screenPerson } = await import("@/lib/screening/screen");
  const index = buildIndex(FIXTURE);
  return { screenAgainstLists: (input: Parameters<typeof screenPerson>[0]) => screenPerson(input, index) };
});

import { runChecks } from "@/lib/cases/run-checks";

const CASE = "00000000-0000-4000-8000-000000000001";
const loaded = {
  case_id: CASE,
  document: {
    id: "00000000-0000-4000-8000-0000000000d1",
    document_type: "passport",
    full_name: "AMINA HASSAN KHALIFA",
    mrz_name: "KHALIFA<<AMINA<HASSAN",
    nationality: "UTO",
    date_of_birth: "1991-03-14",
    document_number: "L898902C3",
    expiry_date: "2031-03-13",
    mrz_valid: true,
  },
  payments: [
    { id: "00000000-0000-4000-8000-000000000011", case_id: CASE, amount_fils: 6_000_000, method: "cash", paid_at: "2026-12-22T09:00:00+00:00" },
  ],
};
const input = { staffId: "00000000-0000-4000-8000-0000000000aa", caseId: CASE, via: "dashboard" as const };

beforeEach(() => {
  fake.calls = [];
  fake.answers = { load_case_for_checks: { data: loaded, error: null }, save_checks: { data: "00000000-0000-4000-8000-0000000000de", error: null } };
});

describe("runChecks", () => {
  it("loads, then saves rule, screening and decision in one call", async () => {
    expect(await runChecks(input)).toEqual({ status: "CHECKS_DONE", decisionId: "00000000-0000-4000-8000-0000000000de" });
    expect(fake.calls.map((c) => c.name)).toEqual(["load_case_for_checks", "save_checks"]);
    const saved = fake.calls[1].args;
    expect(saved).toMatchObject({
      p_case_id: CASE,
      p_via: "dashboard",
      p_rule: { report_required: true, payment_ids: ["00000000-0000-4000-8000-000000000011"] },
      p_screening: { outcome: "CLEAR" },
      p_decision: { action: "PROCEED", report: "DPMSR_REQUIRED", report_due_date: "2027-01-05" },
    });
  });

  it("saves nothing without an ID", async () => {
    fake.answers.load_case_for_checks = { data: { ...loaded, document: null }, error: null };
    expect(await runChecks(input)).toEqual({ status: "WAITING_FOR_ID" });
    expect(fake.calls).toHaveLength(1);
  });

  it("reports a case that isn't open, or that changed during the check", async () => {
    fake.answers.load_case_for_checks = { error: { code: "MH001", message: "" } };
    expect(await runChecks(input)).toEqual({ status: "NO_OPEN_CASE" });

    fake.answers.load_case_for_checks = { data: loaded, error: null };
    fake.answers.save_checks = { error: { code: "MH006", message: "" } };
    expect(await runChecks(input)).toEqual({ status: "CHANGED" });
  });

  it("throws with the error code only", async () => {
    fake.answers.save_checks = { error: { code: "23514", message: "AMINA HASSAN KHALIFA ..." } };
    await expect(runChecks(input)).rejects.toThrow(/^Saving the checks failed: 23514$/);
  });

  it("refuses data in an unexpected shape", async () => {
    fake.answers.load_case_for_checks = { data: { ...loaded, payments: [{ amount_fils: -1 }] }, error: null };
    await expect(runChecks(input)).rejects.toThrow();
    expect(fake.calls).toHaveLength(1);
  });
});
