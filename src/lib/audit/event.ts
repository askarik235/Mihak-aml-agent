// Audit event shape and the safety net that runs before anything is sent to
// the database. Pure (no database), so it is unit-tested directly.
// Contract: docs/TOOLS.md section 2.8. The database re-checks all of this.

export const AUDIT_EVENTS = [
  "case_opened", "payment_recorded", "payment_voided",
  "id_uploaded", "id_extracted", "id_unreadable",
  "rule_checked", "screened", "decided", "report_drafted",
  "review_recorded", "report_marked_submitted", "case_closed",
  "ai_output", "alert_sent", "question_answered", "same_person_answered",
  "officer_asked", "memory_changed",
] as const;

export type AuditEventName = (typeof AUDIT_EVENTS)[number];
export type Actor = `staff:${string}` | "agent" | "system";

export type AuditEvent = {
  caseId?: string;
  actor: Actor;
  event: AuditEventName;
  data?: Record<string, unknown>; // ids and outcomes only
};

export const MAX_DATA_BYTES = 8192;
export const MAX_BATCH = 50;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// Keys that suggest an ID photo or a credential is about to be logged
// permanently. Cheap net for mistakes; the real rule is "ids and outcomes".
const BANNED_KEY = /password|secret|token|api_?key|authorization|base64|^image$|^image_?data$|^photo$/i;

function findBannedKey(value: unknown, path: string): string | null {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const hit = findBannedKey(value[i], `${path}[${i}]`);
      if (hit) return hit;
    }
  } else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      if (BANNED_KEY.test(k)) return `${path}.${k}`;
      const hit = findBannedKey(v, `${path}.${k}`);
      if (hit) return hit;
    }
  }
  return null;
}

/** Throws if the event must not be written. Messages name fields, never values. */
export function validateAuditEvent(e: AuditEvent): void {
  if (!AUDIT_EVENTS.includes(e.event)) throw new Error(`audit: unknown event "${e.event}"`);
  const actorOk =
    e.actor === "agent" || e.actor === "system" || (e.actor.startsWith("staff:") && UUID.test(e.actor.slice(6)));
  if (!actorOk) throw new Error("audit: actor must be staff:<uuid>, agent or system");
  if (e.caseId !== undefined && !UUID.test(e.caseId)) throw new Error("audit: caseId must be a uuid");

  const data = e.data ?? {};
  const banned = findBannedKey(data, "data");
  if (banned) throw new Error(`audit: ${banned} looks like an image or a secret; log ids and outcomes only`);
  const bytes = new TextEncoder().encode(JSON.stringify(data)).length;
  if (bytes > MAX_DATA_BYTES) throw new Error(`audit: data is ${bytes} bytes (max ${MAX_DATA_BYTES})`);
}

/** The JSON array append_audit() expects, after validating every event. */
export function toRpcEvents(events: readonly AuditEvent[]) {
  if (events.length < 1 || events.length > MAX_BATCH) {
    throw new Error(`audit: a batch must have 1 to ${MAX_BATCH} events`);
  }
  return events.map((e) => {
    validateAuditEvent(e);
    return { case_id: e.caseId ?? null, actor: e.actor, event: e.event, data: e.data ?? {} };
  });
}
