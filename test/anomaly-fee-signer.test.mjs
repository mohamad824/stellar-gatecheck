import { test } from "node:test";
import assert from "node:assert/strict";
import { scanBatchAnomalies, DEFAULT_ANOMALY_THRESHOLDS } from "../src/anomaly.js";
import { feeAdvice, feeAdviceFromProvider } from "../src/fee-advice.js";
import { assessSignerReadiness, signerReadinessFromProvider,
  OPERATION_THRESHOLDS } from "../src/signer-readiness.js";
import { HorizonProvider } from "../src/provider.js";
import { classifyFailure } from "../src/failure-intelligence.js";

const DEST = "GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH";
const DEST2 = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
// Valid StrKey (AQUA issuer from the registry): the previous fixture
// had a bad checksum, which signer StrKey validation now rejects.
const DEST3 = "GBNZILSTVQZ4R7IKQDGHYGY2QXL5QOFJYQMXPKWRRM5PAV7Y4M67AQUA";
const row = (destination, amount, status = "GO", findings = []) =>
  ({ status, findings, input: { destination, amount, assetCode: "XLM", assetIssuer: "", memo: "" } });
const failRow = (destination, code) =>
  row(destination, "10", "WILL_FAIL", [{ code, severity: "fail", message: code }]);

// --- Anomaly: heuristic labelling ------------------------------------
test("anomaly: output is labelled heuristic, never a calibrated probability", () => {
  const out = scanBatchAnomalies([row(DEST, "10"), row(DEST2, "10")]);
  assert.equal(out.calibrated, false);
  assert.match(out.label, /HEURISTIC/);
  assert.match(out.label, /Not a calibrated probability/);
  assert.equal("probability" in out, false);
  for (const t of Object.values(out.thresholdsUsed)) assert.match(t.basis, /assumption/);
  assert.equal(out.historicalBasis, null);
  assert.ok(out.limitations.some((l) => /No historical sample/.test(l)));
});

test("anomaly: clean varied batch produces no signals", () => {
  const rows = [row(DEST, "10"), row(DEST2, "11"), row(DEST3, "9"), row(DEST, "10.5"),
    row(DEST2, "10"), row(DEST3, "12")];
  const out = scanBatchAnomalies(rows);
  assert.deepEqual(out.signals, []);
  assert.equal(out.summary.flags, 0);
});

test("anomaly: will-fail + destination concentration + duplicates flag with assumption thresholds", () => {
  const rows = [failRow(DEST, "op_no_trust"), failRow(DEST, "op_no_trust"),
    failRow(DEST, "op_no_trust"), row(DEST, "10"), row(DEST2, "10"), row(DEST3, "10")];
  const out = scanBatchAnomalies(rows);
  const codes = out.signals.map((s) => s.code);
  assert.ok(codes.includes("will_fail_concentration")); // 3/6 = 50% >= 30%
  assert.ok(codes.includes("destination_concentration")); // 4/6 to DEST
  assert.ok(codes.includes("duplicate_rows")); // three identical fail rows
  const dup = out.signals.find((s) => s.code === "duplicate_rows");
  assert.equal(dup.severity, "flag");
  assert.deepEqual(dup.rows, [1, 2, 3, 4]); // row 4 repeats the same payment too
  for (const s of out.signals) assert.ok(s.threshold.basis.length > 0);
});

test("anomaly: amount outlier vs batch median (decimal slip pattern)", () => {
  const rows = [row(DEST, "10"), row(DEST2, "10"), row(DEST3, "11"), row(DEST, "9"),
    row(DEST2, "1000")];
  const out = scanBatchAnomalies(rows);
  const hit = out.signals.find((s) => s.code === "amount_outlier");
  assert.ok(hit);
  assert.equal(hit.severity, "flag");
  assert.deepEqual(hit.rows, [5]);
  assert.ok(hit.observed.ratioToMedian >= 10);
});

test("anomaly: historical failure-mix comparison uses recorded sample, labelled descriptive", () => {
  const historical = { sampleSize: 1292, byCode: [
    { code: "op_no_trust", count: 444, sharePct: 34.4 },
    { code: "op_line_full", count: 7, sharePct: 0.5 }] };
  const rows = [failRow(DEST, "op_line_full"), failRow(DEST2, "op_line_full"),
    failRow(DEST3, "op_line_full"), row(DEST, "10"), row(DEST2, "10"), row(DEST3, "10")];
  const out = scanBatchAnomalies(rows, { historical });
  const hit = out.signals.find((s) => s.code === "failure_class_concentration_vs_history");
  assert.ok(hit);
  assert.equal(hit.observed.historicalSampleSize, 1292);
  assert.equal(hit.observed.batchShareOfFailuresPct, 100);
  assert.match(out.historicalBasis.note, /descriptive/);
  // raw records are accepted too and sanitized through analyzeFailures
  const fromRecords = scanBatchAnomalies(rows, { historical: [
    { code: "op_line_full" }, { code: "op_no_trust" }, { code: "op_no_trust" },
    { code: "op_no_trust" }, { code: "op_no_trust" }] });
  assert.equal(fromRecords.historicalBasis.sampleSize, 5);
});

