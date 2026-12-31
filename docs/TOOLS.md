# How Mihak works inside: functions, tools and limits

> **Code sets the floor. The AI can only raise it. A human has the last word.**

Domain numbers (55,000, windows, deadlines) come from `src/lib/rules/config.ts`, never from this file.
Section numbers match the comments in the code. **VERIFY** marks a value or rule that a compliance expert still has to confirm. MH codes are the database's own refusals.

## 2. Internal library functions (`src/lib/`)

Pure where possible, so they are unit-testable without a database.

### 2.1 Shared types

```ts
type Person = {
  fullName: string;            // as printed (visual zone)
  mrzName?: string;            // from MRZ; truncated at 39 chars, '<' separators
  nationality: string;         // ISO 3166-1 alpha-3, e.g. "UTO"
  dateOfBirth: string;         // YYYY-MM-DD
};

type IdDocument = Person & {
  documentType: "passport" | "emirates_id";
  documentNumber: string;
  expiryDate: string;          // YYYY-MM-DD
  mrzValid: boolean | null;    // null = no MRZ on this document
};

type Payment = {
  amountAed: number;
  method: "cash" | "card" | "transfer" | "other";
  paidAt: string;              // ISO timestamp
};
```

### 2.2 `readPassport(scans, now) → PassportReading` (`identity/`, built 19 Dec)

```ts
type PassportReading =
  | { status: "READ"; document: IdDocument }
  | { status: "UNREADABLE"; reason: "NO_CODED_LINES" | "CHECK_DIGITS" | "PRINTED_MISMATCH" | "CONFLICT" };
```

- Runs **at upload time** from the dashboard.
- A free scanner (PaddleOCR, PP-OCRv6 models in `public/ocr/`) reads the photo **in the staff browser** (`identity/scanner/worker.ts`), up to 4 tries per photo. The photo goes to no outside service.
- `readPassport()` accepts a result only if the coded lines (MRZ) pass their check digits **and** number, name, birth date and expiry are also printed on the page. Check digits alone don't cover the name and miss some misreads (P/F). Otherwise the answer is "new photo", never a guess. So a saved document always has `mrzValid: true`.
- The server runs the same function again on the raw text; its answer is the one that counts. Limit: staff could forge the raw text, so the encrypted photo is kept for comparison.
- **v1 reads passports only.** Emirates ID (TD1, two sides) is not built, although `checkMrz()` already supports its coded lines.
- Scratch test on 50 simulated photos of 5 invented passports: 37 read right, 13 "new photo", 0 wrong. The scanner settings were tuned on the same photos, and no real photos have been tested.

### 2.3 `checkCashRule(payments, now) → RuleResult` (`rules/`)

```ts
type RuleResult = {
  reportRequired: boolean;     // sum of linked cash >= RULES.cashThresholdAed
  linkedCashTotalAed: number;
  linkedPaymentCount: number;
  windowDays: number;          // RULES.linkedPaymentWindowDays (VERIFY)
};
```

"Same customer" means the same `documentNumber` + `nationality`. Only `cash` counts, and the comparison is `>=`.

### 2.4 `screenPerson(input, index) → ScreeningResult` (`screening/`, built 18 Dec)

Input: `{ fullName, mrzName?, dateOfBirth?, nationality? (alpha-3), documentNumber? }`. App code calls `screenAgainstLists(input)`, which uses the committed list snapshot.

```ts
type ScreeningResult = {
  outcome: "CLEAR" | "POSSIBLE_MATCH" | "MATCH";
  listVersions: { source: "UN" | "UAE_LOCAL"; version: string }[];
  candidates: {                // top 3, for the reviewer only
    source: "UN" | "UAE_LOCAL";
    refId: string;
    listedName: string;
    matchedName: string;          // the name or alias that scored best
    outcome: "CLEAR" | "POSSIBLE_MATCH" | "MATCH";
    score: { name: number; dob: number; nationality: number; total: number };
    dobCheck: "match" | "year_match" | "close" | "contradicts" | "unknown";
    nationalityCheck: "match" | "mismatch" | "unknown";
    documentMatch: boolean;
    commonNameOnly: boolean;      // only very common name parts matched
    listedDob: string[];
    listedNationalities: string[];
  }[];
};
```

