#!/usr/bin/env node
// Daily operator-run mainnet failure scan (read-only, no keys, no funds).
// Samples the most recent Horizon mainnet transactions, classifies failed
// operation result codes, and publishes a dated summary. This is
// operator-run evidence that the checker runs against live ledger state —
// it is NOT user traction, adoption, or a market-size claim.
import { readFileSync, writeFileSync } from "node:fs";
import { analyzeFailures } from "../src/failure-intelligence.js";
import * as SDK from "@stellar/stellar-sdk";

const BASE = "https://horizon.stellar.org";
const pages = Number(process.argv[2] || 25); // 200 tx per page

function operationCodes(tx) {
  if (tx.result_codes?.operations?.length) return tx.result_codes.operations;
  try {
    const decoded = JSON.parse(JSON.stringify(
      SDK.xdr.TransactionResult.fromXDR(tx.result_xdr, "base64")));
    let ops = decoded.result.tx_failed || [];
    if (decoded.result.tx_fee_bump_inner_failed)
      ops = decoded.result.tx_fee_bump_inner_failed.result.result.tx_failed || [];
    if (!ops.length) return [Object.keys(decoded.result)[0] || "unknown"];
    return ops.map((op) => {
      const inner = op.op_inner || op;
      const value = Object.values(inner)[0];
      const code = typeof value === "string" ? value : Object.keys(value || {})[0] || "unknown";
      return code === "success" ? "op_success" : "op_" + code;
    });
  } catch { return ["unknown"]; }
}

let url = `${BASE}/transactions?order=desc&limit=200&include_failed=true`;
const records = [];
let scanned = 0, failed = 0, firstLedger = null, lastLedger = null;
for (let page = 0; page < pages && url; page++) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Horizon ${res.status}`);
  const body = await res.json();
  for (const tx of body._embedded.records) {
    scanned++;
    firstLedger ??= tx.ledger;
    lastLedger = tx.ledger;
    if (tx.successful) continue;
    failed++;
    for (const code of operationCodes(tx))
      if (code && code !== "op_success")
        records.push({ code, createdAt: tx.created_at, ledger: tx.ledger });
  }
  url = body._links?.next?.href || null;
  console.error(`page ${page + 1}: scanned=${scanned} failed=${failed} classified=${records.length}`);
}

const collectedAt = new Date().toISOString();
const analysis = analyzeFailures(records, {
  source: `${BASE}/transactions?order=desc&include_failed=true`,
  collectedAt,
  transactionsScanned: scanned,
  failedTransactions: failed,
  ledgerRange: [lastLedger, firstLedger],
  method: "Most recent transactions at collection time; operation result codes of failed txs. Bot/DEX-heavy mainnet mix; client-side prevented failures invisible.",
  operatorRun: true,
  note: "Operator-run scheduled scan. Evidence the checker runs on live state; not user traction or adoption.",
});

// Sanitize every published field: codes are allowlisted, numbers coerced.
// Nothing from the Horizon response reaches a file verbatim.
const safeCode = (code) => (/^[a-z][a-z0-9_]{0,40}$/.test(code) ? code : "unknown");
const safeNum = (n) => (Number.isFinite(Number(n)) ? Number(n) : 0);
const summary = {
  collectedAt,
  scanned: safeNum(scanned), failed: safeNum(failed),
  classified: safeNum(records.length),
  ledgerRange: [safeNum(lastLedger), safeNum(firstLedger)],
  gatecheckDetectable: {
    count: safeNum(analysis.gatecheckDetectable.count),
    sharePct: safeNum(analysis.gatecheckDetectable.sharePct),
  },
  byCode: analysis.byCode.slice(0, 12).map((r) => ({
    code: safeCode(r.code), count: safeNum(r.count), sharePct: safeNum(r.sharePct),
  })),
};

writeFileSync(new URL("../data/daily-scan.json", import.meta.url),
  JSON.stringify({ summary, operatorRun: true,
    note: "Operator-run scheduled scan; not user traction or adoption." }, null, 2) + "\n");

// Append to a capped history so the run cadence itself is auditable.
const historyPath = new URL("../data/daily-scan-history.json", import.meta.url);
let history = [];
try { history = JSON.parse(readFileSync(historyPath, "utf8")); } catch { history = []; }
history.push(summary);
writeFileSync(historyPath, JSON.stringify(history.slice(-90), null, 2) + "\n");

const rows = summary.byCode.map((r) => `| \`${r.code}\` | ${r.count} | ${r.sharePct}% |`).join("\n");
const md = `# Daily mainnet failure scan — operator-run

> **Operator-run scheduled scan, not user traction.** A GitHub Action runs
> this read-only scan daily against live Horizon mainnet state and commits
> the result. It proves the checker keeps running on real ledger data; it
> does not claim users, adoption, or market size. Pilot users today: zero
> (see [CLAIMS.md](../CLAIMS.md)).

- Collected: ${collectedAt}
- Transactions scanned: ${summary.scanned} (ledgers ${summary.ledgerRange[0]}–${summary.ledgerRange[1]})
- Failed transactions: ${summary.failed}
- Classified operation failures: ${summary.classified}
- In classes Gatecheck checks before submission:
  **${summary.gatecheckDetectable.count} (${summary.gatecheckDetectable.sharePct}%)**
  — descriptive share of this bot/DEX-heavy sample, not a prevention
  guarantee; the majority of failures are path-payment slippage Gatecheck
  does not claim to prevent.

| Operation result code | Count | Share |
|---|---:|---:|
${rows}

Method: most recent ${summary.scanned} mainnet transactions at collection time via
\`${BASE}/transactions?order=desc&include_failed=true\`; operation result
codes of failed transactions, classified by
[\`src/failure-intelligence.js\`](../src/failure-intelligence.js).
Re-run locally: \`node scripts/daily-scan.mjs 25\`. Raw output:
[\`data/daily-scan.json\`](../data/daily-scan.json); run history:
[\`data/daily-scan-history.json\`](../data/daily-scan-history.json).
Workflow: [\`.github/workflows/daily-scan.yml\`](../.github/workflows/daily-scan.yml).
`;
writeFileSync(new URL("../docs/daily-scan.md", import.meta.url), md);
console.log(JSON.stringify(summary, null, 2));
