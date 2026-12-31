// What the AI did, in order. The finding is written by our code from what the
// tool really returned; only the "why" is the AI's own words.
import { Highlight } from "@/app/ui/facts";

export type AiStep = { step_no: number; tool: string; why: string | null; finding: string };

/** One gold thread through all steps. `live`: each new step appears while the AI works. */
export function AiSteps({ steps, live = false }: { steps: AiStep[]; live?: boolean }) {
  if (steps.length === 0) return null;
  return (
    <ol className="flex flex-col text-sm leading-relaxed text-soft">
      {steps.map((s, i) => (
        <li key={s.step_no} className="relative pb-4 pl-6">
          {i < steps.length - 1 && <span aria-hidden="true" className="thread absolute top-2 -bottom-2 left-[3px] w-px bg-gold/50" />}
          <span aria-hidden="true" className="absolute top-2 left-0 size-[7px] rounded-full bg-gold" />
          <span className={`block ${live ? "uncover" : ""}`}><Highlight>{s.finding}</Highlight></span>
          {s.why && <span className="block text-xs opacity-80">{s.why}</span>}
        </li>
      ))}
    </ol>
  );
}
