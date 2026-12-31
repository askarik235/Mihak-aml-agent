import { describe, expect, it } from "vitest";
import { MAX_BATCH, toRpcEvents, validateAuditEvent, type AuditEvent } from "@/lib/audit/event";

const CASE = "11111111-2222-4333-8444-555555555555";
const STAFF = "staff:aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee" as const;

describe("validateAuditEvent", () => {
  it("accepts ids and outcomes", () => {
    expect(() =>
      validateAuditEvent({ caseId: CASE, actor: STAFF, event: "decided", data: { action: "PROCEED", reasons: [] } }),
    ).not.toThrow();
    expect(() => validateAuditEvent({ actor: "system", event: "case_closed" })).not.toThrow();
  });

  it("rejects unknown events and malformed actors or case ids", () => {
    expect(() => validateAuditEvent({ actor: "system", event: "tool_call_rejected" } as unknown as AuditEvent)).toThrow(
      /unknown event/,
    );
    expect(() => validateAuditEvent({ actor: "staff:bob", event: "decided" } as AuditEvent)).toThrow(/actor/);
    expect(() => validateAuditEvent({ caseId: "42", actor: "agent", event: "decided" })).toThrow(/caseId/);
  });

  it("refuses keys that look like an image or a secret, even nested", () => {
    for (const data of [
      { image: "..." },
      { upload: { imageData: "..." } },
      { headers: [{ Authorization: "..." }] },
      { tool_secret: "..." },
      { photo: "..." },
    ]) {
      expect(() => validateAuditEvent({ actor: "agent", event: "id_uploaded", data })).toThrow(/image or a secret/);
    }
    // An object path in storage is a reference, not the image: allowed.
    expect(() => validateAuditEvent({ actor: "agent", event: "id_uploaded", data: { image_path: "a/b" } })).not.toThrow();
  });

  it("never puts the value in the error message", () => {
    expect(() => validateAuditEvent({ actor: "agent", event: "id_uploaded", data: { api_key: "sk-VERYSECRET" } })).toThrow(
      expect.objectContaining({ message: expect.not.stringContaining("VERYSECRET") }),
    );
  });

  it("caps data at 8 KB", () => {
    expect(() =>
      validateAuditEvent({ actor: "agent", event: "screened", data: { note: "x".repeat(9000) } }),
    ).toThrow(/bytes/);
  });
});

describe("toRpcEvents", () => {
  it("maps to the database's field names, in order", () => {
    expect(
      toRpcEvents([
        { caseId: CASE, actor: "agent", event: "payment_recorded", data: { amount_fils: 3_000_000 } },
        { actor: "system", event: "case_closed" },
      ]),
    ).toEqual([
      { case_id: CASE, actor: "agent", event: "payment_recorded", data: { amount_fils: 3_000_000 } },
      { case_id: null, actor: "system", event: "case_closed", data: {} },
    ]);
  });

  it("rejects empty and oversized batches, and any bad event in a batch", () => {
    expect(() => toRpcEvents([])).toThrow(/batch/);
    expect(() => toRpcEvents(Array(MAX_BATCH + 1).fill({ actor: "system", event: "case_closed" }))).toThrow(/batch/);
    expect(() =>
      toRpcEvents([{ actor: "system", event: "case_closed" }, { actor: "nobody", event: "decided" } as unknown as AuditEvent]),
    ).toThrow(/actor/);
  });
});
