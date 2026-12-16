// Fee optimization ADVISORY from Horizon fee_stats (mode / p90) plus a
// surge read. This module recommends; it never bids, signs, or submits.
//
// The final fee belongs to the wallet/signer: only the signer knows its
// urgency, its fee cap policy, and the exact moment of submission, and
// fee_stats goes stale within ledgers. Advice here is a labelled range
// with rationale so the wallet can choose — including choosing to
// ignore it. Inclusion is never guaranteed by any tier: under surge
// pricing Stellar admits transactions by fee-per-operation against a
// capacity the advice cannot see in advance.
//
// Unreadable or malformed fee data yields status "unavailable" with NO
// invented recommendation (same fail-closed rule as the verdict layer:
// no default fee is ever guessed).
import { fmtStroops } from "./core.js";
import { validateFeeEstimate, parseStroopsInt } from "./provider.js";

export const PROTOCOL_MIN_FEE_STROOPS = 100; // per operation
export const MAX_OPERATIONS_PER_TX = 100;
// Sanity ceiling: 1 XLM per operation is already orders of magnitude
// above any observed inclusion fee. A cap or fee_stats percentile
// above this is a fat-finger / hostile-data signal, not a bid: the
// operator cap is refused, fee data above it recommends nothing.
// (Assumption ceiling for advice only; the wallet may still choose
// any fee outside this module.)
export const MAX_SANE_FEE_PER_OP_STROOPS = 10_000_000;

// Surge cut-offs are ASSUMPTIONS for labelling, stated in every result.
export const SURGE_ASSUMPTIONS = Object.freeze({
  elevatedRatio: 2, // p90 >= 2x mode
  surgeRatio: 5, // p90 >= 5x mode
  elevatedCapacityUsage: 0.7, // ledger_capacity_usage
  surgeCapacityUsage: 0.9,
  priorityMultiplier: 1.5, // priority tier when no valid p99 is reported
  basis: "assumption thresholds for labelling congestion; not fitted to inclusion outcomes",
});

function parseCapacityUsage(raw) {
  if (raw === undefined || raw === null) return { value: null, malformed: false };
  const v = typeof raw === "string" ? Number(raw) : raw;
  if (!Number.isFinite(v) || v < 0 || v > 1) return { value: null, malformed: true };
  return { value: v, malformed: false };
}

function parseOptionalPercentile(raw, floorStroops) {
  const v = parseStroopsInt(raw);
  // A percentile below p90 contradicts the distribution, and one
  // above the sanity ceiling is hostile/fat-fingered data; treat
  // both as malformed optional data and ignore rather than pricing
  // off them.
  if (v === null || v < floorStroops || v > MAX_SANE_FEE_PER_OP_STROOPS)
    return null;
  return v;
}

