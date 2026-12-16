import { test } from "node:test";
import assert from "node:assert/strict";
import { parseResultCodes, sanitizeFailureRecord, validateFailureRecord,
  failurePatterns, repairOutcomeStats, analyzeFailures } from "../src/failure-intelligence.js";
import { optimizeBatch, batchOptimizerCsv, batchManifest, duplicateGroups } from "../src/batch-optimizer.js";
import { classifyAssetRegistry, lookAlikeSimilarity } from "../src/asset.js";
import { KNOWN_ISSUERS } from "../src/core.js";

const DEST = "GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH";
const SRC = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

test("P1 failure: parse Horizon result codes, tx+op", () => {
  const codes = parseResultCodes({ extras: { result_codes:
    { transaction: "tx_failed", operations: ["op_no_trust", "op_success"] } } });
  assert.deepEqual(codes.map((c) => c.code), ["op_no_trust"]);
  assert.equal(codes[0].responsibleParty, "recipient");
  const tx = parseResultCodes({ result_codes: { transaction: "tx_bad_seq", operations: [] } });
  assert.equal(tx[0].code, "tx_bad_seq");
  assert.equal(parseResultCodes("op_underfunded")[0].repairability, "sender_repairable");
  assert.deepEqual(parseResultCodes(null), []);
});

test("P1 failure: record sanitization drops sensitive fields", () => {
  const r = sanitizeFailureRecord({ code: "OP_NO_TRUST", memo: "secret memo",
    secretKey: "SXXX", email: "a@b.c", destination: DEST, network: "mainnet",
    createdAt: "2026-12-16T00:00:00Z" });
  assert.equal(r.code, "op_no_trust");
  assert.equal("memo" in r, false); assert.equal("secretKey" in r, false);
  assert.equal("email" in r, false); assert.equal("destination" in r, false);
  assert.equal(validateFailureRecord(r).valid, true);
  assert.equal(validateFailureRecord({ code: "nope" }).valid, false);
  assert.equal(validateFailureRecord({ code: "op_no_trust", repairSucceeded: true }).valid, false);
});

test("P1 failure: patterns separate observed vs prediction; rate needs denominator", () => {
  const recs = [
    { code: "op_no_trust", operationType: "payment", ledgerSequence: 10 },
    { code: "op_underfunded", operationType: "payment", ledgerSequence: 10 },
    { code: "op_no_trust", operationType: "payment", ledgerSequence: 11 }];
  const noDenom = failurePatterns(recs);
  assert.equal(noDenom.observed.failureRate.rate, null);
  assert.equal(noDenom.observed.codeCoOccurrence["op_no_trust+op_underfunded"], 1);
  assert.equal(noDenom.prediction.status, "not_modeled");
  const withDenom = failurePatterns(recs, { totalOperationsObserved: 300 });
  assert.equal(withDenom.observed.failureRate.rate, 1);
  assert.ok(withDenom.observed.failureRate.ci95Pct[0] < 1);
  const a = analyzeFailures(recs);
  assert.match(a.observedVsPrediction.prediction, /not modeled/);
});

test("P1 failure: repair outcome stats with small-n honesty", () => {
  const recs = [
    { code: "op_no_trust", repairAttempted: true, repairSucceeded: true, repairKind: "change_trust" },
    { code: "op_no_trust", repairAttempted: true, repairSucceeded: false, repairKind: "change_trust" },
    { code: "op_underfunded" }];
  const s = repairOutcomeStats(recs);
  assert.equal(s.overall.attempts, 2); assert.equal(s.overall.rate, 50);
  assert.equal(s.overall.reliability, "anecdotal");
  assert.equal(repairOutcomeStats([]).overall.rate, null);
});

const row = (status, amount, extra = {}) => ({ status,
  input: { destination: DEST, amount, assetCode: "USDC",
    assetIssuer: KNOWN_ISSUERS.USDC.issuer, source: SRC, memo: "" },
  findings: status === "GO" ? [] : [{ severity: "fail", code: "op_no_trust",
    message: "x", fix: "open trustline", source: "test" }],
  checkedAt: "2026-12-16T00:00:00Z",
  feeEstimate: { modeXlm: "0.0000100" },
  provenance: { ledgerSequence: 42, checkedAt: "2026-12-16T00:00:00Z", freshness: { state: "fresh" } },
  context: { account: { balances: [{ asset_code: "USDC",
      asset_issuer: KNOWN_ISSUERS.USDC.issuer, balance: "0.0000000", limit: "12.0000000",
      buying_liabilities: "0.0000000", is_authorized: true }] },
    sourceAccount: { balances: [{ asset_code: "USDC",
      asset_issuer: KNOWN_ISSUERS.USDC.issuer, balance: "100.0000000",
      selling_liabilities: "0.0000000" }], subentry_count: 1 },
    baseReserveStroops: 5000000 },
  ...extra });

