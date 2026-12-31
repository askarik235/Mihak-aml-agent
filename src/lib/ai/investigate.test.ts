import { describe, expect, it } from "vitest";

import agent from "@/lib/ai/watcher-agent.json";
import { findConnections, samePersonLikely, type OtherCustomer } from "@/lib/ai/connected";
import { investigation } from "@/lib/ai/investigate";
import { QUESTION_CODES, QUESTIONS } from "@/lib/ai/questions";
import { raiseToFloor, riskFloor } from "@/lib/ai/risk-floor";
import type { AiContext } from "@/lib/ai/tools";
import { screenAgainstLists } from "@/lib/screening/lists";

const today = "2026-12-24T09:00:00Z";
const other = (o: Partial<OtherCustomer>): OtherCustomer => ({
  full_name: "SOMEONE ELSE", mrz_name: "ELSE<<SOMEONE", date_of_birth: "1980-05-05", nationality: "UTO", escalated: false,
  cash: [{ amount_fils: 2_900_000, paid_at: "2026-12-23T09:00:00Z" }], ...o,
});
const self = { full_name: "AMINA ROSE HASSAN", mrz_name: "HASSAN<<AMINA<ROSE", date_of_birth: "1990-01-01", nationality: "UTO" };
const own = [{ amount_fils: 3_000_000, paid_at: today }];

describe("findConnections", () => {
  it.each([
    ["same person, second passport", { full_name: "AMINAH HASSAN", mrz_name: "HASSAN<<AMINAH", date_of_birth: "1990-01-01" }, "same date of birth"],
    ["relatives on the same days", { full_name: "OMAR HASSAN", mrz_name: "HASSAN<<OMAR" }, "same family name"],
    ["namesake", { full_name: "AMINA ROSE HASSAN", mrz_name: "HASSAN<<AMINA<ROSE" }, "almost the same name"],
  ])("finds: %s", (_, o, reason) => {
    const c = findConnections(self, own, [other(o)]);
    expect(c.found[0]?.reason).toContain(reason);
    expect(c).toMatchObject({ combinedFils: 5_900_000, combinedPayments: 2, overLimitTogether: true });
  });
  it.each([
    ["a stranger", {}],
    ["only the same birthday", { date_of_birth: "1990-01-01" }],
    ["relatives weeks apart", { full_name: "OMAR HASSAN", mrz_name: "HASSAN<<OMAR", cash: [{ amount_fils: 100, paid_at: "2026-12-01T09:00:00Z" }] }],
    ["a namesake who paid no cash", { full_name: "AMINA ROSE HASSAN", cash: [] }],
  ])("ignores: %s", (_, o) => {
    expect(findConnections(self, own, [other(o)])).toMatchObject({ found: [], combinedFils: 3_000_000, overLimitTogether: false });
  });
  it("counts exactly AED 55,000 as over, one fils less as under", () => {
    const at = (amount_fils: number) =>
      findConnections(self, own, [other({ ...self, cash: [{ amount_fils, paid_at: today }] })]).overLimitTogether;
    expect([at(2_500_000), at(2_499_999)]).toEqual([true, false]);
  });
});

describe("samePersonLikely", () => {
  it.each([
    ["another spelling, same birthday", { full_name: "AMINAH HASSAN", date_of_birth: "1990-01-01" }, true],
    ["same name, other birthday", { full_name: "AMINA ROSE HASSAN", date_of_birth: "1990-01-02" }, false],
    ["same birthday, other name", { full_name: "SOMEONE ELSE", date_of_birth: "1990-01-01" }, false],
    ["no birthday on either", { full_name: "AMINA ROSE HASSAN", date_of_birth: null }, false],
  ])("%s", (_, o, expected) => {
    expect(samePersonLikely(o.date_of_birth === null ? { ...self, date_of_birth: null } : self, o)).toBe(expected);
  });
});

