import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { decryptImage } from "@/lib/identity/image-crypto";

// Fake Supabase: remembers what was sent, answers what the test says.
const fake = vi.hoisted(() => ({
  files: new Map<string, Buffer>(),
  rpcArgs: {} as Record<string, unknown>,
  rpcError: null as { code: string; message: string } | null,
  uploadError: null as { message: string } | null,
  key: Buffer.alloc(32, 7),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/env", () => ({ idUploadEnv: () => ({ ID_IMAGE_KEY: fake.key }) }));
vi.mock("@/lib/supabase/server", () => ({
  supabaseAdmin: () => ({
    storage: {
      from: () => ({
        upload: async (path: string, body: Buffer) => {
          if (!fake.uploadError) fake.files.set(path, body);
          return { error: fake.uploadError };
        },
        remove: async (paths: string[]) => {
          paths.forEach((p) => fake.files.delete(p));
          return { error: null };
        },
      }),
    },
    rpc: async (_name: string, args: Record<string, unknown>) => {
      fake.rpcArgs = args;
      return { error: fake.rpcError };
    },
  }),
}));

import { saveIdDocument } from "@/lib/cases/save-id";

const photo = new TextEncoder().encode("synthetic photo bytes");
const input = {
  staff: { staffId: "staff-1", shopId: "shop-1", shopName: "Demo", displayName: "Ann", role: "staff" as const },
  caseId: "case-1",
  document: {
    documentType: "passport" as const, fullName: "AMINA ROSE SPECIMEN", mrzName: "SPECIMEN<<AMINA<ROSE", nationality: "UTO",
    dateOfBirth: "1991-03-14", documentNumber: "X12Z45678", expiryDate: "2031-03-13", mrzValid: true,
  },
  photo,
  attempts: 2,
};

beforeEach(() => {
  fake.files.clear();
  fake.rpcError = null;
  fake.uploadError = null;
});

describe("saveIdDocument", () => {
  it("stores only an encrypted photo, in the case's folder, with its fingerprint", async () => {
    expect(await saveIdDocument(input)).toBe("SAVED");
    const [[path, stored]] = [...fake.files];
    expect(path).toMatch(/^shop-1\/case-1\/[0-9a-f-]{36}\.bin$/);
    expect(stored.includes(Buffer.from(photo))).toBe(false);
    expect(decryptImage(stored, fake.key, path).equals(Buffer.from(photo))).toBe(true);
    expect(fake.rpcArgs).toMatchObject({
      p_staff_id: "staff-1",
      p_case_id: "case-1",
      p_image_path: path,
      p_image_sha256: createHash("sha256").update(stored).digest("hex"),
      p_attempts: 2,
    });
  });

  it("removes the photo again when the database refuses", async () => {
    fake.rpcError = { code: "MH002", message: "x" };
    expect(await saveIdDocument(input)).toBe("OTHER_CUSTOMER");
    fake.rpcError = { code: "MH001", message: "x" };
    expect(await saveIdDocument(input)).toBe("NO_OPEN_CASE");
    expect(fake.files.size).toBe(0);
  });

  it("never repeats customer details in an error", async () => {
    fake.rpcError = { code: "23514", message: "Failing row contains (AMINA ROSE SPECIMEN, X12Z45678)" };
    const error = await saveIdDocument(input).catch((e: Error) => e.message);
    expect(error).toBe("Saving the ID failed: 23514");
    expect(fake.files.size).toBe(0);
  });

  it("doesn't touch the database when the photo can't be stored", async () => {
    fake.uploadError = { message: "bucket down" };
    fake.rpcArgs = {};
    await expect(saveIdDocument(input)).rejects.toThrow("ID photo upload failed");
    expect(fake.rpcArgs).toEqual({});
  });
});
