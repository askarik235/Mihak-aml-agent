"use client";

// The small forms of a case. Each shows one sentence if its action refused,
// and the page itself refreshes when it worked.
import { useActionState, useState } from "react";
import { addPayment, answerQuestion, cancelPayment, type FormState } from "@/app/case/actions";
import { questionAnswers, questionText } from "@/lib/ai/questions";
import { input, primary, problem, quiet, secondary } from "@/app/ui/style";

function Problem({ state }: { state: FormState }) {
  return <p aria-live="polite" className={problem}>{state.error}</p>;
}

export function PaymentForm({ caseId, today }: { caseId: string; today: string }) {
  const [state, action, pending] = useActionState(addPayment, {});
  return (
    // React clears the fields after each submit, ready for the next payment.
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="caseId" value={caseId} />
      <div className="grid grid-cols-[repeat(auto-fit,minmax(8.5rem,1fr))] gap-3 sm:flex sm:flex-wrap sm:items-end">
        <label className="col-span-full flex min-w-0 flex-col gap-1.5 text-sm text-soft">
          Amount (AED)
          <input name="amount" inputMode="decimal" autoComplete="off" required className={`${input} w-full sm:w-36`} />
        </label>
        <label className="flex min-w-0 flex-col gap-1.5 text-sm text-soft">
          Paid by
          <select name="method" defaultValue="cash" className={`${input} w-full`}>
            <option value="cash">Cash</option>
            <option value="card">Card</option>
            <option value="transfer">Bank transfer</option>
            <option value="other">Other</option>
          </select>
        </label>
        <label className="flex min-w-0 flex-col gap-1.5 text-sm text-soft">
          Date
          <input type="date" name="date" defaultValue={today} max={today} required className={`${input} w-full`} />
        </label>
        <button type="submit" disabled={pending} className={`${secondary} col-span-full`}>
          {pending ? "Saving…" : "Add payment"}
        </button>
      </div>
      <Problem state={state} />
    </form>
  );
}

/** One neutral question from Mihak, answered with a button. */
export function QuestionForm({ question }: { question: { id: string; code: string } }) {
  const [state, action, pending] = useActionState(answerQuestion, {});
  return (
    <form action={action} className="flex flex-col gap-4">
      <p className="text-sm text-gold">Mihak has a question</p>
      <p className="uncover text-2xl leading-snug">{questionText(question.code)}</p>
      <input type="hidden" name="questionId" value={question.id} />
      <input type="hidden" name="code" value={question.code} />
      <div className="flex flex-wrap gap-3">
        {questionAnswers(question.code).map(([value, label]) => (
          <button key={value} type="submit" name="answer" value={value} disabled={pending} className={secondary}>
            {label}
          </button>
        ))}
      </div>
      <Problem state={state} />
    </form>
  );
}

export function CancelPayment({ paymentId }: { paymentId: string }) {
  const [open, setOpen] = useState(false);
  const [state, action, pending] = useActionState(cancelPayment, {});
  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className={quiet}>
        Cancel
      </button>
    );
  }
  return (
    <form action={action} className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <input type="hidden" name="paymentId" value={paymentId} />
      <input name="reason" placeholder="Why? e.g. typed the wrong amount" required className={`${input} w-full sm:w-64`} />
      <button type="submit" disabled={pending} className={secondary}>
        Cancel payment
      </button>
      <button type="button" onClick={() => setOpen(false)} className={quiet}>
        Keep it
      </button>
      <Problem state={state} />
    </form>
  );
}

/** A one-button form for an action that takes only the case id. */
export function CaseButton({
  caseId,
  action: serverAction,
  label,
  busyLabel,
  main = false,
}: {
  caseId: string;
  action: (prev: FormState, formData: FormData) => Promise<FormState>;
  label: string;
  busyLabel: string;
  main?: boolean;
}) {
  const [state, action, pending] = useActionState(serverAction, {});
  return (
    <form action={action} className="flex flex-col items-start gap-1">
      <input type="hidden" name="caseId" value={caseId} />
      <button type="submit" disabled={pending} className={main ? primary : secondary}>
        {pending ? busyLabel : label}
      </button>
      <Problem state={state} />
    </form>
  );
}
