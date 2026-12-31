"use client";

import { useActionState } from "react";
import { searchCustomers } from "@/app/customers/actions";
import { showDateTime } from "@/app/case/format";
import { SortedList } from "@/app/ui/sorted-list";
import { input, primary } from "@/app/ui/style";
import type { CustomerHit } from "@/lib/customers/customers";
import { MAX_HITS } from "@/lib/customers/search";

export function CustomerSearch({ newest }: { newest: CustomerHit[] }) {
  const [state, action, pending] = useActionState(searchCustomers, { typed: "", hits: newest });
  return (
    <div className="flex flex-col gap-6">
      <form action={action} className="flex gap-2">
        <input
          name="q"
          type="search"
          defaultValue={state.typed}
          maxLength={100}
          autoComplete="off"
          aria-label="Name or passport number"
          placeholder="Name or passport number"
          className={`${input} min-w-0 flex-1`}
        />
        <button
          type="submit"
          disabled={pending}
          className={primary}
        >
          {pending ? "Searching…" : "Search"}
        </button>
      </form>
      <p aria-live="polite" className="text-sm text-soft empty:hidden">
        {state.error ??
          (state.hits.length === 0
            ? "No customer found."
            : `${state.typed ? `Results for “${state.typed}”` : ""}${state.hits.length === MAX_HITS ? ` The newest ${MAX_HITS} only: search to find others.` : ""}`.trim())}
      </p>
      {state.hits.length > 0 && (
        <SortedList
          labels={{ name: "Customer", amount: "Cash", date: "Last visit" }}
          start={{ by: "date", up: false }}
          groups={[
            {
              items: state.hits.map((c) => ({
                id: c.customerId,
                href: `/customers/${c.customerId}`,
                name: c.name,
                tag: { text: c.documentNumber, tone: "plain" },
                amountFils: c.cashFils,
                date: c.lastSeen,
                dateText: showDateTime(c.lastSeen),
              })),
            },
          ]}
        />
      )}
    </div>
  );
}
