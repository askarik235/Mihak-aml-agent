// One case for the officer: why it waits, the decision, and everything it rests on.
import Link from "next/link";
import { AutoRefresh } from "@/app/case/auto-refresh";
import { showDate, showDateTime, showFils } from "@/app/case/format";
import { countryName as country } from "@/app/country";
import { ACTION, ACTION_SHORT, ADVICE, AI_FAILURE, HOLD_REASON, RISK } from "@/app/labels";
import { AiSteps } from "@/app/review/ai-steps";
import { ReviewForm } from "@/app/review/review-form";
import { SamePerson } from "@/app/review/same-person";
import { Working } from "@/app/ui/backdrop";
import { Facts, Highlight, More, Tag } from "@/app/ui/facts";
import { Mark } from "@/app/ui/logo";
import { lone, sheet, voice } from "@/app/ui/style";
import { aiActiveAt, isAiRunning } from "@/lib/cases/cashier-view";
import type { ReviewCase } from "@/lib/cases/review";
import type { PersonMatch } from "@/lib/customers/links";
import { RULES } from "@/lib/rules/config";
import { LIST_ATTRIBUTION } from "@/lib/screening/lists";
import type { Candidate } from "@/lib/screening/screen";

/** The reason first, then the officer's decision; everything it rests on comes below. */
export function ReviewBody({ c, matches }: { c: ReviewCase; matches: PersonMatch[] }) {
  const doc = c.id_documents[0];
  const decision = c.decisions[0];
  const review = decision.reviews[0];
  const ai = c.ai_reviews[0] ?? null;
  const aiRunning = isAiRunning(ai && { status: ai.status, activeAt: aiActiveAt(ai.started_at, ai.ai_questions) });
  const needsReview =
    decision.action === "PAUSE_FOR_REVIEW" || decision.action === "STOP_AND_ESCALATE" || c.holds.some((h) => h.resolved_at === null);
  const canAnswer = c.status === "open" && !review && !aiRunning;
  const showOpinion = ai !== null && !aiRunning;
  const candidates = decision.screenings?.candidates ?? [];
  const questions = matches.filter((m) => !m.answer && canAnswer);
  const answered = matches.filter((m) => m.answer);
  const person = (m: PersonMatch) => (
    <SamePerson
      key={m.customerId}
      caseId={c.id}
      own={{
        fullName: doc.full_name,
        dateOfBirth: doc.date_of_birth,
        nationality: doc.nationality,
        documentNumber: doc.document_number,
        expiryDate: doc.expiry_date,
      }}
      match={m}
      countedFils={Math.round(decision.rule_result.linked_cash_total_aed * 100)}
      windowDays={decision.rule_result.window_days}
      canAnswer={canAnswer}
    />
  );

  const together = questions.find((m) => m.cashFils > 0);
  const countedFils = Math.round(decision.rule_result.linked_cash_total_aed * 100);
  const closest = candidates[0];
  const opinion = showOpinion && ai.status === "done" && ai.risk && ai.recommendation ? { risk: ai.risk, advice: ai.recommendation } : null;
  // The AI's summary already says why it held the sale, so the holds are only
  // spelled out on top when there is no summary.
  const story = review?.reason ?? (opinion && ai?.summary) ?? c.holds.map((h) => h.evidence).join("\n");
  const evidence = [opinion && ai?.summary, ...c.holds.map((h) => h.evidence), ...(ai?.evidence ?? [])].filter((e): e is string => typeof e === "string" && e !== story);

  return (
    <div className="flex flex-col gap-6">
      <section className={`${voice} ${aiRunning ? "see-through" : ""} grid gap-x-10 gap-y-6 p-5 sm:p-9 md:grid-cols-[1fr_auto]`}>
        <div className="flex min-w-0 flex-col gap-7">
          <div className="flex flex-col gap-3">
            <States c={c} aiRunning={aiRunning} needsReview={needsReview} />
            <h1 className="text-2xl font-light tracking-tight break-words min-[22rem]:text-3xl sm:text-4xl">{doc.full_name}</h1>
          </div>
          {aiRunning ? (
            <AiSteps steps={ai?.ai_steps ?? []} live />
          ) : (
            <>
              <Facts
                items={[
                  {
                    label: "Cash counted",
                    value: `AED ${showFils(countedFils)}`,
                    note: `${decision.rule_result.linked_payment_count} payment${decision.rule_result.linked_payment_count === 1 ? "" : "s"} in ${decision.rule_result.window_days} days`,
                  },
                  together && {
                    label: "With the other passport",
                    value: `AED ${showFils(countedFils + together.cashFils)}`,
                    tone: countedFils + together.cashFils >= LIMIT_FILS ? "stop" : "plain",
                    note: countedFils + together.cashFils >= LIMIT_FILS ? "over the limit" : "under the limit",
                  },
                  closest &&
                    closest.outcome !== "CLEAR" && {
                      label: "Closest listed name",
                      value: `${Math.round(closest.score.total * 100)} of 100`,
                      tone: "stop",
                      note: closest.listedName,
                    },
                  { label: "The code says", value: ACTION_SHORT[decision.action], tone: decision.action === "STOP_AND_ESCALATE" ? "stop" : "plain" },
                  opinion && {
                    label: "Mihak says",
                    value: RISK[opinion.risk],
                    tone: opinion.risk === "high" ? "stop" : opinion.risk === "medium" ? "gold" : "plain",
                    note: opinion.advice === "proceed" ? "no concern" : ADVICE[opinion.advice],
                  },
                  decision.report_due_date !== null && {
                    label: "Cash report due",
                    value: showDate(decision.report_due_date),
                    note: decision.unverified.includes("dpmsrDeadlineDays") ? "deadline not yet confirmed" : undefined,
                  },
                ]}
              />
              {story && <p className="max-w-prose whitespace-pre-wrap leading-relaxed text-soft"><Highlight>{story}</Highlight></p>}
              {review?.ai_draft_used && <p className="text-xs text-soft">The reason started from Mihak&apos;s draft.</p>}
              {opinion && ai?.decision_id !== decision.id && (
                <p className="text-sm text-soft">Mihak wrote this before the newest cash count.</p>
              )}
              {showOpinion && !opinion && (
                <p className="text-sm text-soft">
                  No opinion from Mihak ({AI_FAILURE[ai.failure ?? ""] ?? "it didn't finish"}). Decide as usual.
                </p>
              )}
            </>
          )}
          <p className="flex flex-wrap gap-x-6 gap-y-2 text-sm text-gold">
            <Link href={`/ask?sale=${c.id}`} className={lone}>Ask Mihak about this sale</Link>
            <Link href={`/customers/${doc.customer_id}`} className={lone}>Full history</Link>
            {decision.report_due_date && <Link href={`/reports/${c.id}`} className={lone}>Cash report</Link>}
          </p>
        </div>
        <div className="hidden md:block">
          <Mark state={aiRunning ? "working" : "done"} size={128} />
        </div>
        {aiRunning && <Working />}
        {aiRunning && <AutoRefresh everyMs={1500} />}
      </section>

      {/* Asked before the decision: a decided sale can't be counted again. */}
      {questions.map(person)}

      {!review && needsReview && !aiRunning && (
        <section className={`${sheet} p-5 sm:p-9`}>
          <ReviewForm decisionId={decision.id} draft={ai?.status === "done" ? (ai.draft_note ?? "") : ""} />
        </section>
      )}

      {answered.map(person)}

      {/* Everything the page rests on, there when it is wanted. */}
      <section className={`${sheet} px-5 py-2 sm:px-9`}>
        {!aiRunning && evidence.length > 0 && (
          <More title="Evidence" hint={`${evidence.length} point${evidence.length === 1 ? "" : "s"}`}>
            <ul className="flex list-disc flex-col gap-1.5 pl-5 text-soft">
              {evidence.map((e, i) => (
                <li key={i}><Highlight>{e}</Highlight></li>
              ))}
            </ul>
          </More>
        )}
        {showOpinion && ai.ai_steps.length > 0 && (
          <More title="How Mihak investigated" hint={`${ai.ai_steps.length} step${ai.ai_steps.length === 1 ? "" : "s"}`}>
            <AiSteps steps={ai.ai_steps} />
          </More>
        )}
        <More
          title="Sanctions lists"
          hint={closest ? `closest name ${Math.round(closest.score.total * 100)} of 100` : "no name came close"}
          open={decision.action === "PAUSE_FOR_REVIEW" || decision.action === "STOP_AND_ESCALATE"}
        >
          <p className="text-soft">
            Customer: born {showDate(doc.date_of_birth)}, {country(doc.nationality)}, passport {doc.document_number}.
            {doc.mrz_name && ` Coded name: ${doc.mrz_name.replaceAll("<", " ").trim()}.`}
          </p>
          {candidates.map((cand) => (
            <CandidateCard key={`${cand.source}-${cand.refId}`} c={cand} />
          ))}
          <p className="text-xs text-soft">
            Checked {showDateTime(decision.decided_at)}. Lists: {decision.screenings?.list_versions.map((v) => `${v.source} ${v.version}`).join(", ")}. {LIST_ATTRIBUTION}.
          </p>
        </More>
      </section>
    </div>
  );
}

