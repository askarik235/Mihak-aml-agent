import "server-only";

import agent from "@/lib/ai/watcher-agent.json";
import { alertOfficer } from "@/lib/ai/alerts";
import { openNapsterSocket } from "@/lib/ai/napster";
import { converse, type ToolHandler } from "@/lib/ai/session";
import { investigation } from "@/lib/ai/investigate";
import { loadedMemoriesSchema, standingOrders } from "@/lib/ai/orders";
import { answerText, questionText } from "@/lib/ai/questions";
import { raiseToFloor, riskFloor } from "@/lib/ai/risk-floor";
import {
  aiContextSchema,
  describeIssues,
  holdInputSchema,
  opinionSchema,
  otherCustomersSchema,
  parseArgs,
  questionInputSchema,
  whyOf,
} from "@/lib/ai/tools";
import { aiEnv } from "@/lib/env";
import { screenAgainstLists } from "@/lib/screening/lists";
import { supabaseAdmin } from "@/lib/supabase/server";

// The AI's own time; waiting for the cashier comes on top (at most 2 questions).
// All of it must fit in the page's maxDuration, and each stretch in the
// database's 90 seconds (private.ai_running, migration 0008).
const CONVERSATION_MS = 60_000;
const ANSWER_WAIT_MS = 45_000;
const ANSWER_POLL_MS = 1_500;

/**
 * Step 1, inside the check request: records that the AI is now reviewing this
 * check, BEFORE the page shows the result. From here the database refuses to
 * finish the sale until the AI is done (at most 90 seconds).
 * Null: this check already has one, or the case moved on.
 */
export async function startAiReview(decisionId: string): Promise<string | null> {
  const env = aiEnv();
  const { data, error } = await supabaseAdmin().rpc("start_ai_review", {
    p_decision_id: decisionId,
    p_model: env ? `napster:${agent.model}` : "none",
    p_prompt_version: agent.promptVersion,
  });
  if (error) throw new Error(`Starting the AI review failed: ${error.code}`);
  return data ? String(data) : null;
}

/**
 * Step 2, after the response (after()): the AI investigates, choosing its own
 * steps, and answers. It can ask the cashier, add holds and write an opinion.
 * It can't clear, release or file.
 */
