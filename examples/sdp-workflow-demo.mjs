#!/usr/bin/env node
// SDP integration PROTOTYPE demo (independent adapter, NOT an official
// Stellar Disbursement Platform plugin, no production SDP access).
// Reproducible operator workflow:
//   CSV upload -> preflight -> HOLD/READY decision -> repair plan ->
//   operator review -> fresh revalidation -> approval handoff decision.
//   node examples/sdp-workflow-demo.mjs [file.csv] [CODE:ISSUER]
//     [--source G...] [--policy strict|balanced|warn_only]
//     [--review-approved] [--manifest out.csv] [--testnet]
// Without --review-approved the workflow stops at HOLD_AWAITING_REVIEW:
// approval is a human/operator decision, never automatic here.
import { readFileSync, writeFileSync } from "node:fs";
import { HorizonProvider, preflightBatch } from "../src/core.js";
import { parseSdpCsv, runSdpWorkflow, SDP_POLICIES } from "../src/sdp.js";
import { buildBatchRepairPlan } from "../src/repair.js";
const args = process.argv.slice(2);
const opt = (n) => args.includes(n) ? args[args.indexOf(n) + 1] : "";
const positional = args.filter((a, i) => !a.startsWith("--") &&
  !["--source", "--policy", "--manifest"].includes(args[i - 1]));
const file = positional[0] || new URL("./sdp-disbursement-sample.csv", import.meta.url);
const [assetCode, assetIssuer] = (positional[1] || "XLM").split(":");
const policyEq = args.find((a) => a.startsWith("--policy="));
let policyName = "balanced";
if (policyEq !== undefined) policyName = policyEq.slice("--policy=".length);
else if (args.includes("--policy")) {
  const v = args[args.indexOf("--policy") + 1];
  if (!v || v.startsWith("--")) { console.error("ERROR: --policy requires a value (strict|balanced|warn_only); failing closed."); process.exit(2); }
  policyName = v;
}
if (!SDP_POLICIES[policyName]) {
  console.error(`ERROR: unknown policy "${policyName}" (strict|balanced|warn_only); failing closed.`);
  process.exit(2);
}
const rows = parseSdpCsv(readFileSync(file, "utf8"));
if (!rows.length) { console.error("ERROR: empty disbursement CSV; failing closed."); process.exit(2); }
const network = args.includes("--testnet") ? "testnet" : "mainnet";
const client = new HorizonProvider(network);
const out = await runSdpWorkflow({
  rows, asset: { assetCode, assetIssuer: assetIssuer || "", source: opt("--source"), network },
  policyName,
  preflightFn: (payments) => preflightBatch(payments, client, { includeContext: true }),
  buildRepairFn: (results) => buildBatchRepairPlan(results, {}),
  reviewFn: async (state) => args.includes("--review-approved")
    ? { approved: true, reviewer: "operator-cli-flag",
        note: "Demo flag standing in for the operator Approver review; a real deployment gates this to an authenticated human." }
    : { approved: false, reviewer: null,
        note: "Held for operator review. Re-run with --review-approved after reviewing HOLD rows." },
});
if (opt("--manifest") && out.manifestCsv) writeFileSync(opt("--manifest"), out.manifestCsv);
console.log(JSON.stringify({ prototype: "SDP integration prototype, not an official plugin",
  stage: out.stage, finalDecision: out.finalDecision, policy: policyName,
  gateSummary: out.gateSummary, revalidationGateSummary: out.revalidationGateSummary || null,
  repairGroupedBySigner: out.repairGroupedBySigner, review: out.review,
  endorsement: out.endorsement }, null, 2));
process.exitCode = String(out.finalDecision).startsWith("HOLD") ? 1 : 0;
