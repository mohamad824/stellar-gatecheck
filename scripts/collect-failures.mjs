#!/usr/bin/env node
// Collect classified historical failures from Horizon mainnet: sample recent
// ledgers' transactions, keep failed ones, classify operation result codes.
// Descriptive sample with provenance; writes data/failure-intelligence.json.
import { writeFileSync } from "node:fs";
import { analyzeFailures } from "../src/failure-intelligence.js";
import * as SDK from "@stellar/stellar-sdk";
function resultCodes(tx){try{const r=JSON.parse(JSON.stringify(SDK.xdr.TransactionResult.fromXDR(tx.result_xdr,"base64")));let res=r.result.tx_failed||[];if(r.result.tx_fee_bump_inner_failed)res=r.result.tx_fee_bump_inner_failed.result.result.tx_failed||[];if(!res.length){const k=Object.keys(r.result)[0];return k?[k]:["unknown"]}return res.map(o=>{const inner=o.op_inner||o;const v=Object.values(inner)[0];const code=typeof v==="string"?v:Object.keys(v||{})[0]||"unknown";return code==="success"?"op_success":"op_"+code})}catch{return ["unknown"]}}

const BASE = "https://horizon.stellar.org";
const pages = Number(process.argv[2] || 10); // 200 tx/page
let url = `${BASE}/transactions?order=desc&limit=200&include_failed=true`;
const records = []; let scanned = 0, failed = 0, firstLedger = null, lastLedger = null;
for (let p = 0; p < pages && url; p++) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Horizon ${res.status}`);
  const d = await res.json();
  for (const tx of d._embedded.records) {
    scanned++;
    firstLedger ??= tx.ledger; lastLedger = tx.ledger;
    if (tx.successful) continue;
    failed++;
    const codes = tx.result_codes?.operations || resultCodes(tx);
    for (const code of codes) if (code && code !== "op_success")
      records.push({ code, createdAt: tx.created_at, ledger: tx.ledger });
  }
  url = d._links?.next?.href || null;
  console.error(`page ${p + 1}: scanned=${scanned} failed=${failed} classified=${records.length}`);
}
const analysis = analyzeFailures(records, {
  source: `${BASE}/transactions?order=desc&include_failed=true`,
  collectedAt: new Date().toISOString(), transactionsScanned: scanned,
  failedTransactions: failed, ledgerRange: [lastLedger, firstLedger],
  method: "Most recent transactions at collection time; operation result codes of failed txs. Bot/DEX-heavy mainnet mix; client-side prevented failures invisible.",
});
writeFileSync(new URL("../data/failure-intelligence.json", import.meta.url),
  JSON.stringify({ analysis, records }, null, 2));
console.log(JSON.stringify({ scanned, failed, classified: records.length,
  byCode: analysis.byCode.slice(0, 12), detectable: analysis.preflightDetectable }, null, 2));
