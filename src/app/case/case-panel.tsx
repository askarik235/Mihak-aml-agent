// The staff member's current customer case: open one, upload the ID, record
// payments, run the checks, see what to do next, finish.
import countries from "i18n-iso-countries";
import en from "i18n-iso-countries/langs/en.json";
import Link from "next/link";
import { Suspense } from "react";
import { checkCase, finishCase, openCase, startOver } from "@/app/case/actions";
import { AutoRefresh } from "@/app/case/auto-refresh";
import { CancelPayment, CaseButton, PaymentForm, QuestionForm } from "@/app/case/case-forms";
import { showDate, showDateTime, showFils } from "@/app/case/format";
import { UploadForm } from "@/app/case/upload-form";
import { OpenView, Working } from "@/app/ui/backdrop";
import { Mark } from "@/app/ui/logo";
import { lone, primary, quiet, sheet, voice } from "@/app/ui/style";
import { requireStaff } from "@/lib/auth/staff";
import { cashierView, isOutOfDate, type CashierView } from "@/lib/cases/cashier-view";
import { formatFils } from "@/lib/cases/money";
import { getReviewQueue } from "@/lib/cases/review";
import { listReports } from "@/lib/reports/reports";
import { getOpenCase, type CaseDocument, type CasePaymentRow, type OpenCase } from "@/lib/cases/open-case";
import { dubaiDate } from "@/lib/rules/decide";

countries.registerLocale(en);

export async function CasePanel() {
  const staff = await requireStaff();
  const openedCase = await getOpenCase(staff.staffId);
  return openedCase ? <CaseView openedCase={openedCase} officer={staff.role === "compliance_officer"} /> : (
    <NoCase>
      {staff.role === "compliance_officer" && (
        <Suspense fallback={null}>
          <Waiting shopId={staff.shopId} />
        </Suspense>
      )}
    </NoCase>
  );
}

/** What needs the officer today. No names: this screen faces the counter. */
async function Waiting({ shopId }: { shopId: string }) {
  const [queue, reports] = await Promise.all([getReviewQueue(shopId), listReports(shopId)]);
  const toFile = reports.filter((r) => r.stage === "TO_SUBMIT");
  return <WaitingLinks sales={queue.length} reports={toFile.length} firstDue={toFile[0]?.dueDate ?? null} />;
}

export function WaitingLinks({ sales, reports, firstDue }: { sales: number; reports: number; firstDue: string | null }) {
  const link = "group flex min-h-11 items-center gap-4";
  const count = "text-4xl font-light text-gold-light";
  const text = "text-sm leading-snug text-soft transition-colors group-hover:text-ink";
  return (
    <div className="flex flex-wrap gap-x-12 gap-y-5 empty:hidden">
      {sales > 0 && (
        <Link href="/review" className={link}>
          <span className={count}>{sales}</span>
          <span className={text}>
            to review
            <br />
            waiting for you
          </span>
        </Link>
      )}
      {reports > 0 && (
        <Link href="/reports" className={link}>
          <span className={count}>{reports}</span>
          <span className={text}>
            cash report{reports === 1 ? "" : "s"} to file
            {firstDue && (
              <>
                <br />
                by {showDate(firstDue)}
              </>
            )}
          </span>
        </Link>
      )}
    </div>
  );
}

export function NoCase({ children }: { children?: React.ReactNode }) {
  return (
    <section className="my-auto flex max-w-2xl flex-col items-start gap-8 pb-[4vh] sm:gap-10 lg:pb-[8vh] short:gap-6 short:pb-0">
      <OpenView />
      <h1 className="text-balance text-[clamp(2.75rem,7vw,5.5rem)] font-extralight leading-[1.05] tracking-tight short:text-5xl">
        Ready for the next customer
      </h1>
      <form action={openCase}>
        <button type="submit" className={`${primary} min-h-14 px-9 text-base`}>New case</button>
      </form>
      {children}
    </section>
  );
}

