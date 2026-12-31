import "server-only";

import { z } from "zod";
import agent from "@/lib/ai/assistant-agent.json";
import {
  answerInput, askTools, cleanAnswer, cleanText, hideNumbers, problemsWith, putNumbersBack, Refs, resolveLinks,
  safeDraft, takeOutNumbers,
  type AnswerLink, type HoldResult, type OpenSale, type ShopData,
} from "@/lib/ai/ask-tools";
import { listMemories, type Memory } from "@/lib/ai/memory";
import { openNapsterSocket } from "@/lib/ai/napster";
import { converse, type Failure, type ToolHandler } from "@/lib/ai/session";
import type { CashRow, LinkAnswer } from "@/lib/ai/shop-cash";
import { describeIssues, parseArgs, when, whyOf } from "@/lib/ai/tools";
import { getAiAtWork, getReviewQueue } from "@/lib/cases/review";
import { findCustomers, getCustomerHistory } from "@/lib/customers/customers";
import { aiEnv } from "@/lib/env";
import { listReports } from "@/lib/reports/reports";
import { screenAgainstLists } from "@/lib/screening/lists";
import { supabaseAdmin } from "@/lib/supabase/server";

const CONVERSATION_MS = 70_000;
const MAX_STEPS = 14;
const RETRY: Failure[] = ["session_error", "session_closed", "provider_aborted"];
// "Hold it" right after an answer should work, tomorrow it should not.
const REMEMBER_QUESTIONS = 3;
const REMEMBER_MS = 30 * 60 * 1000;
/** After this a question that never finished counts as failed (as in ask_mihak, 0010). */
export const STUCK_MS = 120_000;

type Officer = { staffId: string; shopId: string; shopName: string };

// ---------- What the tools may read: this shop only ----------

const document = z.object({
  full_name: z.string(),
  mrz_name: z.string().nullable(),
  nationality: z.string(),
  date_of_birth: z.string(),
  created_at: z.string(),
});
const newest = <T extends { created_at: string }>(docs: T[]) => docs.toSorted((a, b) => b.created_at.localeCompare(a.created_at))[0];

const HOLD_REFUSED: Record<string, HoldResult> = {
  MH011: "ALREADY_ON_HOLD",
  MH005: "ALREADY_DECIDED",
  MH004: "NOT_CHECKED_YET",
  MH001: "NOT_OPEN",
};

