// Plain-JS SDK example: embed pre-flight in your own service instead of
// writing recipient validation yourself.
//   node examples/js-sdk.mjs <destination> <amount> [CODE:ISSUER] [--from G...] [--testnet]
// Not published to npm yet, and the unscoped npm name "stellar-preflight"
// is a different project — do not install it. From a future scoped
// package the imports would become:
//   import { HorizonClient, preflightOne } from "stellar-preflight";
//   import { buildRepairPlan } from "stellar-preflight/repair";
//   import { simulateSavings } from "stellar-preflight/savings";
import { HorizonClient, preflightOne, preflightBatch, summarize } from "../src/core.js";
import { buildRepairPlan } from "../src/repair.js";
import { simulateSavings } from "../src/savings.js";

const [destination, amount, asset] = process.argv.slice(2);
if (!destination || !amount) {
  console.error("usage: node examples/js-sdk.mjs <destination> <amount> [CODE:ISSUER] [--from G...] [--testnet]");
  process.exit(2);
}
const from = process.argv.includes("--from") ? process.argv[process.argv.indexOf("--from") + 1] : "";
const [assetCode, assetIssuer] = asset ? asset.split(":") : ["XLM", ""];
const client = new HorizonClient(process.argv.includes("--testnet") ? "testnet" : "mainnet");

// 1) Single payment: verdict + provenance + receipt. GO is not a guarantee;
//    re-check immediately before signing.
const result = await preflightOne(
  { destination, amount, assetCode, assetIssuer: assetIssuer || "", source: from },
  client, { includeContext: true });
console.log(JSON.stringify({
  status: result.status,
  findings: result.findings.map((f) => ({ severity: f.severity, code: f.code, fix: f.fix })),
  provenance: result.provenance,
  receiptDigest: result.receipt?.digest,
}, null, 2));

// 2) Non-GO: repair plan (ordered steps grouped by signer, unsigned XDR is
//    built via src/xdr.js when you are ready to hand steps to signers).
if (result.status !== "GO") {
  const plan = buildRepairPlan(result, {});
  console.log(JSON.stringify({ repairPlanStatus: plan.status, steps: plan.steps.length }, null, 2));
}

// 3) Batch: dedupe + cache + shared-capacity aggregation across rows.
const batch = await preflightBatch(
  [{ destination, amount, assetCode, assetIssuer: assetIssuer || "", source: from }],
  client, { onProgress: (done, total) => console.error(`checked ${done}/${total}`) });
console.log("batch summary:", summarize(batch));

// 4) Honest savings simulation on YOUR assumptions (not proven savings).
console.log(simulateSavings({
  paymentsPerMonth: 10000, paymentsPerBatch: 500,
  failureRate: 0.05, costPerFailureUsd: 12,
  preventionRate: 0.9, retryMinutesPerFailure: 20,
}).perMonth);
