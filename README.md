<img src="src/app/icon.svg" width="72" alt="Mihak logo">

# Mihak

An AI agent for gold shops in the UAE. It checks each sale against the cash rules, notices when someone splits
cash to stay under the limit, and pauses the sale until a person decides.

Entry for the Create AI Agents Championship, Best Youth AI Agent. By Oskar Sabit, 18, Dubai.

**Live app:** [mihakaml.vercel.app](https://mihakaml.vercel.app). The jury's logins are in the guide that came with
the submission.

> **Code sets the floor. The AI can only raise it. A human has the last word.**

## The problem

Gold shops in the UAE must report cash sales of AED 55,000 or more, and check customers against the UN and UAE
sanctions lists. Some customers split the cash over several sales, people or passports. Each sale then looks fine.

## One customer, two passports

1. The cashier uploads a photo of the passport and types in the payment: AED 30,000 in cash.
2. Fixed rules add up this customer's cash and check the sanctions lists. It is under the limit, so they let it through.
3. The AI investigates and picks its own steps. It finds an earlier sale of AED 29,000 on another passport, with the
   same birthday and almost the same name.
4. It asks the cashier one neutral question, then pauses the sale.
5. The compliance officer sees every step, can ask Mihak questions, and decides. Together it is AED 59,000, so the cash
   report is drafted. Mihak never files it.

## Where to look in the code

| Part | Where |
|---|---|
| Cash rule and decision (no AI) | [`src/lib/rules/`](src/lib/rules) |
| Sanctions name check | [`src/lib/screening/`](src/lib/screening) |
| Passport reader, runs in the shop's browser | [`src/lib/identity/`](src/lib/identity) |
| AI investigator: the loop and its tools | [`investigate.ts`](src/lib/ai/investigate.ts), [`tools.ts`](src/lib/ai/tools.ts) |
| What the AI can't go below | [`risk-floor.ts`](src/lib/ai/risk-floor.ts) |
| The AI's instructions | [`watcher-agent.json`](src/lib/ai/watcher-agent.json) |
| Ask Mihak, voice and memory | [`ask.ts`](src/lib/ai/ask.ts), [`voice.ts`](src/lib/ai/voice.ts), [`memory.ts`](src/lib/ai/memory.ts) |
| Log that nobody can edit in the app | [`0003_audit_log.sql`](supabase/migrations/0003_audit_log.sql) |

More detail: [how it works inside](docs/TOOLS.md), [the measured test](docs/MEASURED.md),
[the security check](docs/SECURITY.md).

## Tested on 30 invented sales

| | Simple rule | Mihak |
|---|---|---|
| Tricky sales noticed | 3 of 15 | **10 of 15** |
| Honest customers paused | 0 of 15 | 0 of 15 |

One run on 25 December 2026. The right answers were written down first. I chose the cases myself, so these are not
real-world rates. [All 30 sales, with the 5 it missed](docs/MEASURED.md).

## What it can't do yet

- It reads passports only.
- It misses some groups, such as two friends with nothing in common in the shop's records.
- No shop uses it yet, and the data is not hosted in the UAE.
- The rules and the report still need a check by a compliance expert. Unconfirmed values are marked `VERIFY` in the code.

## Run it yourself

You need Node 22. The tests need no accounts and no keys:

```
npm ci
npm test
```

For the whole app you also need a [Supabase](https://supabase.com) project, and a Napster key for the AI. Without the
Napster key, the fixed checks still work and the AI shows as off.

1. Copy `.env.example` to `.env.local` and fill it in.
2. Run the files in `supabase/migrations/` in order, in the Supabase SQL Editor. Each one ends with a self-test.
3. Set `agentId` to `""` in the assistant, listener and speaker files in `src/lib/ai/` (ours only work with our key), then
   run `npm run napster:setup`. It creates the AI agents in your own Napster account.
4. `npm run demo:shops -- 1` adds a demo shop with two logins, and asks you for a password.
5. `npm run dev`, then open http://localhost:3000.

Demo passports to upload are in [`data/demo/`](data/demo).

## Built with

Next.js on Vercel, Supabase, the Napster Omniagent API for the AI and its voice, PaddleOCR for reading passports,
OpenSanctions for the list data, and Resend for the email alerts.

The sanctions data is [CC BY-NC 4.0](data/lists/README.md) (non-commercial). The passport reading models are
[Apache-2.0](public/ocr/README.md).

All customers are invented, and the passports are marked SPECIMEN. Please don't upload real documents.
