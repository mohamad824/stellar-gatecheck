#!/usr/bin/env node
// Recompute publication metrics from recorded data files only.
// Writes data/metrics.json; prints the same JSON. No network.
import { readFileSync, writeFileSync } from "node:fs";
import { benchmarkMetrics } from "../src/metrics.js";
const read = (f) => { try { return JSON.parse(readFileSync(new URL(`../data/${f}`, import.meta.url), "utf8")); } catch { return null; } };
const metrics = benchmarkMetrics(read("benchmark.json"),
  read("repair-validation.json"), read("claimable-validation.json"));
writeFileSync(new URL("../data/metrics.json", import.meta.url),
  JSON.stringify(metrics, null, 2) + "\n");
console.log(JSON.stringify(metrics, null, 2));

// Also render docs/metrics.md (publication page; values from data only).
const pct = (x) => x == null ? "n/a (not recorded)" : `${(100 * x).toFixed(2)}%`;
const c = metrics.overall.confusion, l = metrics.overall.latency;
const evRows = Object.entries(metrics.byEvidence).map(([ev, e]) =>
  `| ${ev} | ${e.rows} | ${pct(e.confusion.accuracy)} | ${pct(e.confusion.falsePositiveRate)} | ${pct(e.confusion.falseNegativeRate)} | ${e.latency.medianMs} | ${e.latency.p95Ms} | ${e.latency.throughputRowsPerSecSerial} |`).join("\n");
writeFileSync(new URL("../docs/metrics.md", import.meta.url), `# Stellar Pre-Flight — publication metrics

Recomputed ${metrics.generatedAt} by \`node scripts/metrics.mjs\` from recorded
data only (\`data/benchmark.json\`, \`data/repair-validation.json\`,
\`data/claimable-validation.json\`); raw output in \`data/metrics.json\`.
Mock run ${metrics.source.mockRunAt}; testnet rows preserved from
${metrics.source.testnetRunAt} (not re-run). SDK ${metrics.source.sdkVersion}.

> **rpc.preflightPayment:** official SDK docs document
> \`rpc.preflightPayment(server, request)\`, an advisory classic-payment
> check. It is **not** exported by \`@stellar/stellar-sdk\` 17.5.0, so it is
> not yet a benchmark baseline. Any claim that the SDK has no
> classic-payment preflight would be wrong; the next benchmark must add it
> as a baseline when an SDK exporting it is available.

## Detector quality (positive = WILL_FAIL/RISKY hazard)

| tier | rows | accuracy | FPR | FNR | latency median ms | p95 ms | throughput rows/s (serial-equiv.) |
|---|---:|---:|---:|---:|---:|---:|---:|
| overall | ${metrics.overall.rows} | ${pct(c.accuracy)} | ${pct(c.falsePositiveRate)} | ${pct(c.falseNegativeRate)} | ${l.medianMs} | ${l.p95Ms} | ${l.throughputRowsPerSecSerial} |
${evRows}

Overall confusion: TP ${c.tp}, FP ${c.fp}, TN ${c.tn}, FN ${c.fn};
precision ${pct(c.precision)}, recall ${pct(c.recall)},
exact verdict match ${pct(c.exactVerdictMatch)}.

## Repair / claimable correctness (recorded testnet validation)

- Repair validation: ${metrics.repairCorrectness.passed}/${metrics.repairCorrectness.total}
  passed (${pct(metrics.repairCorrectness.correctness)}), ran ${metrics.repairCorrectness.ranAt}.
- Claimable validation: ${metrics.claimableCorrectness.passed}/${metrics.claimableCorrectness.total}
  passed, ran ${metrics.claimableCorrectness.ranAt}.

## Request count

${metrics.requestCount.note}

## Limitations

${metrics.limitations.map((x) => `- ${x}`).join("\n")}
- Designed scenarios, not wild-account sampling; see docs/benchmark.md.
`);
console.error("wrote data/metrics.json + docs/metrics.md");