function shopData({ shopId, staffId }: Officer, questionId: string): ShopData {
  const db = supabaseAdmin();
  let memories: Promise<Memory[]> | undefined; // read once per question
  return {
    memories: () => (memories ??= listMemories(shopId)),

    async earlier() {
      const { data, error } = await db
        .from("officer_questions")
        .select("asked_at, question, answer")
        .eq("officer_id", staffId)
        .eq("status", "done")
        .neq("id", questionId)
        .order("asked_at", { ascending: false })
        .limit(300);
      if (error) throw new Error(`Earlier questions lookup failed: ${error.code}`);
      return z
        .array(z.object({ asked_at: z.string(), question: z.string(), answer: z.string() }))
        .parse(data)
        .map((q) => ({ askedAt: q.asked_at, question: q.question, answer: q.answer }));
    },

    async remember(kind, text, customerId) {
      const { error } = await db.rpc("propose_memory", {
        p_question_id: questionId, p_kind: kind, p_text: text, p_customer_id: customerId,
      });
      if (!error) return "PROPOSED";
      if (error.code === "MH019") return "TOO_MANY";
      throw new Error(`Suggesting a memory failed: ${error.code}`);
    },

    waiting: () => getReviewQueue(shopId),
    aiAtWork: () => getAiAtWork(shopId),
    reports: () => listReports(shopId),
    findCustomers: (typed) => findCustomers(shopId, typed),
    history: (customerId) => getCustomerHistory(shopId, customerId),
    screen: screenAgainstLists,

    async openSales(): Promise<OpenSale[]> {
      const { data, error } = await db
        .from("cases")
        .select("id, customer_id, staff(display_name), id_documents(full_name, created_at), decisions(id), holds(resolved_at)")
        .eq("shop_id", shopId)
        .eq("status", "open")
        .order("opened_at", { ascending: true })
        .limit(50);
      if (error) throw new Error(`Open sales lookup failed: ${error.code}`);
      return z
        .array(
          z.object({
            id: z.uuid(),
            customer_id: z.uuid().nullable(),
            staff: z.object({ display_name: z.string() }).nullable(),
            id_documents: z.array(z.object({ full_name: z.string(), created_at: z.string() })),
            decisions: z.array(z.object({ id: z.uuid() })),
            holds: z.array(z.object({ resolved_at: z.string().nullable() })),
          }),
        )
        .parse(data)
        .map((c) => ({
          caseId: c.id,
          customerId: c.customer_id,
          customer: newest(c.id_documents)?.full_name ?? null,
          openedBy: c.staff?.display_name ?? "a cashier",
          checked: c.decisions.length > 0,
          onHold: c.holds.some((h) => h.resolved_at === null),
        }));
    },

    async customerOfSale(caseId) {
      const { data, error } = await db.from("cases").select("customer_id").eq("shop_id", shopId).eq("id", caseId).maybeSingle();
      if (error) throw new Error(`Sale lookup failed: ${error.code}`);
      return data?.customer_id ?? null;
    },

    async cash(since) {
      const [pay, links] = await Promise.all([
        db
          .from("payments")
          .select(
            `case_id, amount_fils, paid_at,
             cases!inner(shop_id, customer_id, reviews(disposition), id_documents(full_name, mrz_name, nationality, date_of_birth, created_at))`,
          )
          .eq("cases.shop_id", shopId)
          .eq("method", "cash")
          .is("voided_at", null)
          .gte("paid_at", since.toISOString())
          .order("paid_at", { ascending: false })
          .limit(1000),
        db
          .from("customer_links")
          .select("customer_a, customer_b, same_person")
          .eq("shop_id", shopId)
          .order("id", { ascending: false })
          .limit(1000),
      ]);
      if (pay.error) throw new Error(`Cash lookup failed: ${pay.error.code}`);
      if (links.error) throw new Error(`Link lookup failed: ${links.error.code}`);

      const rows: CashRow[] = z
        .array(
          z.object({
            case_id: z.uuid(),
            amount_fils: z.number().int(),
            paid_at: z.string(),
            cases: z.object({
              customer_id: z.uuid().nullable(),
              reviews: z.array(z.object({ disposition: z.string() })),
              id_documents: z.array(document),
            }),
          }),
        )
        .parse(pay.data)
        .flatMap((p) => {
          const doc = newest(p.cases.id_documents);
          if (!doc || !p.cases.customer_id) return []; // no passport yet: nobody to count it for
          return [{
            customerId: p.cases.customer_id,
            saleId: p.case_id,
            amountFils: p.amount_fils,
            paidAt: p.paid_at,
            escalated: p.cases.reviews.some((r) => r.disposition === "ESCALATED"),
            document: doc,
          }];
        });
      // Newest first: the first answer about a pair is the one that counts.
      const answers = new Map<string, LinkAnswer>();
      for (const l of links.data) {
        const key = `${l.customer_a} ${l.customer_b}`;
        if (!answers.has(key)) answers.set(key, { a: l.customer_a, b: l.customer_b, same: l.same_person });
      }
      return { rows, answers: [...answers.values()] };
    },

    async hold(caseId, reason, evidence) {
      const { error } = await db.rpc("hold_from_question", {
        p_question_id: questionId, p_case_id: caseId, p_reason_code: reason, p_evidence: evidence,
      });
      if (!error) return "PLACED";
      const refused = HOLD_REFUSED[error.code];
      if (!refused) throw new Error(`Placing the hold failed: ${error.code}`);
      return refused;
    },
  };
}

// ---------- Asking ----------

export type AskResult = { ok: true; questionId: string } | { ok: false; why: "NOT_AN_OFFICER" | "STILL_WORKING" | "DAILY_LIMIT" };

/** Step 1, inside the request: saves the question, so the page shows it at once. */
export async function askMihak(officerId: string, question: string): Promise<AskResult> {
  const { data, error } = await supabaseAdmin().rpc("ask_mihak", {
    p_officer_id: officerId,
    p_question: question,
    p_model: aiEnv() ? `napster:${agent.model}` : "none",
    p_prompt_version: agent.promptVersion,
  });
  if (!error) return { ok: true, questionId: String(data) };
  if (error.code === "MH009") return { ok: false, why: "NOT_AN_OFFICER" };
  if (error.code === "MH017") return { ok: false, why: "STILL_WORKING" };
  if (error.code === "MH018") return { ok: false, why: "DAILY_LIMIT" };
  throw new Error(`Saving the question failed: ${error.code}`);
}