const LIMIT_FILS = RULES.cashThresholdAed * 100;

/** Where the sale stands, in a word or two each. */
function States({ c, aiRunning, needsReview }: { c: ReviewCase; aiRunning: boolean; needsReview: boolean }) {
  const decision = c.decisions[0];
  const review = decision.reviews[0];
  const holds = c.holds.map((h) => ({ id: h.id, text: HOLD_REASON[h.reason_code] ?? "Held by Mihak" }));
  return (
    <div className="flex flex-wrap items-center gap-2">
      {aiRunning && <Tag tone="gold">Mihak is investigating. You can decide when it is done.</Tag>}
      {!aiRunning && review && (
        <>
          <Tag tone={review.disposition === "CLEARED" ? "gold" : "stop"}>
            {review.disposition === "CLEARED" ? "Cleared" : "Escalated"} by {review.staff?.display_name ?? "an officer"}
          </Tag>
          <span className="text-sm text-soft">{showDateTime(review.created_at)}</span>
        </>
      )}
      {!aiRunning && !review && decision.action !== "PROCEED" && (
        <Tag tone={decision.action === "STOP_AND_ESCALATE" ? "stop" : "gold"}>{ACTION[decision.action]}</Tag>
      )}
      {!aiRunning && holds.map((h) => <Tag key={h.id} tone={review ? "plain" : "gold"}>{review ? "Was held" : "Held by Mihak"}: {h.text.toLowerCase()}</Tag>)}
      {!aiRunning && !review && !needsReview && <Tag>Nothing to decide</Tag>}
    </div>
  );
}

