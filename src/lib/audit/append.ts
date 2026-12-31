import "server-only";
import { toRpcEvents, type AuditEvent } from "@/lib/audit/event";
import { supabaseAdmin } from "@/lib/supabase/server";

export type ChainHead = { seq: number; hash: string };
export type ChainCheck = { ok: boolean; events: number; firstBadSeq: number | null; headHash: string | null };

/**
 * The ONLY way to write to audit_log (the database refuses direct writes).
 * Appends the events in order, in one database call and one transaction,
 * so a batch is all written or not at all. Throws on any failure: callers
 * must not carry on as if a step was logged when it wasn't.
 */
export async function appendAuditBatch(shopId: string, events: readonly AuditEvent[]): Promise<ChainHead> {
  const { data, error } = await supabaseAdmin().rpc("append_audit", {
    p_shop_id: shopId,
    p_events: toRpcEvents(events),
  });
  if (error || !Array.isArray(data) || data.length !== 1) {
    throw new Error(`appendAudit failed${error ? `: ${error.message}` : ""}`);
  }
  return { seq: Number(data[0].seq), hash: data[0].hash };
}

export const appendAudit = (shopId: string, event: AuditEvent) => appendAuditBatch(shopId, [event]);

/** Recomputes the shop's whole chain in the database. Read-only. */
export async function verifyAuditChain(shopId: string): Promise<ChainCheck> {
  const { data, error } = await supabaseAdmin().rpc("verify_audit_chain", { p_shop_id: shopId });
  if (error || !Array.isArray(data) || data.length !== 1) {
    throw new Error(`verifyAuditChain failed${error ? `: ${error.message}` : ""}`);
  }
  const r = data[0];
  return {
    ok: r.ok,
    events: Number(r.events),
    firstBadSeq: r.first_bad_seq === null ? null : Number(r.first_bad_seq),
    headHash: r.head_hash,
  };
}
