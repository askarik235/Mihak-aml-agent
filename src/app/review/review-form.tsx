"use client";

import { useActionState } from "react";
import { reviewCase } from "@/app/review/actions";
import { input, primary, problem } from "@/app/ui/style";

const choice =
  "flex cursor-pointer flex-col gap-1 rounded-xl border border-line p-4 transition-colors hover:border-edge has-checked:border-gold has-checked:bg-voice has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-gold-light";

// draft: the AI's suggested reason, pre-filled for the officer to edit.
export function ReviewForm({ decisionId, draft }: { decisionId: string; draft: string }) {
  const [state, action, pending] = useActionState(reviewCase, {});
  return (
    <form action={action} className="flex flex-col gap-5 text-sm">
      <input type="hidden" name="decisionId" value={decisionId} />
      {draft && <input type="hidden" name="aiDraft" value="1" />}
      <fieldset>
        <legend className="mb-4 text-2xl font-light">Your decision</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className={choice}>
            <span className="flex items-center gap-2.5 text-lg font-normal">
              <input type="radio" name="disposition" value="CLEARED" required className="size-5 accent-gold" /> Clear
            </span>
            <span className="text-soft">The sale can go ahead.</span>
          </label>
          <label className={choice}>
            <span className="flex items-center gap-2.5 text-lg font-normal">
              <input type="radio" name="disposition" value="ESCALATED" className="size-5 accent-gold" /> Escalate
            </span>
            <span className="text-soft">Don&apos;t sell. You take over.</span>
          </label>
        </div>
      </fieldset>
      <label className="flex flex-col gap-1.5">
        <span className="text-lg font-normal">Your reason</span>
        <span className="text-soft">{draft ? "Mihak's draft: check every word. " : ""}Inspectors will read it.</span>
        <textarea
          name="reason"
          required
          minLength={10}
          maxLength={2000}
          rows={draft ? 6 : 4}
          defaultValue={draft}
          placeholder="e.g. Listed person born 1965 in Libya; customer born 1991, Utopian passport. Different person."
          className={`${input} mt-1 py-3 leading-relaxed`}
        />
      </label>
      <p aria-live="polite" className={problem}>{state.error}</p>
      <button
        type="submit"
        disabled={pending}
        className={`${primary} max-sm:min-h-12 sm:self-start`}
      >
        {pending ? "Saving…" : "Record decision"}
      </button>
    </form>
  );
}
