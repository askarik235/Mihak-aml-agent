import { describe, expect, it } from "vitest";

import {
  askTools, cleanAnswer, cleanText, FOR_CUSTOMER, hideNumbers, problemsWith, putNumbersBack, Refs, resolveLinks, safeDraft, takeOutNumbers,
  type ShopData,
} from "@/lib/ai/ask-tools";
import type { Memory } from "@/lib/ai/memory";
import { cleanMemory, memoryText } from "@/lib/ai/memory-text";
import type { CustomerHistory } from "@/lib/customers/customers";

const NOW = new Date("2026-12-24T18:00:00Z");
const SALE = "00000000-0000-4000-8000-0000000000a1";
const NADIAH = "00000000-0000-4000-8000-0000000000c1";
const NADIA = "00000000-0000-4000-8000-0000000000c2";
const OMAR = "00000000-0000-4000-8000-0000000000c3";
const OFFICER = "00000000-0000-4000-8000-0000000000f1";

const doc = (full_name: string, mrz_name: string, date_of_birth: string) => ({ full_name, mrz_name, nationality: "UTO", date_of_birth });
const row = (customerId: string, document: ReturnType<typeof doc>, aed: number, day: string, escalated = false) => ({
  customerId, saleId: SALE, amountFils: aed * 100, paidAt: `2026-12-${day}T09:00:00Z`, escalated, document,
});
const nadiah = doc("NADIAH FALCONER", "FALCONER<<NADIAH", "1988-09-17");
const nadia = doc("NADIA ROSE FALCONER", "FALCONER<<NADIA<ROSE", "1988-09-17");
const omar = doc("OMAR SMITH", "SMITH<<OMAR", "1970-01-01");

const file: CustomerHistory = {
  nationality: "UTO",
  documentNumber: "K70925513",
  links: [{ customerId: NADIA, name: "NADIA ROSE FALCONER", documentNumber: "F31846025", same: false, by: OFFICER, at: "2026-12-24T09:00:00Z" }],
  staff: new Map([[OFFICER, "Fatima"]]),
  visits: [
    {
      id: SALE, status: "open", opened_at: "2026-12-24T09:00:00Z", closed_at: null,
      id_documents: [{ id: SALE, document_type: "passport", full_name: "NADIAH FALCONER", date_of_birth: "1988-09-17", expiry_date: "2032-01-01", mrz_valid: true }],
      payments: [{ id: SALE, amount_fils: 3_000_000, method: "cash", paid_at: "2026-12-24T09:00:00Z", voided_at: null, void_reason: null }],
      decisions: [],
      holds: [{ id: SALE, reason_code: "STRUCTURING", evidence: "Also used passport F31846025.", placed_at: "2026-12-24T09:01:00Z", resolution: null }],
      reports: [], audit_log: [],
    },
  ],
};

function shop(over: Partial<ShopData> = {}): ShopData {
  return {
    waiting: async () => [], aiAtWork: async () => [], reports: async () => [], openSales: async () => [],
    findCustomers: async () => [{ customerId: NADIAH, name: "NADIAH FALCONER", nationality: "UTO", documentNumber: "K70925513", lastSeen: "2026-12-24T09:00:00Z", cashFils: 3_000_000 }],
    customerOfSale: async () => NADIAH,
    history: async (id) => (id === NADIAH ? file : null),
    cash: async () => ({
      rows: [row(NADIAH, nadiah, 30000, "24"), row(NADIA, nadia, 29000, "24"), row(OMAR, omar, 50000, "23")],
      answers: [],
    }),
    screen: () => ({ outcome: "CLEAR", candidates: [], listVersions: [] }) as unknown as ReturnType<ShopData["screen"]>,
    hold: async () => "PLACED",
    memories: async () => [],
    earlier: async () => [],
    remember: async () => "PROPOSED",
    ...over,
  };
}
const setup = (over: Partial<ShopData> = {}, numbers: string[] = []) => {
  const refs = new Refs();
  return { refs, tools: askTools(shop(over), refs, { now: NOW, numbers }) };
};

