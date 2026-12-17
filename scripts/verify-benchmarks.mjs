#!/usr/bin/env node
// Benchmark reproducibility verifier (read-only, offline, zero dependencies).
//
// Recomputes every stored benchmark / held-out metric from the raw rows in
// data/*.json and fails (exit 1) on any mismatch. It also verifies the
// held-out dataset hash lock three ways (file bytes vs LOCKED_DATASET_SHA256
// in the runner vs reproducibility.datasetSha256 vs the hash printed in the
// held-out docs) and cross-checks the derived artifacts
// (data/benchmark-v2.json, data/metrics.json) against their source rows.
//
// What this does NOT prove: that the stored verdicts/ground truth are
// correct against a live chain, or that latencies were honestly measured.
// data/benchmark.json has no locked hash reference, so rows+summary edited
// consistently would still pass; the held-out scenario files are the ones
// protected by a pre-registered hash. See docs/benchmark-reproducibility.md.
//
// Usage:
//   node scripts/verify-benchmarks.mjs            human report, exit 0/1
//   node scripts/verify-benchmarks.mjs --json     machine-readable report
//   node scripts/verify-benchmarks.mjs --root DIR verify a copy of the repo
//                                                 (tamper testing)
import { readFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const LABELS = ["GO", "RISKY", "WILL_FAIL"];
const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
  console.log("usage: node scripts/verify-benchmarks.mjs [--json] [--root DIR]");
  process.exit(0);
}
const jsonMode = args.includes("--json");
const rootIdx = args.indexOf("--root");
const ROOT = rootIdx >= 0 && args[rootIdx + 1]
  ? args[rootIdx + 1]
  : join(dirname(fileURLToPath(import.meta.url)), "..");

// ---------- check bookkeeping ----------
const failures = [];
const warnings = [];
const sections = [];
let checkCount = 0;
let current = null;
function section(name) { current = { name, checks: 0, failures: 0 }; sections.push(current); }
function check(ok, label, detail) {
  checkCount++; if (current) current.checks++;
  if (!ok) {
    if (current) current.failures++;
    failures.push(detail ? `${label}: ${detail}` : label);
  }
  return ok;
}
const short = (v) => {
  const s = JSON.stringify(v);
  return s && s.length > 160 ? s.slice(0, 160) + "…" : s;
};
// Deep-compare stored vs recomputed; every differing leaf is one failure.
function deepEqual(stored, recomputed, path) {
  checkCount++; if (current) current.checks++;
  const diffs = [];
  const walk = (a, b, p) => {
    if (Object.is(a, b)) return;
    if (a && b && typeof a === "object" && typeof b === "object") {
      const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
      for (const k of keys) walk(a[k], b[k], `${p}.${k}`);
      return;
    }
    diffs.push(`${p}: stored=${short(a)} recomputed=${short(b)}`);
  };
  walk(stored, recomputed, path);
  if (diffs.length) {
    if (current) current.failures += diffs.length;
    failures.push(...diffs);
  }
  return diffs.length === 0;
}

// ---------- loading ----------
const artifacts = {};
function load(rel) {
  const abs = join(ROOT, rel);
  if (!existsSync(abs)) { check(false, `${rel} exists`); return null; }
  const raw = readFileSync(abs);
  const sha256 = createHash("sha256").update(raw).digest("hex");
  let data = null;
  try { data = JSON.parse(raw.toString("utf8")); }
  catch (e) { check(false, `${rel} parses as JSON`, e.message); }
  artifacts[rel] = { sha256, bytes: raw.length };
  return data;
}
const readText = (rel) => {
  const abs = join(ROOT, rel);
  return existsSync(abs) ? readFileSync(abs, "utf8") : null;
};

// ---------- producer-faithful rounding ----------
// Each producer rounds differently and the verifier must reproduce the
// producer, not impose one convention: scripts/benchmark.mjs and the
// held-out runners use Math.round(x*10^k)/10^k, while src/benchmark-v2.js
// and src/metrics.js use +(x).toFixed(k). They genuinely differ, e.g. the
// overall median latency 0.6675 ms is stored as 0.668 in benchmark.json
// (Math.round) and 0.667 in metrics.json (toFixed on the binary double).
const round3 = (x) => Math.round(x * 1000) / 1000;
// Held-out round4 is null-safe (a category with no expected-GO rows has an
// undefined FPR, stored as null, not 0); benchmark.mjs only calls it guarded.
const round4 = (x) => (x == null ? null : Math.round(x * 10000) / 10000);
const fixed4 = (x) => (x == null ? null : +x.toFixed(4));
const fixed3 = (x) => (x == null ? null : +x.toFixed(3));
const ratio = (a, b) => (b ? a / b : null);

