// Code sets the lowest risk and advice the AI may give, from facts it can't
// argue with. Same facts, same floor, every time. The AI may go higher.
import type { Opinion } from "@/lib/ai/tools";

const RISK = ["low", "medium", "high"] as const;
const ADVICE = ["proceed", "review", "escalate"] as const;

export type FloorFacts = {
  screening: string;
  signals: { code: string }[];
  overLimitTogether: boolean;
  holds: number;
};
export type Floor = { risk: Opinion["risk"]; recommendation: Opinion["recommendation"]; because: string[] };

export function riskFloor(f: FloorFacts): Floor {
  if (f.screening === "MATCH") {
    return { risk: "high", recommendation: "escalate", because: ["the sanctions screening is a MATCH"] };
  }
  const has = (code: string) => f.signals.some((s) => s.code === code);
  const because = [
    f.screening === "POSSIBLE_MATCH" && "there is a possible sanctions match",
    has("SPLIT_CASH") && "split cash payments add up to the reporting limit",
    has("ESCALATED_BEFORE") && "an earlier visit was stopped or escalated",
    f.overLimitTogether && "connected customers together reach the reporting limit",
    f.holds > 0 && "you placed a hold",
  ].filter((x) => x !== false);
  return because.length > 0
    ? { risk: "medium", recommendation: "review", because }
    : { risk: "low", recommendation: "proceed", because };
}

const higher = <T extends string>(order: readonly T[], a: T, b: T) => (order.indexOf(a) >= order.indexOf(b) ? a : b);

/** The opinion, raised to the floor where it is below it. Never lowered. */
export function raiseToFloor<T extends Pick<Opinion, "risk" | "recommendation">>(o: T, floor: Floor): T {
  return {
    ...o,
    risk: higher(RISK, o.risk, floor.risk),
    recommendation: higher(ADVICE, o.recommendation, floor.recommendation),
  };
}
