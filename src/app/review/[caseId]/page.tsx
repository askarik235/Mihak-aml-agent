// Compliance officer: one case, then a decision with a written reason. Only
// officers get here; the cashier's screen never shows any of this.
import { notFound } from "next/navigation";
import { z } from "zod";
import { ReviewBody } from "@/app/review/review-body";
import { sheet } from "@/app/ui/style";
import { Page } from "@/app/ui/page-frame";
import { requireStaff } from "@/lib/auth/staff";
import { getReviewCase } from "@/lib/cases/review";
import { getPersonMatches } from "@/lib/customers/links";

export default function ReviewCasePage({ params }: PageProps<"/review/[caseId]">) {
  return (
    <Page>
      <CaseReview params={params} />
    </Page>
  );
}

async function CaseReview({ params }: { params: Promise<{ caseId: string }> }) {
  const staff = await requireStaff();
  if (staff.role !== "compliance_officer") {
    return <p className={`${sheet} p-6 text-sm`}>Only a compliance officer can see reviews.</p>;
  }
  const caseId = z.uuid().safeParse((await params).caseId);
  if (!caseId.success) notFound();
  const c = await getReviewCase(staff.shopId, caseId.data);
  if (!c) notFound();

  const doc = c.id_documents[0];
  const decision = c.decisions[0];
  if (!doc || !decision) return <p className={`${sheet} p-6 text-sm`}>This case has no check yet.</p>;
  const matches = await getPersonMatches({
    shopId: staff.shopId,
    customer: { id: doc.customer_id, fullName: doc.full_name, dateOfBirth: doc.date_of_birth },
    countedUntil: decision.rule_result.transaction_at ?? decision.decided_at,
    windowDays: decision.rule_result.window_days,
  });
  return <ReviewBody c={c} matches={matches} />;
}