export async function watchReview(
  reviewId: string,
  { connect = openNapsterSocket, answerWaitMs = ANSWER_WAIT_MS, pollMs = ANSWER_POLL_MS } = {},
): Promise<void> {
  const db = supabaseAdmin();
  const env = aiEnv();

  // Set once code has seen a split across customers, or orders of the officer:
  // if the AI then breaks down, code places the hold, so a broken AI never lets
  // it slip through.
  const ifAiFails: (() => Promise<void>)[] = [];
  const fail = async (failure: string) => {
    for (const step of ifAiFails) await step();
    const { error: e } = await db.rpc("finish_ai_review", {
      p_ai_review_id: reviewId,
      p_status: "failed",
      p_opinion: null,
      p_failure: failure,
    });
    // MH013: already finished (the opinion arrived as we gave up). Fine.
    if (e && e.code !== "MH013") console.error(`Recording the AI failure failed: ${e.code}`);
  };

  let caseId: string | undefined;
  let needsOfficer = false;
  try {
    if (!env) return await fail("not_configured");

    const [loaded, connected, memories] = await Promise.all([
      db.rpc("load_ai_context", { p_ai_review_id: reviewId }),
      db.rpc("load_connected_customers", { p_ai_review_id: reviewId }),
      db.rpc("load_memories", { p_ai_review_id: reviewId }),
    ]);
    if (loaded.error) throw new Error(`Loading the AI context failed: ${loaded.error.code}`);
    if (connected.error) throw new Error(`Loading connected customers failed: ${connected.error.code}`);
    if (memories.error) throw new Error(`Loading the memory failed: ${memories.error.code}`);
    const ctx = aiContextSchema.parse(loaded.data);
    caseId = ctx.case.id;
    needsOfficer = ctx.decision.action === "PAUSE_FOR_REVIEW" || ctx.decision.action === "STOP_AND_ESCALATE";
    const orders = standingOrders(loadedMemoriesSchema.parse(memories.data), ctx.payments);
    const looking = investigation(ctx, otherCustomersSchema.parse(connected.data), screenAgainstLists, orders);

    let holds = 0;
    if (looking.overLimitTogether) {
      ifAiFails.push(async () => {
        if (holds > 0) return;
        const { error: e } = await db.rpc("ai_place_hold", {
          p_ai_review_id: reviewId, p_reason_code: "STRUCTURING", p_evidence: looking.splitEvidence.slice(0, 1000),
        });
        // MH013: the opinion was saved after all, or an officer already decided.
        if (e) return void (e.code !== "MH013" && console.error(`The fallback hold failed: ${e.code}`));
        needsOfficer = true;
      });
    }

    // The officer's step list. Written one after another, in the order things
    // happened. A step that can't be saved is reported, not fatal.
    let saving: Promise<unknown> = Promise.resolve();
    const logStep = (tool: string, finding: string, why: string | null = null) =>
      (saving = saving.then(async () => {
        const { error: e } = await db.rpc("log_ai_step", {
          p_ai_review_id: reviewId, p_tool: tool, p_why: why, p_finding: finding.slice(0, 600),
        });
        if (e) console.error(`Saving an AI step failed: ${e.code}`);
      }));

    const holdForOrders = async (hold: { ids: string[]; evidence: string }): Promise<boolean> => {
      const { error: e } = await db.rpc("ai_hold_for_orders", { p_ai_review_id: reviewId, p_memory_ids: hold.ids, p_evidence: hold.evidence });
      if (e) {
        // MH013: an officer already decided. MH020: the order was just ended.
        if (e.code !== "MH013" && e.code !== "MH020") console.error(`Holding for a standing order failed: ${e.code}`);
        return false;
      }
      holds += 1;
      needsOfficer = true;
      return true;
    };
    const settleOrders = async () => {
      const left = orders.leftOver();
      if (!left) return;
      await logStep("judge_orders", left.finding);
      if (left.hold && (await holdForOrders(left.hold))) {
        await logStep("place_hold", "Mihak's code put the sale on hold: a standing order is about this customer.");
      }
    };
    ifAiFails.push(settleOrders);

    const handlers: Record<string, ToolHandler> = {};
    for (const name of looking.toolNames) {
      handlers[name] = async (raw) => {
        const args = parseArgs(raw);
        const { output, finding } = looking.run(name, args);
        await logStep(name, finding, whyOf(args));
        return { output };
      };
    }

    // Checks for the cashier's answer until it's there or time is up.
    const waitForAnswer = async (questionId: string, code: string): Promise<string> => {
      const until = Date.now() + answerWaitMs;
      for (;;) {
        await new Promise((r) => setTimeout(r, pollMs));
        const last = Date.now() >= until; // the last look also stops waiting
        const { data, error: e } = await db.rpc("read_ai_answer", { p_question_id: questionId, p_close: last });
        if (e) throw new Error(`Reading the cashier's answer failed: ${e.code}`);
        if (data) {
          const text = answerText(code, String(data));
          await logStep("cashier_answer", `The cashier answered: ${text}.`);
          return `The cashier answered: "${text}". Continue your investigation with your tools.`;
        }
        if (last) {
          await logStep("cashier_answer", "No answer from the cashier in time.");
          return "The cashier did not answer in time. Treat it as unknown, say so in your opinion, and continue with your tools.";
        }
      }
    };

    let waiting = false; // for the cashier: nothing gets decided meanwhile
    const WAIT = "The cashier's answer is still coming. Do nothing until it arrives.";
    handlers.ask_cashier = async (raw) => {
      const args = parseArgs(raw);
      const input = questionInputSchema.safeParse(args);
      if (!input.success) return { output: { asked: false, fix: describeIssues(input.error) } };
      const code = input.data.question;
      const asked = await db.rpc("ai_ask_cashier", { p_ai_review_id: reviewId, p_question_code: code });
      if (asked.error) return { output: { asked: false, reason: waiting ? WAIT : "No more questions. Continue without it." } };
      waiting = true;
      await logStep("ask_cashier", `Asked the cashier. ${questionText(code)}`, whyOf(args));
      return {
        output: { asked: true, note: "The answer will arrive as a message. Reply only: waiting. Then continue when it is here." },
        later: waitForAnswer(String(asked.data), code).finally(() => (waiting = false)),
      };
    };

    handlers.place_hold = async (raw) => {
      if (waiting) return { output: { placed: false, reason: WAIT } };
      const input = holdInputSchema.safeParse(parseArgs(raw));
      if (!input.success) return { output: { placed: false, fix: describeIssues(input.error) } };
      const { error: e } = await db.rpc("ai_place_hold", {
        p_ai_review_id: reviewId,
        p_reason_code: input.data.reason_code,
        p_evidence: input.data.evidence,
      });
      if (e) return { output: { placed: false, reason: "The hold could not be placed." } };
      holds += 1;
      needsOfficer = true;
      await logStep("place_hold", "Put the sale on hold for the compliance officer.");
      return { output: { placed: true, note: "The sale is paused until the compliance officer reviews it." } };
    };

    handlers.judge_orders = async (raw) => {
      if (waiting) return { output: { saved: false, reason: WAIT } };
      const args = parseArgs(raw);
      const verdict = orders.judge(args);
      if (!verdict.ok) return { output: { saved: false, fix: verdict.fix } };
      await logStep("judge_orders", verdict.finding, whyOf(args));
      if (!verdict.hold) return { output: { saved: true, sale_on_hold: false } };
      const placed = await holdForOrders(verdict.hold);
      if (placed) await logStep("place_hold", "Put the sale on hold for the compliance officer, as ordered.");
      return {
        output: placed
          ? { saved: true, sale_on_hold: true, note: "The sale is on hold because of the order. Don't place another hold for the same reason. Mention it in your opinion." }
          : { saved: true, sale_on_hold: false, note: "The hold could not be placed: an officer just decided or ended the order." },
      };
    };

    // Sent back at most once each, so the text matches the facts; after that
    // code raises the risk itself. An opinion is never refused forever.
    let sentBackForLeads = false;
    let sentBackForOrders = false;
    let sentBackForRisk = false;
    handlers.submit_opinion = async (raw) => {
      if (waiting) return { output: { saved: false, reason: WAIT } };
      const input = opinionSchema.safeParse(parseArgs(raw));
      if (!input.success) return { output: { saved: false, fix: describeIssues(input.error) } };
      const unopened = looking.unopened();
      if (unopened.length > 0 && !sentBackForLeads) {
        sentBackForLeads = true;
        return { output: { saved: false, fix: `Not finished: first use ${unopened.join(" and ")}, then submit again.` } };
      }
      if (orders.unjudged().length > 0) {
        if (!sentBackForOrders) {
          sentBackForOrders = true;
          return { output: { saved: false, fix: `Not finished: first give your verdict on ${orders.unjudged().join(", ")} with judge_orders, then submit again.` } };
        }
        await settleOrders();
      }
      const floor = riskFloor({
        screening: ctx.decision.screening,
        signals: looking.signals,
        overLimitTogether: looking.overLimitTogether,
        holds,
      });
      const { summary, evidence, draft_note } = input.data;
      const opinion = raiseToFloor(
        { ...input.data, summary: orders.clean(summary), evidence: evidence.map(orders.clean), draft_note: orders.clean(draft_note) },
        floor,
      );
      const raised = opinion.risk !== input.data.risk || opinion.recommendation !== input.data.recommendation;
      if (raised && !sentBackForRisk) {
        sentBackForRisk = true;
        return {
          output: {
            saved: false,
            fix: `The lowest allowed is risk "${floor.risk}" with "${floor.recommendation}", because ${floor.because.join(", and ")}. Write the opinion again to match.`,
          },
        };
      }
      await logStep("submit_opinion", raised
        ? `Gave its opinion. Mihak's code raised it to ${opinion.risk} risk, because ${floor.because.join(", and ")}.`
        : `Gave its opinion: ${opinion.risk} risk.`);
      const { error: e } = await db.rpc("finish_ai_review", {
        p_ai_review_id: reviewId,
        p_status: "done",
        p_opinion: opinion,
        p_failure: null,
      });
      if (e) throw new Error(`Saving the AI opinion failed: ${e.code}`);
      if (opinion.recommendation === "escalate") needsOfficer = true;
      return { output: { saved: true }, finished: true };
    };

    const result = await converse(await connect(env), handlers, { timeoutMs: CONVERSATION_MS });
    if (result.status === "failed") await fail(result.failure);
  } catch (err) {
    console.error("AI watcher failed:", err);
    await fail("error");
  }

  // Tell the officer when a person is needed: the code paused, the AI held,
  // or it recommends escalating. Also when the AI failed on a paused sale.
  if (needsOfficer && caseId) await alertOfficer(reviewId, caseId);
}
