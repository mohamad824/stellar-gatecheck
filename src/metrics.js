// P3 metrics: computed ONLY from recorded data files / supplied rows.
// Anything not recorded is null with a note — never estimated silently.
export function confusionMetrics(rows, { expectedKey = "expected",
    verdictKey = "verdict", positive = ["WILL_FAIL", "RISKY"] } = {}) {
  let tp = 0, fp = 0, tn = 0, fn = 0, exact = 0;
  for (const r of rows) {
    const expPos = positive.includes(r[expectedKey]);
    const predPos = positive.includes(r[verdictKey]);
    if (expPos && predPos) tp++; else if (!expPos && predPos) fp++;
    else if (!expPos && !predPos) tn++; else fn++;
    if (r[expectedKey] === r[verdictKey]) exact++;
  }
  const n = rows.length, div = (a, b) => b ? +(a / b).toFixed(4) : null;
  return { n, tp, fp, tn, fn, accuracy: div(tp + tn, n),
    exactVerdictMatch: div(exact, n), precision: div(tp, tp + fp),
    recall: div(tp, tp + fn), falsePositiveRate: div(fp, fp + tn),
    falseNegativeRate: div(fn, fn + tp) };
}
export function latencyMetrics(valuesMs) {
  const v = valuesMs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return { n: 0, medianMs: null, p95Ms: null, meanMs: null,
    minMs: null, maxMs: null, throughputRowsPerSecSerial: null };
  const sum = v.reduce((s, x) => s + x, 0);
  const pct = (q) => v[Math.min(v.length - 1, Math.floor(q * v.length))];
  const mid = Math.floor(v.length / 2);
  const median = v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
  return { n: v.length, medianMs: +median.toFixed(3),
    p95Ms: +pct(0.95).toFixed(3), meanMs: +(sum / v.length).toFixed(3),
    minMs: v[0], maxMs: v[v.length - 1],
    // Serial-equivalent: rows divided by summed per-row latency. Batch
    // concurrency makes real wall-clock throughput higher; labelled.
    throughputRowsPerSecSerial: sum > 0 ? +(1000 * v.length / sum).toFixed(2) : null };
}
export function benchmarkMetrics(benchmark, repairValidation, claimableValidation) {
  const rows = benchmark?.rows || [];
  const byEvidence = {};
  for (const ev of [...new Set(rows.map((r) => r.evidence))]) {
    const sub = rows.filter((r) => r.evidence === ev);
    byEvidence[ev] = { rows: sub.length, confusion: confusionMetrics(sub),
      latency: latencyMetrics(sub.map((r) => r.gatecheckLatencyMs)) };
  }
  const repair = repairValidation ? { passed: repairValidation.passed,
    total: repairValidation.total,
    correctness: repairValidation.total
      ? +(repairValidation.passed / repairValidation.total).toFixed(4) : null,
    ranAt: repairValidation.ranAt, network: repairValidation.network } : null;
  const claimable = claimableValidation ? { passed: claimableValidation.passed,
    total: claimableValidation.total, ranAt: claimableValidation.ranAt } : null;
  return { schema: "stellar-gatecheck/metrics@1",
    generatedAt: new Date().toISOString(),
    source: { benchmarkGeneratedAt: benchmark?.generatedAt || null,
      mockRunAt: benchmark?.mockRunAt || null,
      testnetRunAt: benchmark?.testnetRunAt || null,
      testnetPreserved: benchmark?.testnetPreserved ?? null,
      sdkVersion: benchmark?.sdkVersion || null },
    overall: { rows: rows.length, confusion: confusionMetrics(rows),
      latency: latencyMetrics(rows.map((r) => r.gatecheckLatencyMs)) },
    byEvidence,
    requestCount: { recorded: rows.some((r) => r.requestCount != null),
      total: rows.some((r) => r.requestCount != null)
        ? rows.reduce((s, r) => s + (r.requestCount || 0), 0) : null,
      note: "Per-row provider request counts were not recorded in this benchmark run; HorizonProvider.statsSnapshot() now records requests/cacheHits/retries/errors for future runs. No count is invented here." },
    repairCorrectness: repair, claimableCorrectness: claimable,
    rpcPreflightPayment: {
      note: "Official SDK docs document rpc.preflightPayment(server, request), an advisory classic-payment check. It is NOT exported by @stellar/stellar-sdk 17.5.0 (installed version at audit), so it is not yet a benchmark baseline. Do not claim the SDK has no classic-payment gatecheck.",
      inBaseline: false },
    limitations: ["Mock rows are designed fixtures; testnet rows preserved from their run date (see source).",
      "Latency is single-run wall clock on the benchmark machine, not a guarantee.",
      "Throughput is serial-equivalent from summed per-row latency."] };
}