// Binary confusion, positive = expected RISKY/WILL_FAIL.
// `style` selects the producer's field names + rounding.
function confusion(rows, predictedPositive, style) {
  let tp = 0, fp = 0, tn = 0, fn = 0;
  for (const r of rows) {
    const pos = r.expected !== "GO", pred = !!predictedPositive(r);
    if (pos && pred) tp++; else if (!pos && pred) fp++;
    else if (!pos && !pred) tn++; else fn++;
  }
  const n = rows.length;
  if (style === "benchmark") return { n, tp, fp, tn, fn,
    accuracy: n ? round4((tp + tn) / n) : null,
    detectionRateRecall: tp + fn ? round4(tp / (tp + fn)) : null,
    precision: tp + fp ? round4(tp / (tp + fp)) : null,
    falsePositiveRate: fp + tn ? round4(fp / (fp + tn)) : null,
    falseNegativeRate: fn + tp ? round4(fn / (fn + tp)) : null };
  if (style === "v2") return { n, tp, fp, tn, fn,
    accuracy: fixed4(ratio(tp + tn, n)),
    precision: fixed4(ratio(tp, tp + fp)), recall: fixed4(ratio(tp, tp + fn)),
    falsePositiveRate: fixed4(ratio(fp, fp + tn)),
    falseNegativeRate: fixed4(ratio(fn, fn + tp)) };
  if (style === "metrics") {
    const exact = rows.filter((r) => r.expected === r.verdict).length;
    return { n, tp, fp, tn, fn,
      accuracy: fixed4(ratio(tp + tn, n)),
      exactVerdictMatch: fixed4(ratio(exact, n)),
      precision: fixed4(ratio(tp, tp + fp)), recall: fixed4(ratio(tp, tp + fn)),
      falsePositiveRate: fixed4(ratio(fp, fp + tn)),
      falseNegativeRate: fixed4(ratio(fn, fn + tp)) };
  }
  // heldout: Math.round rounding + F1 from unrounded precision/recall
  const precision = ratio(tp, tp + fp), recall = ratio(tp, tp + fn);
  return { n, tp, fp, tn, fn,
    accuracy: round4(ratio(tp + tn, n)),
    precision: round4(precision), recall: round4(recall),
    f1: round4(precision != null && recall != null && precision + recall > 0
      ? 2 * precision * recall / (precision + recall) : null),
    falsePositiveRate: round4(ratio(fp, fp + tn)),
    falseNegativeRate: round4(ratio(fn, fn + tp)) };
}

const sortedFinite = (values) =>
  values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
const medianOf = (v) => {
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
};
const p95Of = (v) => v[Math.min(v.length - 1, Math.floor(0.95 * v.length))];

// scripts/benchmark.mjs latencyStats (round3 everywhere, mean included)
function latencyBenchmark(values) {
  const v = [...values].sort((a, b) => a - b);
  if (!v.length) return null;
  return { n: v.length, medianMs: round3(medianOf(v)), p95Ms: round3(p95Of(v)),
    meanMs: round3(v.reduce((a, b) => a + b, 0) / v.length),
    minMs: round3(v[0]), maxMs: round3(v[v.length - 1]) };
}
// src/benchmark-v2.js latencyStats (toFixed3, no mean)
function latencyV2(values) {
  const v = sortedFinite(values);
  if (!v.length) return { n: 0, medianMs: null, p95Ms: null };
  return { n: v.length, medianMs: fixed3(medianOf(v)), p95Ms: fixed3(p95Of(v)),
    minMs: fixed3(v[0]), maxMs: fixed3(v[v.length - 1]) };
}
// src/metrics.js latencyMetrics (toFixed3, raw min/max, serial throughput)
function latencyMetrics(values) {
  const v = sortedFinite(values);
  if (!v.length) return { n: 0, medianMs: null, p95Ms: null, meanMs: null,
    minMs: null, maxMs: null, throughputRowsPerSecSerial: null };
  const sum = v.reduce((s, x) => s + x, 0);
  return { n: v.length, medianMs: fixed3(medianOf(v)), p95Ms: fixed3(p95Of(v)),
    meanMs: fixed3(sum / v.length), minMs: v[0], maxMs: v[v.length - 1],
    throughputRowsPerSecSerial: sum > 0 ? +(1000 * v.length / sum).toFixed(2) : null };
}

