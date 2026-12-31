"use client";

import { useActionState, useRef, useState } from "react";
import { ask } from "@/app/ask/actions";
import { SpeakButton } from "@/app/ask/voice-buttons";
import { input, primary, problem, secondary, sheet } from "@/app/ui/style";

export function AskForm({ working, saleId, ideas }: { working: boolean; saleId: string | null; ideas: string[] }) {
  const [state, action, pending] = useActionState(ask, {});
  const busy = pending || working;
  const box = useRef<HTMLTextAreaElement>(null);
  // Heard words only fill the box: a misheard name can be fixed before it is asked.
  const write = (text: string) => {
    if (!box.current) return;
    box.current.value = `${box.current.value.trim()} ${text}`.trim().slice(0, 500);
    box.current.focus();
  };
  return (
    <div className={`${sheet} flex flex-col gap-5 p-4 sm:p-7`}>
      <form action={action} className="flex flex-col gap-3">
        {saleId && <input type="hidden" name="saleId" value={saleId} />}
        <textarea
          ref={box}
          name="question"
          aria-label="Your question"
          required
          minLength={3}
          maxLength={500}
          rows={2}
          placeholder="Ask anything about your shop, or give Mihak a job"
          // Enter sends, Shift+Enter starts a new line, as in any chat.
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
            e.preventDefault();
            if (!busy) e.currentTarget.form?.requestSubmit();
          }}
          className={`${input} resize-y py-3 leading-relaxed`}
        />
        <div className="flex flex-wrap items-center gap-3">
          <button type="submit" disabled={busy} className={`${primary} grow px-8 sm:grow-0`}>
            {busy ? "Working…" : "Ask"}
          </button>
          <SpeakButton disabled={busy} onText={write} />
        </div>
      </form>
      <div className="flex flex-wrap gap-2">
        {ideas.map((idea) => (
          <form key={idea} action={action}>
            {saleId && <input type="hidden" name="saleId" value={saleId} />}
            <button type="submit" name="question" value={idea} disabled={busy} className={`${secondary} py-2 text-left`}>{idea}</button>
          </form>
        ))}
      </div>
      <p aria-live="polite" className={problem}>{state.error}</p>
    </div>
  );
}

export function CopyDraft({ text }: { text: string }) {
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
    <div className="flex items-center gap-3">
      <button type="button" onClick={copy} className={secondary}>
        Copy the text
      </button>
      <span aria-live="polite" className="text-xs text-soft">
        {state === "copied" ? "Copied." : state === "failed" ? "Couldn't copy. Select the text instead." : ""}
      </span>
    </div>
  );
}
