// The inspector view: everything Mihak knows about one customer, on one page,
// with proof that the history wasn't edited. Read-only, officers only.
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";
import { showDate, showDateTime, showFils } from "@/app/case/format";
import { countryName } from "@/app/country";
import { PrintButton } from "@/app/customers/[customerId]/print-button";
import { whatHappened, whoDidIt } from "@/app/customers/timeline";
import { AiSteps } from "@/app/review/ai-steps";
import { ACTION, ACTION_SHORT, ADVICE, AI_FAILURE, HOLD_REASON, METHOD, RISK } from "@/app/labels";
import { Facts, Highlight, More, type Tone } from "@/app/ui/facts";
import { Page, pageTitle } from "@/app/ui/page-frame";
import { SortedList } from "@/app/ui/sorted-list";
import { lone, sheet } from "@/app/ui/style";
import { verifyAuditChain } from "@/lib/audit/append";
import { requireStaff } from "@/lib/auth/staff";
import { formatFils } from "@/lib/cases/money";
import { dubaiDate } from "@/lib/rules/decide";
import { getCustomerHistory, type Visit } from "@/lib/customers/customers";

export const metadata = { title: "Customer history - Mihak" };

export default function CustomerPage({ params }: PageProps<"/customers/[customerId]">) {
  return (
    <Page>
      <History params={params} />
    </Page>
  );
}

const card = `${sheet} p-5 text-sm leading-relaxed sm:p-8 print:p-4`;

async function History({ params }: { params: Promise<{ customerId: string }> }) {
  const staff = await requireStaff();
  if (staff.role !== "compliance_officer") {
    return <p className="text-sm">Only a compliance officer can see customers.</p>;
  }
  const customerId = z.uuid().safeParse((await params).customerId);
  if (!customerId.success) notFound();
  const c = await getCustomerHistory(staff.shopId, customerId.data);
  if (!c) notFound();

  const id = c.visits.flatMap((v) => v.id_documents.slice(-1))[0]; // newest visit's newest ID
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h1 className={pageTitle}>{id?.full_name ?? "Unknown customer"}</h1>
        <p>
          {id && `Born ${showDate(id.date_of_birth)}, `}
          {countryName(c.nationality)}, {id?.document_type === "emirates_id" ? "Emirates ID" : "passport"} {c.documentNumber}
          {id && `, valid until ${showDate(id.expiry_date)}`}
        </p>
        {/* For the printed copy: whose records, and who printed them when. */}
        <p className="hidden text-soft print:block">
          {staff.shopName}. Opened by {staff.displayName} on {showDateTime(new Date().toISOString())}
        </p>
      </div>
      <Facts
        items={[
          { label: c.links.some((l) => l.same) ? "Cash on this passport" : "Cash in total", value: `AED ${showFils(c.visits.reduce((sum, v) => sum + cashOf(v), 0))}` },
          { label: "Visits", value: c.visits.length },
          { label: "Held by Mihak", value: c.visits.flatMap((v) => v.holds).length || "never" },
          c.visits[0] && { label: "Last visit", value: showDate(dubaiDate(new Date(c.visits[0].opened_at))) },
        ]}
      />

      {c.links.length > 0 && (
        <section className={card}>
          <h2 className="mb-2 text-lg font-normal">Other passports</h2>
          <ul className="flex flex-col gap-1">
            {c.links.map((l) => (
              <li key={l.customerId}>
                {l.same ? "Same person as " : "Not the same person as "}
                <Link href={`/customers/${l.customerId}`} className="underline">{l.name}</Link> (passport {l.documentNumber}):{" "}
                {l.same ? "confirmed" : "answered"} by {c.staff.get(l.by) ?? "an officer"} on {showDateTime(l.at)}
                {l.same && ". Their cash is counted together."}
              </li>
            ))}
          </ul>
        </section>
      )}

      <Suspense fallback={<p className={card}>Checking that no record was changed…</p>}>
        <ChainCheck shopId={staff.shopId} />
      </Suspense>
      <SortedList
        heading="Visits"
        labels={{ date: "Date", amount: "Cash" }}
        start={{ by: "date", up: false }}
        groups={[
          {
            items: c.visits.map((v) => ({
              id: v.id,
              name: showDateTime(v.opened_at),
              date: v.opened_at,
              amountFils: cashOf(v),
              tag: outcome(v),
              dateText: v.closed_at ? undefined : "still open",
              body: <VisitView visit={v} staff={c.staff} />,
            })),
          },
        ]}
      />
      <PrintButton />
    </div>
  );
}

/** Recomputes the fingerprint of every logged step of the whole shop. */
async function ChainCheck({ shopId }: { shopId: string }) {
  let chain;
  try {
    chain = await verifyAuditChain(shopId);
  } catch (err) {
    console.error("chain check failed:", err instanceof Error ? err.message : "unknown");
    return <p className={`${card} border-gold/50`}>The check for changed records couldn&apos;t run. Reload to try again.</p>;
  }
  if (!chain.ok) {
    return (
      <div className="rounded-2xl border border-stop bg-sheet p-6 text-sm leading-relaxed">
        <p className="text-lg text-stop">The history was changed: step {chain.firstBadSeq} doesn&apos;t match its fingerprint.</p>
        <p>Steps from there on can&apos;t be trusted. Keep this page and tell whoever runs the system.</p>
      </div>
    );
  }
  return (
    <div className="rounded-2xl border border-gold/40 bg-voice px-4 sm:px-8">
      <More title="History intact" hint={`all ${chain.events} logged steps match`}>
        <p className="text-soft">Each step is locked to the one before it, so changing an old one would show here.</p>
        {chain.headHash && <p className="break-all text-soft">Latest fingerprint: {chain.headHash}</p>}
      </More>
    </div>
  );
}