export function CaseView({ openedCase, officer }: { openedCase: OpenCase; officer: boolean }) {
  const { id, document, payments, decision } = openedCase;
  // Once money or a check is recorded, the case must be finished, not dropped.
  const canStartOver = payments.length === 0 && !decision;
  const outOfDate = decision ? isOutOfDate(decision, payments, document?.id ?? null) : false;
  const view = decision && !outOfDate ? cashierView(decision) : null;

  return (
    <div className="grid items-start gap-5 lg:grid-cols-[1fr_26rem]">
      <section className={`${sheet} px-4 py-6 sm:px-9 sm:py-9`}>
        <div className="mb-9 flex items-baseline justify-between gap-4">
          <h1 className="text-3xl font-extralight tracking-tight">Current case</h1>
          {canStartOver && (
            <form action={startOver}>
              <input type="hidden" name="caseId" value={id} />
              <button type="submit" className={quiet}>Start over</button>
            </form>
          )}
        </div>
        <Step title="Passport" done={document !== null}>
          {document && <Details document={document} />}
          <UploadForm caseId={id} again={document !== null} />
        </Step>
        <Step title="Payments" done={payments.some((p) => !p.voided)} last>
          <Payments payments={payments} />
          <PaymentForm caseId={id} today={dubaiDate(new Date())} />
        </Step>
      </section>

      <section aria-label="Checks" className={`${voice} ${view?.aiRunning ? "see-through" : ""} flex flex-col gap-6 p-5 sm:p-9 sm:max-lg:grid sm:max-lg:grid-cols-[auto_1fr] sm:max-lg:gap-x-9 lg:min-h-[30rem] lg:gap-8 lg:sticky lg:top-6`}>
        <Mark state={view?.aiRunning ? "working" : view ? "done" : "empty"} size={112} className="self-start max-sm:h-20 max-sm:w-auto" />
        <div className="flex flex-1 flex-col gap-5">
          {!decision && <StoneText title="Not checked yet">Passport, cash and sanctions lists, in one check.</StoneText>}
          {decision && outOfDate && <StoneText title="Check again">Something changed since the last check.</StoneText>}
          {view?.aiRunning && !view.question && (
            <StoneText title="Checking this sale">{`Up to a minute. Tell the customer: “${view.sayToCustomer}”`}</StoneText>
          )}
          {view?.question && <QuestionForm key={view.question.id} question={view.question} />}
          {decision && view && !view.aiRunning && (
            <Result view={view} decidedAt={decision.decidedAt} reviewLink={officer ? `/review/${id}` : null} />
          )}
        </div>
        <div className="flex flex-wrap items-start gap-3 sm:max-lg:col-start-2">
          {/* Not while the AI works: a second check would drop its open question. */}
          {!view?.aiRunning && (
            <CaseButton
              caseId={id}
              action={checkCase}
              label={decision ? "Run checks again" : "Run checks"}
              busyLabel="Checking…"
              main={!view}
            />
          )}
          {view && !view.aiRunning && <CaseButton caseId={id} action={finishCase} label="Finish case" busyLabel="Finishing…" />}
        </div>
        {view?.aiRunning && <Working />}
        {/* Also after a "go ahead": the officer can still have the sale put on hold. */}
        {view && <AutoRefresh everyMs={view.aiRunning ? 2000 : 10000} />}
      </section>
    </div>
  );
}

/** One step, joined to the next by a line; its mark turns gold when done. */
function Step({ title, done, last = false, children }: { title: string; done: boolean; last?: boolean; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[0.5rem_1fr] gap-x-3 sm:grid-cols-[1.25rem_1fr] sm:gap-x-5">
      <div aria-hidden="true" className="flex flex-col items-center gap-2 pt-1.5">
        <span className={`size-2 rounded-full transition-colors duration-700 ${done ? "bg-gold" : "bg-edge"}`} />
        {!last && <span className="w-px flex-1 bg-line" />}
      </div>
      <div className={`flex min-w-0 flex-col gap-4 ${last ? "" : "pb-9"}`}>
        <h2 className="text-lg">
          {title}
          {done && <span className="sr-only"> (done)</span>}
        </h2>
        {children}
      </div>
    </div>
  );
}

function StoneText({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <h2 className="text-3xl font-extralight leading-tight">{title}</h2>
      <p className="text-sm leading-relaxed text-soft">{children}</p>
    </div>
  );
}

const METHOD = { cash: "Cash", card: "Card", transfer: "Bank transfer", other: "Other" } as const;

