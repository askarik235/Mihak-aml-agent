// The only things the AI may ask the cashier: fixed, neutral wording, answered
// with a button. The AI picks a question, it never writes one, so nothing it
// says can tip off a customer. No free text comes back either.
export const QUESTIONS = {
  PURCHASE_FOR: {
    text: "Ask the customer: “Is this purchase for you, or for someone else?”",
    answers: { SELF: "For themselves", OTHER: "For someone else", NO_ANSWER: "They didn't say" },
  },
  MORE_PAYMENTS: {
    text: "Ask the customer: “Will you be paying more towards this purchase, today or later?”",
    answers: { YES: "Yes", NO: "No", NO_ANSWER: "They didn't say" },
  },
  OTHER_PASSPORT: {
    text: "Ask the customer: “Have you shopped with us before using a different passport?”",
    answers: { YES: "Yes", NO: "No", NO_ANSWER: "They didn't say" },
  },
  DETAILS_MATCH: {
    text: "Compare the passport in your hand with the name and date of birth on this screen. Are they exactly the same?",
    answers: { YES: "Yes, the same", NO: "No, something differs" },
  },
  PHOTO_MATCH: {
    text: "Does the photo in the passport look like the customer?",
    answers: { YES: "Yes", NOT_SURE: "Not sure", NO: "No" },
  },
} as const satisfies Record<string, { text: string; answers: Record<string, string> }>;

export type QuestionCode = keyof typeof QUESTIONS;
export const QUESTION_CODES = Object.keys(QUESTIONS) as [QuestionCode, ...QuestionCode[]];

const isQuestion = (code: string): code is QuestionCode => Object.hasOwn(QUESTIONS, code);

export const questionText = (code: string) => (isQuestion(code) ? QUESTIONS[code].text : code);
/** [code, label] pairs, in button order. */
export const questionAnswers = (code: string): [string, string][] =>
  isQuestion(code) ? Object.entries(QUESTIONS[code].answers) : [];
export const answerText = (code: string, answer: string) =>
  questionAnswers(code).find(([a]) => a === answer)?.[1] ?? answer;
