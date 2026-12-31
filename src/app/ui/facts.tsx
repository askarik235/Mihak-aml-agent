// What makes the important things stand out, the same on every page.
import { cutHighlights } from "@/app/ui/highlight";

export type Tone = "plain" | "gold" | "stop" | "done";
export type Fact = { label: string; value: React.ReactNode; note?: string; tone?: Tone };

/** The few numbers and words a page is about, big, in one row. */
export function Facts({ items }: { items: (Fact | false | null | undefined)[] }) {
  return (
    <dl className="grid grid-cols-[repeat(auto-fit,minmax(8rem,1fr))] gap-x-4 gap-y-5 sm:flex sm:flex-wrap sm:gap-x-12 sm:gap-y-6">
      {items.map(
        (f) =>
          f && (
            <div key={f.label} className="flex min-w-0 flex-col gap-1">
              <dt className="text-sm text-soft">{f.label}</dt>
              <dd className={`text-xl font-normal leading-tight sm:text-2xl ${f.tone === "stop" ? "text-stop" : f.tone === "gold" ? "text-gold-light" : f.tone === "done" ? "text-done" : ""}`}>{f.value}</dd>
              {f.note && <dd className="text-sm text-soft">{f.note}</dd>}
            </div>
          ),
      )}
    </dl>
  );
}

const TAG = { plain: "bg-line text-ink", gold: "bg-gold/15 text-gold-light", stop: "bg-stop/15 text-stop", done: "bg-done/15 text-done" };

/** A state in a word or two. */
export function Tag({ tone = "plain", children }: { tone?: Tone; children: React.ReactNode }) {
  return <span className={`w-fit rounded-full px-3 py-1 text-xs font-normal leading-5 ${TAG[tone]}`}>{children}</span>;
}

/** Longer text in the quiet colour, with its names and amounts standing out. */
export function Highlight({ children }: { children: string }) {
  return cutHighlights(children).map((part, i) => (part.main ? <span key={i} className={`font-normal text-ink ${part.text.startsWith("AED") ? "whitespace-nowrap" : ""}`}>{part.text}</span> : part.text));
}

/** Detail that waits until someone wants it. The hint says what is inside. */
export function More({ title, hint, open = false, children }: { title: string; hint?: React.ReactNode; open?: boolean; children: React.ReactNode }) {
  return (
    <details open={open} className="group/more border-t border-line first:border-t-0">
      <summary className="grid min-h-14 cursor-pointer list-none grid-cols-[auto_1fr] items-center gap-x-4 py-3 transition-colors hover:text-gold-light sm:grid-cols-[auto_1fr_auto]">
        <Chevron className="group-open/more:rotate-90" />
        <span className="text-base font-normal">{title}</span>
        {hint && <span className="col-start-2 text-sm text-soft sm:col-start-auto">{hint}</span>}
      </summary>
      <div className="flex flex-col gap-3 pt-1 pb-6 text-sm sm:pl-7 leading-relaxed">{children}</div>
    </details>
  );
}

export function Chevron({ className }: { className: string }) {
  return (
    <svg viewBox="0 0 12 12" width={12} aria-hidden="true" fill="none" stroke="var(--color-gold)" strokeWidth={1.5} className={`shrink-0 transition-transform print:hidden ${className}`}>
      <path d="M4 1.5L8.500 6L4 10.500" />
    </svg>
  );
}