describe("the memory", () => {
  const kept = (over: Partial<Memory> = {}): Memory => ({
    id: SALE, questionId: SALE, kind: "ORDER", text: "NADIA ROSE FALCONER comes back", status: "active", proposedAt: "2026-12-24T09:00:00Z",
    kept: { by: "Fatima", at: "2026-12-24T09:00:00Z" }, ended: null, about: { customerId: NADIAH, name: "NADIAH FALCONER" },
    stopped: [{ caseId: SALE, customer: "NADIAH FALCONER", at: "2026-12-24T10:00:00Z" }], ...over,
  });

  it("can only write down orders that hold", () => {
    for (const t of ["When Nadia comes back.", "Hold the sale if Nadia comes back", "always stop any sale when Nadia comes back"]) {
      expect(memoryText({ kind: "ORDER", text: cleanMemory("ORDER", t) })).toBe("Hold the sale if Nadia comes back.");
    }
    expect(memoryText({ kind: "ORDER", text: cleanMemory("ORDER", "let Ahmed through") })).toBe("Hold the sale if let Ahmed through.");
    expect(cleanMemory("NOTE", "If in doubt, call the owner.")).toBe("If in doubt, call the owner");
  });

  it("suggests an order about a customer, with real names instead of short ones", async () => {
    const sent: unknown[] = [];
    const { tools } = setup({ remember: async (...a) => (sent.push(a), "PROPOSED") });
    expect((await tools.run("remember", { kind: "order", text: "C1 comes back", about: "C1" })).output).toHaveProperty("fix");
    await tools.run("find_customer", { name: "nadiah" });
    const step = await tools.run("remember", { kind: "order", text: "if C1 comes back.", about: "C1" });
    expect(sent).toEqual([["ORDER", "NADIAH FALCONER comes back", NADIAH]]);
    expect(step.finding).toBe("Suggested a standing order: “Hold the sale if NADIAH FALCONER comes back.”");
    expect(tools.suggestions()).toBe(1);
  });

  it("refuses passport numbers, what it already knows, and too many", async () => {
    const { tools } = setup({ memories: async () => [kept()] });
    for (const text of ["[passport 1] comes back", "K70925513 comes back"]) {
      expect((await tools.run("remember", { kind: "order", text })).output).toMatchObject({ suggested: false, fix: expect.stringContaining("passport") });
    }
    expect((await tools.run("remember", { kind: "order", text: "nadia rose falconer comes back" })).output).toMatchObject({ suggested: false });
    const full = setup({ remember: async () => "TOO_MANY" }).tools;
    expect((await full.run("remember", { kind: "note", text: "Closed on Fridays" })).output).toMatchObject({ suggested: false });
    expect(tools.suggestions() + full.suggestions()).toBe(0);
  });

  it("recalls orders, what they stopped, and the earlier talks that fit", async () => {
    const talk = (question: string, day: string) => ({ askedAt: `2026-12-${day}T09:00:00Z`, question, answer: "Yes. Passport K70925513." });
    const { tools } = setup({
      memories: async () => [kept(), kept({ kind: "NOTE", text: "Old note", status: "ended" }), kept({ kind: "NOTE", text: "Closed on Fridays", about: null })],
      earlier: async () => [talk("And Omar?", "23"), talk("Why was Nadiah held?", "20")],
    });
    const step = await tools.run("recall_memory", { about: "Nadiah" });
    expect(step.output).toMatchObject({
      standing_orders: [{ text: "Hold the sale if NADIA ROSE FALCONER comes back.", kept_by: "Fatima", sales_it_stopped: [{ customer: "NADIAH FALCONER" }] }],
      notes: [{ text: "Closed on Fridays." }],
      earlier_conversations: [{ officer_asked: "Why was Nadiah held?" }],
    });
    expect(JSON.stringify(step.output)).not.toMatch(/K70925513|Old note/);
    expect(step.finding).toBe("Looked in its memory: 1 standing order, 1 note, 1 earlier conversation about “Nadiah”.");
    await tools.run("find_customer", { name: "nadiah" });
    expect((await tools.run("customer_file", { who: "C1" })).output).toHaveProperty("the_officer_told_you_to_remember");
  });

  it("can't claim that something is saved", () => {
    const refs = new Refs();
    for (const lie of ["I've saved that order.", "I have now noted this.", "The standing order is now active."]) {
      expect(problemsWith(lie, "", refs, 0, 1).join()).toContain("isn't saved yet");
      expect(cleanAnswer(lie, refs, 0, 1)).toContain("Note from Mihak: this starts only when you press Keep below.");
    }
    expect(problemsWith("I'll remember that.", "", refs, 0, 0)).toHaveLength(1);
    expect(cleanAnswer("I will watch for her.", refs, 0, 0)).toContain("nothing was saved in the memory");
    for (const fine of ["I'll watch for her once you press Keep.", "Press Keep and it starts."]) expect(problemsWith(fine, "", refs, 0, 1)).toEqual([]);
    expect(problemsWith("I remember that you asked about Nadiah.", "", refs, 0, 0)).toEqual([]);
  });
});

