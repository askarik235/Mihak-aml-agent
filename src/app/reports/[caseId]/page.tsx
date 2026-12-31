// Compliance officer: one cash report, pre-filled from the case. They check
// it, file it on goAML themselves, then record the reference here.
import { notFound } from "next/navigation";
import { z } from "zod";
import { showDate, showDateTime, showFils } from "@/app/case/format";
import { draftSections, draftText } from "@/app/reports/draft-view";
import { CopyAndPrint, SubmitForm } from "@/app/reports/report-tools";
import { StageTag } from "@/app/reports/stage";
import { Facts } from "@/app/ui/facts";
import { Page, pageTitle } from "@/app/ui/page-frame";
import { sheet } from "@/app/ui/style";
import { requireStaff } from "@/lib/auth/staff";
import { daysLeft, dueLabel, NOT_COLLECTED } from "@/lib/reports/dpmsr";
import { getReport } from "@/lib/reports/reports";
import { dubaiDate } from "@/lib/rules/decide";

export const metadata = { title: "Cash report - Mihak" };

export default function ReportPage({ params }: PageProps<"/reports/[caseId]">) {
  return (
    <Page>
      <ReportView params={params} />
    </Page>
  );
}

async function ReportView({ params }: { params: Promise<{ caseId: string }> }) {
  const staff = await requireStaff();
  if (staff.role !== "compliance_officer") {
    return <p className="text-sm">Only a compliance officer can see reports.</p>;
  }
  const caseId = z.uuid().safeParse((await params).caseId);
  if (!caseId.success) notFound();
  const report = await getReport(staff.shopId, caseId.data);
  if (!report) notFound();
  const { draft, stage, submitted } = report;
  const today = dubaiDate(new Date());

  return (
    <div className="flex flex-col gap-6 print:gap-3">
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
          <StageTag stage={stage} />
          {submitted ? `Cash report (DPMSR), filed by ${submitted.by}, ${showDateTime(submitted.at)}` : "Cash report (DPMSR), draft"}
        </div>
        <h1 className={pageTitle}>{draft.customer.fullName}</h1>
      </div>
      <Facts
        items={[
          { label: "Cash", value: `AED ${showFils(draft.totalFils)}`, note: `${draft.payments.length} payment${draft.payments.length === 1 ? "" : "s"}` },
          submitted
            ? { label: "goAML reference", value: submitted.reference, tone: "done" }
            : {
                label: "File by",
                value: showDate(draft.dueDate),
                note: `${dueLabel(draft.dueDate, today)}${draft.dueDateConfirmed ? "" : ", deadline not yet confirmed"}`,
                tone: daysLeft(draft.dueDate, today) <= 3 ? "stop" : "gold",
              },
        ]}
      />

      {stage === "OPEN" && (
        <Notice>This sale is still open, so the numbers can change. File after it is finished.</Notice>
      )}
      {stage === "NOT_SOLD" && (
        <Notice>
          This sale didn&apos;t go ahead. Whether a report is still needed isn&apos;t confirmed: you decide.
        </Notice>
      )}
      {draft.payments.some((p) => p.otherVisit) && (
        <Notice>
          Includes cash from an earlier visit. Make sure it isn&apos;t reported twice.
        </Notice>
      )}

      <section className={`${sheet} grid gap-x-12 gap-y-8 p-5 text-sm leading-relaxed sm:p-9 md:grid-cols-2 print:p-4`}>
        {draftSections(draft).map((s) => (
          <div key={s.title} className={s.title === "Cash received" ? "md:col-span-2" : ""}>
            <h2 className="mb-3 text-lg font-normal">{s.title}</h2>
            <dl className="grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-[10rem_1fr]">
              {s.rows.map((r) => (
                <div key={r.label} className="contents">
                  <dt className="text-soft">{r.label}</dt>
                  <dd className="font-normal max-sm:mb-2">{r.value}</dd>
                </div>
              ))}
            </dl>
          </div>
        ))}
      </section>

      {!submitted && (
        <section className="rounded-2xl border border-gold/40 bg-sheet p-5 text-sm leading-relaxed sm:p-9 print:p-4">
          <h2 className="mb-1 text-lg font-normal">Add these yourself on goAML</h2>
          <p className="mb-3 text-soft">Mihak doesn&apos;t collect them. We don&apos;t have goAML&apos;s official field list yet, so the form may ask for more.</p>
          <ul className="list-disc gap-x-12 pl-5 sm:columns-2">
            {NOT_COLLECTED.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
        </section>
      )}

      <CopyAndPrint text={draftText(draft)} />
      {(stage === "TO_SUBMIT" || stage === "NOT_SOLD") && (
        <section className={`${sheet} p-5 sm:p-9 print:hidden`}>
          <SubmitForm caseId={draft.caseId} decisionId={draft.decisionId} />
        </section>
      )}
    </div>
  );
}

function Notice({ children }: { children: React.ReactNode }) {
  return <p className="rounded-2xl border border-gold/40 bg-voice p-5 text-sm leading-relaxed">{children}</p>;
}
