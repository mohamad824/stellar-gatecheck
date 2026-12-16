import { VERSION } from "./version.js";
// Benchmark v2: evidence separated by provenance, never combined silently.
// Mock fixtures, testnet ground truth, and mainnet observational data are
// reported in separate sections with their own dates. The native SDK
// baseline and the RPC gatecheck baseline (when the installed SDK exports
// rpc.preflightPayment) are reported separately too.
export function confusion(rows, predictedPositive) {
  let tp = 0, fp = 0, tn = 0, fn = 0;
  for (const r of rows) {
    const expected = r.expected !== "GO";
    const predicted = predictedPositive(r);
    if (expected && predicted) tp++; else if (!expected && predicted) fp++;
    else if (!expected && !predicted) tn++; else fn++;
  }
  const div = (a, b) => (b ? +(a / b).toFixed(4) : null);
  return { n: rows.length, tp, fp, tn, fn,
    accuracy: div(tp + tn, rows.length),
    precision: div(tp, tp + fp), recall: div(tp, tp + fn),
    falsePositiveRate: div(fp, fp + tn), falseNegativeRate: div(fn, fn + tp) };
}
export function latencyStats(values) {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return { n: 0, medianMs: null, p95Ms: null };
  const at = (q) => +v[Math.min(v.length - 1, Math.floor(q * v.length))].toFixed(3);
  const mid = Math.floor(v.length / 2);
  const median = v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
  return { n: v.length, medianMs: +median.toFixed(3), p95Ms: at(0.95),
    minMs: +v[0].toFixed(3), maxMs: +v[v.length - 1].toFixed(3) };
}
// benchmark: parsed data/benchmark.json; failures: parsed
// data/failure-intelligence.json; sdk: @stellar/stellar-sdk module (or stub).
export function buildBenchmarkV2({ benchmark, failures, sdk, sdkVersion, generatedAt, nodeVersion }) {
  const rows = benchmark.rows || [];
  const section = (evidence) => {
    const rs = rows.filter((r) => r.evidence === evidence);
    return { rows: rs.length,
      falsePositives: rs.filter((r) => r.expected === "GO" && r.verdict !== "GO")
        .map((r) => ({ id: r.id ?? null, verdict: r.verdict })),
      falseNegatives: rs.filter((r) => r.expected !== "GO" && r.verdict === "GO")
        .map((r) => ({ id: r.id ?? null, expected: r.expected })),
      gatecheck: { ...confusion(rs, (r) => r.verdict !== "GO"),
        latency: latencyStats(rs.map((r) => r.gatecheckLatencyMs)),
        providerRequestCounts: rs.every((r) => Number.isFinite(r.providerRequests))
          ? rs.reduce((s, r) => s + r.providerRequests, 0) : null,
        providerRequestNote: "null = not recorded in the source run; never estimated" },
      sdkBuildBaseline: { ...confusion(rs, (r) => !!r.sdkBuildDetected),
        latency: latencyStats(rs.map((r) => r.sdkBuildLatencyMs)) } };
  };
  const rpcPreflightAvailable = typeof sdk?.rpc?.preflightPayment === "function";
  return {
    schema: "stellar-gatecheck/benchmark@2",
    generatedAt: generatedAt || new Date().toISOString(),
    reproducibility: { packageVersion: VERSION,
      nodeVersion: nodeVersion || null,
      command: "npm run benchmark:v2",
      sdkVersion: sdkVersion || benchmark.sdkVersion || null,
      sourceBenchmarkGeneratedAt: benchmark.generatedAt || null,
      mockRunAt: benchmark.mockRunAt || null,
      testnetRunAt: benchmark.testnetRunAt || null,
      testnetPreserved: !!benchmark.testnetPreserved,
      note: "Sections keep their original run dates; do not combine across dates without labelling." },
    mockFixtures: { provenance: "designed rows vs in-memory mock Horizon fixtures; ground truth = protocol result-code semantics, not a live attempt",
      runAt: benchmark.mockRunAt || null, ...section("mock") },
    testnetGroundTruth: { provenance: "real testnet payment attempts; verdict computed before each attempt",
      runAt: benchmark.testnetRunAt || null, preserved: !!benchmark.testnetPreserved,
      ...section("testnet"),
      sdkMemoGuardBaseline: (() => { const rs = rows.filter((r) => r.evidence === "testnet" && r.sdkMemoGuardDetected !== null && r.sdkMemoGuardDetected !== undefined);
        return { ...confusion(rs, (r) => !!r.sdkBuildDetected || r.sdkMemoGuardDetected === true),
          note: "sdkBuild + Horizon checkMemoRequired; testnet rows only" }; })() },
    mainnetObservational: { provenance: "observed mainnet failures classified after the fact; NOT a detection benchmark, no counterfactual",
      sampleSize: failures?.analysis?.sampleSize ?? null,
      scannedTransactions: failures?.analysis?.provenance?.transactionsScanned ?? null,
      failedTransactions: failures?.analysis?.provenance?.failedTransactions ?? null,
      ledgerRange: failures?.analysis?.provenance?.ledgerRange ?? null,
      collectedAt: failures?.analysis?.provenance?.collectedAt ?? null,
      provenanceNote: failures?.analysis?.provenance?.method ?? null,
      byCode: failures?.analysis?.byCode ?? [],
      gatecheckDetectableSharePct: failures?.analysis?.gatecheckDetectable?.sharePct
        ?? failures?.analysis?.gatecheckDetectableSharePct ?? null },
    rpcPreflightBaseline: rpcPreflightAvailable
      ? { available: true, note: "rpc.preflightPayment exported by installed SDK; run scripts/benchmark.mjs to measure it" }
      : { available: false,
          note: "rpc.preflightPayment is documented by the official SDK but NOT exported by the installed SDK version; no baseline numbers are claimed until it can be measured." },
    providerConsistency: benchmark.providerConsistency || null,
    limitations: [
      "Mock ground truth is designed protocol semantics, not live attempts.",
      "Testnet rows may be preserved from an earlier run date (see reproducibility).",
      "Mainnet observational data cannot prove prevention; it classifies failures that already happened.",
      "Provider request counts are null where the source run did not record them.",
    ],
  };
}