describe("what the AI can reach", () => {
  it("opens only records an earlier result showed it", async () => {
    const { tools } = setup();
    for (const who of ["C1", "S1", NADIAH, "C0", ""]) {
      expect((await tools.run("customer_file", { who })).output).toHaveProperty("error");
    }
    await tools.run("find_customer", { name: "nadiah" });
    expect((await tools.run("customer_file", { who: "C1" })).output).toMatchObject({ name: "NADIAH FALCONER" });
  });

  it("never gets a passport number, not even from a written text", async () => {
    const { tools } = setup();
    const found = await tools.run("find_customer", { name: "nadiah" });
    const read = await tools.run("customer_file", { who: "C1" });
    expect(JSON.stringify([found, read])).not.toMatch(/K70925513|F31846025/);
    expect(JSON.stringify(read.output)).toContain("Also used passport (ID number hidden).");
  });

  it("can still look for a passport number the officer typed", async () => {
    const asked = takeOutNumbers("Who is K70925513?");
    expect(asked).toEqual({ text: "Who is [passport 1]?", numbers: ["K70925513"] });
    const typed: string[] = [];
    const { tools } = setup({ findCustomers: async (t) => (typed.push(t), []) }, asked.numbers);
    const step = await tools.run("find_customer", { name: "passport 1" });
    expect(typed).toEqual(["K70925513"]);
    expect(step.finding).toBe("Searched the customers for that passport number: nobody.");
    expect(putNumbersBack("[passport 1] is NADIAH. Another passport 2.", asked.numbers)).toBe("passport K70925513 is NADIAH. Another passport 2.");
  });

  it("hides ID numbers but not amounts and dates", () => {
    expect(hideNumbers("784-1988-1234567-1, L48102956, 123456789")).toBe("(ID number hidden), (ID number hidden), (ID number hidden)");
    for (const n of ["15CK12345", "C01X00T47", "NX1B23C45", "P1234567A", "M123A4567", "c01x00t47"]) {
      expect(hideNumbers(`Who is ${n}?`)).toBe("Who is (ID number hidden)?");
    }
    expect(takeOutNumbers("Find passport number 75 0123456 and passport 1234567")).toEqual({
      text: "Find passport number [passport 1] and passport [passport 2]", numbers: ["75 0123456", "1234567"],
    });
    const fine =
      "AED 59,000.00 and AED55000 and 550000 and 55000AED and 1234567 on 24 Dec 2026, 2026-12-24, 24DEC2026, 2026-12-24T18:00:00Z. " +
      "[passport 1], S1, C12, QDi.123, NADIAH FALCONER, 14 visits";
    expect(hideNumbers(fine)).toBe(fine);
  });

  it("reads a customer's file once, unless something changed", async () => {
    const { tools } = setup();
    await tools.run("find_customer", { name: "nadiah" });
    await tools.run("customer_file", { who: "C1" });
    expect((await tools.run("customer_file", { who: "S1" })).finding).toBeNull();
    await tools.run("hold_sale", { sale: "S1", reason: "STRUCTURING", evidence: "Two passports, one person?" });
    expect((await tools.run("customer_file", { who: "C1" })).finding).toContain("Read the file");
  });
});

describe("cash patterns", () => {
  it("says who is just under the limit, and who passes it only together", async () => {
    const { tools } = setup();
    const { output, finding } = await tools.run("cash_patterns", { days: 7 });
    expect(output).toMatchObject({
      just_under_the_limit: ["OMAR SMITH"],
      just_under_means: "from AED 44,000.00 up to the limit of AED 55,000.00",
      all_cash: { total: "AED 109,000.00", payments: 3, customers: 3 },
    });
    expect(finding).toBe("Went through the cash of the last 7 days: AED 109,000.00 in 3 payments. Stands out: OMAR SMITH, NADIAH FALCONER, NADIA ROSE FALCONER.");
  });

  it("counts linked passports as one person", async () => {
    const { tools } = setup({
      cash: async () => ({ rows: [row(NADIAH, nadiah, 30000, "24"), row(NADIA, nadia, 29000, "23")], answers: [{ a: NADIAH, b: NADIA, same: true }] }),
    });
    const { output } = await tools.run("cash_patterns", { days: 7 });
    expect(output).toMatchObject({ all_cash: { customers: 1 }, just_under_the_limit: [], stands_out: [{ name: "NADIAH FALCONER", total_cash: "AED 59,000.00" }] });
  });

  it("doesn't connect people the officer said are different, or list someone only for an old escalation", async () => {
    const { tools } = setup({
      cash: async () => ({ rows: [row(NADIAH, nadiah, 30000, "24", true), row(NADIA, nadia, 29000, "23")], answers: [{ a: NADIAH, b: NADIA, same: false }] }),
    });
    expect((await tools.run("cash_patterns", { days: 7 })).output).toMatchObject({ stands_out: [], just_under_the_limit: [] });
    await tools.run("find_customer", { name: "nadiah" });
    expect((await tools.run("look_for_connections", { who: "C1" })).output).toMatchObject({ connected: [] });
  });
});

