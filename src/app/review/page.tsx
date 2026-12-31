// Compliance officer: cases whose check said "pause" or "stop", or that the AI
// held, oldest first.
import { AutoRefresh } from "@/app/case/auto-refresh";
import { AiAtWork, QueueList } from "@/app/review/queue-list";
import { sheet } from "@/app/ui/style";
import { Page } from "@/app/ui/page-frame";
import { requireStaff } from "@/lib/auth/staff";
import { getAiAtWork, getReviewQueue } from "@/lib/cases/review";

export default function ReviewPage() {
  return (
    <Page title="Reviews">
      <Queue />
    </Page>
  );
}

async function Queue() {
  const staff = await requireStaff();
  if (staff.role !== "compliance_officer") {
    return <p className={`${sheet} p-6 text-sm`}>Only a compliance officer can see reviews.</p>;
  }
  const [queue, atWork] = await Promise.all([getReviewQueue(staff.shopId), getAiAtWork(staff.shopId)]);
  return (
    <>
      <AiAtWork cases={atWork} />
      {/* Stays open on the officer's desk, so it keeps itself up to date. */}
      <AutoRefresh everyMs={atWork.length > 0 ? 2000 : 5000} />
      <QueueList queue={queue} />
    </>
  );
}