test("P1 optimizer: duplicates, aggregates, fees, signer groups, exports", () => {
  const results = [row("GO", "5"), row("GO", "5.0"), row("WILL_FAIL", "5")];
  const plans = [{ status: "GO", steps: [] }, { status: "GO", steps: [] },
    { status: "BLOCKED_ON_RECIPIENT", steps: [{ kind: "change_trust",
      signerRole: "recipient", signer: DEST, reserveLockedXlm: "0.5000000",
      idempotencyKey: "k1", title: "Open trustline",
      params: { assetCode: "USDC", assetIssuer: KNOWN_ISSUERS.USDC.issuer, limit: "100.0000000" } }] }];
  const opt = optimizeBatch(results, plans);
  assert.equal(opt.schema, "stellar-gatecheck/batch-optimizer@1");
  assert.equal(opt.duplicates.length, 1);
  assert.deepEqual(opt.duplicates[0].rows, [1, 2, 3]);
  const destAgg = opt.aggregates.byDestinationAsset[0];
  assert.equal(destAgg.total, "15.0000000"); assert.equal(destAgg.capacity, "12.0000000");
  assert.equal(destAgg.fitsAggregate, false); assert.equal(destAgg.headroom, "-3.0000000");
  assert.equal(opt.aggregates.bySenderAsset[0].fitsAggregate, true);
  assert.equal(opt.fees.totalModeFeeXlm, "0.0000300");
  assert.equal(opt.reserves.totalReserveLockedXlm, "0.5000000");
  assert.equal(opt.signerGroups[0].signerRole, "recipient");
  assert.equal(opt.rows[2].predictedWithoutRepair, "expected_failure");
  assert.ok(opt.rows[2].actionsByParty.recipient.length >= 1);
  assert.equal(opt.ordering.recommendedOrder.length, 3);
  const csv = batchOptimizerCsv(opt);
  assert.match(csv, /^row,status/); assert.equal(csv.trim().split("\n").length, 4);
  const manifest = batchManifest(opt);
  assert.equal(manifest.schema, "stellar-gatecheck/batch-manifest@1");
  assert.equal(manifest.rows[0].ledgerSequence, 42);
  assert.deepEqual(duplicateGroups([row("GO", "1")]), []);
});

test("P1 optimizer: unknown capacity/fee stay null, never assumed", () => {
  const r = row("GO", "5"); delete r.context; delete r.feeEstimate;
  const opt = optimizeBatch([r], [{ status: "GO", steps: [] }]);
  assert.equal(opt.aggregates.byDestinationAsset[0].capacity, null);
  assert.equal(opt.aggregates.byDestinationAsset[0].fitsAggregate, null);
  assert.equal(opt.fees.totalModeFeeXlm, null);
});

test("P1 asset registry: VERIFIED/OBSERVED/UNKNOWN, never a safety label", () => {
  const v = classifyAssetRegistry({ assetCode: "USDC", assetIssuer: KNOWN_ISSUERS.USDC.issuer });
  assert.equal(v.status, "VERIFIED"); assert.equal(v.safetyLabel, null);
  assert.ok(v.source && v.timestamp && v.method && v.confidence && v.evidence.length);
  const look = classifyAssetRegistry({ assetCode: "USDC", assetIssuer: DEST });
  assert.equal(look.status, "OBSERVED");
  const unk = classifyAssetRegistry({ assetCode: "ZZZ9", assetIssuer: DEST });
  assert.equal(unk.status, "UNKNOWN"); assert.equal(unk.confidence, "none");
  const obs = classifyAssetRegistry({ assetCode: "ZZZ9", assetIssuer: DEST,
    observed: { source: "horizon mainnet", evidence: ["issuer exists"] } });
  assert.equal(obs.status, "OBSERVED");
  assert.equal(classifyAssetRegistry({ assetCode: "XLM", assetIssuer: "" }).status, "VERIFIED");
  assert.ok(lookAlikeSimilarity("USDC", "usdc").lookAlike);
  assert.ok(lookAlikeSimilarity("USDC", "US0C").lookAlike);
  assert.equal(lookAlikeSimilarity("USDC", "EURC").lookAlike, false);
});
