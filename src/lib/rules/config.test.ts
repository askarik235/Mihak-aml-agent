import { describe, expect, it } from "vitest";
import { RULES, UNVERIFIED } from "@/lib/rules/config";

describe("rules config", () => {
  it("uses the AED 55,000 DPMSR cash threshold", () => {
    expect(RULES.cashThresholdAed).toBe(55_000);
  });

  it("only flags keys that exist as unverified", () => {
    // Guards against a renamed rule silently losing its VERIFY label.
    for (const key of UNVERIFIED) {
      expect(RULES).toHaveProperty(key);
    }
  });
});
