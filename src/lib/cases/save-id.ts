import "server-only";

import { createHash, randomUUID } from "node:crypto";
import { idUploadEnv } from "@/lib/env";
import { encryptImage, IMAGE_KEY_VERSION } from "@/lib/identity/image-crypto";
import { supabaseAdmin } from "@/lib/supabase/server";
import type { StaffSession } from "@/lib/auth/login";
import type { IdDocument } from "@/lib/types";

/** Stored with every ID, so we always know what read it. */
export const SCANNER = "PP-OCRv6 (browser) + read-passport v1";

export type SaveIdResult = "SAVED" | "NO_OPEN_CASE" | "OTHER_CUSTOMER";

/**
 * Encrypts the photo, stores it, then saves the customer, the ID and both
 * audit events in one database transaction. The file goes first: an ID row
 * must never point at a photo that isn't there. If the database says no,
 * the file is removed again.
 */
export async function saveIdDocument(input: {
  staff: StaffSession;
  caseId: string;
  document: IdDocument;
  photo: Uint8Array;
  attempts: number;
}): Promise<SaveIdResult> {
  const { staff, caseId, document: d, photo, attempts } = input;
  const path = `${staff.shopId}/${caseId}/${randomUUID()}.bin`;
  const encrypted = encryptImage(photo, idUploadEnv().ID_IMAGE_KEY, path);

  const bucket = supabaseAdmin().storage.from("id-images");
  const { error: uploadError } = await bucket.upload(path, encrypted, { contentType: "application/octet-stream" });
  if (uploadError) throw new Error(`ID photo upload failed: ${uploadError.message}`);

  const { error } = await supabaseAdmin().rpc("save_id_document", {
    p_staff_id: staff.staffId,
    p_case_id: caseId,
    p_document: {
      document_type: d.documentType,
      full_name: d.fullName,
      mrz_name: d.mrzName ?? null,
      nationality: d.nationality,
      date_of_birth: d.dateOfBirth,
      document_number: d.documentNumber,
      expiry_date: d.expiryDate,
      mrz_valid: d.mrzValid,
    },
    p_image_path: path,
    p_image_key_version: IMAGE_KEY_VERSION,
    p_image_sha256: createHash("sha256").update(encrypted).digest("hex"),
    p_scanner: SCANNER,
    p_attempts: attempts,
  });
  if (!error) return "SAVED";

  const { error: removeError } = await bucket.remove([path]);
  if (removeError) console.error("ID photo left without a record:", path);
  if (error.code === "MH001") return "NO_OPEN_CASE";
  if (error.code === "MH002") return "OTHER_CUSTOMER";
  // Code only: the database's message could repeat the customer's details.
  throw new Error(`Saving the ID failed: ${error.code}`);
}
