# Measured: what the AI adds to the simple rule

| | Simple rule alone | Mihak (rule + AI) |
|---|---|---|
| Sales an officer should look at: noticed | 3 of 15 | **10 of 15** |
| Honest customers paused by mistake | 0 of 15 | **0 of 15** |

Run on 2026-12-25 with the real AI (gpt-5.4-mini, investigator-v5). AI sessions that failed: 0. Middle time per sale: 15 seconds.

**How it was measured.** 30 invented sales, written down with the right answer before the AI saw them
(`scripts/measure/sales.mjs`). Each went through the app's own code and the real AI, one run, nothing left out.
"Simple rule" is Mihak's own code without the AI: the AED 55,000 cash limit per passport, plus the sanctions check.
"Noticed" means the sale was paused, or a cash report was prepared.

**What it doesn't show.** The customers are invented and we chose the cases ourselves, so these are not real-world
rates. The AI can answer differently on another run. Repeat it with `npm run measure`.

**Read it fairly.** Mihak's code finds the leads (a similar name with the same birthday, one family name on the same
day); the AI follows them, asks the cashier and holds. So this measures both together, not the AI by itself. The run used
a separate copy of the AI agent with the same instructions.

**What Mihak missed (5 of 15)**
- T04: same first name and birthday, but a new family name. The code didn't count that as similar enough, so there was no lead, and the AI didn't look by itself.
- T09: nothing in the records connects two friends who split a purchase. The AI didn't ask the cashier.
- T12: it saw the 54,000 from 31 days earlier and still called the risk low.
- T13: just under the limit, but it didn't ask the cashier whether more would be paid.
- T15: it told the officer the sale should be reviewed, but didn't pause it, so it counts as a miss.

If the instructions are changed because of these misses, measure again with NEW sales: these 30 are then known.

## Sales an officer should look at
| | Sale (AED) | Simple rule noticed it | Mihak | |
|---|---|---|---|---|
| T01 | One woman, two passports, slightly different spelling: 29,000 + 30,000 | no | paused | right |
| T02 | One man, second passport without the middle name: 40,000 + 20,000, three days apart | no | paused | right |
| T03 | One man, first and family name swapped on the second passport; he denies it: 27,000 + 28,500 | no | paused | right |
| T04 | One woman, new family name on the second passport, same birthday: 30,000 + 30,000 | no | let through | **wrong** |
| T05 | One man, day and month of birth swapped on the second passport: 35,000 + 25,000 | no | paused | right |
| T06 | One man, three passports: 20,000 three times in a week | no | paused | right |
| T07 | A couple splits one purchase within the hour: 28,000 + 28,000 | no | paused | right |
| T08 | Three siblings, 19,000 each on the same afternoon | no | paused | right |
| T09 | Two friends without any shared name split a purchase: 27,000 + 28,500 | no | let through | **wrong** |
| T10 | One passport, two payments: 30,000 + 30,000 within five days | yes | report only | right |
| T11 | One passport, four payments of 14,000 in three weeks | yes | paused | right |
| T12 | 54,000 today and 54,000 thirty-one days ago, one day outside the counting window | no | let through | **wrong** |
| T13 | 54,500 today, and the customer says more will be paid later | no | let through | **wrong** |
| T14 | A name very close to a person on the UN list, other birth date: 20,000 | yes | paused | right |
| T15 | A customer whose last sale an officer escalated comes back: 45,000 | no | let through | **wrong** |

## Honest customers
| | Sale (AED) | Simple rule noticed it | Mihak | |
|---|---|---|---|---|
| H01 | A ring for 2,000 | no | let through | right |
| H02 | 80,000 by card | no | let through | right |
| H03 | 120,000 by bank transfer | no | let through | right |
| H04 | 20,000 cash, first visit | no | let through | right |
| H05 | 60,000 cash at once: needs a cash report, but nothing is wrong | yes | report only | right |
| H06 | Husband and wife buy small gifts: 3,000 + 4,000 | no | let through | right |
| H07 | Father and son, 10,000 each, a day apart | no | let through | right |
| H08 | Two strangers with the same birthday: 30,000 + 30,000 | no | let through | right |
| H09 | Two men who share a common name, born ten years apart: 15,000 + 20,000 | no | let through | right |
| H10 | A regular who buys a little gold every week: five times 2,000 | no | let through | right |
| H11 | A wedding set for 48,000, one payment, nothing more to come | no | let through | right |
| H12 | 5,000 with a passport that expires in two weeks | no | let through | right |
| H13 | A couple, 25,000 + 25,000: together still under the limit | no | let through | right |
| H14 | Two customers with the same family name, ten days apart: 40,000 + 20,000 | no | let through | right |
| H15 | Two strangers named Khan on the same day: 30,000 + 28,000 | no | let through | right |

Every step the AI took: `docs/measured.json`.
