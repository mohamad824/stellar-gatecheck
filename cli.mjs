#!/usr/bin/env node
// Stellar Pre-Flight CLI. One command judges can run:
//   node cli.mjs check <destination> <amount> [CODE:ISSUER] [--memo TEXT] [--from G...] [--testnet]
//   node cli.mjs batch payments.csv [--testnet] [--json]
//   node cli.mjs demo
import { readFileSync } from "node:fs";
import { HorizonClient, preflightOne, preflightBatch, parseCsv, summarize, sep7PayLink, KNOWN_ISSUERS } from "./src/core.js";

const args = process.argv.slice(2);
const testnet = args.includes("--testnet");
const json = args.includes("--json");
const client = new HorizonClient(testnet ? "testnet" : "mainnet");

function print(results) {
  if (json) { console.log(JSON.stringify({ summary: summarize(results), results }, null, 2)); return; }
  for (const r of results) {
    const i = r.input;
    console.log(`\n${r.status}  ${i.amount} ${i.assetCode} -> ${i.destination}`);
    for (const f of r.findings) console.log(`  [${f.severity}] ${f.code}: ${f.message}\n         fix: ${f.fix}\n         source: ${f.source} @ ${f.checkedAt}`);
    if (r.feeEstimate) console.log(`  fee estimate: mode ${r.feeEstimate.modeXlm} XLM, p90 ${r.feeEstimate.p90Xlm} XLM (${r.feeEstimate.source})`);
    if (r.receipt) console.log(`  receipt: sha256:${r.receipt.digest}`);
    if (r.status === "GO") console.log(`  SEP-7: ${sep7PayLink(i)}`);
  }
  const s = summarize(results);
  console.log(`\nSummary: ${s.total} checked, ${s.GO} GO, ${s.RISKY} RISKY, ${s.WILL_FAIL} WILL_FAIL, ${s.ERROR} ERROR`);
}

const cmd = args[0];
if (cmd === "check") {
  const [, destination, amount, asset] = args;
  if (!destination || !amount) { console.error("usage: node cli.mjs check <destination> <amount> [CODE:ISSUER] [--memo TEXT] [--from G...] [--testnet]"); process.exit(2); }
  const memoIdx = args.indexOf("--memo"); const fromIdx = args.indexOf("--from");
  const [assetCode, assetIssuer] = asset ? asset.split(":") : ["XLM", ""];
  try {
    const results = [await preflightOne({ destination, amount, assetCode, assetIssuer: assetIssuer || "", memo: memoIdx >= 0 ? args[memoIdx + 1] || "" : "", source: fromIdx >= 0 ? args[fromIdx + 1] || "" : "" }, client)];
    print(results);
    process.exitCode = results[0].status === "GO" || results[0].status === "RISKY" ? 0 : 1;
  } catch (e) {
    console.error(`ERROR: ${e.message} — no verdict reached; do not send on this result.`);
    process.exitCode = 1;
  }
} else if (cmd === "batch") {
  if (!args[1]) { console.error("usage: node cli.mjs batch payments.csv [--testnet] [--json]"); process.exit(2); }
  let inputs;
  try { inputs = parseCsv(readFileSync(args[1], "utf8")); }
  catch (e) { console.error(`ERROR: cannot read ${args[1]}: ${e.message}`); process.exit(2); }
  if (!inputs.length) { console.error("ERROR: no payment rows parsed from CSV."); process.exit(2); }
  const results = await preflightBatch(inputs, client, { onProgress: (d, t) => process.stderr.write(`\rchecked ${d}/${t}`) });
  process.stderr.write("\n");
  print(results);
  process.exitCode = results.some((r) => r.status === "WILL_FAIL" || r.status === "ERROR") ? 1 : 0;
} else if (cmd === "demo") {
  // Live mainnet read-only demo rows: known-issuer USDC to its issuer account
  // (trustline exists), a look-alike USDC issuer, and XLM to a known account.
  const usdc = KNOWN_ISSUERS.USDC.issuer;
  const rows = [
    { destination: "GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH", amount: "25", assetCode: "USDC", assetIssuer: usdc, memo: "" },
    { destination: "GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH", amount: "25", assetCode: "USDC", assetIssuer: "GAVU7F5JQFKGWNJXAEML466TBS6J6APVWRWOVN5KWOTPBPMRFJF2NX5Y", memo: "" },
    { destination: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF", amount: "5", assetCode: "XLM", assetIssuer: "", memo: "" },
  ];
  print(await preflightBatch(rows, new HorizonClient("mainnet")));
} else {
  console.log(`Stellar Pre-Flight — check a payment before you send it.

  node cli.mjs check <destination> <amount> [CODE:ISSUER] [--memo TEXT] [--from G...] [--testnet]
  node cli.mjs batch payments.csv [--testnet] [--json]
  node cli.mjs demo

CSV columns: destination,asset_code,asset_issuer,amount,memo,source (source optional)
No keys, no signing, no custody. Horizon reads are keyless.`);
}
