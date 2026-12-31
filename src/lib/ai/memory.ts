import "server-only";

import { z } from "zod";
import { supabaseAdmin } from "@/lib/supabase/server";

// Mihak's memory (migration 0011): what an officer told it to keep in mind.
// The AI can suggest one; only an officer keeps or ends it.

const name = z.object({ display_name: z.string() }).nullable();
const memorySchema = z.object({
  id: z.uuid(),
  question_id: z.uuid(),
  kind: z.enum(["ORDER", "NOTE"]),
  text: z.string(),
  status: z.enum(["proposed", "active", "declined", "ended"]),
  proposed_at: z.string(),
  answered_at: z.string().nullable(),
  ended_at: z.string().nullable(),
  answerer: name,
  ender: name,
  customer: z
    .object({ id: z.uuid(), id_documents: z.array(z.object({ full_name: z.string(), created_at: z.string() })) })
    .nullable(),
  memory_uses: z.array(
    z.object({
      holds: z.object({
        placed_at: z.string(),
        case_id: z.uuid(),
        cases: z.object({ id_documents: z.array(z.object({ full_name: z.string(), created_at: z.string() })) }),
      }),
    }),
  ),
});
export type Memory = {
  id: string;
  questionId: string;
  kind: "ORDER" | "NOTE";
  text: string;
  status: z.infer<typeof memorySchema>["status"];
  proposedAt: string;
  kept: { by: string; at: string } | null;
  ended: { by: string; at: string } | null;
  about: { customerId: string; name: string } | null;
  /** Sales this order stopped, newest first. */
  stopped: { caseId: string; customer: string; at: string }[];
};

const newestName = (docs: { full_name: string; created_at: string }[]) =>
  docs.toSorted((a, b) => b.created_at.localeCompare(a.created_at))[0]?.full_name ?? "a customer";

/** Everything this shop's officers told Mihak, newest first, or what one of these questions led to. */
export async function listMemories(shopId: string, questionIds?: string[]): Promise<Memory[]> {
  if (questionIds?.length === 0) return [];
  const query = supabaseAdmin()
    .from("memories")
    .select(
      `id, question_id, kind, text, status, proposed_at, answered_at, ended_at,
       answerer:staff!memories_answered_fk(display_name), ender:staff!memories_ended_fk(display_name),
       customer:customers!memories_customer_fk(id, id_documents(full_name, created_at)),
       memory_uses(holds(placed_at, case_id, cases(id_documents(full_name, created_at))))`,
    )
    .eq("shop_id", shopId);
  const { data, error } = await (questionIds ? query.in("question_id", questionIds) : query)
    .order("proposed_at", { ascending: false })
    .limit(200);
  if (error) throw new Error(`Memory lookup failed: ${error.code}`);
  return z.array(memorySchema).parse(data).map((m) => ({
    id: m.id,
    questionId: m.question_id,
    kind: m.kind,
    text: m.text,
    status: m.status,
    proposedAt: m.proposed_at,
    kept: m.answered_at && m.status !== "declined" ? { by: m.answerer?.display_name ?? "an officer", at: m.answered_at } : null,
    ended: m.ended_at ? { by: m.ender?.display_name ?? "an officer", at: m.ended_at } : null,
    about: m.customer ? { customerId: m.customer.id, name: newestName(m.customer.id_documents) } : null,
    stopped: m.memory_uses
      .map((u) => ({ caseId: u.holds.case_id, customer: newestName(u.holds.cases.id_documents), at: u.holds.placed_at }))
      .sort((a, b) => b.at.localeCompare(a.at)),
  }));
}

export type MemoryAnswer = "KEEP" | "DECLINE" | "END";
export type MemoryAnswered = "SAVED" | "NOT_AN_OFFICER" | "ALREADY_ANSWERED" | "FULL";

export async function answerMemory(officerId: string, memoryId: string, answer: MemoryAnswer): Promise<MemoryAnswered> {
  const { error } = await supabaseAdmin().rpc("answer_memory", {
    p_officer_id: officerId, p_memory_id: memoryId, p_answer: answer,
  });
  if (!error) return "SAVED";
  if (error.code === "MH009") return "NOT_AN_OFFICER";
  if (error.code === "MH020") return "ALREADY_ANSWERED";
  if (error.code === "MH019") return "FULL";
  throw new Error(`Saving the memory answer failed: ${error.code}`);
}