describe("riskFloor", () => {
  const calm = { screening: "CLEAR", signals: [], overLimitTogether: false, holds: 0 };
  it.each([
    [calm, "low"],
    [{ ...calm, signals: [{ code: "NEAR_THRESHOLD" }] }, "low"], // can be innocent: the AI judges
    [{ ...calm, screening: "POSSIBLE_MATCH" }, "medium"],
    [{ ...calm, signals: [{ code: "SPLIT_CASH" }] }, "medium"],
    [{ ...calm, overLimitTogether: true }, "medium"],
    [{ ...calm, holds: 1 }, "medium"],
    [{ ...calm, screening: "MATCH" }, "high"],
  ])("%j -> %s", (facts, risk) => expect(riskFloor(facts).risk).toBe(risk));
  it("raises, never lowers", () => {
    const floor = riskFloor({ ...calm, screening: "POSSIBLE_MATCH" });
    expect(raiseToFloor({ risk: "low", recommendation: "proceed" }, floor)).toEqual({ risk: "medium", recommendation: "review" });
    expect(raiseToFloor({ risk: "high", recommendation: "escalate" }, floor)).toEqual({ risk: "high", recommendation: "escalate" });
  });
});

const ctx: AiContext = {
  case: { id: "00000000-0000-4000-8000-000000000001", opened_at: today },
  document: { full_name: "BERNARD MAHESHE BIAMUNGU", mrz_name: "BIAMUNGU<<BERNARD<MAHESHE", nationality: "UTO", date_of_birth: "1975-06-02", expiry_date: "2032-06-01" },
  decision: { action: "PROCEED", cdd: "OK", screening: "CLEAR", report: "NOT_REQUIRED", report_due_date: null, reasons: [], rule_result: {}, decided_at: today },
  screening: { outcome: "CLEAR", candidates: [] },
  payments: [{ this_visit: true, amount_fils: 3_000_000, method: "cash", paid_at: today }],
  history: [],
};

describe("investigation tools", () => {
  it("searches another spelling on the real lists", () => {
    const { finding, output } = investigation(ctx, [], screenAgainstLists).run("search_lists", { name: "bernard maheshe byamungu" });
    expect(finding).toMatch(/^Searched the lists for “BERNARD MAHESHE BYAMUNGU”: closest is /);
    expect(output).toMatchObject({ outcome: "POSSIBLE_MATCH" });
  });
  it("refuses the listed person's own spelling: a sure hit that proves nothing", () => {
    const paused = { ...ctx, screening: { outcome: "POSSIBLE_MATCH", candidates: [{ listedName: "BERNARD MAHESHE BYAMUNGU" }] } };
    const { output, finding } = investigation(paused, [], screenAgainstLists).run("search_lists", { name: "Byamungu Bernard Maheshe" });
    expect(output).toHaveProperty("error");
    expect(finding).toContain("listed person's own spelling");
  });
  it("refuses other people's names and a fifth search", () => {
    const tools = investigation(ctx, [], screenAgainstLists);
    expect(tools.run("search_lists", { name: "OSAMA AWAD" }).output).toHaveProperty("error");
    expect(tools.run("search_lists", {}).output).toHaveProperty("error");
    for (const n of ["BYAMUNGU", "BIAMUNGO", "BYAMUNGO", "BIAMUNKU"]) expect(tools.run("search_lists", { name: n }).output).toHaveProperty("outcome");
    expect(tools.run("search_lists", { name: "BIAMUNGUU BERNARD" }).output).toHaveProperty("error");
  });
  it("names leads the AI hasn't opened, until it opens them", () => {
    const twin = other({ full_name: "BERNARD BIAMUNGU", mrz_name: "BIAMUNGU<<BERNARD", date_of_birth: "1975-06-02" });
    const tools = investigation(ctx, [twin], screenAgainstLists);
    expect(tools.unopened()).toEqual(["get_case", "find_connected_customers"]);
    tools.run("get_case", {});
    const { finding, output } = tools.run("find_connected_customers", {});
    expect(tools.unopened()).toEqual([]);
    expect(finding).toContain("Together: AED 59,000.00 cash in 2 payments.");
    expect(output).toMatchObject({ together: { reaches_limit_only_together: true } });
  });
});

describe("the agent file", () => {
  it("offers exactly the tools and questions the code answers", () => {
    const ours = [...investigation(ctx, [], screenAgainstLists).toolNames, "ask_cashier", "place_hold", "submit_opinion", "judge_orders"];
    expect(agent.tools.map((t) => t.name).sort()).toEqual(ours.sort());
    const ask = JSON.stringify(agent.tools.find((t) => t.name === "ask_cashier")?.parameters);
    for (const code of QUESTION_CODES) expect(ask).toContain(`${code}:`);
  });
  it("never lets a question hint at a check (no tipping-off)", () => {
    for (const q of Object.values(QUESTIONS)) {
      expect(JSON.stringify(q)).not.toMatch(/sanction|suspic|report|list|risk|terror|police|limit|55/i);
    }
  });
});
