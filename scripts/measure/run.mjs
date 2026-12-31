// The measured test: npm run measure
// Every sale in sales.mjs goes through the app's own code and the real AI (see
// engine.mjs). Costs AI credit. Writes docs/MEASURED.md and the full AI steps
// to docs/measured.json. Options: --rule-only (no AI, writes nothing), or ids.
import { readFileSync, writeFileSync } from "node:fs";
import { SALES } from "./sales.mjs";
import { ruleOnly, runSale } from "./engine.mjs";

const AT_ONCE = 3; // Napster refuses more sessions than a few at a time
const args = process.argv.slice(2);
const ids = args.filter((a) => /^[TH]\d\d$/.test(a));
const sales = SALES.filter((s) => ids.length === 0 || ids.includes(s.id));
const paused = (d) => d.action !== "PROCEED";

if (args.includes("--rule-only")) {
  for (const s of sales) {
    const { decision, rule } = ruleOnly(s);
    console.log(s.id, decision.action.padEnd(17), decision.report.padEnd(14), decision.screening, rule.linked_cash_total_aed, "|", s.what);
  }
  process.exit(0);
}

const connect = process.env.MEASURE_CONNECT ? (await import(process.env.MEASURE_CONNECT)).default : undefined;
const queue = [...sales];
const results = [];
await Promise.all(
  Array.from({ length: AT_ONCE }, async () => {
    for (let s; (s = queue.shift()); ) {
      const r = await runSale(s, { connect });
      // The simple rule: the cash limit per passport plus the sanctions check.
      const rule = paused(r.decision) || r.decision.report === "DPMSR_REQUIRED";
      const stopped = paused(r.decision) || r.holds.length > 0;
      results.push({
        id: s.id, what: s.what, look: s.look,
        rule_noticed: rule, sale_paused: stopped, noticed: rule || stopped,
        right: s.look ? rule || stopped : !stopped,
        ai: { failure: r.failure, seconds: Math.round(r.seconds), risk: r.opinion?.risk ?? null, summary: r.opinion?.summary ?? null, asked: r.asked.map((a) => a.code), holds: r.holds, steps: r.steps },
      });
      console.log(`${s.id} ${results.at(-1).right ? "right" : "WRONG"} rule=${rule} paused=${stopped} ${Math.round(r.seconds)}s ${r.failure ?? ""} | ${s.what}`);
    }
  }),
);
results.sort((a, b) => sales.findIndex((s) => s.id === a.id) - sales.findIndex((s) => s.id === b.id));

const look = results.filter((r) => r.look);
const honest = results.filter((r) => !r.look);
const n = (list, key) => list.filter((r) => r[key]).length;
const failures = results.filter((r) => r.ai.failure).length;
const mid = results.map((r) => r.ai.seconds).sort((a, b) => a - b)[Math.floor(results.length / 2)];
const agent = JSON.parse(readFileSync(new URL("../../src/lib/ai/watcher-agent.json", import.meta.url), "utf8"));
const row = (r) => `| ${r.id} | ${r.what} | ${r.rule_noticed ? "yes" : "no"} | ${r.sale_paused ? "paused" : r.rule_noticed ? "report only" : "let through"} | ${r.right ? "right" : "**wrong**"} |`;
const table = (list) => ["| | Sale (AED) | Simple rule noticed it | Mihak | |", "|---|---|---|---|---|", ...list.map(row)].join("\n");
const summary = [
  `| | Simple rule alone | Mihak (rule + AI) |`,
  `|---|---|---|`,
  `| Sales an officer should look at: noticed | ${n(look, "rule_noticed")} of ${look.length} | **${n(look, "noticed")} of ${look.length}** |`,
  `| Honest customers paused by mistake | ${honest.filter((r) => r.rule_noticed && r.sale_paused && r.ai.holds.length === 0).length} of ${honest.length} | **${n(honest, "sale_paused")} of ${honest.length}** |`,
].join("\n");
console.log(`\n${summary}\n\nAI failures: ${failures}. Middle time: ${mid} s.`);

if (ids.length === 0) {
  const day = new Date(Date.now() + 4 * 36e5).toISOString().slice(0, 10);
  writeFileSync(new URL("../../docs/measured.json", import.meta.url), JSON.stringify({ day, prompt: agent.promptVersion, model: agent.model, results }, null, 1) + "\n");
  writeFileSync(
    new URL("../../docs/MEASURED.md", import.meta.url),
    `# Measured: what the AI adds to the simple rule

${summary}

Run on ${day} with the real AI (${agent.model}, ${agent.promptVersion}). AI sessions that failed: ${failures}. Middle time per sale: ${mid} seconds.

**How it was measured.** 30 invented sales, written down with the right answer before the AI saw them
(\`scripts/measure/sales.mjs\`). Each went through the app's own code and the real AI, one run, nothing left out.
"Simple rule" is Mihak's own code without the AI: the AED 55,000 cash limit per passport, plus the sanctions check.
"Noticed" means the sale was paused, or a cash report was prepared.

**What it doesn't show.** The customers are invented and we chose the cases ourselves, so these are not real-world
rates. The AI can answer differently on another run. Repeat it with \`npm run measure\`.

## Sales an officer should look at
${table(look)}

## Honest customers
${table(honest)}

Every step the AI took: \`docs/measured.json\`.
`,
  );
}
process.exit(0);