test("anomaly: failure class absent from history is a watch, unknown destinations need a known list", () => {
  const historical = { sampleSize: 100, byCode: [{ code: "op_no_trust", count: 100, sharePct: 100 }] };
  const rows = [failRow(DEST, "op_underfunded"), failRow(DEST2, "op_underfunded"),
    failRow(DEST3, "op_underfunded"), row(DEST, "10")];
  const out = scanBatchAnomalies(rows, { historical, knownDestinations: [DEST] });
  assert.ok(out.signals.some((s) => s.code === "failure_class_absent_from_history" && s.severity === "watch"));
  assert.ok(!out.summary.checksEvaluated.includes("unknown_destination_share") === false);
  const noList = scanBatchAnomalies(rows);
  assert.ok(!noList.summary.checksEvaluated.includes("unknown_destination_share"));
});

test("anomaly: operator threshold override is honoured and labelled; invalid override throws", () => {
  const rows = [failRow(DEST, "op_no_trust"), failRow(DEST2, "op_no_trust"),
    row(DEST3, "10"), row(DEST, "11"), row(DEST2, "12"), row(DEST3, "13")];
  const strict = scanBatchAnomalies(rows, { thresholds: { willFailShare: 0.2 } });
  assert.ok(strict.signals.some((s) => s.code === "will_fail_concentration"));
  assert.equal(strict.thresholdsUsed.willFailShare.source, "operator_override");
  assert.throws(() => scanBatchAnomalies(rows, { thresholds: { willFailShare: -1 } }), RangeError);
  assert.throws(() => scanBatchAnomalies("nope"), TypeError);
  assert.ok(Object.isFrozen(DEFAULT_ANOMALY_THRESHOLDS));
});

// --- Fee advice --------------------------------------------------------
const feeStats = (mode, p90, extra = {}) =>
  ({ fee_charged: { mode: String(mode), p90: String(p90), ...extra.fee },
     ledger_capacity_usage: extra.capacity });

test("fee: normal congestion tiers from mode/p90, advisory with wallet as final owner", () => {
  const out = feeAdvice(feeStats(100, 100, { capacity: "0.20" }), { operationCount: 3 });
  assert.equal(out.status, "ok");
  assert.equal(out.advisory, true);
  assert.match(out.finalFeeOwner, /wallet\/signer/);
  assert.equal(out.surge.level, "normal");
  assert.equal(out.tiers.economy.feePerOpStroops, 100);
  assert.equal(out.tiers.standard.feePerOpStroops, 100);
  assert.equal(out.tiers.priority.feePerOpStroops, 100); // no observable gain above p90
  assert.equal(out.recommendedTotalFeeStroops, 300);
  assert.equal(out.recommendedTotalFeeXlm, "0.0000300");
  assert.ok(out.limitations.some((l) => /No tier guarantees inclusion/.test(l)));
});

test("fee: surge detected from p90/mode ratio and capacity; priority uses p99 when valid", () => {
  const surge = feeAdvice(feeStats(100, 2000, { capacity: "0.95", fee: { p95: "3000", p99: "5000" } }),
    { urgency: "priority" });
  assert.equal(surge.surge.level, "surge");
  assert.equal(surge.tiers.priority.feePerOpStroops, 5000);
  assert.equal(surge.recommendedFeePerOpStroops, 5000);
  assert.ok(surge.warnings.some((w) => /surge pricing/.test(w)));
  const elevated = feeAdvice(feeStats(100, 300, { capacity: "0.10" }));
  assert.equal(elevated.surge.level, "elevated");
  assert.equal(elevated.tiers.priority.feePerOpStroops, 450); // p90 x 1.5 assumption
  assert.match(elevated.tiers.priority.rationale, /assumption/);
  const capacityOnly = feeAdvice(feeStats(100, 100, { capacity: "0.92" }));
  assert.equal(capacityOnly.surge.level, "surge");
});

