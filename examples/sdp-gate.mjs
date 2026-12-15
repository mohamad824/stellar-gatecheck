// SDP operator gate example (adapter, NOT an official SDF plugin; no
// production SDP access): pre-flight an SDP disbursement CSV before the
// operator approves/starts it in SDP.
//   node examples/sdp-gate.mjs examples/sdp-disbursement-sample.csv USDC:GA5Z... --source <distribution G...> [--manifest out.csv]
import { readFileSync, writeFileSync } from "node:fs";
import { HorizonClient, preflightBatch } from "../src/core.js";
import { parseSdpCsv, sdpRowsToPayments, sdpGate, sdpManifestCsv } from "../src/sdp.js";
import { buildBatchRepairPlan } from "../src/repair.js";
const [file, asset] = process.argv.slice(2);
const opt = (n) => process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1] : "";
const [assetCode, assetIssuer] = asset ? asset.split(":") : ["XLM", ""];
const rows = parseSdpCsv(readFileSync(file, "utf8"));
const entries = sdpRowsToPayments(rows, { assetCode, assetIssuer: assetIssuer || "", source: opt("--source") });
const client = new HorizonClient(process.argv.includes("--testnet") ? "testnet" : "mainnet");
const payable = entries.filter(e => e.payment);
const results = await preflightBatch(payable.map(e => e.payment), client, { includeContext: true });
let i = 0; const aligned = entries.map(e => e.payment ? results[i++] : null);
const gate = sdpGate(entries, aligned, { holdOnNeedsRegistration: process.argv.includes("--hold-unregistered") });
const repair = buildBatchRepairPlan(results, {});
if (opt("--manifest")) writeFileSync(opt("--manifest"), sdpManifestCsv(gate));
console.log(JSON.stringify({ decision: gate.decision, summary: gate.summary, rows: gate.rows,
  repairGroupedBySigner: Object.fromEntries(Object.entries(repair.groupedBySigner).map(([k, v]) => [k, v.length])),
  operatorNote: gate.operatorNote }, null, 2));
process.exitCode = gate.decision.startsWith("HOLD") ? 1 : 0;