const countBy = (rows, f) =>
  rows.reduce((m, r) => ((m[f(r)] = (m[f(r)] || 0) + 1), m), {});
const isIsoDate = (s) => typeof s === "string" && !Number.isNaN(Date.parse(s));

function validateRows(rows, label, { latencyKey }) {
  check(Array.isArray(rows) && rows.length > 0, `${label}: rows present`);
  if (!Array.isArray(rows)) return false;
  const ids = rows.map((r) => r.id);
  check(new Set(ids).size === ids.length, `${label}: row ids unique`,
    `${ids.length - new Set(ids).size} duplicate(s)`);
  const bad = rows.filter((r) =>
    !LABELS.includes(r.expected) || !LABELS.includes(r.verdict) ||
    typeof r.category !== "string" || !r.category ||
    typeof r.name !== "string" || !r.name ||
    !Number.isFinite(r[latencyKey]) || r[latencyKey] < 0 ||
    !Array.isArray(r.findingCodes) ||
    r.findingCodes.some((c) => typeof c !== "string"));
  check(bad.length === 0, `${label}: every row has valid expected/verdict/category/name/${latencyKey}/findingCodes`,
    bad.length ? `first bad row id=${bad[0].id}` : undefined);
  return bad.length === 0;
}

// ---------- data/benchmark.json ----------
section("data/benchmark.json");
const bench = load("data/benchmark.json");
let benchRows = [];
if (bench) {
  benchRows = Array.isArray(bench.rows) ? bench.rows : [];
  validateRows(benchRows, "benchmark", { latencyKey: "gatecheckLatencyMs" });
  const badEvidence = benchRows.filter((r) => !["mock", "testnet"].includes(r.evidence));
  check(badEvidence.length === 0, "benchmark: evidence is mock|testnet on every row");
  const badSdk = benchRows.filter((r) => typeof r.sdkBuildDetected !== "boolean" ||
    !Number.isFinite(r.sdkBuildLatencyMs) || r.sdkBuildLatencyMs < 0);
  check(badSdk.length === 0, "benchmark: sdkBuildDetected boolean + sdkBuildLatencyMs finite on every row");
  // Ground-truth attempt semantics: mock rows never attempted; testnet rows
  // carry a real attempt and groundTruthConfirmed must match its outcome
  // (expected WILL_FAIL confirms iff the attempt failed, else iff it succeeded).
  const mockAttempted = benchRows.filter((r) => r.evidence === "mock" && r.attempt != null);
  check(mockAttempted.length === 0, "benchmark: mock rows have attempt=null (no live attempt claimed)");
  const testnet = benchRows.filter((r) => r.evidence === "testnet");
  const badAttempt = testnet.filter((r) => !r.attempt || typeof r.attempt.ok !== "boolean" ||
    r.groundTruthConfirmed !== (r.expected === "WILL_FAIL" ? r.attempt.ok === false : r.attempt.ok === true));
  check(badAttempt.length === 0,
    "benchmark: testnet groundTruthConfirmed matches recorded attempt outcome on every row",
    badAttempt.length ? `first bad row id=${badAttempt[0].id}` : undefined);
  check(isIsoDate(bench.generatedAt) && isIsoDate(bench.mockRunAt) && isIsoDate(bench.testnetRunAt),
    "benchmark: generatedAt/mockRunAt/testnetRunAt are ISO dates");
  check(typeof bench.testnetPreserved === "boolean", "benchmark: testnetPreserved is boolean");
  if (bench.testnetPreserved === true)
    check(bench.mode === "mock-rerun+preserved-testnet",
      "benchmark: preserved testnet rows are labelled in mode", `mode=${short(bench.mode)}`);

  // Full summary recomputation (mirrors summarize() in scripts/benchmark.mjs).
  const byCategory = {};
  for (const cat of [...new Set(benchRows.map((r) => r.category))]) {
    const sub = benchRows.filter((r) => r.category === cat);
    byCategory[cat] = { rows: sub.length,
      gatecheck: confusion(sub, (r) => r.verdict !== "GO", "benchmark"),
      sdkBuild: confusion(sub, (r) => r.sdkBuildDetected, "benchmark") };
  }
  const byEvidence = {};
  for (const ev of ["mock", "testnet"]) {
    const sub = benchRows.filter((r) => r.evidence === ev);
    byEvidence[ev] = sub.length ? { rows: sub.length,
      gatecheck: confusion(sub, (r) => r.verdict !== "GO", "benchmark"),
      sdkBuild: confusion(sub, (r) => r.sdkBuildDetected, "benchmark"),
      gatecheckLatency: latencyBenchmark(sub.map((r) => r.gatecheckLatencyMs)),
      sdkBuildLatency: latencyBenchmark(sub.map((r) => r.sdkBuildLatencyMs)) } : null;
  }
  deepEqual(bench.summary, {
    rows: benchRows.length,
    expectedCounts: countBy(benchRows, (r) => r.expected),
    gatecheck: { ...confusion(benchRows, (r) => r.verdict !== "GO", "benchmark"),
      exactVerdictMatch: round4(benchRows.filter((r) => r.verdict === r.expected).length / benchRows.length),
      latency: latencyBenchmark(benchRows.map((r) => r.gatecheckLatencyMs)) },
    sdkBuild: { ...confusion(benchRows, (r) => r.sdkBuildDetected, "benchmark"),
      latency: latencyBenchmark(benchRows.map((r) => r.sdkBuildLatencyMs)) },
    sdkMemoGuardTestnetOnly: testnet.length ? {
      ...confusion(testnet, (r) => r.sdkBuildDetected || r.sdkMemoGuardDetected === true, "benchmark"),
      latency: latencyBenchmark(testnet.map((r) => r.sdkMemoGuardLatencyMs).filter((x) => x != null)),
      note: "sdkBuild + checkMemoRequired; measured on testnet rows only" } : null,
    byEvidence, byCategory,
  }, "benchmark.summary");
}

