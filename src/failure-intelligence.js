// Historical Failure Intelligence: taxonomy + analytics over classified
// Stellar failure records. Descriptive only — no predictive claims.
import { responsibleParty } from "./intelligence.js";

export const FAILURE_TAXONOMY = {
  op_no_trust: { rootCause: "Recipient has no trustline for the asset", repairability: "recipient_blocked", preflightDetectable: true },
  op_line_full: { rootCause: "Recipient trustline capacity exhausted", repairability: "recipient_blocked", preflightDetectable: true },
  op_no_destination: { rootCause: "Destination account does not exist", repairability: "sender_repairable", preflightDetectable: true },
  op_underfunded: { rootCause: "Sender spendable balance below amount", repairability: "sender_repairable", preflightDetectable: true },
  op_src_no_trust: { rootCause: "Sender holds no trustline for the asset", repairability: "sender_repairable", preflightDetectable: true },
  op_not_authorized: { rootCause: "Recipient trustline not authorized by issuer", repairability: "issuer_blocked", preflightDetectable: true },
  op_src_not_authorized: { rootCause: "Sender trustline not authorized by issuer", repairability: "issuer_blocked", preflightDetectable: true },
  op_low_reserve: { rootCause: "Account would fall below minimum reserve", repairability: "sender_repairable", preflightDetectable: true },
  op_too_few_offers: { rootCause: "Path payment found insufficient offers", repairability: "market_dependent", preflightDetectable: false },
  op_over_sendmax: { rootCause: "Path payment exceeded sendMax (slippage)", repairability: "market_dependent", preflightDetectable: false },
  op_under_dest_min: { rootCause: "Path payment below destinationMin (slippage)", repairability: "market_dependent", preflightDetectable: false },
  op_cannot_claim: { rootCause: "Claimable predicate not satisfied at claim time", repairability: "time_dependent", preflightDetectable: true },
  op_claimable_balance_does_not_exist: { rootCause: "Claimable balance already claimed or never existed", repairability: "unrepairable", preflightDetectable: true },
  tx_bad_seq: { rootCause: "Stale sequence number (XDR built against old state)", repairability: "sender_repairable", preflightDetectable: true },
  tx_insufficient_fee: { rootCause: "Fee below network requirement at inclusion", repairability: "sender_repairable", preflightDetectable: true },
  tx_insufficient_balance: { rootCause: "Fee payer cannot cover fee above reserve", repairability: "sender_repairable", preflightDetectable: true },
  tx_too_late: { rootCause: "Transaction timebounds expired before inclusion", repairability: "sender_repairable", preflightDetectable: true },
  tx_too_early: { rootCause: "Transaction submitted before its timebounds", repairability: "sender_repairable", preflightDetectable: true },
  tx_bad_auth: { rootCause: "Missing/invalid signatures for thresholds", repairability: "signer_blocked", preflightDetectable: false },
  op_under_destmin: { rootCause: "Path payment below destinationMin (slippage)", repairability: "market_dependent", preflightDetectable: false },
  op_not_found: { rootCause: "Referenced offer/entry not found (often stale DEX state)", repairability: "market_dependent", preflightDetectable: false },
  op_cross_self: { rootCause: "Offer would cross the same account's own offer", repairability: "operator_fixable", preflightDetectable: false },
  op_invalid_limit: { rootCause: "Trustline limit invalid (below balance or malformed)", repairability: "recipient_blocked", preflightDetectable: true },
  op_sell_no_trust: { rootCause: "Seller has no trustline for the asset being sold", repairability: "sender_repairable", preflightDetectable: true },
  op_malformed: { rootCause: "Operation parameters invalid for protocol", repairability: "operator_fixable", preflightDetectable: true },
};
export function classifyFailure(code) {
  const t = FAILURE_TAXONOMY[code];
  return { code, known: !!t, rootCause: t?.rootCause || "Unclassified; inspect operation result codes",
    responsibleParty: responsibleParty(code.replace(/^aggregate_/, "")),
    repairability: t?.repairability || "unknown",
    preflightDetectable: t ? t.preflightDetectable : null };
}

// records: [{code, createdAt, operationType?}] classified failure observations.
export function analyzeFailures(records, provenance = {}) {
  const byCode = {}, byParty = {}, byRepairability = {}, byDay = {};
  let detectable = 0;
  for (const r of records) {
    const c = classifyFailure(r.code);
    byCode[r.code] = (byCode[r.code] || 0) + 1;
    byParty[c.responsibleParty] = (byParty[c.responsibleParty] || 0) + 1;
    byRepairability[c.repairability] = (byRepairability[c.repairability] || 0) + 1;
    if (c.preflightDetectable) detectable++;
    const day = String(r.createdAt || "").slice(0, 10);
    if (day) byDay[day] = (byDay[day] || 0) + 1;
  }
  const n = records.length;
  const share = (x) => n ? +(100 * x / n).toFixed(1) : 0;
  return {
    sampleSize: n,
    byCode: Object.entries(byCode).sort((a, b) => b[1] - a[1])
      .map(([code, count]) => ({ ...classifyFailure(code), count, sharePct: share(count) })),
    byResponsibleParty: byParty, byRepairability,
    preflightDetectable: { count: detectable, sharePct: share(detectable),
      note: "Share of sampled failures whose class Pre-Flight checks before submission; not a prevention guarantee." },
    byDay,
    provenance,
    confidence: n >= 1000 ? "descriptive sample >=1000; still not a population census"
      : n >= 100 ? "small descriptive sample; shares are unstable"
      : "very small sample; treat as anecdotes, not rates",
    limitations: [
      "Horizon only sees failures that reached a ledger; failures prevented client-side are invisible, so on-chain failure share understates operator pain.",
      "Bot/DEX traffic dominates mainnet samples; disbursement failure mix differs.",
      "No predictive claim: historical shares do not forecast a specific batch without benchmark validation.",
    ],
  };
}

// Risk signal for a verdict from historical class frequency (explainable).
export function historicalRiskSignal(result, analysis) {
  if (!analysis?.byCode) return null;
  const signals = result.findings.filter((f) => f.severity !== "info").map((f) => {
    const hit = analysis.byCode.find((b) => b.code === f.code);
    return { code: f.code, historicalSharePct: hit ? hit.sharePct : null,
      sampleSize: analysis.sampleSize,
      explanation: hit ? `${f.code} was ${hit.sharePct}% of ${analysis.sampleSize} sampled classified failures.`
        : `${f.code} did not appear in the ${analysis.sampleSize}-record historical sample.` };
  });
  return { signals, note: "Historical frequency context only; not a probability this payment fails." };
}
