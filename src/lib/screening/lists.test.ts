// Tests against the REAL committed snapshot (data/lists/sanctions.json).
// They pick listed people programmatically, so they keep working after a
// list update. If a re-import makes them fail, look before re-tuning.
import { describe, expect, it } from "vitest";
import snapshot from "../../../data/lists/sanctions.json";
import { sanctionsIndex, screenAgainstLists } from "@/lib/screening/lists";
import type { ListPerson, ListSnapshot } from "@/lib/screening/screen";

const lists = snapshot as ListSnapshot;
const fullDob = (p: ListPerson) => p.birthDates.find((d) => d.length === 10);

// Invented customers typical of a Dubai gold souk. Some deliberately look
// like listed names; a few going to review is expected and safe.
const COMMON_NAMES = [
  "Mohammed Ali", "Mohammed Ahmed Khan", "Ahmed Hassan", "Ali Hussein", "Fatima Ahmed",
  "Abdullah Al Mansoori", "Khalid Saeed Al Nuaimi", "Omar Farooq", "Muhammad Imran",
  "Rajesh Kumar", "Priya Sharma", "Mohammed Rafiq", "Hassan Ali Rezaei", "Reza Mohammadi",
  "Ivan Petrov", "Wei Zhang", "Ahmed Abdullah Al Hashimi", "Yousef Ibrahim",
  "Mustafa Abdel Rahman", "Saeed Al Falasi", "Abdul Rahman Siddiqui", "Mohammed Yousuf Sheikh",
  "Ali Akbar", "Hussain Ahmed", "Aisha Mohammed", "Mariam Al Suwaidi", "Mohammad Reza Karimi",
  "Abu Bakr Siddiq", "Salem Al Ketbi", "Nasser Al Shamsi", "Ahmed Ali Mohammed",
  "Mohammed Abdullah", "Abdul Aziz", "Sultan Al Qasimi", "Ibrahim Musa", "Mohammed Hussein Ali",
  "Ahmad Shah", "Faisal Khan", "Bilal Ahmed", "Tariq Mahmood",
];

describe("real list snapshot", () => {
  it("has both lists with versions", () => {
    expect(lists.sources.map((s) => s.source)).toEqual(["UN", "UAE_LOCAL"]);
    for (const s of lists.sources) expect(s.version).toMatch(/^\d{14}/);
    expect(lists.people.filter((p) => p.source === "UN").length).toBeGreaterThan(500);
    expect(lists.people.filter((p) => p.source === "UAE_LOCAL").length).toBeGreaterThan(100);
  });

  it.each(["UN", "UAE_LOCAL"] as const)("a listed %s person with their date of birth -> MATCH", (source) => {
    const p = lists.people.find((x) => x.source === source && fullDob(x) && x.names[0].text.split(" ").length >= 3)!;
    const r = screenAgainstLists({ fullName: p.names[0].text, dateOfBirth: fullDob(p) });
    expect(r.outcome).toBe("MATCH");
    expect(r.candidates[0].refId).toBe(p.refId);
  });

  it("finds most listed people from a shortened, reordered name", () => {
    const long = lists.people.filter((p) => p.names[0].text.split(/\s+/).length >= 4).slice(0, 40);
    const found = long.filter((p) => {
      const parts = p.names[0].text.split(/\s+/);
      const short = `${parts[parts.length - 1]} ${parts[0]}`; // last + first only
      return screenAgainstLists({ fullName: short, dateOfBirth: fullDob(p) }).candidates.some(
        (c) => c.refId === p.refId && c.outcome !== "CLEAR",
      );
    });
    // Measured 35/40 on the 17 Dec 2026 lists.
    expect(found.length).toBeGreaterThanOrEqual(32);
  });

  it("sends few common customer names to review", () => {
    const outcomes = COMMON_NAMES.map((n) => screenAgainstLists({ fullName: n, dateOfBirth: "1988-06-15" }).outcome);
    // Measured 3/40 on the 17 Dec 2026 lists; none of them MATCH.
    expect(outcomes.filter((o) => o !== "CLEAR").length).toBeLessThanOrEqual(4);
    expect(outcomes).not.toContain("MATCH");
  }, 20_000); // seconds of real work: the usual 5 s limit fails on a busy laptop

  it("screens one person in well under 500 ms", () => {
    sanctionsIndex(); // build once, as a running server would
    const times = COMMON_NAMES.slice(0, 10).map((n) => {
      const t0 = performance.now();
      screenAgainstLists({ fullName: n, dateOfBirth: "1988-06-15" });
      return performance.now() - t0;
    });
    expect(Math.max(...times)).toBeLessThan(500);
  });
});
