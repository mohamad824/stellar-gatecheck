// SDP operator gate example (adapter, NOT an official SDF plugin; no
// production SDP access): pre-flight an SDP disbursement CSV before the
// operator approves/starts it in SDP.
//   node examples/sdp-gate.mjs examples/sdp-disbursement-sample.csv USDC:GA5Z... --source <distribution G...> [--manifest out.csv]
import { readFileSync, writeFileSync } from "node:fs";
import { HorizonProvider, preflightBatch } from "../src/core.js";
import { parseSdpCsv, sdpRowsToPayments, sdpGate, sdpManifestCsv, sdpMiddlewareDecision, SDP_POLICIES, SDP_DEFAULT_POLICY } from "../src/sdp.js";
import { buildBatchRepairPlan } from "../src/repair.js";
const [file, asset] = process.argv.slice(2);
const opt = (n) => process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1] : "";
const [assetCode, assetIssuer] = asset ? asset.split(":") : ["XLM", ""];
const rows = parseSdpCsv(readFileSync(file, "utf8"));
const network = process.argv.includes("--testnet") ? "testnet" : "mainnet";
const entries = sdpRowsToPayments(rows, { assetCode, assetIssuer: assetIssuer || "", source: opt("--source"), network });
const client = new HorizonProvider(network);
const payable = entries.filter(e => e.payment);
const results = await preflightBatch(payable.map(e => e.payment), client, { includeContext: true });
let i = 0; const aligned = entries.map(e => e.payment ? results[i++] : null);
// Same default policy as the CLI/workflow entrypoints: balanced.
const gate = sdpGate(entries, aligned, { ...SDP_POLICIES[SDP_DEFAULT_POLICY], network,
  holdOnNeedsRegistration: process.argv.includes("--hold-unregistered") ||
    SDP_POLICIES[SDP_DEFAULT_POLICY].holdOnNeedsRegistration });
const policyDecision = sdpMiddlewareDecision(gate, SDP_DEFAULT_POLICY);
const repair = buildBatchRepairPlan(results, {});
if (opt("--manifest")) writeFileSync(opt("--manifest"), sdpManifestCsv(gate));
console.log(JSON.stringify({ decision: policyDecision.action === "HOLD_DO_NOT_CALL_READY"
    ? "HOLD_DO_NOT_APPROVE_YET"
    : gate.rows.every((r) => r.gate === "READY") ? "APPROVE_TO_SEND" : "ALLOW_READY_WITH_WARNINGS",
  policyDecision, summary: gate.summary, rows: gate.rows, payableRows: gate.payableRows, heldRows: gate.heldRows, binding: gate.binding, manifestHash: gate.manifestHash, generatedAt: gate.generatedAt, expiresAt: gate.expiresAt,
  repairGroupedBySigner: Object.fromEntries(Object.entries(repair.groupedBySigner).map(([k, v]) => [k, v.length])),
  operatorNote: gate.operatorNote }, null, 2));
process.exitCode = policyDecision.action.startsWith("HOLD") ? 1 : 0;
