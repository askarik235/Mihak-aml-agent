// What the officer sees on the reviews page: the AI at work, then the sales that wait.
import Link from "next/link";
import { showDateTime } from "@/app/case/format";
import { HOLD_REASON } from "@/app/labels";
import { Working } from "@/app/ui/backdrop";
import { Highlight } from "@/app/ui/facts";
import { Mark } from "@/app/ui/logo";
import { SortedList } from "@/app/ui/sorted-list";
import { sheet, voice } from "@/app/ui/style";
import type { QueueItem, Watching } from "@/lib/cases/review";

export function AiAtWork({ cases }: { cases: Watching[] }) {
  return cases.map((c) => (
    <Link key={c.caseId} href={`/review/${c.caseId}`} className={`${voice} see-through flex items-center gap-4 px-4 py-5 sm:gap-6 sm:px-8`}>
      <Working />
      <Mark state="working" size={52} />
      <span className="flex min-w-0 flex-col gap-1">
        <span className="text-lg">
          Checking <span className="font-normal text-gold-light">{c.customer ?? "a customer"}</span>
        </span>
        <span key={c.latest} className="uncover text-sm text-soft"><Highlight>{c.latest ?? "Starting"}</Highlight></span>
      </span>
    </Link>
  ));
}

export function QueueList({ queue }: { queue: QueueItem[] }) {
  if (queue.length === 0) {
    return <p className={`${sheet} px-4 py-8 text-lg sm:px-8`}>Nothing is waiting for you.</p>;
  }
  return (
    <SortedList
      labels={{ name: "Customer", amount: "Cash", date: "Waiting since" }}
      start={{ by: "date", up: true }}
      groups={[
        {
          items: queue.map((q) => ({
            id: q.caseId,
            href: `/review/${q.caseId}`,
            name: q.customer ?? "Unknown customer",
            amountFils: q.cashFils,
            date: q.decidedAt,
            dateText: showDateTime(q.decidedAt),
            tag: q.stop
              ? { text: "Possible listed person", tone: "stop" }
              : q.holdReason
                ? { text: HOLD_REASON[q.holdReason] ?? "Held by Mihak", tone: "gold" }
                : { text: "Name close to a listed person", tone: "gold" },
          })),
        },
      ]}
    />
  );
}