// ---------- data/benchmark-v2.json (derived from benchmark + failures) ----------
section("data/benchmark-v2.json");
const v2 = load("data/benchmark-v2.json");
const failuresData = load("data/failure-intelligence.json");
if (v2 && bench) {
  check(v2.schema === "stellar-gatecheck/benchmark@2", "benchmark-v2: schema tag");
  const rp = v2.reproducibility || {};
  check(rp.sourceBenchmarkGeneratedAt === bench.generatedAt &&
        rp.mockRunAt === bench.mockRunAt && rp.testnetRunAt === bench.testnetRunAt &&
        rp.testnetPreserved === !!bench.testnetPreserved && rp.sdkVersion === bench.sdkVersion,
    "benchmark-v2: reproducibility provenance matches data/benchmark.json",
    short({ stored: rp, benchGeneratedAt: bench.generatedAt, benchSdk: bench.sdkVersion }));
  const v2Section = (evidence) => {
    const rs = benchRows.filter((r) => r.evidence === evidence);
    return { rows: rs.length,
      falsePositives: rs.filter((r) => r.expected === "GO" && r.verdict !== "GO")
        .map((r) => ({ id: r.id ?? null, verdict: r.verdict })),
      falseNegatives: rs.filter((r) => r.expected !== "GO" && r.verdict === "GO")
        .map((r) => ({ id: r.id ?? null, expected: r.expected })),
      gatecheck: { ...confusion(rs, (r) => r.verdict !== "GO", "v2"),
        latency: latencyV2(rs.map((r) => r.gatecheckLatencyMs)),
        providerRequestCounts: rs.every((r) => Number.isFinite(r.providerRequests))
          ? rs.reduce((s, r) => s + r.providerRequests, 0) : null,
        providerRequestNote: "null = not recorded in the source run; never estimated" },
      sdkBuildBaseline: { ...confusion(rs, (r) => !!r.sdkBuildDetected, "v2"),
        latency: latencyV2(rs.map((r) => r.sdkBuildLatencyMs)) } };
  };
  const pick = (o, keys) => Object.fromEntries(keys.map((k) => [k, o?.[k]]));
  const sectionKeys = ["rows", "falsePositives", "falseNegatives", "gatecheck", "sdkBuildBaseline"];
  deepEqual(pick(v2.mockFixtures, sectionKeys), v2Section("mock"), "benchmark-v2.mockFixtures");
  deepEqual(pick(v2.testnetGroundTruth, sectionKeys), v2Section("testnet"), "benchmark-v2.testnetGroundTruth");
  check(v2.mockFixtures?.runAt === bench.mockRunAt && v2.testnetGroundTruth?.runAt === bench.testnetRunAt &&
        v2.testnetGroundTruth?.preserved === !!bench.testnetPreserved,
    "benchmark-v2: per-tier run dates/preserved flag match benchmark.json");
  const memoRows = benchRows.filter((r) => r.evidence === "testnet" &&
    r.sdkMemoGuardDetected !== null && r.sdkMemoGuardDetected !== undefined);
  deepEqual(v2.testnetGroundTruth?.sdkMemoGuardBaseline,
    { ...confusion(memoRows, (r) => !!r.sdkBuildDetected || r.sdkMemoGuardDetected === true, "v2"),
      note: "sdkBuild + Horizon checkMemoRequired; testnet rows only" },
    "benchmark-v2.testnetGroundTruth.sdkMemoGuardBaseline");
  deepEqual(v2.providerConsistency ?? null, bench.providerConsistency ?? null,
    "benchmark-v2.providerConsistency");

  // Mainnet observational section vs data/failure-intelligence.json.
  const mo = v2.mainnetObservational || {};
  const an = failuresData?.analysis;
  if (an) {
    deepEqual(pick(mo, ["sampleSize", "scannedTransactions", "failedTransactions",
        "ledgerRange", "collectedAt", "byCode", "gatecheckDetectableSharePct"]),
      { sampleSize: an.sampleSize ?? null,
        scannedTransactions: an.provenance?.transactionsScanned ?? null,
        failedTransactions: an.provenance?.failedTransactions ?? null,
        ledgerRange: an.provenance?.ledgerRange ?? null,
        collectedAt: an.provenance?.collectedAt ?? null,
        byCode: an.byCode ?? [],
        gatecheckDetectableSharePct: an.gatecheckDetectable?.sharePct ?? null },
      "benchmark-v2.mainnetObservational");
    const byCode = Array.isArray(an.byCode) ? an.byCode : [];
    check(byCode.reduce((s, c) => s + c.count, 0) === an.sampleSize,
      "failure-intelligence: byCode counts sum to sampleSize");
    const badShare = byCode.filter((c) =>
      c.sharePct !== +(100 * c.count / an.sampleSize).toFixed(1));
    check(badShare.length === 0, "failure-intelligence: every sharePct recomputes from count/sampleSize",
      badShare.length ? `first bad code=${badShare[0].code}` : undefined);
    const detectable = byCode.filter((c) => c.gatecheckDetectable)
      .reduce((s, c) => s + c.count, 0);
    check(an.gatecheckDetectable?.count === detectable &&
          an.gatecheckDetectable?.sharePct === +(100 * detectable / an.sampleSize).toFixed(1),
      "failure-intelligence: gatecheckDetectable count/share recompute from byCode");
  }
  // rpcPreflightBaseline.available must match the installed SDK's exports.
  // Resolved relative to this script (not --root) so tamper copies without
  // node_modules still verify; if the SDK is absent this is a warning.
  try {
    const sdk = await import("@stellar/stellar-sdk");
    check(v2.rpcPreflightBaseline?.available ===
          (typeof sdk?.rpc?.preflightPayment === "function"),
      "benchmark-v2: rpcPreflightBaseline.available matches installed SDK export");
  } catch {
    warnings.push("benchmark-v2: @stellar/stellar-sdk not importable; rpcPreflightBaseline.available not checked");
  }
}

