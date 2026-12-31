import { describe, expect, it } from "vitest";
import { isJpeg } from "@/lib/identity/photo";

describe("isJpeg", () => {
  it("goes by the first bytes, not by what the file claims to be", () => {
    expect(isJpeg(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe(true);
    expect(isJpeg(new TextEncoder().encode("<svg onload=alert(1)>"))).toBe(false);
    expect(isJpeg(new Uint8Array([0xff, 0xd8]))).toBe(false);
  });
});
