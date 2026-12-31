import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { decryptImage, encryptImage } from "@/lib/identity/image-crypto";

const key = randomBytes(32);
const photo = Buffer.from("pretend this is a JPEG of a SPECIMEN passport");
const path = "shop-1/case-1/photo.bin";

describe("ID image encryption", () => {
  it("gives the same photo back", () => {
    expect(decryptImage(encryptImage(photo, key, path), key, path).equals(photo)).toBe(true);
  });

  it("hides the content", () => {
    expect(encryptImage(photo, key, path).includes(Buffer.from("SPECIMEN"))).toBe(false);
  });

  it("never encrypts the same photo to the same bytes twice", () => {
    expect(encryptImage(photo, key, path).equals(encryptImage(photo, key, path))).toBe(false);
  });

  it("refuses the wrong key", () => {
    expect(() => decryptImage(encryptImage(photo, key, path), randomBytes(32), path)).toThrow();
  });

  it("refuses a photo moved to another customer's path", () => {
    expect(() => decryptImage(encryptImage(photo, key, path), key, "shop-1/case-2/photo.bin")).toThrow();
  });

  it("notices a change to any single byte", () => {
    const stored = encryptImage(photo, key, path);
    for (let i = 0; i < stored.length; i++) {
      const tampered = Buffer.from(stored);
      tampered[i] ^= 1;
      expect(() => decryptImage(tampered, key, path), `byte ${i}`).toThrow();
    }
  });

  it("refuses a plain, unencrypted file", () => {
    expect(() => decryptImage(photo, key, path)).toThrow("Not an encrypted ID image");
  });
});