// ---------- data/metrics.json (derived from benchmark + validations) ----------
section("data/metrics.json");
const metrics = load("data/metrics.json");
const repairVal = load("data/repair-validation.json");
const claimableVal = load("data/claimable-validation.json");
if (metrics && bench) {
  check(metrics.schema === "stellar-gatecheck/metrics@1", "metrics: schema tag");
  deepEqual(metrics.source, {
    benchmarkGeneratedAt: bench.generatedAt ?? null,
    mockRunAt: bench.mockRunAt ?? null,
    testnetRunAt: bench.testnetRunAt ?? null,
    testnetPreserved: bench.testnetPreserved ?? null,
    sdkVersion: bench.sdkVersion ?? null,
  }, "metrics.source");
  const byEvidence = {};
  for (const ev of [...new Set(benchRows.map((r) => r.evidence))]) {
    const sub = benchRows.filter((r) => r.evidence === ev);
    byEvidence[ev] = { rows: sub.length,
      confusion: confusion(sub, (r) => r.verdict !== "GO", "metrics"),
      latency: latencyMetrics(sub.map((r) => r.gatecheckLatencyMs)) };
  }
  deepEqual(metrics.overall, { rows: benchRows.length,
    confusion: confusion(benchRows, (r) => r.verdict !== "GO", "metrics"),
    latency: latencyMetrics(benchRows.map((r) => r.gatecheckLatencyMs)) },
    "metrics.overall");
  deepEqual(metrics.byEvidence, byEvidence, "metrics.byEvidence");
  const anyRequestCount = benchRows.some((r) => r.requestCount != null);
  check(metrics.requestCount?.recorded === anyRequestCount &&
        metrics.requestCount?.total === (anyRequestCount
          ? benchRows.reduce((s, r) => s + (r.requestCount || 0), 0) : null),
    "metrics: requestCount recorded/total match raw rows (null when unrecorded)");
  if (repairVal) deepEqual(metrics.repairCorrectness, {
    passed: repairVal.passed, total: repairVal.total,
    correctness: repairVal.total ? +(repairVal.passed / repairVal.total).toFixed(4) : null,
    ranAt: repairVal.ranAt, network: repairVal.network }, "metrics.repairCorrectness");
  if (claimableVal) deepEqual(metrics.claimableCorrectness, {
    passed: claimableVal.passed, total: claimableVal.total, ranAt: claimableVal.ranAt },
    "metrics.claimableCorrectness");
}