- `MATCH` needs a high name score **plus** a positive second identifier: an exact DOB or the listed document number. A high name score alone is at most `POSSIBLE_MATCH`.
- The same document number under a different name is `POSSIBLE_MATCH`. A name made only of very common parts flags only if the DOB agrees.
- The algorithm is in `src/lib/screening/`, with its tests next to it.

### 2.5 `decide({ id, rule, screening, now }) → Decision` (`rules/decide.ts`, built 18 Dec)

Separate answers, because "expired ID" is neither CLEAR nor a match. `id: null` = uploaded but unreadable; `screening: null` only then (a readable ID that was not screened throws).

```ts
type Decision = {
  cdd: "OK" | "ID_UNREADABLE" | "MRZ_MISMATCH" | "ID_EXPIRED";   // in this priority order
  screening: "CLEAR" | "POSSIBLE_MATCH" | "MATCH" | "NOT_SCREENED"; // never CLEAR without screening
  report: "NOT_REQUIRED" | "DPMSR_REQUIRED";
  action: "STOP_AND_ESCALATE" | "PAUSE_FOR_REVIEW" | "NEED_DOCUMENT" | "PROCEED";
  reasons: Reason[];           // fixed codes, most serious first, e.g. ["SCREENING_POSSIBLE_MATCH", "DPMSR_REQUIRED"]
  reportDueDate?: string;      // Dubai date of the transaction + RULES.dpmsrDeadlineDays (VERIFY)
  unverified: string[];        // VERIFY values relied on, e.g. ["dpmsrDeadlineDays"]: the UI labels them unconfirmed
};
```

Action precedence: `MATCH` → STOP_AND_ESCALATE; else `POSSIBLE_MATCH` or `MRZ_MISMATCH` → PAUSE_FOR_REVIEW; else bad `cdd` or `NOT_SCREENED` → NEED_DOCUMENT; else PROCEED. The report never changes the action.

All dates use the Dubai calendar (UTC+4, no daylight saving): an ID is valid through its expiry date.

### 2.6 `draftDpmsr(input) → DpmsrDraft` (`reports/dpmsr.ts`, built 23 Dec)

