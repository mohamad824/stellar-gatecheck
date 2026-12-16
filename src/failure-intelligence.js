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
  tx_bad_auth: { rootCause: "Missing/invalid signatures for thresholds", repairability: "signer_blocked", preflightDetectable: true },
  op_bad_auth: { rootCause: "Operation source signer weight below the operation threshold (e.g. multisig payment signed by too few signers)", repairability: "signer_blocked", preflightDetectable: true },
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
    observedVsPrediction: { observed: "counts/shares above describe the sampled records only",
      prediction: "not modeled: no per-payment failure probability is derived from this sample" },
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

// --- P1: structured historical database (no sensitive data) ---
// A stored record keeps ONLY classification-relevant fields. Memos, secret
// keys, signatures, emails/phones and free text are dropped; account
// addresses are dropped too (aggregate statistics do not need them).
export const FAILURE_RECORD_FIELDS = ["code", "txCode", "operationType", "network",
  "createdAt", "ledgerSequence", "preflightVerdict", "repairAttempted",
  "repairSucceeded", "repairKind", "source"];
const SENSITIVE_KEYS = /secret|seed|private|signature|memo|email|phone|password|token/i;
export function sanitizeFailureRecord(raw = {}) {
  const out = {};
  for (const k of FAILURE_RECORD_FIELDS) {
    if (raw[k] === undefined || raw[k] === null) continue;
    out[k] = typeof raw[k] === "string" ? raw[k].slice(0, 128) : raw[k];
  }
  if (out.code) out.code = String(out.code).trim().toLowerCase();
  if (out.txCode) out.txCode = String(out.txCode).trim().toLowerCase();
  for (const k of Object.keys(raw)) if (SENSITIVE_KEYS.test(k)) delete out[k];
  return out;
}
export function validateFailureRecord(raw = {}) {
  const r = sanitizeFailureRecord(raw), problems = [];
  if (!r.code || !/^(op|tx)_[a-z0-9_]+$/.test(r.code)) problems.push("code must be an op_*/tx_* result code");
  if (r.createdAt && Number.isNaN(Date.parse(r.createdAt))) problems.push("createdAt must be ISO-8601");
  if (r.network && !["mainnet", "testnet"].includes(r.network)) problems.push("network must be mainnet|testnet");
  if (r.repairSucceeded && !r.repairAttempted) problems.push("repairSucceeded requires repairAttempted");
  return { valid: problems.length === 0, problems, record: r };
}
// Parse Horizon error extras / result_codes shapes into classified codes.
// Accepts {extras:{result_codes:{transaction,operations:[...]}}},
// {result_codes:{...}}, or a plain code string. Never throws.
export function parseResultCodes(input) {
  if (typeof input === "string") return [classifyFailure(input.trim().toLowerCase())];
  const rc = input?.extras?.result_codes || input?.result_codes || input?.resultCodes || {};
  const codes = [];
  if (rc.transaction && rc.transaction !== "tx_failed") codes.push(rc.transaction);
  for (const op of rc.operations || []) if (op && op !== "op_success") codes.push(op);
  if (!codes.length && rc.transaction) codes.push(rc.transaction);
  return codes.map((c) => classifyFailure(String(c).toLowerCase()));
}
function wilson(k, n) { // 95% Wilson interval for a proportion; null if n=0
  if (!n) return null;
  const z = 1.96, p = k / n, d = 1 + z * z / n;
  const c = (p + z * z / (2 * n)) / d;
  const m = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d;
  return { rate: +(100 * p).toFixed(2), ci95Pct: [+(100 * Math.max(0, c - m)).toFixed(2), +(100 * Math.min(1, c + m)).toFixed(2)] };
}
// Observed patterns only. Rates need an explicit denominator (total ops
// observed); without one we report counts/shares, never an invented rate.
export function failurePatterns(records, opts = {}) {
  const clean = records.map(sanitizeFailureRecord).filter((r) => r.code);
  const byOpType = {}, coOccur = {}, byVerdict = {};
  for (const r of clean) {
    if (r.operationType) byOpType[r.operationType] = (byOpType[r.operationType] || 0) + 1;
    if (r.preflightVerdict) byVerdict[r.preflightVerdict] = (byVerdict[r.preflightVerdict] || 0) + 1;
  }
  // Co-occurrence: same ledgerSequence carrying >1 distinct code.
  const byLedger = new Map();
  for (const r of clean) if (r.ledgerSequence != null) {
    if (!byLedger.has(r.ledgerSequence)) byLedger.set(r.ledgerSequence, new Set());
    byLedger.get(r.ledgerSequence).add(r.code);
  }
  for (const set of byLedger.values()) {
    const cs = [...set].sort();
    for (let i = 0; i < cs.length; i++) for (let j = i + 1; j < cs.length; j++)
      coOccur[`${cs[i]}+${cs[j]}`] = (coOccur[`${cs[i]}+${cs[j]}`] || 0) + 1;
  }
  const denom = Number(opts.totalOperationsObserved) || null;
  return {
    observed: { sampleSize: clean.length, byOperationType: byOpType,
      byPreflightVerdict: byVerdict, codeCoOccurrence: coOccur,
      failureRate: denom ? { denominator: denom, ...wilson(clean.length, denom),
        note: "Observed failures / observed operations in the stated window." }
        : { denominator: null, rate: null,
            note: "No denominator supplied: counts and shares only, no rate claimed." } },
    prediction: { status: "not_modeled",
      note: "Historical observation is descriptive. No per-payment failure probability is predicted from this sample; use verdict + benchmark FPR/FNR for detector quality." },
  };
}
// Repair success from records that carry repair outcomes. Small-n rates
// are flagged; a rate without attempts is null, never 0% or 100%.
export function repairOutcomeStats(records) {
  const groups = {};
  for (const raw of records) {
    const r = sanitizeFailureRecord(raw);
    if (!r.repairAttempted) continue;
    for (const key of ["__all__", r.code, r.repairKind && `kind:${r.repairKind}`].filter(Boolean)) {
      groups[key] ||= { attempts: 0, successes: 0 };
      groups[key].attempts++; if (r.repairSucceeded) groups[key].successes++;
    }
  }
  const shape = (g) => g ? { attempts: g.attempts, successes: g.successes,
    ...wilson(g.successes, g.attempts),
    reliability: g.attempts >= 100 ? "descriptive" : g.attempts >= 20 ? "small sample" : "anecdotal" }
    : { attempts: 0, successes: 0, rate: null, ci95Pct: null, reliability: "no data" };
  const { __all__, ...rest } = groups;
  return { overall: shape(__all__), byGroup: Object.fromEntries(
      Object.entries(rest).map(([k, g]) => [k, shape(g)])),
    note: "Observed repair outcomes only (operator-reported/on-chain confirmed records); not a guarantee a repair will succeed." };
}
