"use client";

import { useActionState, useState } from "react";
import { submitReport } from "@/app/reports/actions";
import { input, primary, problem, secondary } from "@/app/ui/style";

export function CopyAndPrint({ text }: { text: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setState("copied");
    } catch {
      setState("failed");
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-3 print:hidden">
      <button type="button" onClick={copy} className={secondary}>Copy the text</button>
      <button type="button" onClick={() => window.print()} className={secondary}>Print</button>
      <span aria-live="polite" className="text-sm text-soft">
        {state === "copied" ? "Copied." : state === "failed" ? "Couldn't copy. Select the text instead." : ""}
      </span>
    </div>
  );
}

export function SubmitForm({ caseId, decisionId }: { caseId: string; decisionId: string }) {
  const [state, action, pending] = useActionState(submitReport, {});
  return (
    <form action={action} className="flex flex-col gap-5 text-sm">
      <h2 className="text-lg font-normal">After you file it on goAML</h2>
      <p className="text-soft">Mihak never files. This records that you did.</p>
      <input type="hidden" name="caseId" value={caseId} />
      <input type="hidden" name="decisionId" value={decisionId} />
      <label className="flex max-w-sm flex-col gap-2">
        <span className="text-soft">goAML reference number</span>
        <input
          name="reference"
          required
          minLength={3}
          maxLength={60}
          autoComplete="off"
          className={input}
        />
      </label>
      <label className="flex min-h-11 items-start gap-3 py-2">
        <input type="checkbox" name="filed" required className="mt-0.5 size-5 accent-gold" />
        <span>I filed this report on goAML. This can&apos;t be changed later.</span>
      </label>
      <p aria-live="polite" className={problem}>{state.error}</p>
      <button
        type="submit"
        disabled={pending}
        className={`${primary} max-sm:min-h-12 sm:self-start`}
      >
        {pending ? "Saving…" : "Mark as submitted"}
      </button>
    </form>
  );
}
