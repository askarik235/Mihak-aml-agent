"use client";

// Every list of customers, sales and reports: name, amount and date in fixed
// places, sorted by whichever the officer clicks. The choice stays in the page,
// not in the address.
import Link from "next/link";
import { useState } from "react";
import { showFils } from "@/app/case/format";
import { Chevron, Tag, type Tone } from "@/app/ui/facts";
import { nextSort, sortItems, type Sort, type Sortable, type SortBy } from "@/app/ui/sort";
import { sheet } from "@/app/ui/style";

export type ListItem = Sortable & {
  id: string;
  tag?: { text: string; tone: Tone };
  dateText?: string;
  urgent?: boolean; // the date is close
  href?: string; // opens a page …
  body?: React.ReactNode; // … or unfolds here
};
export type ListGroup = {
  title?: string;
  note?: string;
  // Groups that must not be mixed up each get a coloured head with an icon.
  look?: { tone: Tone; icon: React.ReactNode };
  items: ListItem[];
};

const LOOK: Record<Tone, { card: string; head: string; icon: string; title: string }> = {
  gold: { card: "border-gold/50", head: "border-gold/30 bg-gold/15", icon: "bg-gold text-on-gold", title: "text-gold-light" },
  stop: { card: "border-stop/40", head: "border-stop/25 bg-stop/10", icon: "bg-stop text-on-gold", title: "text-stop" },
  done: { card: "border-done/35", head: "border-done/20 bg-done/10", icon: "bg-done text-on-gold", title: "text-done" },
  plain: { card: "border-edge", head: "border-line bg-line/50", icon: "bg-line text-ink", title: "text-ink" },
};

// On a phone the name has a line to itself, with the amount and the date below it.
const columns = "flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2 sm:grid sm:grid-cols-[1fr_9rem_12rem] sm:items-center";

export function SortedList({
  groups,
  labels,
  start,
  heading,
}: {
  groups: ListGroup[];
  labels: Partial<Record<SortBy, string>>; // the columns this list can be sorted by
  start: Sort;
  heading?: string; // stands where the name column's button would, if there is none
}) {
  const [sort, setSort] = useState(start);
  const button = (by: SortBy, place: string) => {
    const on = sort.by === by;
    return (
      labels[by] && (
        <button
          type="button"
          onClick={() => setSort(nextSort(sort, by, start))}
          aria-pressed={on}
          className={`inline-flex min-h-11 w-fit cursor-pointer items-center gap-1.5 text-sm whitespace-nowrap transition-colors ${place} ${on ? "font-normal text-gold-light" : "text-soft hover:text-ink"}`}
        >
          <span className="sr-only">Sort by </span>
          {labels[by]}
          <svg viewBox="0 0 10 12" width={9} aria-hidden="true" fill="none" stroke="currentColor" strokeWidth={1.4} className={`transition-transform ${on ? "" : "opacity-40"} ${on && sort.up ? "rotate-180" : ""}`}>
            <path d="M5 1V11M1.500 7.500L5 11L8.500 7.500" />
          </svg>
          {on && <span className="sr-only">{sort.up ? ", lowest first" : ", highest first"}</span>}
        </button>
      )
    );
  };
  return (
    <div className="flex flex-col gap-8">
      <div role="group" aria-label="Sort the list" className="-mb-6 flex flex-wrap gap-x-6 px-4 sm:grid sm:grid-cols-[1fr_9rem_12rem] sm:gap-x-6 sm:px-8 print:hidden">
        {heading ? <h2 className="mr-auto self-center text-lg font-normal">{heading}</h2> : button("name", "")}
        {button("amount", "sm:col-start-2 sm:justify-self-end")}
        {button("date", "sm:col-start-3 sm:justify-self-end")}
      </div>
      {groups.map((g, i) => (
        <section key={g.title ?? i} className="flex flex-col gap-3">
          {g.title && !g.look && (
            <h2 className="flex flex-wrap items-baseline gap-x-4 px-4 text-lg font-normal sm:px-8">
              {g.title} {g.note && <span className="text-sm font-light text-soft">{g.note}</span>}
            </h2>
          )}
          <div className={g.look ? `overflow-hidden rounded-2xl border bg-sheet ${LOOK[g.look.tone].card}` : sheet}>
            {g.look && <Head group={g} look={g.look} />}
            <ul className="px-4 sm:px-8">
              {sortItems(g.items, sort).map((item) => (
                <li key={item.id} className="not-first:border-t not-first:border-line">
                  {item.href ? (
                    <Link href={item.href} className={`${columns} group py-4`}>
                      <Line item={item} />
                    </Link>
                  ) : (
                    <details className="group">
                      <summary className={`${columns} cursor-pointer list-none py-4`}>
                        <Line item={item} />
                      </summary>
                      <div className="pb-6 sm:pl-6">{item.body}</div>
                    </details>
                  )}
                </li>
              ))}
            </ul>
          </div>
        </section>
      ))}
    </div>
  );
}

function Head({ group, look }: { group: ListGroup; look: NonNullable<ListGroup["look"]> }) {
  const c = LOOK[look.tone];
  return (
    <div className={`flex items-center gap-4 border-b px-4 py-4 sm:px-8 ${c.head}`}>
      <span className={`grid size-10 shrink-0 place-items-center rounded-full ${c.icon}`}>{look.icon}</span>
      <div className="min-w-0">
        <h2 className={`text-xl font-normal ${c.title}`}>{group.title}</h2>
        {group.note && <p className="text-sm text-soft">{group.note}</p>}
      </div>
      <span className={`ml-auto text-3xl font-normal ${c.title}`}>
        {group.items.length}
        <span className="sr-only"> in this group</span>
      </span>
    </div>
  );
}

function Line({ item }: { item: ListItem }) {
  return (
    <>
      <span className="flex w-full min-w-0 flex-wrap items-center gap-x-4 gap-y-1.5 sm:w-auto">
        <span className="flex items-center gap-3 text-lg font-normal transition-colors group-hover:text-gold-light">
          {!item.href && <Chevron className="group-open:rotate-90" />}
          {item.name}
        </span>
        {item.tag && <Tag tone={item.tag.tone}>{item.tag.text}</Tag>}
      </span>
      <span className="text-lg font-normal whitespace-nowrap sm:text-right">{item.amountFils === null ? "" : `AED ${showFils(item.amountFils)}`}</span>
      <span className={`text-sm sm:text-right ${item.urgent ? "font-normal text-stop" : "text-soft"}`}>{item.dateText}</span>
    </>
  );
}