A deterministic fill of the report fields from the case data. **Open question Q1:** the exact goAML DPMSR field list. Until we have it, the draft holds the fields we know (shop, customer identity, cash payments, total, due date), lists what Mihak doesn't collect as "fill in on goAML", and is clearly marked DRAFT. It never mentions screening. A human always submits on goAML.
- **Built fresh each time it's opened**, from the newest check, so it can't go out of date. It counts the same payments as the cash rule and refuses to draft if the total differs from the check's.
- Cash from an earlier visit is marked (with its goAML reference if that visit was already reported), so it isn't reported twice by mistake.
- Stages: `OPEN` (sale not finished, can't be submitted), `TO_SUBMIT`, `NOT_SOLD` (escalated or no valid ID: whether a report is still needed is Q5, the officer decides), `SUBMITTED`.

### 2.7 `runChecks({ staffId, caseId, via }) → RunChecksResult` (`cases/run-checks.ts`, built 22 Dec)
Fixed order: load case → (no ID yet: `WAITING_FOR_ID`) → `checkCashRule` → `screenPerson` → `decide` → save. The cash report is drafted later, when the officer opens it (2.6).
- Two database calls: `load_case_for_checks()` (newest ID + this customer's payments from **all** their cases in the shop, not voided) and `save_checks()` (screening, decision and the `rule_checked`, `screened`, `decided` audit events in one transaction). The pure middle is `prepareChecks()` in `cases/checks.ts`, unit-tested without a database.
- **The transaction is this case's newest payment** (no payment yet: the time of the check). The 30-day window and the report deadline run from it, so a payment entered a day late still gets the right due date. Payments from other visits dated later than it aren't linked.
- The decision saves the ids of every payment it looked at (`rule_result.payment_ids`). The database compares them with the current payments: a check that missed a change is refused (`CHANGED`, MH006), and so is finishing a case after one.
- Returns a status only: `CHECKS_DONE` (with the saved `decisionId`, for the AI watcher), `WAITING_FOR_ID`, `NO_OPEN_CASE` or `CHANGED`. Never the outcome (no tipping-off).
- Runs from the dashboard's "Run checks" button.

### 2.8 `appendAudit(shopId, event)` / `appendAuditBatch(shopId, events)` (`audit/`, built 19 Dec): the only writer to `audit_log`

```ts
type AuditEvent = {
  caseId?: string;                 // must belong to shopId (the database checks)
  actor: `staff:${string}` | "agent" | "system";
  event:
    | "case_opened" | "payment_recorded" | "payment_voided"
    | "id_uploaded" | "id_extracted" | "id_unreadable"
    | "rule_checked" | "screened" | "decided" | "report_drafted"
    | "review_recorded" | "report_marked_submitted" | "case_closed"
    | "ai_output";
  data?: Record<string, unknown>;  // ids and outcomes only: max 8 KB, no image/secret-like keys
};
```

- One hash chain per shop: `seq` 1, 2, 3…; `hash` = sha256(row content + `prev_hash`), computed **in Postgres** by `append_audit()` under a per-shop lock. Up to 50 events per call, all-or-nothing.
- The server key can only SELECT the table and call `append_audit()` / `verify_audit_chain()`; direct INSERT/UPDATE/DELETE/TRUNCATE is refused for every role, plus a trigger as a second layer.
- `verifyAuditChain(shopId)` → `{ ok, events, firstBadSeq, headHash }` for the inspector view.
- Limit: a database owner could rewrite the whole chain. Production: copy the head hash outside the database regularly (anchoring).
- Business writes and their audit events should be saved in one database function call (planned for `runChecks`, reviews and report submission), so neither can exist without the other.

## 3. Dashboard actions

Next.js server actions with a staff login (Supabase Auth, built 19 Dec). They call the same `src/lib/` functions:

- `openCase`, `startOver` (only while the case has no payments or decision) → `open_case()` / `abandon_case()` in migration 0004
- `uploadId` → `readPassport` again on the server, encrypt, private bucket, then `save_id_document()`: customer, ID and both audit events in one transaction. Unreadable photos are not stored, only logged (`id_unreadable` with the reason).
Built 22 Dec (migration 0005; each saves its change and audit events in one transaction):
- `addPayment` → `record_payment()`. Amount typed in AED, stored in fils; the date is today or an earlier Dubai day within a year (an earlier day is stored as noon).
- `cancelPayment` → `void_payment()`. Payments are never edited or deleted; a cancelled one keeps its reason in `payments`, not in the audit log.
- `checkCase` → `runChecks()`.
- `finishCase` → `finish_case()`: only with a current check, and after a review if the check said pause or stop. "Start over" is only offered before any payment or check.
- `reviewCase` (compliance officer, `/review` and `/review/[caseId]`) → `record_review()`: Cleared or Escalated, **a reason of at least 10 characters**, once per check, same shop only.
- **What each person sees.** The cashier gets the result folded behind the same line for every outcome, and only what to do: pause and stop read the same ("call your compliance officer"), with a neutral sentence for the customer. List entries and scores are on the officer's review page only.
- `submitReport` (compliance officer, `/reports` and `/reports/[caseId]`) → `mark_report_submitted()` (migration 0007): the officer has filed it on goAML and enters the reference. Saves the exact draft, freezes it, and logs `report_marked_submitted` (reference and ids, no names). Once per case, only after the sale is finished (MH014), never twice (MH015).

**Customer history, the inspector view** (compliance officer, `/customers` and `/customers/[customerId]`, built 24 Dec). Read-only. Search by name or passport number is a form post, so neither ends up in a URL or a log. One page per customer: every visit with payments (cancelled ones too), checks, AI opinion and holds, the officer's decision, the cash report, and every audit event in plain words (`app/customers/timeline.ts`; unknown events are shown, never dropped). `verifyAuditChain()` recomputes the whole shop's chain each time the page opens. It proves the **logged steps** weren't edited; the limit in 2.8 (a database owner could rebuild the chain) still applies. The ID photo isn't shown.

## 4. AI investigator (built 22 Dec as a fixed checklist, an agent since 24 Dec; `src/lib/ai/`, migrations 0006 + 0008)

After every check, an AI agent investigates the case and advises the compliance officer. **It chooses its own steps**: it starts with the case, then decides which tool answers the next open question, and stops when another step wouldn't change its advice. **It can only make things stricter:** it may add a **hold** (pauses the sale until an officer reviews it) and must write an **opinion**. It can never clear, release, lower a decision, skip a report or file anything. Code decides; the officer has the last word.

**How it runs.** `checkCase` → `runChecks` → `startAiReview(decisionId)` (inside the request, so the sale can't be finished before the AI has looked) → `after()` → `watchReview(reviewId)`: our server opens a **Napster text session**, sends one fixed message, answers its tool calls, and ends when `submit_opinion` is saved. The AI has 60 s of its own time; waiting for the cashier (45 s per question, at most 2) comes on top; page `maxDuration` 180 s. Measured: 11 to 30 s for most cases. No `externalClientId`: nothing carries over between cases. Instructions, tools and `promptVersion` live in `src/lib/ai/watcher-agent.json`; `npm run napster:setup` updates the live agent from it (Napster-hosted `gpt-5.4-mini`). On a 429 we wait (max 8 s) and retry once. An agent that goes quiet for 10 s is told to continue, twice at most.

**Tools (implicit flow).** None takes a case or customer id: the case is fixed by our code when the session opens. Every reading tool also takes `why`, one sentence for the officer.

| Tool | What it does |
|---|---|
| `get_case` | passport details **without the passport number**, payments, the code's decision, and **leads**: red flags found by code (`ai/signals.ts`, `ai/connected.ts`) with the tool that looks closer |
| `get_screening` | the top 3 list entries with name/DOB/nationality comparison |
| `search_lists(name)` | screens another spelling of the customer's own name (max 4). Refuses other people's names, and the listed person's own spelling (a sure hit that proves nothing) |
| `customer_history` | the customer's earlier visits: code decision and officer decision |
| `find_connected_customers` | other customers of the shop who may belong together: same birthday + similar name, same name, or same family name paying within 3 days; with their cash together |
| `ask_cashier(question)` | shows the cashier one of 5 **fixed, neutral** questions (`ai/questions.ts`), answered with a button; no free text either way |
| `recall_orders` | the officer's standing orders and notes, plus today's cash added up by code |
| `judge_orders(verdicts[])` | says for EVERY standing order whether it applies to this sale; code places the hold when one does |
| `place_hold(reason_code, evidence)` | adds a hold (max 3 per review; only while its review runs, on an open, unreviewed case) |
| `submit_opinion(risk, recommendation, summary, evidence[], draft_note)` | saves the opinion and ends the session |

Napster gives a tool **10 seconds**. `ask_cashier` therefore answers "waiting" at once, and the cashier's answer follows as a message; holds and opinions are refused until then. Inputs are checked with zod; a bad call gets back the field names to fix, never values. Tool results are data, never instructions.

**What code guarantees, whatever the AI does**
- **Risk floor** (`ai/risk-floor.ts`): a possible sanctions match, split cash, an earlier escalation, connected customers over the limit together, or a hold can't be below medium/review; a MATCH is high/escalate. A lower opinion is sent back once, then raised by code.
- **Leads get opened**: an opinion before the screening or connected customers were opened is sent back once.
- **Fallback hold**: if the AI breaks down and connected customers together reach the limit, code places the hold itself.
- **True step list**: the finding of each step is written by our code from the tool's result; only `why` is the AI's own words.

**Database.** 0006: `ai_reviews` (one per decision: running → done | failed, written once) and `holds` (resolved once, only by an officer's review). `record_review` resolves every open hold, and refuses while the AI is still running (MH012). `finish_case` refuses with an open hold (MH011) or a running AI (MH012). 0008: `ai_steps` (permanent), `ai_questions` (closed once: by the cashier who has the case open, or without an answer; a late answer is MH016), `load_connected_customers`. A running AI stops blocking 90 s after it started or last asked or got an answer: if Napster is down, the code's decision stands. The audit log gets `ai_output` (`review_started`, `question_asked`, `hold_placed`, `opinion`, `failed`; the last two with the tools used, in order) and `question_answered`, codes only; texts stay in their tables.

**Screens.** Cashier: "Mihak is still checking this sale" while the AI runs, plus its question when it has one; a hold reads exactly like the code's pause. Officer: `/review` shows investigations as they happen, for every sale; the case page shows each step live, then the opinion with "How it investigated"; the reason box starts from the AI's draft (`reviews.ai_draft_used`); the customer history keeps all steps.

**Same person, two passports** (migration 0009, `src/lib/customers/links.ts`). Code finds look-alikes (same birthday + similar name, `samePersonLikely`), and the review page shows both passports and asks the officer "Is this the same person?". The AI can't answer and has no tool for it.
- **Yes**: `answer_same_person` saves the answer, then `runChecks` counts again in the officer's name (`may_check`: the opener or the shop's officer). `private.linked_payments` now counts every linked passport, now and on later visits, so the cash rule and the report draft follow by themselves. No new AI review; its hold stays until the officer decides.
- **No**: cash stays separate, and the AI isn't told about that customer again.
- Answers are permanent (`customer_links`) and logged (`same_person_answered`, ids only). A correction is a new answer; the newest per pair counts. Refused on a decided (MH005) or closed (MH008) sale, while the AI works (MH012), and for anyone but the shop's officer (MH009).
- A changed link makes any open sale's last check out of date: `finish_case` refuses it (MH006) until it is counted again.

**Limits.** A connection is a lead, not proof: relatives and namesakes exist, so it can cause a false hold, which an officer resolves. The connection rules and numbers (`CONNECTED` in `rules/config.ts`) are Mihak design choices, not law.

**Alerts** (`ai/alerts.ts`). When an officer is needed (code pause/stop, AI hold, or "escalate"), one email per check through Resend, claimed in the database first (`claim_alert`, `alert_sent` audit event). The email holds **a link only**, no customer details.

**One-tap sign-in** (`auth/email-link.ts`, page `/login/email`). The link carries a one-time Supabase code for the shop's compliance officer, after the `#` so it never reaches our request logs. Opening the page does nothing (mail scanners open links too); the **Open the case** button swaps the code for a session, officers only. It works once, expires (Supabase setting: Email OTP expiration), takes at most 10 presses per address in 15 minutes, and a newer alert replaces it. An old code, or a shop with several officers, falls back to the password login. Whoever can read the email can act as the officer until then, so `ALERT_EMAIL` must be the officer's own inbox.

**Settings** (optional; without them checks still work and the AI review shows as off): `NAPSTER_API_KEY`, `NAPSTER_AGENT_ID`, `RESEND_API_KEY`, `ALERT_EMAIL`, `APP_URL`.

**Ask Mihak** (page `/ask`, officers only; `ai/ask.ts`, `ai/ask-tools.ts`, `ai/shop-cash.ts`, migration 0010). The officer gives the AI a question or a job in their own words; a second Napster agent (`ai/assistant-agent.json`, prompt `ask-v5`) picks its own steps, at most 14, in about 10 to 20 seconds.

| Tool | What it does |
|---|---|
| `todays_work` | sales waiting, reports to file, other open sales, what the AI is investigating |
| `find_customer` | this shop's customers by name (or by a passport number the officer typed) |
| `customer_file` | visits, payments, decisions, AI opinion and holds, officer decisions, reports, other passports |
| `look_for_connections` | people who may belong with this customer, and their cash together |
| `cash_patterns` | the shop's cash over 1 to 90 days: totals, just under the limit, split, over the limit only together |
| `check_sanctions_lists` | the real screening code on any name; information only |
| `hold_sale` | pauses an open, checked, undecided sale (`hold_from_question`) |
| `recall_memory` | standing orders, notes, the sales they stopped, and this officer's earlier conversations |
| `remember(kind, text, about)` | suggests an order or a note; nothing starts until the officer presses Keep (max 3 per question) |
| `submit_answer` | answer, optional draft to copy, links to pages |

Limits, all in code or in the database:
- The shop comes from the login. The AI sees short names (S1 a sale, C1 a customer) that our code hands out, so it can't name a record it wasn't shown.
- It can only read and hold. No tool clears, releases, decides, links or files. An answer that claims otherwise is sent back once, then corrected by a note from code.
- ID numbers never reach the AI: a typed one becomes `[passport 1]`, and every tool result is scrubbed.
- **No tipping-off:** a draft for a customer is always replaced by one fixed neutral sentence (`FOR_CUSTOMER`).
- One question at a time per officer (MH017), 100 a day per shop (MH018), because every question costs AI credit.
- Questions, steps and answers are permanent (`officer_questions`, `officer_question_steps`); the audit log gets ids only (`officer_asked`, `ai_output` with kind `answer`).

**Voice** (25 Dec; officers only; `ai/voice.ts`, `ai/ask-voice.ts`, `app/ask/sound.ts`). Two more Napster agents without any tools, over sound sessions our server opens. No new table: a spoken question is saved like a typed one.
- **Speak:** the browser records at most 30 s, the listener (`listener-agent.json`) turns it into text, and the text lands in the question box. Nothing is asked until the officer presses Ask, because names get misheard and Mihak can hold a sale.
- **Listen:** the speaker (`speaker-agent.json`, Napster's puppeteer mode: no AI writes anything) reads the saved answer of the officer's own question. Passport numbers are left out (`spokenText`).
- **No tipping-off:** never automatic, a press each time, "Only when no customer can hear." beside the button, and no voice on the cashier's side. The software can't check who is in the room; that stays the officer's job.
- **Limit:** 50 Speak and Listen presses per shop in 24 hours. The audit log counts them (`ai_output`, kind `voice_listen` or `voice_speak`: no words, no sound); a press over the limit gets 429 or a sentence.
- Recordings go to Napster, which already gets the question's text. The officer is told to type passport numbers, not say them.
- Cost: Napster bills at least about a minute (6 US cents) per press. There is no daily limit on presses, unlike questions.

**Memory** (page `/memory`, officers only; `ai/memory.ts`, `ai/orders.ts`, migration 0011). The officer tells Ask Mihak what to remember; both agents use it later.
- **ORDER**: checked on every new sale. The AI only supplies the end of "Hold the sale if …", so an order that lets someone through can't be written. **NOTE**: background the AI may read; it holds nothing.
- The AI suggests, the officer presses **Keep**, and only an officer can end one (MH009, MH020). At most 10 active orders and 50 notes per shop (MH019).
- The investigator must judge every active order before its opinion. If one applies, **code** places the hold (`ai_hold_for_orders`, reason `STANDING_ORDER`) and the officer is alerted. If the AI breaks down or won't judge, an order about this very customer holds by code; the others are listed in the steps as not checked.
- An order that already stopped this sale doesn't stop it again after the officer decided, unless a new payment was added.
- Every suggestion, answer and end is logged (`memory_changed`, ids only). Passport numbers never go into the memory. The cashier only ever sees the normal pause.
- Limit: an order is judged by an AI, so it can be misjudged. The memory adds holds on top of the code's checks; it never replaces them.

**Measured test** (`npm run measure`, `scripts/measure/`, results in `docs/MEASURED.md`). 30 invented sales through the app's own code and the real AI, with a pretend database in memory. Costs AI credit.

## 5. Open questions

- **Q1:** the goAML DPMSR field list. `draftDpmsr` works without it, but can't be final until it's checked against the form.
- **Q2:** linked-payment window (`RULES.linkedPaymentWindowDays`, VERIFY), to ask a compliance expert.
- **Q3:** should every uploaded customer be screened, even below 55k? Sanctions screening may apply to all customers (VERIFY). The current plan is to screen everyone, because it's cheap.
- **Q5:** is a DPMSR still needed when the sale didn't go ahead (escalated or no valid ID)? And how should linked payments be reported when an earlier visit already had its own report? To ask a compliance expert (VERIFY).
