// Ask Mihak: the compliance officer gives the AI a job in their own words and
// watches it work. It can read this shop's records and hold a sale, nothing else.
import Link from "next/link";
import { z } from "zod";
import { AskForm, CopyDraft } from "@/app/ask/ask-form";
import { ListenButton } from "@/app/ask/voice-buttons";
import { AutoRefresh } from "@/app/case/auto-refresh";
import { showDateTime } from "@/app/case/format";
import { AI_FAILURE } from "@/app/labels";
import { MemoryButtons } from "@/app/memory/memory-buttons";
import { AiSteps } from "@/app/review/ai-steps";
import { Working } from "@/app/ui/backdrop";
import { Highlight, More } from "@/app/ui/facts";
import { AskSwitch } from "@/app/ui/nav-link";
import { Page } from "@/app/ui/page-frame";
import { lone, sheet, voice } from "@/app/ui/style";
import { getSale, listQuestions, type AskedQuestion } from "@/lib/ai/ask";
import { listMemories, type Memory } from "@/lib/ai/memory";
import { memoryText } from "@/lib/ai/memory-text";
import { requireStaff } from "@/lib/auth/staff";

export const metadata = { title: "Ask Mihak - Mihak" };

// The AI works after the response of the question's server action (after()).
export const maxDuration = 180;

const IDEAS = [
  "What needs me today?",
  "Did anyone pay just under the limit this week?",
  "Is anyone splitting cash with someone else?",
  "What do you remember?",
];
const SALE_IDEAS = ["Is anything wrong with this sale?", "Put this sale on hold", "Write my reason for escalating this sale"];

export default function AskPage({ searchParams }: PageProps<"/ask">) {
  return (
    <Page title="Ask Mihak" above={<AskSwitch />}>
      <Conversation searchParams={searchParams} />
    </Page>
  );
}

async function Conversation({ searchParams }: { searchParams: PageProps<"/ask">["searchParams"] }) {
  const staff = await requireStaff();
  if (staff.role !== "compliance_officer") {
    return <p className="text-sm">Only a compliance officer can ask Mihak.</p>;
  }
  const saleId = z.uuid().safeParse((await searchParams).sale);
  const [questions, sale] = await Promise.all([
    listQuestions(staff.staffId),
    saleId.success ? getSale(staff.shopId, saleId.data) : null,
  ]);
  const memories = await listMemories(staff.shopId, questions.map((q) => q.id));
  const working = questions[0]?.status === "running";
  const of = (q: AskedQuestion) => memories.filter((m) => m.questionId === q.id);
  // Open: the newest answer, and any that still waits for a yes or no. The rest is folded.
  const isOpen = (q: AskedQuestion, i: number) => i === 0 || of(q).some((m) => m.status === "proposed");
  const newest = questions.filter(isOpen);
  const earlier = questions.filter((q, i) => !isOpen(q, i));
  return (
    <>
      {sale && (
        <p className="text-sm">
          About the sale of <span className="text-gold">{sale.customer ?? "a customer without a passport yet"}</span>.{" "}
          <Link href="/ask" className={link}>Ask about everything</Link>
        </p>
      )}
      <AskForm working={working} saleId={sale?.id ?? null} ideas={sale ? SALE_IDEAS : IDEAS} />
      <p className="text-sm text-soft">
        Mihak can hold a sale, never clear or file one. It keeps your orders in its <Link href="/memory" className={link}>memory</Link>.
      </p>
      {working && <Working />}
      {working && <AutoRefresh everyMs={1500} />}
      {newest.map((q) => (
        <Answer key={q.id} q={q} memories={of(q)} />
      ))}
      {earlier.length > 0 && (
        <section className={`${sheet} px-5 py-2 sm:px-8`}>
          {earlier.map((q) => (
            <More key={q.id} title={q.question} hint={showDateTime(q.askedAt)}>
              <AnswerBody q={q} memories={of(q)} />
            </More>
          ))}
        </section>
      )}
    </>
  );
}

const link = "underline decoration-edge underline-offset-4 transition-colors hover:decoration-gold";

const PAGE = {
  review: { href: (id: string) => `/review/${id}`, text: (name: string) => `Open the sale: ${name}` },
  report: { href: (id: string) => `/reports/${id}`, text: (name: string) => `Open the cash report: ${name}` },
  customer: { href: (id: string) => `/customers/${id}`, text: (name: string) => `Full history: ${name}` },
} as const;

function Answer({ q, memories }: { q: AskedQuestion; memories: Memory[] }) {
  return (
    <article className={`${q.status === "running" ? `${voice} see-through` : sheet} flex flex-col gap-5 p-5 text-sm leading-relaxed sm:p-8`}>
      <h2 className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 text-xl font-normal">
        {q.question} <span className="text-sm font-light text-soft">{showDateTime(q.askedAt)}</span>
      </h2>
      <AnswerBody q={q} memories={memories} />
    </article>
  );
}

function AnswerBody({ q, memories }: { q: AskedQuestion; memories: Memory[] }) {
  return (
    <>
      {q.status === "running" && (
        <div className="flex flex-col gap-4">
          <p className="text-gold">Mihak is working on it…</p>
          <AiSteps steps={q.steps} live />
        </div>
      )}
      {q.status === "failed" && (
        <p className="text-soft">
          No answer this time ({AI_FAILURE[q.failure ?? ""] ?? "it didn't finish"}). Please ask again.
        </p>
      )}
      {q.answer && <p className="max-w-prose whitespace-pre-wrap text-base leading-relaxed text-soft"><Highlight>{q.answer}</Highlight></p>}
      {q.status === "done" && q.answer && <ListenButton questionId={q.id} />}
      {q.draft && (
        <div className="flex flex-col items-start gap-4 rounded-xl border border-line bg-field p-4 sm:p-5">
          <p className="whitespace-pre-wrap">{q.draft}</p>
          <CopyDraft text={q.draft} />
        </div>
      )}
      {q.status === "done" && memories.map((m) => <Suggestion key={m.id} m={m} />)}
      {q.links.length > 0 && (
        <ul className="flex flex-col gap-2">
          {q.links.map((l) => (
            <li key={`${l.page} ${l.id}`}>
              <Link href={PAGE[l.page].href(l.id)} className={`${lone} text-gold`}>{PAGE[l.page].text(l.label)}</Link>
            </li>
          ))}
        </ul>
      )}
      {q.status !== "running" && q.steps.length > 0 && (
        <More title="What Mihak did" hint={`${q.steps.length} step${q.steps.length === 1 ? "" : "s"}`}>
          <AiSteps steps={q.steps} />
        </More>
      )}
    </>
  );
}

const DECIDED = {
  active: "Kept. You can end it on the page Mihak's memory.",
  declined: "You turned this down.",
  ended: "Ended.",
} as const;

/** What the AI suggests to remember. Nothing happens until the officer keeps it. */
function Suggestion({ m }: { m: Memory }) {
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-gold/40 p-5">
      <p className="text-xs text-soft">{m.kind === "ORDER" ? "Standing order, checked on every sale" : "Note to remember"}</p>
      <p className="text-lg font-normal">{memoryText(m)}</p>
      {m.status === "proposed" ? <MemoryButtons id={m.id} proposed /> : <p className="text-xs text-soft">{DECIDED[m.status]}</p>}
    </div>
  );
}