const DOB = {
  match: "same date of birth",
  year_match: "same birth year",
  close: "birth year within one year",
  contradicts: "different date of birth",
  unknown: "no date of birth to compare",
} as const;

const NATIONALITY = { match: "same nationality", mismatch: "different nationality", unknown: "no nationality to compare" } as const;

function CandidateCard({ c }: { c: Candidate }) {
  const listed = (values: string[]) => (values.length > 0 ? ` (listed: ${values.join(", ")})` : "");
  const facts = [
    `Name ${Math.round(c.score.name * 100)}% similar${c.commonNameOnly ? " (only very common name parts)" : ""}`,
    DOB[c.dobCheck] + listed(c.listedDob),
    // "unknown" with a listed nationality means the customer's code isn't an ISO country (e.g. a specimen).
    (c.nationalityCheck === "unknown" && c.listedNationalities.length > 0 ? "customer's nationality can't be compared" : NATIONALITY[c.nationalityCheck]) +
      listed(c.listedNationalities.map((n) => country(n.toUpperCase()))),
    ...(c.documentMatch ? ["SAME passport number as listed"] : []),
  ];
  return (
    <div className="border-t border-line pt-3">
      <p className="text-base font-normal">
        {c.listedName} <span className="text-sm font-light text-soft">({c.source === "UN" ? "UN list" : "UAE local list"}, {c.refId})</span>
      </p>
      {c.matchedName !== c.listedName && <p>Closest name on the list: {c.matchedName}</p>}
      <p className="text-soft">{facts.join("; ")}.</p>
      <p className={c.outcome === "CLEAR" ? "text-soft" : "font-normal text-stop"}>
        Score {Math.round(c.score.total * 100)} of 100, {c.outcome.replace("_", " ").toLowerCase()}
      </p>
    </div>
  );
}
