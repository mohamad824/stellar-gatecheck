// Batch intelligence-plus, fully OFFLINE: four hand-built verdicts
// (GO / no-trust / line-full / duplicate) plus fake repair plans, run
// through analyzeBatch + batchIntelligenceCsv + explainVerdict.
// No network, no keys, nothing is signed or sent.
//
//   node examples/batch-intelligence.mjs
//
// In production the verdicts come from gatecheckBatch() and the plans
// from buildRepairPlan(); analyzeBatch only reads those results.
import assert from "node:assert/strict";
import { KNOWN_ISSUERS } from "../src/core.js";
import { analyzeBatch, batchIntelligenceCsv, explainVerdict } from "../src/intelligence.js";

const USDC_ISSUER = KNOWN_ISSUERS.USDC.issuer;
const DEST_A = "GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH";
const DEST_B = "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H";

const finding = (severity, code, message, fix) => ({ severity, code, message, fix, source: "example" });
const verdict = (status, destination, amount, findings) => ({
  status,
  input: { destination, amount, assetCode: "USDC", assetIssuer: USDC_ISSUER, source: DEST_A },
  findings,
});

const results = [
  verdict("GO", DEST_A, "100", [
    finding("info", "trustline_ok", "Trustline present and authorized.", "None.")]),
  verdict("WILL_FAIL", DEST_B, "50", [
    finding("fail", "op_no_trust", "Recipient has no USDC trustline.",
      "Ask the recipient to add a trustline.")]),
  verdict("WILL_FAIL", DEST_A, "25", [
    finding("fail", "op_line_full", "Amount exceeds remaining trustline capacity.",
      "Ask the receiver to raise the trustline limit, or split/reduce the payment.")]),
  // Exact duplicate of row 1: both copies could succeed on-chain.
  verdict("RISKY", DEST_A, "100", [
    finding("risk", "duplicate_payment", "Exact duplicate of batch row 1.",
      "Remove the duplicate unless paying twice is intended.")]),
];
// Fake plans, shaped like buildRepairPlan() output (status + steps).
const plans = [
  null,
  { status: "BLOCKED_ON_RECIPIENT", steps: [{ kind: "change_trust", signer: DEST_B }] },
  { status: "BLOCKED_ON_RECIPIENT", steps: [{ kind: "change_trust", signer: DEST_A }] },
  { status: "WILL_FAIL_NO_REPAIR", steps: [] },
];

const a = analyzeBatch(results, plans);

console.log("Failure groups (distinct rows, value per asset):");
for (const g of a.failureGroups)
  console.log(`  ${g.code} [${g.severity}, ${g.responsibleParty}] rows ${g.rows.join(",")} ` +
    `count ${g.count} value ${g.valueByAsset.map((v) => `${v.amount} ${v.asset}`).join(", ")}`);

console.log("\nValue at risk by asset:");
for (const e of a.valueAtRiskByAsset)
  console.log(`  ${e.asset} total ${e.totalAmount} ready ${e.readyAmount} ` +
    `notReady ${e.notReadyAmount} salvageable ${e.salvageableAmount} unrepairable ${e.unrepairableAmount}`);

console.log("\nSalvageability:", JSON.stringify(a.salvageability.counts));
console.log("\nTop actions:");
for (const t of a.topActions)
  console.log(`  ${t.priority}. [${t.responsibleParty}] ${t.code} rows ${t.rows.join(",")}: ${t.action}`);

console.log("\nExecution plan phases (safe order):");
for (const p of a.executionPlan.phases)
  console.log(`  ${p.phase}. ${p.id} rows [${p.rows.join(",")}]${p.hold ? " (hold)" : ""} — ${p.action}`);

const explained = explainVerdict(results[1], { lang: "id" });
console.log(`\nExplain row 2 (ID): ${explained.headline}`);
for (const p of explained.paragraphs) console.log(`  ${p}`);
console.log(`  nextAction: ${explained.nextAction}`);

console.log("\nCSV (head):");
console.log(batchIntelligenceCsv(a).split("\n").slice(0, 8).join("\n"));

// The example doubles as a smoke check.
assert.equal(a.salvageability.counts.ready, 1);
assert.equal(a.salvageability.counts.blockedRecipient, 2);
assert.equal(a.salvageability.counts.unrepairable, 1);
assert.equal(a.valueAtRiskByAsset[0].totalAmount, "275.0000000");
assert.equal(a.valueAtRiskByAsset[0].salvageableAmount, "75.0000000");
assert.deepEqual(a.executionPlan.phases.flatMap((p) => p.rows).sort(), [1, 2, 3, 4]);
