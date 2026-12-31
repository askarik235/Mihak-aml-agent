import { describe, expect, it } from "vitest";
import { nextSort, sortItems } from "@/app/ui/sort";

const items = [
  { name: "Nadia", amountFils: 2_900_000, date: "2026-12-24T10:00:00Z" },
  { name: "amina", amountFils: null, date: "2026-12-22T10:00:00Z" },
  { name: "Bernard", amountFils: 12_000_000, date: "2026-12-23T10:00:00Z" },
];
const order = (by: "name" | "amount" | "date", up: boolean) => sortItems(items, { by, up }).map((i) => i.name);

describe("sortItems", () => {
  it("sorts by name, whatever the capitals", () => {
    expect(order("name", true)).toEqual(["amina", "Bernard", "Nadia"]);
    expect(order("name", false)).toEqual(["Nadia", "Bernard", "amina"]);
  });
  it("sorts by amount as numbers, unknown amounts last both ways", () => {
    expect(order("amount", true)).toEqual(["Nadia", "Bernard", "amina"]);
    expect(order("amount", false)).toEqual(["Bernard", "Nadia", "amina"]);
  });
  it("sorts by date", () => {
    expect(order("date", true)).toEqual(["amina", "Bernard", "Nadia"]);
  });
  it("leaves the given list alone", () => {
    order("name", true);
    expect(items[0].name).toBe("Nadia");
  });
});

describe("nextSort", () => {
  const start = { by: "date", up: true } as const; // e.g. closest deadline first
  it("turns around on a second click", () => {
    expect(nextSort(start, "date", start)).toEqual({ by: "date", up: false });
  });
  it("starts names at A, amounts at the largest, and the page's own column its own way", () => {
    expect(nextSort(start, "name", start)).toEqual({ by: "name", up: true });
    expect(nextSort(start, "amount", start)).toEqual({ by: "amount", up: false });
    expect(nextSort({ by: "name", up: true }, "date", start)).toEqual(start);
  });
});
