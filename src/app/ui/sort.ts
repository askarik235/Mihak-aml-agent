// Sorting a list by name, amount or date. Pure.
export type SortBy = "name" | "amount" | "date";
export type Sort = { by: SortBy; up: boolean }; // up: A to Z, smallest first, oldest first
export type Sortable = { name: string; amountFils: number | null; date: string };

const names = new Intl.Collator("en", { sensitivity: "base", numeric: true });

/** Missing amounts always come last. Equal items keep their order. */
export function sortItems<T extends Sortable>(items: T[], { by, up }: Sort): T[] {
  const way = up ? 1 : -1;
  return items.toSorted((a, b) => {
    if (by === "name") return way * names.compare(a.name, b.name);
    if (by === "date") return way * a.date.localeCompare(b.date);
    if (a.amountFils === null || b.amountFils === null) return Number(a.amountFils === null) - Number(b.amountFils === null);
    return way * (a.amountFils - b.amountFils);
  });
}

/** Another column starts its own natural way; the same column again turns around. */
export function nextSort(now: Sort, by: SortBy, start: Sort): Sort {
  if (now.by === by) return { by, up: !now.up };
  return { by, up: by === start.by ? start.up : by === "name" };
}