function Payments({ payments }: { payments: CasePaymentRow[] }) {
  if (payments.length === 0) return null;
  const cash = payments.filter((p) => p.method === "cash" && !p.voided).reduce((sum, p) => sum + p.amountFils, 0);
  return (
    <div className="flex flex-col text-sm">
      <ul>
        {payments.map((p) => (
          <li key={p.id} className="flex flex-wrap items-baseline gap-x-5 gap-y-1 border-b border-line py-2.5">
            <span className={`min-w-32 text-base font-normal ${p.voided ? "text-soft line-through" : ""}`}>AED {formatFils(p.amountFils)}</span>
            <span className="text-soft">{METHOD[p.method]}{p.source === "voice" ? ", by voice" : ""}</span>
            <span className="text-soft">{showDateTime(p.paidAt)}</span>
            <span className="ml-auto">{p.voided ? <span className="text-soft">Cancelled</span> : <CancelPayment paymentId={p.id} />}</span>
          </li>
        ))}
      </ul>
      <p className="flex flex-wrap items-baseline gap-x-3 pt-4 text-soft">
        <span className="text-3xl font-normal text-ink">AED {showFils(cash)}</span> cash in this visit
      </p>
    </div>
  );
}

/**
 * Covered at first, and the cover looks the same for every outcome: someone
 * glancing at the screen from across the counter learns nothing.
 */
function Result({ view, decidedAt, reviewLink }: { view: CashierView; decidedAt: string; reviewLink: string | null }) {
  const unconfirmed = [view.linked?.unconfirmed && `the ${view.linked.windowDays}-day window`, view.report?.unconfirmed && "the due date"].filter(Boolean);
  return (
    <details className="group">
      <summary className="flex cursor-pointer list-none flex-col gap-2">
        <span className="text-3xl font-light leading-tight">Check complete</span>
        <span className="text-sm text-soft">{showDateTime(decidedAt)}</span>
        <span className="mt-1 inline-flex w-fit items-center text-gold underline underline-offset-4">
          <span className="group-open:hidden">Show what to do</span>
          <span className="hidden group-open:inline">Hide it</span>
        </span>
      </summary>
      <div className="mt-5 flex flex-col gap-4 border-t border-line pt-5 text-sm leading-relaxed text-soft">
        <p className="uncover text-3xl font-normal leading-snug text-ink">{view.todo}</p>
        {view.sayToCustomer && <p>Tell the customer: <span className="font-normal text-ink">&ldquo;{view.sayToCustomer}&rdquo;</span></p>}
        {view.report && <p>Cash report needed by <span className="font-normal text-ink">{showDate(view.report.dueDate)}</span>. Your officer files it.</p>}
        {view.linked && <p>{view.linked.count} cash payments in {view.linked.windowDays} days counted together.</p>}
        {unconfirmed.length > 0 && <p className="text-xs">Not yet confirmed by an expert: {unconfirmed.join(" and ")}.</p>}
        {reviewLink && view.waitingForReview && (
          <Link href={reviewLink} className={`${lone} w-fit text-gold`}>Open the review</Link>
        )}
      </div>
    </details>
  );
}

function Details({ document: d }: { document: CaseDocument }) {
  const expired = d.expiryDate < dubaiDate(new Date()); // valid through its last day
  const rows: [string, string][] = [
    ["Nationality", countries.getName(d.nationality, "en") ?? d.nationality],
    ["Date of birth", showDate(d.dateOfBirth)],
    ["Passport number", d.documentNumber],
    ["Expires", showDate(d.expiryDate) + (expired ? " (expired)" : "")],
  ];
  return (
    <div className="flex flex-col gap-3">
      <p key={d.id} className="uncover text-2xl font-normal">{d.fullName}</p>
      <dl className="grid grid-cols-[repeat(auto-fit,minmax(7.5rem,1fr))] gap-x-4 sm:grid-cols-[repeat(auto-fit,minmax(9rem,1fr))] sm:gap-x-6 gap-y-3 text-sm">
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt className="text-soft">{label}</dt>
            <dd className={`font-normal ${label === "Expires" && expired ? "text-stop" : ""}`}>{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