// ---------- held-out sets ----------
function verifyHeldout({ label, benchRel, datasetRel, runnerRel, docRel, priorNameSets }) {
  section(label);
  const out = load(benchRel);
  const dataset = load(datasetRel);
  if (!out || !dataset) return null;
  const rows = Array.isArray(out.rows) ? out.rows : [];
  validateRows(rows, label, { latencyKey: "latencyMs" });

  // Hash lock, three ways: file bytes, runner constant, stored
  // reproducibility block, and the hash printed in the docs.
  const actualHash = artifacts[datasetRel].sha256;
  const runner = readText(runnerRel);
  const locked = runner?.match(/LOCKED_DATASET_SHA256\s*=\s*"([0-9a-f]{64})"/)?.[1] ?? null;
  check(locked !== null, `${label}: LOCKED_DATASET_SHA256 found in ${runnerRel}`);
  check(actualHash === locked, `${label}: dataset sha256 matches runner lock`,
    `file=${actualHash} locked=${locked}`);
  check(out.reproducibility?.datasetSha256 === actualHash,
    `${label}: reproducibility.datasetSha256 matches dataset file`,
    `stored=${out.reproducibility?.datasetSha256} file=${actualHash}`);
  check(out.reproducibility?.dataset === datasetRel &&
        out.reproducibility?.datasetLockedAt === dataset.lockedAt,
    `${label}: reproducibility dataset path/lockedAt match dataset`);
  const doc = readText(docRel);
  check(doc !== null && doc.includes(actualHash),
    `${label}: ${docRel} prints the same dataset sha256`);

  // Scenario expansion: stored rows must be exactly the locked scenarios
  // expanded in order (id/group/category/name/rationale/expected).
  const scenarios = Array.isArray(dataset.scenarios) ? dataset.scenarios : [];
  const scenIds = scenarios.map((s) => s.id);
  check(new Set(scenIds).size === scenIds.length, `${label}: scenario ids unique`);
  const badScen = scenarios.filter((s) => !Array.isArray(s.expected) ||
    !Array.isArray(s.inputs) || s.expected.length !== s.inputs.length ||
    s.expected.some((e) => !LABELS.includes(e)));
  check(badScen.length === 0, `${label}: every scenario has expected/inputs of equal length with valid labels`,
    badScen.length ? `first bad scenario id=${badScen[0].id}` : undefined);
  const expanded = scenarios.flatMap((sc) => sc.expected.map((expected, i) => ({
    id: sc.inputs.length === 1 ? sc.id : `${sc.id}.${i + 1}`,
    group: sc.id, category: sc.category, name: sc.name,
    rationale: sc.rationale, expected })));
  deepEqual(rows.map(({ id, group, category, name, rationale, expected }) =>
    ({ id, group, category, name, rationale, expected })), expanded,
    `${label}.rows(expansion of locked scenarios)`);

  // Separation: scenario names must not collide with prior suites.
  const priorNames = new Set(priorNameSets.flatMap((names) =>
    names.map((n) => n.toLowerCase())));
  const overlap = scenarios.filter((s) => priorNames.has(s.name.toLowerCase()));
  check(overlap.length === 0, `${label}: scenario names disjoint from prior suites`,
    overlap.length ? `overlap: ${overlap.map((s) => s.id).join(",")}` : undefined);
  deepEqual(out.methodology?.check,
    { scenarios: scenarios.length, rows: expanded.length, nameOverlap: 0 },
    `${label}.methodology.check`);

  // Metrics recomputed from raw rows.
  deepEqual(out.expectedCounts, countBy(rows, (r) => r.expected),
    `${label}.expectedCounts`);
  deepEqual(out.binary, confusion(rows, (r) => r.verdict !== "GO", "heldout"),
    `${label}.binary`);
  const matrix = Object.fromEntries(LABELS.map((e) =>
    [e, Object.fromEntries(LABELS.map((v) => [v, 0]))]));
  for (const r of rows) if (matrix[r.expected] && r.verdict in matrix[r.expected])
    matrix[r.expected][r.verdict]++;
  const perClass = {};
  for (const lab of LABELS) {
    const tp = matrix[lab][lab];
    const fp = LABELS.reduce((s, e) => s + (e === lab ? 0 : matrix[e][lab]), 0);
    const fn = LABELS.reduce((s, v) => s + (v === lab ? 0 : matrix[lab][v]), 0);
    const precision = ratio(tp, tp + fp), recall = ratio(tp, tp + fn);
    perClass[lab] = { support: tp + fn, tp, fp, fn,
      precision: round4(precision), recall: round4(recall),
      f1: round4(precision != null && recall != null && precision + recall > 0
        ? 2 * precision * recall / (precision + recall) : null) };
  }
  const exact = rows.filter((r) => r.verdict === r.expected).length;
  deepEqual(out.multiclass, { labels: LABELS, matrix, perClass,
    exactVerdictMatch: round4(ratio(exact, rows.length)), exactCount: exact },
    `${label}.multiclass`);
  const byCategory = {};
  for (const cat of [...new Set(rows.map((r) => r.category))]) {
    const sub = rows.filter((r) => r.category === cat);
    byCategory[cat] = { rows: sub.length,
      binary: confusion(sub, (r) => r.verdict !== "GO", "heldout"),
      exactVerdictMatch: round4(sub.filter((r) => r.verdict === r.expected).length / sub.length) };
  }
  deepEqual(out.byCategory, byCategory, `${label}.byCategory`);
  deepEqual(out.misses, rows.filter((r) => r.verdict !== r.expected).map((r) => ({
    id: r.id, category: r.category, name: r.name, expected: r.expected,
    verdict: r.verdict,
    type: r.expected === "GO" ? "FP" : r.verdict === "GO" ? "FN" : "severity-mismatch",
    findingCodes: r.findingCodes })), `${label}.misses`);
  check(isIsoDate(out.generatedAt) && typeof out.reproducibility?.packageVersion === "string",
    `${label}: generatedAt/packageVersion recorded (historical, not compared to current version)`);
  return { scenarios, rows, binary: out.binary };
}

