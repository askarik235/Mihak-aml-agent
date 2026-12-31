import { describe, expect, it } from "vitest";
import { jaroWinkler } from "@/lib/screening/jaro-winkler";

describe("jaroWinkler", () => {
  // Reference values from Winkler's original examples.
  it.each([
    ["MARTHA", "MARHTA", 0.961],
    ["DWAYNE", "DUANE", 0.84],
    ["DIXON", "DICKSONX", 0.813],
  ])("%s vs %s = %f", (a, b, expected) => {
    expect(jaroWinkler(a, b)).toBeCloseTo(expected, 3);
  });

  it("is 1 for identical and 0 for nothing in common or empty", () => {
    expect(jaroWinkler("HASNAWI", "HASNAWI")).toBe(1);
    expect(jaroWinkler("ABC", "XYZ")).toBe(0);
    expect(jaroWinkler("", "ABC")).toBe(0);
  });

  it("is symmetric", () => {
    expect(jaroWinkler("HASNAWI", "HASNAOUI")).toBeCloseTo(jaroWinkler("HASNAOUI", "HASNAWI"), 10);
  });
});