// Accepts Horizon fee_stats JSON ({fee_charged:{mode,p90,p95,p99,max},
// ledger_capacity_usage, last_ledger_base_fee}) or a provider fee
// estimate ({modeStroops, p90Stroops, malformed, source}).
// opts: { operationCount=1, urgency="standard"|"economy"|"priority",
//         maxFeePerOpStroops, feeStatsAgeSeconds, now }
export function feeAdvice(feeStats, opts = {}) {
  const operationCount = opts.operationCount ?? 1;
  if (!Number.isSafeInteger(operationCount) || operationCount < 1 || operationCount > MAX_OPERATIONS_PER_TX)
    throw new RangeError(`operationCount must be an integer 1..${MAX_OPERATIONS_PER_TX}, got ${JSON.stringify(opts.operationCount)}`);
  const urgency = opts.urgency ?? "standard";
  if (!["economy", "standard", "priority"].includes(urgency))
    throw new RangeError(`urgency must be economy|standard|priority, got ${JSON.stringify(opts.urgency)}`);
  const cap = opts.maxFeePerOpStroops ?? null;
  if (cap !== null && (!Number.isSafeInteger(cap) ||
      cap < PROTOCOL_MIN_FEE_STROOPS || cap > MAX_SANE_FEE_PER_OP_STROOPS))
    throw new RangeError(`maxFeePerOpStroops must be an integer ${PROTOCOL_MIN_FEE_STROOPS}..${MAX_SANE_FEE_PER_OP_STROOPS} stroops/op (protocol minimum .. sanity ceiling of 1 XLM/op), got ${JSON.stringify(opts.maxFeePerOpStroops)}`);

  const base = {
    kind: "fee_advice",
    advisory: true,
    finalFeeOwner: "wallet/signer — this advice does not bid, sign, or submit, and the signer may choose any fee",
    operationCount, urgency,
    surgeAssumptions: SURGE_ASSUMPTIONS,
    generatedAt: (opts.now ? new Date(opts.now) : new Date()).toISOString(),
  };
  const unavailable = (reason) => ({ ...base, status: "unavailable",
    recommendedFeePerOpStroops: null, tiers: null, surge: null,
    reason, limitations: LIMITATIONS });

  if (!feeStats || typeof feeStats !== "object" || Array.isArray(feeStats))
    return unavailable("no fee_stats supplied; no fee is recommended rather than guessing a default");

  let mode, p90, source, p95 = null, p99 = null, capacity = { value: null, malformed: false };
  if (feeStats.fee_charged && typeof feeStats.fee_charged === "object") {
    const fc = feeStats.fee_charged;
    const validated = validateFeeEstimate(fc.mode, fc.p90, "Horizon fee_stats fee_charged");
    if (validated.malformed)
      return unavailable("fee_stats fee_charged mode/p90 is malformed (missing, negative, fractional, below protocol minimum, or p90 < mode); no fee is recommended from malformed data");
    ({ modeStroops: mode, p90Stroops: p90, source } = validated);
    p95 = parseOptionalPercentile(fc.p95, p90);
    p99 = parseOptionalPercentile(fc.p99, p90);
    capacity = parseCapacityUsage(feeStats.ledger_capacity_usage);
  } else if ("modeStroops" in feeStats || "p90Stroops" in feeStats || feeStats.malformed) {
    if (feeStats.malformed)
      return unavailable("provider fee estimate is flagged malformed; no fee is recommended from malformed data");
    const validated = validateFeeEstimate(feeStats.modeStroops, feeStats.p90Stroops,
      feeStats.source || "provider fee estimate");
    if (validated.malformed)
      return unavailable("provider fee estimate mode/p90 is malformed; no fee is recommended from malformed data");
    ({ modeStroops: mode, p90Stroops: p90, source } = validated);
  } else {
    return unavailable("input is neither Horizon fee_stats JSON nor a provider fee estimate; no fee is recommended");
  }

  // A distribution below the protocol minimum cannot be real
  // fee_charged data; advice refuses it even though the verdict
  // layer can still apply the minimum fee as a floor.
  if (mode < PROTOCOL_MIN_FEE_STROOPS || p90 < PROTOCOL_MIN_FEE_STROOPS)
    return unavailable("fee data mode/p90 is below the 100-stroop protocol minimum; no fee is recommended from implausible data");
  if (mode > MAX_SANE_FEE_PER_OP_STROOPS || p90 > MAX_SANE_FEE_PER_OP_STROOPS)
    return unavailable(`fee data mode/p90 (${mode}/${p90} stroops/op) exceeds the sanity ceiling of ${MAX_SANE_FEE_PER_OP_STROOPS} stroops/op (1 XLM/op); refusing to recommend a fee from implausible data`);
  const ratio = p90 / mode;
  const capUsage = capacity.value;
  const surgeLevel =
    ratio >= SURGE_ASSUMPTIONS.surgeRatio || (capUsage !== null && capUsage >= SURGE_ASSUMPTIONS.surgeCapacityUsage)
      ? "surge"
      : ratio >= SURGE_ASSUMPTIONS.elevatedRatio || (capUsage !== null && capUsage >= SURGE_ASSUMPTIONS.elevatedCapacityUsage)
        ? "elevated" : "normal";

  const tier = (feePerOpStroops, rationale) => ({
    feePerOpStroops,
    feePerOpXlm: fmtStroops(BigInt(feePerOpStroops)),
    totalFeeStroops: feePerOpStroops * operationCount,
    totalFeeXlm: fmtStroops(BigInt(feePerOpStroops) * BigInt(operationCount)),
    rationale,
  });
  const priorityFee = p99 !== null ? p99
    : surgeLevel === "normal" ? p90
    : Math.ceil(p90 * SURGE_ASSUMPTIONS.priorityMultiplier);
  const tiers = {
    economy: tier(mode, surgeLevel === "normal"
      ? "mode fee: the most common fee charged recently; at normal congestion this is what inclusion actually cost"
      : "mode fee: cheapest recent inclusion price, but under elevated/surge congestion a mode bid can wait several ledgers or expire with its timebounds"),
    standard: tier(p90, "p90 fee: 90% of recently charged fees were at or below this; the balanced default when the payment should land promptly"),
    priority: tier(priorityFee, p99 !== null
      ? "p99 fee from fee_stats: near the top of recently charged fees, for time-critical submission"
      : surgeLevel === "normal"
        ? "same as standard: at normal congestion bidding above p90 buys no observable inclusion advantage"
        : `p90 x ${SURGE_ASSUMPTIONS.priorityMultiplier} (assumption multiplier; fee_stats reported no valid p99): headroom above p90 while surge pricing is active`),
  };
  const recommended = tiers[urgency];

  const warnings = [];
  if (capacity.malformed)
    warnings.push("ledger_capacity_usage was present but malformed and was ignored; surge level rests on the p90/mode ratio only");
  if (Number.isFinite(opts.feeStatsAgeSeconds) && opts.feeStatsAgeSeconds > 60)
    warnings.push(`fee_stats is ${Math.round(opts.feeStatsAgeSeconds)}s old (assumption limit 60s): re-read fee_stats immediately before signing; congestion can change within ledgers`);
  if (surgeLevel === "surge")
    warnings.push("surge pricing appears active: a low bid may not be admitted until congestion clears; consider delaying non-urgent payments instead of overbidding");
  let exceedsCap = false, cappedAlternative = null;
  if (cap !== null && recommended.feePerOpStroops > cap) {
    exceedsCap = true;
    cappedAlternative = tier(cap, "operator fee cap; below the recommended tier, so inclusion may be slower under current congestion");
    warnings.push(`recommended ${urgency} fee ${recommended.feePerOpStroops} stroops/op exceeds the operator cap ${cap} stroops/op; the cap is reported, not silently applied — the wallet decides`);
  }

  return { ...base, status: "ok", source,
    observed: { modeStroops: mode, p90Stroops: p90, p95Stroops: p95, p99Stroops: p99,
      p90ToModeRatio: +ratio.toFixed(2), ledgerCapacityUsage: capUsage },
    surge: { level: surgeLevel,
      basis: `p90/mode ratio ${ratio.toFixed(2)}${capUsage !== null ? `, ledger capacity usage ${capUsage}` : ", capacity usage not reported"}; cut-offs are assumptions (see surgeAssumptions)` },
    tiers,
    recommendedFeePerOpStroops: recommended.feePerOpStroops,
    recommendedTotalFeeStroops: recommended.totalFeeStroops,
    recommendedTotalFeeXlm: recommended.totalFeeXlm,
    exceedsCap, cappedAlternative, warnings,
    limitations: LIMITATIONS };
}