const benchNames = benchRows.map((r) => r.name);
const held1 = verifyHeldout({
  label: "held-out #1 (data/heldout-benchmark.json)",
  benchRel: "data/heldout-benchmark.json",
  datasetRel: "data/heldout-scenarios.json",
  runnerRel: "scripts/heldout-benchmark.mjs",
  docRel: "docs/heldout-benchmark.md",
  priorNameSets: [benchNames],
});
const held2 = verifyHeldout({
  label: "held-out #2 (data/heldout2-benchmark.json)",
  benchRel: "data/heldout2-benchmark.json",
  datasetRel: "data/heldout2-scenarios.json",
  runnerRel: "scripts/heldout2-benchmark.mjs",
  docRel: "docs/heldout-benchmark-2.md",
  priorNameSets: [benchNames, (held1?.scenarios ?? []).map((s) => s.name)],
});
const held3 = verifyHeldout({
  label: "held-out #3 (data/heldout3-benchmark.json)",
  benchRel: "data/heldout3-benchmark.json",
  datasetRel: "data/heldout3-scenarios.json",
  runnerRel: "scripts/heldout3-benchmark.mjs",
  docRel: "docs/heldout-benchmark-3.md",
  priorNameSets: [benchNames,
    (held1?.scenarios ?? []).map((s) => s.name),
    (held2?.scenarios ?? []).map((s) => s.name)],
});
const held4 = verifyHeldout({
  label: "held-out #4 (data/heldout4-benchmark.json)",
  benchRel: "data/heldout4-benchmark.json",
  datasetRel: "data/heldout4-scenarios.json",
  runnerRel: "scripts/heldout4-benchmark.mjs",
  docRel: "docs/heldout-benchmark-4.md",
  priorNameSets: [benchNames,
    (held1?.scenarios ?? []).map((s) => s.name),
    (held2?.scenarios ?? []).map((s) => s.name),
    (held3?.scenarios ?? []).map((s) => s.name)],
});
const held5 = verifyHeldout({
  label: "held-out #5 (data/heldout5-benchmark.json)",
  benchRel: "data/heldout5-benchmark.json",
  datasetRel: "data/heldout5-scenarios.json",
  runnerRel: "scripts/heldout5-benchmark.mjs",
  docRel: "docs/heldout-benchmark-5.md",
  priorNameSets: [benchNames,
    (held1?.scenarios ?? []).map((s) => s.name),
    (held2?.scenarios ?? []).map((s) => s.name),
    (held3?.scenarios ?? []).map((s) => s.name),
    (held4?.scenarios ?? []).map((s) => s.name)],
});
verifyHeldout({
  label: "held-out #6 (data/heldout6-benchmark.json)",
  benchRel: "data/heldout6-benchmark.json",
  datasetRel: "data/heldout6-scenarios.json",
  runnerRel: "scripts/heldout6-benchmark.mjs",
  docRel: "docs/heldout-benchmark-6.md",
  priorNameSets: [benchNames,
    (held1?.scenarios ?? []).map((s) => s.name),
    (held2?.scenarios ?? []).map((s) => s.name),
    (held3?.scenarios ?? []).map((s) => s.name),
    (held4?.scenarios ?? []).map((s) => s.name),
    (held5?.scenarios ?? []).map((s) => s.name)],
});

// ---------- report ----------
const ok = failures.length === 0;
if (jsonMode) {
  console.log(JSON.stringify({ ok, root: ROOT, checks: checkCount,
    sections, artifacts, warnings, failures }, null, 2));
} else {
  console.log("Benchmark reproducibility verification (read-only, offline)");
  console.log(`root: ${ROOT}`);
  for (const [rel, a] of Object.entries(artifacts))
    console.log(`  sha256 ${a.sha256}  ${rel} (${a.bytes} bytes)`);
  for (const s of sections)
    console.log(`${s.failures ? "FAIL" : "PASS"}  ${s.name} (${s.checks} checks${s.failures ? `, ${s.failures} failure(s)` : ""})`);
  for (const w of warnings) console.log(`WARN  ${w}`);
  if (failures.length) {
    console.log(`\n${failures.length} mismatch(es):`);
    for (const f of failures.slice(0, 50)) console.log(`  - ${f}`);
    if (failures.length > 50)
      console.log(`  … and ${failures.length - 50} more (use --json for the full list)`);
  }
  console.log(`\n${ok ? "OK" : "FAILED"}: ${checkCount} checks, ${failures.length} failure(s), ${warnings.length} warning(s)`);
}
process.exitCode = ok ? 0 : 1;