test("fee: malformed or absent fee data recommends nothing (no invented default)", () => {
  for (const bad of [null, undefined, {}, feeStats(100, 50), feeStats(-100, 100),
    feeStats(50, 100), { modeStroops: 100, p90Stroops: 100, malformed: true }]) {
    const out = feeAdvice(bad);
    assert.equal(out.status, "unavailable", JSON.stringify(bad));
    assert.equal(out.recommendedFeePerOpStroops, null);
    assert.equal(out.tiers, null);
  }
  const fromEstimate = feeAdvice({ modeStroops: 100, p90Stroops: 200, source: "test" });
  assert.equal(fromEstimate.status, "ok");
  assert.equal(fromEstimate.tiers.standard.feePerOpStroops, 200);
});

test("fee: operator cap is reported, not silently applied; stale stats warned", () => {
  const out = feeAdvice(feeStats(100, 1000), { maxFeePerOpStroops: 500, feeStatsAgeSeconds: 300 });
  assert.equal(out.exceedsCap, true);
  assert.equal(out.recommendedFeePerOpStroops, 1000);
  assert.equal(out.cappedAlternative.feePerOpStroops, 500);
  assert.ok(out.warnings.some((w) => /exceeds the operator cap/.test(w)));
  assert.ok(out.warnings.some((w) => /re-read fee_stats/.test(w)));
  assert.throws(() => feeAdvice(feeStats(100, 100), { operationCount: 101 }), RangeError);
  assert.throws(() => feeAdvice(feeStats(100, 100), { maxFeePerOpStroops: 50 }), RangeError);
  assert.throws(() => feeAdvice(feeStats(100, 100), { urgency: "fast" }), RangeError);
});

test("fee: provider path prefers raw fee_stats; provider failure is unavailable, not a guess", async () => {
  const provider = new HorizonProvider("testnet", async (url) => ({
    ok: true, status: 200, headers: { get: () => null },
    json: async () => url.includes("/fee_stats")
      ? { fee_charged: { mode: "100", p90: "400", p99: "900" }, ledger_capacity_usage: "0.50" }
      : {},
  }), { maxRetries: 0 });
  const out = await feeAdviceFromProvider(provider, { urgency: "priority" });
  assert.equal(out.status, "ok");
  assert.equal(out.tiers.priority.feePerOpStroops, 900);
  const broken = { feeStats: async () => { throw Object.assign(new Error("down"), { code: "PROVIDER_UNAVAILABLE" }); } };
  const failed = await feeAdviceFromProvider(broken);
  assert.equal(failed.status, "unavailable");
  assert.match(failed.reason, /PROVIDER_UNAVAILABLE/);
  await assert.rejects(() => feeAdviceFromProvider({}), TypeError);
});

// --- Signer readiness --------------------------------------------------
const MASTER = DEST, CO1 = DEST2, CO2 = DEST3;
const acct = (signers, thresholds = { low_threshold: 1, med_threshold: 2, high_threshold: 2 }) =>
  ({ id: MASTER, account_id: MASTER, signers, thresholds });
const signer = (key, weight, type = "ed25519_public_key") => ({ key, weight, type });

test("signer: single-signer account is ready for payment with master available", () => {
  const out = assessSignerReadiness(
    acct([signer(MASTER, 1)], { low_threshold: 1, med_threshold: 1, high_threshold: 1 }),
    { availableSigners: [MASTER] });
  assert.equal(out.readiness, "ready");
  assert.equal(out.category, "medium"); // payment default
  assert.equal(out.multisigRequired, false);
  assert.equal(out.available.availableWeight, 1);
  assert.equal(out.available.shortfall, 0);
});

test("signer: 2-of-2 multisig — master alone insufficient, both ready, minimal set named", () => {
  const account = acct([signer(MASTER, 1), signer(CO1, 1)]);
  const alone = assessSignerReadiness(account, { availableSigners: [MASTER] });
  assert.equal(alone.readiness, "insufficient_available_weight");
  assert.equal(alone.available.shortfall, 1);
  assert.equal(alone.multisigRequired, true);
  assert.equal(alone.singleSignerSufficient, false);
  const both = assessSignerReadiness(account, { availableSigners: [MASTER, CO1] });
  assert.equal(both.readiness, "ready");
  assert.deepEqual(both.minimalSignerSets, [{ signers: [MASTER, CO1], totalWeight: 2 }]);
  const structural = assessSignerReadiness(account);
  assert.equal(structural.readiness, "structurally_sufficient");
  assert.equal(structural.available, null);
});

