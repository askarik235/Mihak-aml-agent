import "server-only";

import { openNapsterSocket } from "@/lib/ai/napster";
import listener from "@/lib/ai/listener-agent.json";
import speaker from "@/lib/ai/speaker-agent.json";
import { hear, speak, spokenText } from "@/lib/ai/voice";
import { appendAudit } from "@/lib/audit/append";
import { aiEnv } from "@/lib/env";
import { supabaseAdmin } from "@/lib/supabase/server";

/** Speak and Listen presses of one shop in 24 hours, together. Each costs a few cents. */
export const DAILY_VOICE_LIMIT = 50;
type Officer = { staffId: string; shopId: string };

/**
 * Counts this press, or says no when the shop had enough for today. The log
 * is the counter: it can't be reset, and it shows who used the voice when.
 * Two presses in the same instant could both pass; that costs cents.
 */
async function mayUseVoice(officer: Officer, kind: "voice_listen" | "voice_speak"): Promise<boolean> {
  const { count, error } = await supabaseAdmin()
    .from("audit_log")
    .select("seq", { count: "exact", head: true })
    .eq("shop_id", officer.shopId)
    .eq("event", "ai_output")
    .in("data->>kind", ["voice_listen", "voice_speak"])
    .gt("created_at", new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString());
  // Not knowing the count means no: this is what guards the credit.
  if (error || count === null) throw new Error(`Voice count failed: ${error?.code ?? "no count"}`);
  if (count >= DAILY_VOICE_LIMIT) return false;
  await appendAudit(officer.shopId, { actor: `staff:${officer.staffId}`, event: "ai_output", data: { kind } });
  return true;
}

const open = (agentId: string) => {
  const env = aiEnv();
  if (!env) throw new Error("The AI is not set up");
  return openNapsterSocket({ ...env, NAPSTER_AGENT_ID: agentId }, "audio");
};

/** The sound of one finished answer to this officer's own question. */
export async function sayAnswer(officer: Officer, questionId: string): Promise<ReadableStream<Uint8Array> | "NO_ANSWER" | "DAILY_LIMIT"> {
  const { data, error } = await supabaseAdmin()
    .from("officer_questions")
    .select("answer")
    .eq("id", questionId)
    .eq("officer_id", officer.staffId)
    .eq("status", "done")
    .maybeSingle();
  if (error) throw new Error(`Answer lookup failed: ${error.code}`);
  if (!data?.answer) return "NO_ANSWER";
  if (!(await mayUseVoice(officer, "voice_listen"))) return "DAILY_LIMIT";
  return speak(await open(speaker.agentId), spokenText(String(data.answer)));
}

/** What the officer said, as text. Nothing is asked here: they check it first. Null = today's limit. */
export async function hearOfficer(officer: Officer, sound: Uint8Array): Promise<string | null> {
  if (!(await mayUseVoice(officer, "voice_speak"))) return null;
  return hear(await open(listener.agentId), sound);
}
