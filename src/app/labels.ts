// Database codes as the compliance officer reads them, shared by the review
// page and the customer history. Never shown to a cashier.
export const ACTION = {
  STOP_AND_ESCALATE: "Stop: possible listed person",
  PAUSE_FOR_REVIEW: "Pause: needs a person to look",
  NEED_DOCUMENT: "Waiting for a valid document",
  PROCEED: "Go ahead",
} as const;

/** The same in a word, next to the AI's word. */
export const ACTION_SHORT = {
  STOP_AND_ESCALATE: "Stop",
  PAUSE_FOR_REVIEW: "Pause",
  NEED_DOCUMENT: "Ask for a valid ID",
  PROCEED: "Go ahead",
} as const;

export const RISK = { low: "Low risk", medium: "Medium risk", high: "High risk" } as const;
export const ADVICE = { proceed: "no concern beyond the code's decision", review: "take a look", escalate: "escalate" } as const;

export const HOLD_REASON: Record<string, string> = {
  STRUCTURING: "Cash split to stay under the limit",
  NEAR_THRESHOLD: "Cash just under the limit",
  SCREENING_CONCERN: "Sanctions list concern",
  INCONSISTENT_DETAILS: "Details don't fit together",
  UNUSUAL_PATTERN: "Unusual pattern",
  STANDING_ORDER: "Standing order of the compliance officer",
};

export const AI_FAILURE: Record<string, string> = {
  not_configured: "the AI isn't set up on this server",
  timeout: "it took too long",
  no_credits: "the AI account is out of credits",
};

export const METHOD = { cash: "cash", card: "card", transfer: "bank transfer", other: "other" } as const;
