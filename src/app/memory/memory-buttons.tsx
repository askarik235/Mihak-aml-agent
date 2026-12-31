"use client";

import { useActionState } from "react";
import { answer } from "@/app/memory/actions";
import { primary, problem, secondary } from "@/app/ui/style";


/** Keep or turn down a suggestion, or end what is kept. Only an officer sees these. */
export function MemoryButtons({ id, proposed = false }: { id: string; proposed?: boolean }) {
  const [state, action, pending] = useActionState(answer, {});
  const button = (value: string, label: string, style: string) => (
    <button type="submit" name="answer" value={value} disabled={pending} className={style}>{label}</button>
  );
  return (
    <form action={action} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="memoryId" value={id} />
      {proposed ? (
        <>
          {button("KEEP", "Keep", primary)}
          {button("DECLINE", "No, don't keep", secondary)}
        </>
      ) : (
        button("END", "End it", secondary)
      )}
      <span aria-live="polite" className={problem}>{state.error}</span>
    </form>
  );
}