/**
 * Step 2, after the response (after()): the AI picks its own steps and answers.
 * `saleId`: the sale the officer had open when they asked, if any.
 */
export async function answerQuestion(
  input: { questionId: string; question: string; officer: Officer; saleId?: string },
  { connect = openNapsterSocket, now = new Date() } = {},
): Promise<void> {
  const { questionId, officer } = input;
  const db = supabaseAdmin();
  const finish = async (p: { status: "done" | "failed"; answer?: string; draft?: string; links?: AnswerLink[]; failure?: string }) => {
    const { error } = await db.rpc("finish_question", {
      p_question_id: questionId, p_status: p.status, p_answer: p.answer ?? null, p_draft: p.draft || null,
      p_links: p.links ?? [], p_failure: p.failure ?? null,
    });
    // MH013: already finished (the answer arrived as we gave up). Fine.
    if (error && error.code !== "MH013") throw new Error(`Saving the answer failed: ${error.code}`);
  };

  try {
    const env = aiEnv();
    if (!env || !agent.agentId) return await finish({ status: "failed", failure: "not_configured" });

    const data = shopData(officer, questionId);
    const refs = new Refs();
    const { text, numbers } = takeOutNumbers(input.question);
    const [memories, sale, before] = await Promise.all([
      data.memories(),
      input.saleId ? saleInFront(officer.shopId, input.saleId, refs) : "",
      earlierQuestions(officer.staffId, questionId, now, refs),
    ]);
    const tools = askTools(data, refs, { now, numbers });

    let steps = 0;
    let holds = 0;
    // One after another, in the order things happened. A step that can't be
    // saved is reported, not fatal.
    let saving: Promise<unknown> = Promise.resolve();
    const logStep = (tool: string, finding: string, why: string | null) =>
      (saving = saving.then(async () => {
        const { error } = await db.rpc("log_question_step", { p_question_id: questionId, p_tool: tool, p_why: why, p_finding: finding });
        if (error) console.error(`Saving a step failed: ${error.code}`);
      }));

    const handlers: Record<string, ToolHandler> = {};
    for (const name of tools.toolNames) {
      handlers[name] = async (raw) => {
        steps += 1;
        if (steps > MAX_STEPS) return { output: { error: "No more steps for this question. Submit your answer with what you have." } };
        const args = parseArgs(raw);
        const { output, finding } = await tools.run(name, args);
        if ((output as { placed?: boolean }).placed) holds += 1;
        if (finding) await logStep(name, finding, whyOf(args));
        return { output };
      };
    }
    let sentBack = false; // once, so the AI can fix its own text; then code does
    handlers.submit_answer = async (raw) => {
      const parsed = answerInput.safeParse(parseArgs(raw));
      if (!parsed.success) return { output: { saved: false, fix: describeIssues(parsed.error) } };
      const { answer, links } = parsed.data;
      const draft = safeDraft(parsed.data.draft ?? "", parsed.data.draft_for);
      const problems = problemsWith(answer, draft, refs, holds, tools.suggestions());
      if (problems.length > 0 && !sentBack) {
        sentBack = true;
        return { output: { saved: false, fix: `${problems.join(". ")}. Submit again.` } };
      }
      await saving;
      await finish({
        status: "done",
        answer: putNumbersBack(cleanAnswer(answer, refs, holds, tools.suggestions()), numbers),
        draft: putNumbersBack(cleanText(draft, refs), numbers),
        links: await resolveLinks(links ?? [], refs, data.customerOfSale),
      });
      return { output: { saved: true }, finished: true };
    };

    const kept = memories.filter((m) => m.status === "active").length;
    const startMessage =
      `It is ${when(now.toISOString())} in Dubai. Shop: ${officer.shopName}.\n` +
      `Your memory holds ${kept} standing orders and notes of this shop, and your earlier conversations with this officer: recall_memory shows them.\n${before}${sale}` +
      `The compliance officer now asks:\n"""\n${text}\n"""`;
    const talk = async () =>
      converse(await connect({ ...env, NAPSTER_AGENT_ID: agent.agentId }), handlers, { timeoutMs: CONVERSATION_MS, startMessage });
    let result = await talk();
    // A connection that broke before the AI did anything: worth one more try.
    if (result.status === "failed" && steps === 0 && RETRY.includes(result.failure)) result = await talk();
    if (result.status === "failed") await finish({ status: "failed", failure: result.failure });
  } catch (err) {
    console.error("Ask Mihak failed:", err);
    await finish({ status: "failed", failure: "error" }).catch((e) => console.error("Recording that failed too:", e));
  }
}

