import { describe, expect, it } from "vitest";
import { cutHighlights } from "@/app/ui/highlight";

const main = (text: string) => cutHighlights(text).filter((p) => p.main).map((p) => p.text);

describe("cutHighlights", () => {
  it("finds names in capitals and amounts", () => {
    expect(main("NADIA ROSE FALCONER paid AED 29,000.00 yesterday. Together AED 59,000.")).toEqual(["NADIA ROSE FALCONER", "AED 29,000.00", "AED 59,000"]);
  });
  it("leaves single short codes alone", () => {
    expect(main("The UN list has no ID like this. AED is the currency.")).toEqual([]);
  });
  it("never loses or changes a character", () => {
    for (const text of ["", "no names", "JONAS VANDERTEST", "a AED 1 b O'NEIL SMITH-JONES c"]) {
      expect(cutHighlights(text).map((p) => p.text).join("")).toBe(text);
    }
  });
});
