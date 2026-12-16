// Heuristic anomaly scan over a batch of pre-flight verdicts.
//
// EXPLICITLY HEURISTIC. This module compares observed batch patterns
// against stated assumption thresholds and, when supplied, against the
// recorded historical failure sample (src/failure-intelligence.js). It
// does NOT output a calibrated probability, a fraud verdict, or a
// failure forecast: no labelled outcome data exists here to calibrate
// against, so any number like "73% likely anomalous" would be invented.
// Every signal carries the threshold it tripped and labels that
// threshold an assumption, so an operator can disagree with it.
//
// Pure functions over verdict objects. No network, no keys, no state.
import { toStroops } from "./core.js";
import { analyzeFailures } from "./failure-intelligence.js";

// All thresholds are operator-tunable ASSUMPTIONS chosen for triage,
// not values fitted to labelled data. `basis` says so per threshold so
// consumers cannot mistake them for measured cut-offs.
export const DEFAULT_ANOMALY_THRESHOLDS = Object.freeze({
  // Share of rows whose verdict is WILL_FAIL.
  willFailShare: { value: 0.3, basis: "assumption: a healthy disbursement batch rarely fails pre-flight on a third of its rows; not fitted to labelled batches" },
  // Share of rows pointing at the single most common destination.
  destinationConcentrationShare: { value: 0.5, basis: "assumption: half a batch to one destination deserves a second look (legitimate for e.g. treasury sweeps); not fitted" },
  // Amount / median-amount ratio within one asset group.
  amountOutlierFactor: { value: 10, basis: "assumption: an order of magnitude above the batch median is worth eyeballing for a decimal slip; not fitted" },
  // Batch failure-code share / historical failure-code share.
  historicalShareRatio: { value: 3, basis: "assumption: a failure class three times its recorded historical share suggests a systematic cause; historical sample is descriptive, not a population rate" },
  // Share of destinations absent from an operator-supplied known list.
  unknownDestinationShare: { value: 0.5, basis: "assumption: half a batch going to never-seen destinations deserves review; only evaluated when the operator supplies a known-destination list" },
  // Exact duplicate rows (same destination+asset+amount+memo).
  duplicateRows: { value: 2, basis: "assumption: Stellar has no payment idempotency, so even one exact repeat can double-pay; threshold is the repeat count, minimum meaningful value is 2" },
});

function resolveThresholds(overrides = {}) {
  const out = {};
  for (const [key, def] of Object.entries(DEFAULT_ANOMALY_THRESHOLDS)) {
    const raw = overrides[key];
    if (raw === undefined) { out[key] = { ...def, source: "default_assumption" }; continue; }
    const value = typeof raw === "object" && raw !== null ? raw.value : raw;
    if (!Number.isFinite(value) || value <= 0)
      throw new RangeError(`anomaly threshold "${key}" must be a positive finite number, got ${JSON.stringify(raw)}`);
    out[key] = { value, basis: def.basis, source: "operator_override" };
  }
  return out;
}

const share = (count, total) => (total ? count / total : 0);
const pct = (x) => +(100 * x).toFixed(1);
// watch = at least 70% of the way to the flag threshold. That 0.7 is
// itself an assumption, stated in the output limitations.
const severityFor = (observed, threshold) =>
  observed >= threshold ? "flag" : observed >= 0.7 * threshold ? "watch" : null;

function medianStroops(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2n;
}

// Historical basis accepts either an analyzeFailures() result or raw
// classified records (sanitized inside analyzeFailures). Returns null
// when no usable historical sample was supplied — the scan then runs
// on batch-internal signals only and says so.
function historicalBasis(historical) {
  if (!historical) return null;
  const analysis = Array.isArray(historical) ? analyzeFailures(historical) : historical;
  if (!analysis || !Array.isArray(analysis.byCode) || !analysis.sampleSize) return null;
  return analysis;
}