const LIMITATIONS = [
  "Advisory only: the final fee belongs to the wallet/signer. This module does not bid, sign, or submit.",
  "No tier guarantees inclusion or a landing ledger; under surge pricing admission depends on competing bids and ledger capacity at submission time.",
  "fee_stats describes recent ledgers and goes stale quickly; re-read it immediately before signing.",
  "Surge labels and the priority multiplier are stated assumptions, not values fitted to inclusion outcomes.",
  "Soroban resource fees are out of scope: this prices classic operation inclusion fees only.",
];

// Provider convenience: prefer raw fee_stats (full percentiles +
// capacity) when the provider exposes it, else the normalized estimate.
// Provider failure is reported as unavailable advice, never thrown as
// a guessed fee and never silently swallowed into a default.
export async function feeAdviceFromProvider(provider, opts = {}) {
  if (!provider || (typeof provider.feeStats !== "function" && typeof provider.getFeeEstimate !== "function"))
    throw new TypeError("feeAdviceFromProvider: provider must expose feeStats() or getFeeEstimate()");
  try {
    if (typeof provider.feeStats === "function") {
      const raw = await provider.feeStats();
      if (raw) return feeAdvice(raw, opts);
    }
    const estimate = await provider.getFeeEstimate();
    return feeAdvice(estimate, opts);
  } catch (e) {
    return { ...feeAdvice(null, opts),
      reason: `fee data could not be read from the provider (${e.code || e.name || "error"}: ${e.message || e}); no fee is recommended rather than guessing a default` };
  }
}