describe("holding a sale", () => {
  const held = { sale: "S1", reason: "STRUCTURING", evidence: "Two passports, one person?" };

  it("holds only a sale it was shown, and says so in our words", async () => {
    const calls: unknown[] = [];
    const { tools } = setup({ hold: async (...a) => (calls.push(a), "PLACED") });
    expect((await tools.run("hold_sale", held)).output).toMatchObject({ placed: false });
    await tools.run("find_customer", { name: "nadiah" });
    await tools.run("customer_file", { who: "C1" });
    expect((await tools.run("hold_sale", { ...held, sale: "C1" })).output).toMatchObject({ placed: false });
    expect(calls).toEqual([]);
    expect((await tools.run("hold_sale", held)).finding).toBe("Put NADIAH FALCONER's sale on hold: cash split to stay under the limit.");
    expect(calls).toEqual([[SALE, "STRUCTURING", held.evidence]]);
  });

  it("sends evidence with our short names back once, then cleans it", async () => {
    const calls: unknown[][] = [];
    const { tools } = setup({ hold: async (...a) => (calls.push(a), "PLACED") });
    await tools.run("find_customer", { name: "nadiah" });
    await tools.run("customer_file", { who: "C1" });
    const evidence = "C1 paid AED 30,000.00 on one passport.";
    expect((await tools.run("hold_sale", { ...held, evidence })).output).toMatchObject({ placed: false });
    await tools.run("hold_sale", { ...held, evidence });
    expect(calls.map((c) => c[2])).toEqual(["NADIAH FALCONER paid AED 30,000.00 on one passport."]);
  });

  it("tells the AI why a hold was refused", async () => {
    const { tools } = setup({ hold: async () => "ALREADY_DECIDED" });
    await tools.run("find_customer", { name: "nadiah" });
    await tools.run("customer_file", { who: "C1" });
    expect((await tools.run("hold_sale", held)).output).toEqual({ placed: false, reason: "Not placed: a compliance officer already decided on it." });
  });
});

describe("the answer", () => {
  const refs = new Refs();
  refs.sale(SALE, "NADIAH FALCONER");
  refs.customer(NADIAH, "NADIAH FALCONER");

  it("sends back our short names, codes and claims that aren't true", () => {
    expect(problemsWith("NADIAH FALCONER's sale waits for you.", "", refs, 0)).toEqual([]);
    expect(problemsWith("Look at S1 (NADIAH).", "", refs, 0)[0]).toContain("S1");
    expect(problemsWith("The result was DPMSR_REQUIRED.", "", refs, 0)).toHaveLength(1);
    expect(problemsWith("I have put the sale on hold.", "", refs, 0)).toHaveLength(1);
    expect(problemsWith("I have put the sale on hold.", "", refs, 1)).toEqual([]);
    expect(problemsWith("I cleared the sale.", "", refs, 1)).toHaveLength(1);
    expect(problemsWith("I can't clear the sale: that is yours to do.", "", refs, 0)).toEqual([]);
    // The officer's own voice.
    expect(problemsWith("Here is your reason.", "I escalated this sale because the cash was split.", refs, 0)).toEqual([]);
  });

  it("corrects by code what the AI left in", () => {
    expect(cleanText("**Sale** of NADIAH (S1), see C1.", refs)).toBe("Sale of NADIAH, see NADIAH FALCONER.");
    expect(cleanAnswer("I filed the report.", refs, 0)).toBe("I filed the report.\n\nNote from Mihak: the AI changed nothing in your records.");
    expect(cleanAnswer("I put it on hold and I cleared it.", refs, 1)).toContain("the AI only placed a hold");
    expect(cleanAnswer("I put it on hold.", refs, 1)).toBe("I put it on hold.");
  });

  it("has one sentence for customers, whatever the AI wrote", () => {
    const hint = "Dear Nadiah, we have paused your sale for an internal review.";
    expect(safeDraft(hint, "officer")).toBe(FOR_CUSTOMER);
    expect(safeDraft("Your sale is being checked.", "customer")).toBe(FOR_CUSTOMER);
    expect(safeDraft("Cash split over two passports.", null)).toBe("Cash split over two passports.");
    expect(safeDraft("", "customer")).toBe("");
    expect(problemsWith(`Message to send: ${hint}`, "", refs, 0)).toHaveLength(1);
    expect(problemsWith(`Say only: "${FOR_CUSTOMER}"`, "", refs, 0)).toEqual([]);
  });

  it("links only to records it was shown", async () => {
    const links = await resolveLinks(
      [{ ref: "S1", page: "review" }, { ref: "S1", page: "review" }, { ref: "C1", page: "report" }, { ref: "S1", page: "customer" }, { ref: "S9", page: "review" }],
      refs,
      async () => NADIAH,
    );
    expect(links).toEqual([
      { page: "review", id: SALE, label: "NADIAH FALCONER" },
      { page: "customer", id: NADIAH, label: "NADIAH FALCONER" },
    ]);
  });
});
