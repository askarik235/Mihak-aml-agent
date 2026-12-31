// Compliance officer: every sale that needs a cash report, closest deadline first.
import { STAGE, StageIcon } from "@/app/reports/stage";
import { Page } from "@/app/ui/page-frame";
import { SortedList, type ListItem } from "@/app/ui/sorted-list";
import { sheet } from "@/app/ui/style";
import { requireStaff } from "@/lib/auth/staff";
import { daysLeft, dueLabel, type ReportStage } from "@/lib/reports/dpmsr";
import { listReports, type ReportItem } from "@/lib/reports/reports";
import { dubaiDate } from "@/lib/rules/decide";

export const metadata = { title: "Cash reports - Mihak" };

export default function ReportsPage() {
  return (
    <Page title="Cash reports">
      <Reports />
    </Page>
  );
}

// What needs the officer comes first.
const ORDER: ReportStage[] = ["TO_SUBMIT", "OPEN", "NOT_SOLD", "SUBMITTED"];

async function Reports() {
  const staff = await requireStaff();
  if (staff.role !== "compliance_officer") {
    return <p className="text-sm">Only a compliance officer can see reports.</p>;
  }
  const reports = await listReports(staff.shopId);
  if (reports.length === 0) return <p className={`${sheet} px-4 py-8 text-lg sm:px-8`}>No sale has needed a cash report yet.</p>;
  const today = dubaiDate(new Date());
  const item = (r: ReportItem): ListItem => ({
    id: r.caseId,
    href: `/reports/${r.caseId}`,
    name: r.customer ?? "Unknown customer",
    amountFils: Math.round(r.totalAed * 100),
    date: r.dueDate,
    dateText: r.stage === "SUBMITTED" ? `goAML ${r.reference}` : dueLabel(r.dueDate, today),
    urgent: r.stage === "TO_SUBMIT" && daysLeft(r.dueDate, today) <= 3,
  });
  return (
    <SortedList
      labels={{ name: "Customer", amount: "Cash", date: "Due" }}
      start={{ by: "date", up: true }}
      groups={ORDER.map((stage) => ({
        title: STAGE[stage].title,
        note: STAGE[stage].note,
        look: { tone: STAGE[stage].tone, icon: <StageIcon stage={stage} /> },
        items: reports.filter((r) => r.stage === stage).map(item),
      })).filter((g) => g.items.length > 0)}
    />
  );
}
