import { describe, expect, it } from "vitest";
import { parseIdUploadEnv, parseServerEnv } from "@/lib/env";

const valid = {
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_SECRET_KEY: "sb_secret_FAKE_TEST_VALUE",
  SUPABASE_PUBLISHABLE_KEY: "sb_publishable_FAKE_TEST_VALUE",
};

describe("parseServerEnv", () => {
  it("accepts a valid environment", () => {
    expect(parseServerEnv(valid)).toEqual(valid);
  });

  it("names every missing variable", () => {
    expect(() => parseServerEnv({})).toThrow(
      /SUPABASE_URL, SUPABASE_SECRET_KEY, SUPABASE_PUBLISHABLE_KEY/,
    );
  });

  it("rejects a publishable key in the secret slot", () => {
    expect(() =>
      parseServerEnv({ ...valid, SUPABASE_SECRET_KEY: "sb_publishable_abc" }),
    ).toThrow(/SUPABASE_SECRET_KEY/);
  });

  it("never puts the secret value in the error message", () => {
    const wrongKey = "sb_publishable_TOP_SECRET_123";
    try {
      parseServerEnv({ ...valid, SUPABASE_SECRET_KEY: wrongKey });
      expect.unreachable("should have thrown");
    } catch (err) {
      expect(String(err)).not.toContain(wrongKey);
    }
  });
});

describe("parseIdUploadEnv", () => {
  const key = Buffer.alloc(32, 7).toString("base64");

  it("decodes the image key to 32 bytes", () => {
    const env = parseIdUploadEnv({ ID_IMAGE_KEY: key });
    expect(env.ID_IMAGE_KEY).toHaveLength(32);
  });

  it("refuses a short or missing image key, without printing it", () => {
    const short = Buffer.from("too-short").toString("base64");
    expect(() => parseIdUploadEnv({ ID_IMAGE_KEY: short })).toThrow(/ID_IMAGE_KEY\. See/);
    expect(() => parseIdUploadEnv({})).toThrow(/ID_IMAGE_KEY/);
  });
});
