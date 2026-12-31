// Limits for the ID photo, shared by the browser and the server.

/** Vercel refuses requests over 4.5 MB, so stay clearly below. */
export const MAX_PHOTO_BYTES = 3.5 * 1024 * 1024;

/** A JPEG starts with FF D8 FF, whatever the file name or type claims. */
export function isJpeg(bytes: Uint8Array): boolean {
  return bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}
