// Encrypts ID photos before they leave our server (AES-256-GCM), so the
// storage bucket only ever holds unreadable bytes. Pure: the key is passed in.
//
// Stored format: 1 format byte | 12-byte IV | 16-byte tag | ciphertext
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const FORMAT = 1;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const HEADER_BYTES = 1 + IV_BYTES + TAG_BYTES;

// Saved next to every photo (id_documents.image_key_version), so the key can
// be replaced later without losing track of which photo used which key.
export const IMAGE_KEY_VERSION = 1;

/**
 * `path` is where the file will be stored. It isn't secret, but it is sealed
 * into the encryption: a photo copied over another customer's photo in the
 * bucket no longer decrypts, so swapped files are noticed.
 */
export function encryptImage(image: Uint8Array, key: Uint8Array, path: string): Buffer {
  const iv = randomBytes(IV_BYTES); // fresh every time: reusing one breaks GCM
  const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(Buffer.from(path, "utf8"));
  const body = Buffer.concat([cipher.update(image), cipher.final()]);
  return Buffer.concat([Buffer.from([FORMAT]), iv, cipher.getAuthTag(), body]);
}

/** Throws if the key or path is wrong, or if a single byte was changed. */
export function decryptImage(stored: Uint8Array, key: Uint8Array, path: string): Buffer {
  const data = Buffer.from(stored);
  if (data.length <= HEADER_BYTES || data[0] !== FORMAT) throw new Error("Not an encrypted ID image");
  const iv = data.subarray(1, 1 + IV_BYTES);
  const tag = data.subarray(1 + IV_BYTES, HEADER_BYTES);
  const decipher = createDecipheriv("aes-256-gcm", key, iv, { authTagLength: TAG_BYTES });
  decipher.setAAD(Buffer.from(path, "utf8"));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data.subarray(HEADER_BYTES)), decipher.final()]);
}
