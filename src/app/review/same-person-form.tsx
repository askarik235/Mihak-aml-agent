"use client";

import { useActionState } from "react";
import { samePerson } from "@/app/review/actions";
import { problem, quiet, secondary } from "@/app/ui/style";

/** Yes / No, or a correction once answered. The answer is permanent; the newest one counts. */
export function SamePersonForm({
  caseId,
  otherCustomerId,
  answered,
}: {
  caseId: string;
  otherCustomerId: string;
  answered: boolean | null;
}) {
  const [state, action, pending] = useActionState(samePerson, {});
  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="caseId" value={caseId} />
      <input type="hidden" name="otherCustomerId" value={otherCustomerId} />
      {answered && <input type="hidden" name="linked" value="1" />}
      <div className="flex flex-wrap items-center gap-2">
        {answered !== true && (
          <button name="answer" value="yes" disabled={pending} className={answered === null ? secondary : quiet}>
            {answered === null ? "Yes, same person" : "Correct this: same person"}
          </button>
        )}
        {answered !== false && (
          <button name="answer" value="no" disabled={pending} className={answered === null ? secondary : quiet}>
            {answered === null ? "No, different people" : "Correct this: different people"}
          </button>
        )}
        {pending && <span className="text-soft">Saving…</span>}
      </div>
      <p aria-live="polite" className={problem}>{state.error}</p>
    </form>
  );
}