test("signer: weighted 2-of-3 and operation categories (set_options is high)", () => {
  const account = acct([signer(MASTER, 1), signer(CO1, 1), signer(CO2, 1)],
    { low_threshold: 1, med_threshold: 2, high_threshold: 3 });
  const pay = assessSignerReadiness(account, { operation: "payment", availableSigners: [CO1, CO2] });
  assert.equal(pay.readiness, "ready");
  assert.equal(pay.minimalSignerSets.length, 3);
  const setOpts = assessSignerReadiness(account, { operation: "set_options", availableSigners: [CO1, CO2] });
  assert.equal(setOpts.category, "high");
  assert.equal(setOpts.readiness, "insufficient_available_weight");
  assert.equal(OPERATION_THRESHOLDS.accountMerge, "high");
  assert.equal(OPERATION_THRESHOLDS.manageData, "low");
});

test("signer: structurally impossible and frozen-configuration warnings", () => {
  const impossible = assessSignerReadiness(acct([signer(MASTER, 1)])); // med threshold 2, weight 1
  assert.equal(impossible.readiness, "structurally_impossible");
  assert.equal(impossible.structurallyPossible, false);
  const frozen = assessSignerReadiness(acct([signer(MASTER, 0), signer(CO1, 1)],
    { low_threshold: 1, med_threshold: 1, high_threshold: 2 }),
    { availableSigners: [CO1] });
  assert.equal(frozen.readiness, "ready"); // payment still possible
  assert.equal(frozen.masterWeight, 0);
  assert.ok(frozen.warnings.some((w) => /configuration is frozen/.test(w)));
});

test("signer: missing/malformed signers or thresholds is unknown, never ready (RPC-shaped account)", () => {
  const rpcShaped = { id: MASTER, account_id: MASTER, balances: [], flags: {} };
  const out = assessSignerReadiness(rpcShaped, { availableSigners: [MASTER] });
  assert.equal(out.readiness, "unknown");
  assert.ok(out.problems.some((p) => /thresholds are missing/.test(p)));
  assert.ok(out.problems.some((p) => /signers are missing/.test(p)));
  assert.equal(assessSignerReadiness(null).readiness, "unknown");
  assert.equal(assessSignerReadiness(acct([signer(MASTER, 999)])).readiness, "unknown");
  assert.equal(assessSignerReadiness(acct([signer(MASTER, 1), signer(MASTER, 1)])).readiness, "unknown");
  assert.equal(assessSignerReadiness(acct([signer(MASTER, 1)]), { operation: "invoke_host_function" }).readiness, "unknown");
});

test("signer: unknown available signer ignored with warning; duplicates counted once", () => {
  const account = acct([signer(MASTER, 1), signer(CO1, 1)]);
  const out = assessSignerReadiness(account,
    { availableSigners: [MASTER, MASTER, "GNOTONTHISACCOUNTAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"] });
  assert.equal(out.available.availableWeight, 1);
  assert.equal(out.readiness, "insufficient_available_weight");
  assert.ok(out.warnings.some((w) => /not on this account were ignored/.test(w)));
});

test("signer: op_bad_auth (the code a real under-signed multisig payment returns) is classified", () => {
  const c = classifyFailure("op_bad_auth");
  assert.equal(c.known, true);
  assert.equal(c.repairability, "signer_blocked");
  assert.equal(c.responsibleParty, "sender");
  assert.equal(c.preflightDetectable, true); // via signer-readiness
});

test("signer: provider path reads through HorizonProvider; not-found and failure are unknown", async () => {
  const accountJson = { id: MASTER, account_id: MASTER,
    signers: [signer(MASTER, 1), signer(CO1, 1)],
    thresholds: { low_threshold: 1, med_threshold: 2, high_threshold: 2 } };
  const provider = new HorizonProvider("testnet", async () => ({
    ok: true, status: 200, headers: { get: () => null }, json: async () => accountJson,
  }), { maxRetries: 0 });
  const out = await signerReadinessFromProvider(provider, MASTER, { availableSigners: [MASTER, CO1] });
  assert.equal(out.readiness, "ready");
  assert.match(out.source, /Horizon testnet/);
  const notFound = { getAccount: async () => null, describeSource: () => "mock" };
  assert.equal((await signerReadinessFromProvider(notFound, MASTER)).readiness, "unknown");
  const broken = { getAccount: async () => { throw Object.assign(new Error("down"), { code: "PROVIDER_UNAVAILABLE" }); } };
  const failed = await signerReadinessFromProvider(broken, MASTER);
  assert.equal(failed.readiness, "unknown");
  assert.match(failed.problems[0], /PROVIDER_UNAVAILABLE/);
  await assert.rejects(() => signerReadinessFromProvider(provider, "not-an-address"), RangeError);
});
