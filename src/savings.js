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
  const preset = SAVINGS_PRESETS[opts.preset] || null;
  const failureRate = opts.failureRate !== undefined ? num(opts.failureRate, 0) : preset ? preset.failureRate : SAVINGS_PRESETS.measured_sample_floor.failureRate;
  const preventionRate = num(opts.preventionRate, 0.9); // share of failures pre-flight catches/repairs before send (assumption)
  const retryMinutesPerFailure = num(opts.retryMinutesPerFailure, 15); // manual retry/support handling (assumption)
  const operatorCostPerHourUsd = num(opts.operatorCostPerHourUsd, 25);
  const feePerFailedTxXlm = num(opts.feePerFailedTxXlm, 0.00001); // base fee 100 stroops; failed tx still pays fee
  const xlmPriceUsd = num(opts.xlmPriceUsd, 0); // 0 = do not monetize fees
  const paymentsPerMonth = paymentsPerBatch * batchesPerMonth;
  const expectedFailures = paymentsPerMonth * failureRate;
  const failuresAvoided = expectedFailures * preventionRate;
  const retryHoursSaved = failuresAvoided * retryMinutesPerFailure / 60;
  const operatorCostSavedUsd = retryHoursSaved * operatorCostPerHourUsd;
  const feesSavedXlm = failuresAvoided * feePerFailedTxXlm;
  return {
    kind: "simulation_not_proven_savings",
    disclaimer: "Simulation on stated assumptions only. No saving is proven; measure your own failure rate and retry handling time before quoting any figure.",
    preset: preset ? preset.label : "custom failureRate",
    assumptions: { paymentsPerBatch, batchesPerMonth, failureRate, preventionRate, retryMinutesPerFailure, operatorCostPerHourUsd, feePerFailedTxXlm, xlmPriceUsd },
    perMonth: {
      payments: round(paymentsPerMonth), expectedRecipientFailures: round(expectedFailures),
      failuresAvoided: round(failuresAvoided), retryHoursSaved: round(retryHoursSaved),
      operatorCostSavedUsd: round(operatorCostSavedUsd), feesSavedXlm: round(feesSavedXlm, 7),
      feesSavedUsd: xlmPriceUsd ? round(feesSavedXlm * xlmPriceUsd) : null,
    },
    anchors: [
      "Mainnet sample Dec 2026: 8/4,981 Payment ops failed recipient-readiness codes (0.161%); bot-dominated, off-chain-prevented failures not in ledger.",
      "SDP troubleshooting documents op_no_trust/op_no_destination with manual operator Retry; SDP Q3 2026 $4.5M / 13,484 payments.",
      "Prevention rate, retry minutes and operator cost are assumptions you must replace with your measured values.",
    ],
  };
}
function num(v, d) { const n = Number(v); return Number.isFinite(n) && n >= 0 ? n : d; }
function round(v, dp = 2) { const f = 10 ** dp; return Math.round(v * f) / f; }
