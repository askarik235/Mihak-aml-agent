// How each state of a cash report looks: the same colour and icon in the list
// and on the report, so one glance says which is which.
import { Tag, type Tone } from "@/app/ui/facts";
import type { ReportStage } from "@/lib/reports/dpmsr";

export const STAGE: Record<ReportStage, { title: string; note: string; tone: Tone; icon: string }> = {
  TO_SUBMIT: { title: "To file", note: "file these on goAML", tone: "gold", icon: "M12 19V5.500M6 11.500L12 5.500L18 11.500" },
  OPEN: { title: "Sale still open", note: "file after the sale is finished", tone: "plain", icon: "M12 6.500V12L15.500 14.500" },
  NOT_SOLD: { title: "Not sold", note: "you decide if a report is still needed", tone: "stop", icon: "M7 7L17 17M17 7L7 17" },
  SUBMITTED: { title: "Filed", note: "nothing left to do", tone: "done", icon: "M5.500 12.500L10 17L18.500 7.500" },
};

export function StageIcon({ stage, size = 22 }: { stage: ReportStage; size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
      <path d={STAGE[stage].icon} />
    </svg>
  );
}

export function StageTag({ stage }: { stage: ReportStage }) {
  return (
    <Tag tone={STAGE[stage].tone}>
      <span className="flex items-center gap-1.5">
        <StageIcon stage={stage} size={14} />
        {STAGE[stage].title}
      </span>
    </Tag>
  );
}