// results: preflight verdicts ({status, findings:[{code,severity}],
// input:{destination, amount, assetCode, assetIssuer, memo}}).
// opts: { thresholds, historical, knownDestinations, now }
export function scanBatchAnomalies(results, opts = {}) {
  if (!Array.isArray(results)) throw new TypeError("scanBatchAnomalies: results must be an array of verdicts");
  const thresholds = resolveThresholds(opts.thresholds || {});
  const history = historicalBasis(opts.historical);
  const n = results.length;
  const signals = [];
  const checksEvaluated = [];
  const push = (signal) => { if (signal.severity) signals.push(signal); };

  // 1. WILL_FAIL concentration.
  checksEvaluated.push("will_fail_concentration");
  const willFailRows = results.map((r, i) => (r.status === "WILL_FAIL" ? i + 1 : null)).filter(Boolean);
  if (n >= 4 && willFailRows.length >= 2) {
    const observed = share(willFailRows.length, n);
    push({ code: "will_fail_concentration", severity: severityFor(observed, thresholds.willFailShare.value),
      observed: { willFailRows: willFailRows.length, rows: n, sharePct: pct(observed) },
      threshold: thresholds.willFailShare, rows: willFailRows,
      explanation: `${willFailRows.length}/${n} rows (${pct(observed)}%) will fail as-is. A concentration this size usually has one systematic cause (wrong issuer, unfunded sender, missing trustlines) rather than independent row errors.` });
  }

  // 2. Destination concentration.
  checksEvaluated.push("destination_concentration");
  const byDestination = new Map();
  results.forEach((r, i) => {
    const d = r.input?.destination;
    if (!d) return;
    if (!byDestination.has(d)) byDestination.set(d, []);
    byDestination.get(d).push(i + 1);
  });
  if (n >= 4 && byDestination.size) {
    const [topDestination, topRows] = [...byDestination.entries()].sort((a, b) => b[1].length - a[1].length)[0];
    const observed = share(topRows.length, n);
    if (topRows.length >= 3) push({ code: "destination_concentration",
      severity: severityFor(observed, thresholds.destinationConcentrationShare.value),
      observed: { destination: topDestination, rowsToDestination: topRows.length, rows: n, sharePct: pct(observed) },
      threshold: thresholds.destinationConcentrationShare, rows: topRows,
      explanation: `${topRows.length}/${n} rows (${pct(observed)}%) pay one destination. Legitimate for treasury sweeps; suspicious for a recipient disbursement list (possible paste error).` });
  }

  // 3. Exact duplicate rows (double-pay risk; no on-chain idempotency).
  checksEvaluated.push("duplicate_rows");
  const byExactRow = new Map();
  results.forEach((r, i) => {
    const inp = r.input || {};
    if (!inp.destination) return;
    const key = [inp.destination, inp.assetCode || "XLM", inp.assetIssuer || "",
      String(toStroops(inp.amount) ?? inp.amount ?? ""), inp.memo || ""].join("|");
    if (!byExactRow.has(key)) byExactRow.set(key, []);
    byExactRow.get(key).push(i + 1);
  });
  for (const rows of byExactRow.values()) {
    if (rows.length >= Math.max(2, thresholds.duplicateRows.value)) {
      const inp = results[rows[0] - 1].input;
      push({ code: "duplicate_rows", severity: "flag",
        observed: { repeats: rows.length, destination: inp.destination,
          assetCode: inp.assetCode || "XLM", amount: inp.amount ?? null },
        threshold: thresholds.duplicateRows, rows,
        explanation: `Rows ${rows.join(", ")} are exact duplicates (destination+asset+amount+memo). Both can succeed on-chain; confirm the repeat is intended before signing.` });
    }
  }

  // 4. Amount outliers within an asset group (decimal-slip pattern).
  checksEvaluated.push("amount_outlier");
  const byAsset = new Map();
  results.forEach((r, i) => {
    const amount = toStroops(r.input?.amount);
    if (amount === null || amount <= 0n) return;
    const key = `${r.input?.assetCode || "XLM"}|${r.input?.assetIssuer || ""}`;
    if (!byAsset.has(key)) byAsset.set(key, []);
    byAsset.get(key).push({ row: i + 1, amount });
  });
  for (const [assetKey, entries] of byAsset) {
    if (entries.length < 4) continue;
    const median = medianStroops(entries.map((e) => e.amount));
    if (!median || median <= 0n) continue;
    for (const e of entries) {
      const ratio = Number(e.amount) / Number(median);
      const severity = severityFor(ratio, thresholds.amountOutlierFactor.value);
      if (severity) push({ code: "amount_outlier", severity,
        observed: { asset: assetKey.split("|")[0], amountStroops: String(e.amount),
          medianStroops: String(median), ratioToMedian: +ratio.toFixed(2), groupRows: entries.length },
        threshold: thresholds.amountOutlierFactor, rows: [e.row],
        explanation: `Row ${e.row} is ${ratio.toFixed(1)}x the median ${assetKey.split("|")[0]} amount in this batch. Check for a decimal-place or unit slip before signing.` });
    }
  }

  // 5. Look-alike asset findings already proven by the verdict layer.
  checksEvaluated.push("lookalike_asset_present");
  const lookalikeRows = results.map((r, i) =>
    (r.findings || []).some((f) => String(f.code).startsWith("lookalike")) ? i + 1 : null).filter(Boolean);
  if (lookalikeRows.length) push({ code: "lookalike_asset_present", severity: "flag",
    observed: { rows: lookalikeRows.length },
    threshold: { value: 1, basis: "deterministic verdict finding, not a statistical threshold", source: "verdict_finding" },
    rows: lookalikeRows,
    explanation: `Rows ${lookalikeRows.join(", ")} carry look-alike issuer/native findings from pre-flight. One such row in a batch often means the whole asset column was pasted from an untrusted source.` });

  // 6. Unknown destinations vs an operator-supplied known list.
  if (Array.isArray(opts.knownDestinations)) {
    checksEvaluated.push("unknown_destination_share");
    const known = new Set(opts.knownDestinations);
    const unknownRows = results.map((r, i) =>
      r.input?.destination && !known.has(r.input.destination) ? i + 1 : null).filter(Boolean);
    const withDestination = results.filter((r) => r.input?.destination).length;
    if (withDestination >= 4 && unknownRows.length >= 3) {
      const observed = share(unknownRows.length, withDestination);
      push({ code: "unknown_destination_share",
        severity: severityFor(observed, thresholds.unknownDestinationShare.value),
        observed: { unknownRows: unknownRows.length, rowsWithDestination: withDestination,
          knownListSize: known.size, sharePct: pct(observed) },
        threshold: thresholds.unknownDestinationShare, rows: unknownRows,
        explanation: `${unknownRows.length}/${withDestination} destinations are absent from the operator's known list (${known.size} entries). Expected for a first payout to new recipients; review if this batch should have gone to known accounts.` });
    }
  }

  // 7. Failure-class mix vs the recorded historical sample. Both sides
  // are shares OF FAILURES (batch failing rows vs sampled classified
  // failures) so the denominators at least describe the same kind of
  // thing; it is still a descriptive comparison, not a rate model.
  if (history) {
    checksEvaluated.push("historical_failure_mix");
    const failing = results.filter((r) => (r.findings || []).some((f) => f.severity === "fail"));
    if (failing.length >= 3) {
      const batchByCode = {};
      for (const r of failing)
        for (const code of new Set(r.findings.filter((f) => f.severity === "fail").map((f) => f.code)))
          batchByCode[code] = (batchByCode[code] || 0) + 1;
      for (const [code, count] of Object.entries(batchByCode)) {
        if (count < 3) continue;
        const batchSharePct = pct(share(count, failing.length));
        const hit = history.byCode.find((b) => b.code === code);
        if (!hit) {
          push({ code: "failure_class_absent_from_history", severity: "watch",
            observed: { failureCode: code, batchFailingRows: count, failingRows: failing.length,
              batchShareOfFailuresPct: batchSharePct, historicalSampleSize: history.sampleSize },
            threshold: thresholds.historicalShareRatio, rows: [],
            explanation: `${code} appears on ${count}/${failing.length} failing rows but never in the ${history.sampleSize}-record historical sample. Either a new failure mode or a batch-specific misconfiguration.` });
          continue;
        }
        const ratio = hit.sharePct > 0 ? batchSharePct / hit.sharePct : Infinity;
        const severity = severityFor(ratio, thresholds.historicalShareRatio.value);
        if (severity) push({ code: "failure_class_concentration_vs_history", severity,
          observed: { failureCode: code, batchFailingRows: count, failingRows: failing.length,
            batchShareOfFailuresPct: batchSharePct, historicalSharePct: hit.sharePct,
            historicalCount: hit.count, historicalSampleSize: history.sampleSize,
            ratio: +ratio.toFixed(2) },
          threshold: thresholds.historicalShareRatio, rows: [],
          explanation: `${code} is ${batchSharePct}% of this batch's failing rows vs ${hit.sharePct}% of ${history.sampleSize} recorded historical failures (${ratio.toFixed(1)}x). A skewed mix points at one systematic cause in this batch rather than background failure noise.` });
      }
    }
  }

  const order = { flag: 0, watch: 1 };
  signals.sort((a, b) => order[a.severity] - order[b.severity] || a.code.localeCompare(b.code));
  return {
    kind: "heuristic_anomaly_scan",
    label: "HEURISTIC triage signals against stated assumption thresholds. Not a calibrated probability, not a fraud or failure prediction.",
    calibrated: false,
    rows: n,
    signals,
    summary: {
      flags: signals.filter((s) => s.severity === "flag").length,
      watches: signals.filter((s) => s.severity === "watch").length,
      checksEvaluated,
    },
    thresholdsUsed: thresholds,
    historicalBasis: history
      ? { sampleSize: history.sampleSize,
          note: "Recorded classified-failure sample (descriptive). Shares describe that sample only; the sample is not a population census and bot/DEX traffic dominates mainnet failure data." }
      : null,
    limitations: [
      "No calibrated probability is produced: there is no labelled outcome set here to calibrate against, and inventing one would be false precision.",
      "Thresholds are assumptions for operator triage (see thresholdsUsed[].basis); legitimate batches can trip them (treasury sweeps, first payouts, one large legitimate payment).",
      "'watch' means an observed value reached 70% of its flag threshold — that 70% is also an assumption.",
      "Signals describe this batch only. They do not predict whether any individual payment will succeed; the per-row verdict does that.",
      history ? "Historical comparison uses share-of-failures on both sides; small failing-row counts make the batch share unstable."
        : "No historical sample supplied: historical failure-mix check was not evaluated.",
    ],
    generatedAt: (opts.now ? new Date(opts.now) : new Date()).toISOString(),
  };
}