const cashOf = (v: Visit) => v.payments.filter((p) => p.method === "cash" && !p.voided_at).reduce((sum, p) => sum + p.amount_fils, 0);

/** How a visit ended, in a word or two: the officer's word counts over the code's. */
function outcome(v: Visit): { text: string; tone: Tone } {
  const last = v.decisions.at(-1);
  const review = last?.reviews.at(-1);
  if (review) return review.disposition === "CLEARED" ? { text: "Cleared", tone: "gold" } : { text: "Escalated", tone: "stop" };
  if (!last) return { text: "Not checked", tone: "plain" };
  return { text: ACTION_SHORT[last.action], tone: last.action === "PROCEED" ? "plain" : last.action === "STOP_AND_ESCALATE" ? "stop" : "gold" };
}

function VisitView({ visit: v, staff }: { visit: Visit; staff: Map<string, string> }) {
  const last = v.decisions.at(-1);
  // The newest check, plus every earlier one an officer decided on.
  const checks = v.decisions.filter((d) => d === last || d.reviews.length > 0).reverse();
  const report = v.reports.find((r) => r.status === "SUBMITTED");
  return (
    <div className="flex flex-col gap-6 text-sm leading-relaxed">
      <div>
        <h3 className="mb-2 text-base font-normal">Payments</h3>
        {v.payments.length === 0 && <p className="text-soft">None recorded.</p>}
        <ul className="flex flex-col gap-1">
          {v.payments.map((p) => (
            <li key={p.id}>
              <span className={p.voided_at ? "text-soft line-through" : ""}>
                AED {formatFils(p.amount_fils)}, {METHOD[p.method]}, {showDateTime(p.paid_at)}
              </span>
              {p.voided_at && ` cancelled: ${p.void_reason}`}
            </li>
          ))}
        </ul>
      </div>

      {checks.map((d) => (
        <div key={d.id} className="flex flex-col gap-2">
          <h3 className="text-base font-normal">Check on {showDateTime(d.decided_at)}</h3>
          <p>
            <span className="text-soft">Code:</span> {ACTION[d.action]}. Sanctions lists: {d.screening.replaceAll("_", " ").toLowerCase()}. Cash
            counted: AED {d.rule_result.linked_cash_total_aed.toLocaleString("en-US")} in {d.rule_result.linked_payment_count} payment
            {d.rule_result.linked_payment_count === 1 ? "" : "s"}
          </p>
          {d.screenings && (
            <p className="text-xs text-soft">
              Lists used: {d.screenings.list_versions.map((l) => `${l.source} ${l.version}`).join(", ")}
            </p>
          )}
          {d.ai_reviews?.status === "done" && d.ai_reviews.risk && d.ai_reviews.recommendation && (
            <p>
              <span className="text-soft">AI:</span> <span className="font-normal">{RISK[d.ai_reviews.risk]}, advice: {ADVICE[d.ai_reviews.recommendation]}.</span>{" "}
              <span className="text-soft"><Highlight>{d.ai_reviews.summary ?? ""}</Highlight></span>
            </p>
          )}
          {d.ai_reviews && d.ai_reviews.ai_steps.length > 0 && (
            <More title="How Mihak investigated" hint={`${d.ai_reviews.ai_steps.length} steps`}>
              <AiSteps steps={d.ai_reviews.ai_steps} />
            </More>
          )}
          {d.ai_reviews?.status === "failed" && (
            <p>
              <span className="text-soft">AI:</span> no opinion ({AI_FAILURE[d.ai_reviews.failure ?? ""] ?? "it didn't finish"})
            </p>
          )}
          {d.reviews.map((r) => (
            <p key={r.created_at} className="whitespace-pre-wrap">
              <span className="text-soft">Officer:</span>{" "}
              <span className="text-ink">
                {r.disposition === "CLEARED" ? "Cleared" : "Escalated"} by {staff.get(r.reviewer_id) ?? "an officer"}
              </span>{" "}
              on {showDateTime(r.created_at)}. {r.reason}
            </p>
          ))}
        </div>
      ))}

      {v.holds.length > 0 && (
        <div className="flex flex-col gap-1">
          <h3 className="text-base font-normal">AI holds</h3>
          {v.holds.map((h) => (
            <p key={h.id}>
              {HOLD_REASON[h.reason_code] ?? h.reason_code}, {showDateTime(h.placed_at)},{" "}
              {h.resolution ? `${h.resolution.toLowerCase()} by the officer` : "still open"}. {h.evidence}
            </p>
          ))}
        </div>
      )}

      {last?.report_due_date && (
        <p className="text-soft">
          <span className="font-normal text-ink">Cash report (DPMSR):</span>{" "}
          {report
            ? `filed on goAML as ${report.goaml_reference}, recorded ${report.submitted_at ? showDateTime(report.submitted_at) : ""}`
            : `not recorded as filed yet, due ${showDate(last.report_due_date)}`}
          {". "}
          <Link href={`/reports/${v.id}`} className={`${lone} print:hidden`}>Open</Link>
        </p>
      )}

      <More title="Every logged step" hint={`${v.audit_log.length} steps`}>
        <ol className="flex flex-col gap-1">
          {v.audit_log.map((e) => (
            <li key={e.seq} className="grid grid-cols-[3rem_1fr] gap-x-2 sm:grid-cols-[3rem_10.5rem_1fr]">
              <span className="text-soft">#{e.seq}</span>
              <span className="text-soft">{showDateTime(e.created_at)}</span>
              <span className="col-start-2 sm:col-start-auto">
                <span className="text-ink">{whoDidIt(e.actor, staff)}</span> {whatHappened(e)}
              </span>
            </li>
          ))}
        </ol>
      </More>
    </div>
  );
}
