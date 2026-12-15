// Cost-saving simulation. HONEST MODEL, NOT PROVEN SAVINGS: every input is
// an explicit assumption; outputs are arithmetic on those assumptions.
// Measured anchors (Dec 2026, stated with their bias):
// - Mainnet sample: 8/4,981 Payment ops failed with recipient-readiness
//   codes (0.161%) in bot-dominated traffic; failures prevented off-chain
//   by wallets/SDKs never reach the ledger, so this is a floor, not a rate
//   for disbursement batches to new recipients.
// - SDP documents op_no_trust/op_no_destination failures retried manually
//   by operators; SDP Q3 2026 volume $4.5M / 13,484 payments (~147/day).
// - stellar-batch-pay issue #283 illustrates 5/100 problematic recipients
//   (maintainer illustration, not user data) -> used only as a labelled
//   illustrative scenario.
export const SAVINGS_PRESETS = {
  measured_sample_floor: { failureRate: 0.00161, label: "Measured mainnet sample floor (0.161% of Payment ops; bot-dominated, off-chain-prevented failures invisible)" },
  sdp_operator_illustrative: { failureRate: 0.05, label: "Illustrative SDP-operator scenario (5% problematic recipients, from batch-pay issue illustration — NOT measured)" },
  new_recipient_batch: { failureRate: 0.10, label: "Illustrative new-recipient batch scenario (10% assumed; first-time recipients without trustlines)" },
};
export function simulateSavings(opts = {}) {
  const paymentsPerBatch = num(opts.paymentsPerBatch, 100);
  const batchesPerMonth = num(opts.batchesPerMonth, 4);
  // Monthly volume may be given directly (paymentsPerMonth); when present it
  // overrides paymentsPerBatch x batchesPerMonth. Batch size still matters
  // for the per-batch expectation below.
  const monthlyVolumeOverride = opts.paymentsPerMonth !== undefined ? num(opts.paymentsPerMonth, 0) : null;
  const preset = SAVINGS_PRESETS[opts.preset] || null;
  const failureRate = clamp01(opts.failureRate !== undefined ? num(opts.failureRate, 0) : preset ? preset.failureRate : SAVINGS_PRESETS.measured_sample_floor.failureRate);
  const preventionRate = clamp01(num(opts.preventionRate, 0.9)); // share of failures pre-flight catches/repairs before send (assumption)
  const retryMinutesPerFailure = num(opts.retryMinutesPerFailure, 15); // manual retry/support handling (assumption)
  const operatorCostPerHourUsd = num(opts.operatorCostPerHourUsd, 25);
  const feePerFailedTxXlm = num(opts.feePerFailedTxXlm, 0.00001); // base fee 100 stroops; failed tx still pays fee
  const xlmPriceUsd = num(opts.xlmPriceUsd, 0); // 0 = do not monetize fees
  const paymentsPerMonth = monthlyVolumeOverride !== null ? monthlyVolumeOverride : paymentsPerBatch * batchesPerMonth;
  // All-in cost of ONE failed payment (support, re-issue, delay, goodwill).
  // If the caller does not state it, derive it from recovery time x operator
  // cost only, and label that derivation in the output assumptions.
  const derivedCostPerFailureUsd = retryMinutesPerFailure / 60 * operatorCostPerHourUsd;
  const costPerFailureUsd = opts.costPerFailureUsd !== undefined ? num(opts.costPerFailureUsd, 0) : derivedCostPerFailureUsd;
  const costPerFailureSource = opts.costPerFailureUsd !== undefined ? "caller-supplied assumption" : "derived: recovery minutes x operator cost/hour (excludes support/goodwill/delay costs)";
  const expectedFailures = paymentsPerMonth * failureRate;
  const failuresAvoided = expectedFailures * preventionRate;
  const retryHoursSaved = failuresAvoided * retryMinutesPerFailure / 60;
  const operatorCostSavedUsd = retryHoursSaved * operatorCostPerHourUsd;
  const feesSavedXlm = failuresAvoided * feePerFailedTxXlm;
  const residualFailures = expectedFailures - failuresAvoided;
  const expectedLossUsd = expectedFailures * costPerFailureUsd;
  const residualLossUsd = residualFailures * costPerFailureUsd;
  const lossAvoidedUsd = failuresAvoided * costPerFailureUsd;
  const totalRecoveryHours = expectedFailures * retryMinutesPerFailure / 60;
  const residualRecoveryHours = residualFailures * retryMinutesPerFailure / 60;
  const feesSavedUsd = xlmPriceUsd ? feesSavedXlm * xlmPriceUsd : null;
  // Headline saving = avoided all-in failure cost + monetized fees (fees only
  // when an XLM price assumption is supplied; otherwise null, never invented).
  const totalSavingsUsd = lossAvoidedUsd + (feesSavedUsd || 0);
  return {
    kind: "simulation_not_proven_savings",
    disclaimer: "Simulation on stated assumptions only. No saving is proven; measure your own failure rate and retry handling time before quoting any figure.",
    preset: preset ? preset.label : (opts.failureRate !== undefined ? "custom failureRate" : SAVINGS_PRESETS.measured_sample_floor.label),
    assumptions: { paymentsPerBatch, batchesPerMonth, paymentsPerMonth, monthlyVolumeSource: monthlyVolumeOverride !== null ? "caller-supplied monthly volume" : "paymentsPerBatch x batchesPerMonth", failureRate, preventionRate, retryMinutesPerFailure, recoveryMinutesPerFailure: retryMinutesPerFailure, operatorCostPerHourUsd, costPerFailureUsd: round(costPerFailureUsd), costPerFailureSource, feePerFailedTxXlm, xlmPriceUsd },
    assumptionLabels: [
      "Monthly volume and batch size: caller assumption (replace with your disbursement volume).",
      "Failure rate: " + (opts.failureRate !== undefined ? "caller-supplied assumption — measure your own recipient-failure rate." : (preset || SAVINGS_PRESETS.measured_sample_floor).label),
      "Prevention rate: assumption — share of recipient failures pre-flight catches/repairs before send; not measured in production.",
      "Cost per failed payment: " + costPerFailureSource + ".",
      "Recovery time per failure: assumption — manual retry/support handling minutes.",
      "XLM price: " + (xlmPriceUsd ? "caller assumption; fees monetized at this price." : "not supplied; fees reported in XLM only, not monetized."),
    ],
    perMonth: {
      payments: round(paymentsPerMonth), expectedRecipientFailures: round(expectedFailures),
      failuresAvoided: round(failuresAvoided), retryHoursSaved: round(retryHoursSaved),
      operatorCostSavedUsd: round(operatorCostSavedUsd), feesSavedXlm: round(feesSavedXlm, 7),
      feesSavedUsd: feesSavedUsd === null ? null : round(feesSavedUsd),
      residualFailures: round(residualFailures),
      expectedLossUsd: round(expectedLossUsd), residualLossUsd: round(residualLossUsd),
      lossAvoidedUsd: round(lossAvoidedUsd), totalSavingsUsd: round(totalSavingsUsd),
      totalRecoveryHours: round(totalRecoveryHours), recoveryHoursSaved: round(retryHoursSaved),
      residualRecoveryHours: round(residualRecoveryHours),
      expectedFailuresPerBatch: round(paymentsPerBatch * failureRate),
    },
    perYear: {
      payments: round(paymentsPerMonth * 12), expectedRecipientFailures: round(expectedFailures * 12),
      failuresAvoided: round(failuresAvoided * 12), residualFailures: round(residualFailures * 12),
      expectedLossUsd: round(expectedLossUsd * 12), totalSavingsUsd: round(totalSavingsUsd * 12),
      recoveryHoursSaved: round(retryHoursSaved * 12),
    },
    anchors: [
      "Mainnet sample Dec 2026: 8/4,981 Payment ops failed recipient-readiness codes (0.161%); bot-dominated, off-chain-prevented failures not in ledger.",
      "SDP troubleshooting documents op_no_trust/op_no_destination with manual operator Retry; SDP Q3 2026 $4.5M / 13,484 payments.",
      "Prevention rate, retry minutes and operator cost are assumptions you must replace with your measured values.",
    ],
  };
}
function clamp01(v) { return Math.min(1, Math.max(0, v)); }
function num(v, d) { const n = Number(v); return Number.isFinite(n) && n >= 0 ? n : d; }
function round(v, dp = 2) { const f = 10 ** dp; return Math.round(v * f) / f; }
