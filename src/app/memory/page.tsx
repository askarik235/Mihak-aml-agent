// What the compliance officer told Mihak to remember: standing orders it checks
// on every sale, and notes. Kept, ended and turned down by the officer only.
import Link from "next/link";
import { showDateTime } from "@/app/case/format";
import { MemoryButtons } from "@/app/memory/memory-buttons";
import { More } from "@/app/ui/facts";
import { AskSwitch } from "@/app/ui/nav-link";
import { Page } from "@/app/ui/page-frame";
import { sheet } from "@/app/ui/style";
import { listMemories, type Memory } from "@/lib/ai/memory";
import { memoryText } from "@/lib/ai/memory-text";
import { requireStaff } from "@/lib/auth/staff";

export const metadata = { title: "Mihak's memory - Mihak" };

export default function MemoryPage() {
  return (
    <Page title="Mihak's memory" above={<AskSwitch />}>
      <Memories />
    </Page>
  );
}

async function Memories() {
  const staff = await requireStaff();
  if (staff.role !== "compliance_officer") {
    return <p className="text-sm">Only a compliance officer can see what Mihak remembers.</p>;
  }
  const all = await listMemories(staff.shopId);
  const active = (kind: Memory["kind"]) => all.filter((m) => m.status === "active" && m.kind === kind);
  const proposed = all.filter((m) => m.status === "proposed");
  const past = all.filter((m) => m.status === "ended" || m.status === "declined");
  return (
    <div className="flex flex-col gap-10 text-sm leading-relaxed">
      <p className="max-w-prose text-soft">
        Mihak checks every sale against your orders. An order can only stop a sale, never let one through. Add one in <Link href="/ask" className="underline decoration-edge underline-offset-4 hover:decoration-gold">Ask Mihak</Link>.
      </p>
      {proposed.length > 0 && <List title="Waiting for your answer" items={proposed} />}
      <List title="Standing orders" items={active("ORDER")} empty="No standing orders yet." />
      <List title="Notes" items={active("NOTE")} empty="No notes yet." />
      {past.length > 0 && (
        <More title="Ended or turned down" hint={past.length}>
          <List items={past} />
        </More>
      )}
    </div>
  );
}

function List({ title, items, empty }: { title?: string; items: Memory[]; empty?: string }) {
  return (
    <section className="flex flex-col gap-3">
      {title && <h2 className="text-lg font-normal">{title}</h2>}
      {items.length === 0 && <p className="text-soft">{empty}</p>}
      {items.map((m) => (
        <article key={m.id} className={`${sheet} flex flex-col gap-3 p-5 sm:p-7`}>
          <p className="text-xl font-normal leading-snug">{memoryText(m)}</p>
          <p className="text-xs text-soft">
            {m.about && (
              <>
                About <Link href={`/customers/${m.about.customerId}`} className="underline decoration-edge underline-offset-4 hover:decoration-gold">{m.about.name}</Link>.{" "}
              </>
            )}
            {m.kept ? `Kept by ${m.kept.by}, ${showDateTime(m.kept.at)}` : `Suggested ${showDateTime(m.proposedAt)}`}
            {m.ended && `. Ended by ${m.ended.by}, ${showDateTime(m.ended.at)}`}
            {m.status === "declined" && ". Turned down"}
          </p>
          {m.stopped.length > 0 && (
            <ul className="flex flex-col gap-1">
              {m.stopped.map((s) => (
                <li key={`${s.caseId} ${s.at}`}>
                  Stopped the sale of <Link href={`/review/${s.caseId}`} className="underline decoration-edge underline-offset-4 hover:decoration-gold">{s.customer}</Link>, {showDateTime(s.at)}
                </li>
              ))}
            </ul>
          )}
          {(m.status === "active" || m.status === "proposed") && <MemoryButtons id={m.id} proposed={m.status === "proposed"} />}
        </article>
      ))}
    </section>
  );
}