async function saleInFront(shopId: string, saleId: string, refs: Refs): Promise<string> {
  const sale = await getSale(shopId, saleId);
  return sale ? `The officer has a sale open on screen: ${refs.sale(sale.id, sale.customer)}, customer ${sale.customer ?? "without a passport yet"}.\n` : "";
}

/** The sale "this sale" means. Null if this shop has no such sale. */
export async function getSale(shopId: string, saleId: string): Promise<{ id: string; customer: string | null } | null> {
  const { data, error } = await supabaseAdmin()
    .from("cases")
    .select("id, id_documents(full_name, created_at)")
    .eq("shop_id", shopId)
    .eq("id", saleId)
    .maybeSingle();
  if (error) throw new Error(`Sale lookup failed: ${error.code}`);
  if (!data) return null;
  const docs = z.array(z.object({ full_name: z.string(), created_at: z.string() })).parse(data.id_documents);
  return { id: saleId, customer: newest(docs)?.full_name ?? null };
}

/** The last few answers, so "why?" and "hold it" make sense. */
async function earlierQuestions(officerId: string, questionId: string, now: Date, refs: Refs): Promise<string> {
  const list = (await listQuestions(officerId, REMEMBER_QUESTIONS + 1)).filter(
    (q) => q.id !== questionId && q.status === "done" && now.getTime() - Date.parse(q.askedAt) < REMEMBER_MS,
  );
  if (list.length === 0) return "";
  const lines = list.slice(0, REMEMBER_QUESTIONS).reverse().map((q) => {
    const about = q.links.map((l) => `${l.page === "customer" ? refs.customer(l.id, l.label) : refs.sale(l.id, l.label)} is ${l.page === "customer" ? "customer" : "the sale of"} ${l.label}`);
    return `Officer: ${q.question}\nYou: ${q.answer}${q.draft ? `\nYour draft: ${q.draft}` : ""}${about.length ? `\n(${about.join("; ")})` : ""}`;
  });
  return hideNumbers(`Earlier in this conversation (facts may have changed since, look again if they matter):\n"""\n${lines.join("\n")}\n"""\n`);
}

// ---------- Showing ----------

const questionsSchema = z.array(
  z.object({
    id: z.uuid(),
    question: z.string(),
    status: z.enum(["running", "done", "failed"]),
    asked_at: z.string(),
    answer: z.string().nullable(),
    draft: z.string().nullable(),
    failure: z.string().nullable(),
    links: z.array(z.object({ page: z.enum(["review", "report", "customer"]), id: z.uuid(), label: z.string() })),
    officer_question_steps: z.array(z.object({ step_no: z.number(), tool: z.string(), why: z.string().nullable(), finding: z.string() })),
  }),
);

/** The officer's own questions, newest first. A stuck one shows as failed. */
export async function listQuestions(officerId: string, limit = 10, now = new Date()) {
  const { data, error } = await supabaseAdmin()
    .from("officer_questions")
    .select("id, question, status, asked_at, answer, draft, failure, links, officer_question_steps(step_no, tool, why, finding)")
    .eq("officer_id", officerId)
    .order("asked_at", { ascending: false })
    .limit(limit)
    .order("step_no", { referencedTable: "officer_question_steps", ascending: true });
  if (error) throw new Error(`Questions lookup failed: ${error.code}`);
  return questionsSchema.parse(data).map((q) => {
    const stuck = q.status === "running" && now.getTime() - Date.parse(q.asked_at) > STUCK_MS;
    return {
      id: q.id,
      question: q.question,
      status: stuck ? ("failed" as const) : q.status,
      failure: stuck ? "timeout" : q.failure,
      askedAt: q.asked_at,
      answer: q.answer,
      draft: q.draft,
      links: q.links,
      steps: q.officer_question_steps,
    };
  });
}
export type AskedQuestion = Awaited<ReturnType<typeof listQuestions>>[number];
