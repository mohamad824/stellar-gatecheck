// Payment Intelligence Engine: batch-wide understanding on top of verdicts.
// Pure functions over preflight results (+repair plans). No network, no keys.
import { parseInputAmountStroops, fmtStroops } from "./core.js";

const RESPONSIBLE = {
  op_no_trust: "recipient", op_line_full: "recipient", aggregate_op_line_full: "recipient",
  op_no_destination: "recipient", memo_required_missing: "sender",
  op_not_authorized: "issuer", op_src_not_authorized: "issuer",
  op_underfunded: "sender", aggregate_op_underfunded: "sender",
  op_src_no_trust: "sender", source_not_found: "sender", sender_fee_underfunded: "sender",
  lookalike_issuer: "sender", lookalike_native: "sender", asset_code_casing: "sender",
  duplicate_payment: "operator", invalid_destination: "operator", invalid_amount: "operator",
  invalid_asset_code: "operator", invalid_issuer: "operator", invalid_memo: "operator",
  invalid_source: "operator", issuer_not_found: "operator", horizon_error: "infrastructure",
  base_reserve_unavailable: "infrastructure", fee_estimate_unavailable: "infrastructure",
  ledger_unavailable: "infrastructure", stale_ledger_data: "infrastructure",
  snapshot_inconsistent: "infrastructure", issuer_flags_unavailable: "infrastructure",
  source_unavailable: "infrastructure", lookalike_native: "sender",
  tx_bad_auth: "sender", op_bad_auth: "sender",
};
export const responsibleParty = (code) => RESPONSIBLE[code] || "unknown";

const REPAIRABLE = new Set(Object.keys(RESPONSIBLE).filter((c) =>
  !["horizon_error", "base_reserve_unavailable", "fee_estimate_unavailable", "ledger_unavailable",
    "stale_ledger_data", "snapshot_inconsistent", "issuer_flags_unavailable", "source_unavailable"].includes(c)));
export function repairability(result, plan) {
  if (result.status === "GO") return { class: "none_needed", reason: "Payment is ready as-is at the checked ledger." };
  if (result.status === "ERROR") return { class: "unknown", reason: "No verdict was reached (infrastructure); retry before classifying." };
  if (plan) {
    if (plan.status === "GO_AFTER_REPAIR") return { class: "sender_repairable", reason: "All repair steps are sender-signed." };
    if (plan.status === "BLOCKED_ON_RECIPIENT") return { class: "recipient_blocked", reason: "Repair exists but requires the recipient to sign." };
    if (plan.status === "BLOCKED_ON_ISSUER") return { class: "issuer_blocked", reason: "Repair exists but requires the issuer to act." };
    if (plan.status === "WILL_FAIL_NO_REPAIR") return { class: "unrepairable", reason: "No safe repair is known; fix the input or abandon the row." };
  }
  const fails = result.findings.filter((f) => f.severity === "fail");
  if (!fails.length) return { class: "risk_only", reason: "No hard failure; risk findings need operator judgement." };
  if (fails.every((f) => REPAIRABLE.has(f.code))) return { class: "repairable_unplanned", reason: "Failure classes have known repairs; build a repair plan for steps." };
  return { class: "unknown", reason: "Failure class not in the repair taxonomy." };
}

// Explainable risk: every point is traceable to a finding code. This is a
// triage score for operators, NOT a probability of failure.
const WEIGHTS = { fail: 40, risk: 15, info: 0 };
export function explainableRisk(result) {
  const factors = result.findings.filter((f) => WEIGHTS[f.severity] > 0).map((f) => ({
    code: f.code, severity: f.severity, points: WEIGHTS[f.severity],
    responsible: responsibleParty(f.code), explanation: f.message,
  }));
  const score = Math.min(100, factors.reduce((s, f) => s + f.points, 0));
  return { score, band: score >= 40 ? "high" : score >= 15 ? "medium" : "low", factors,
    note: "Triage score from finding severities; not a failure probability." };
}

// Dependency graph: rows sharing a destination+asset compete for trustline
// capacity; rows sharing a sender+asset compete for spendable balance;
// duplicate rows conflict; a repair step for one row can unblock siblings.
export function batchDependencies(results, plans = []) {
  const edges = [];
  const group = (keyFn, type, why) => {
    const m = new Map();
    results.forEach((r, i) => { const k = keyFn(r.input || {}); if (!k) return;
      if (!m.has(k)) m.set(k, []); m.get(k).push(i); });
    for (const [k, rows] of m) if (rows.length > 1)
      edges.push({ type, key: k, rows: rows.map((i) => i + 1), explanation: why });
  };
  group((i) => i.destination && `${i.destination}|${i.assetCode || "XLM"}|${i.assetIssuer || ""}`,
    "shared_trustline_capacity", "Rows share one destination trustline capacity; order and aggregate total decide which rows fit.");
  group((i) => i.source && `${i.source}|${i.assetCode || "XLM"}|${i.assetIssuer || ""}`,
    "shared_sender_balance", "Rows share one sender spendable balance; later rows fail if the aggregate exceeds it.");
  results.forEach((r, i) => {
    if (r.findings?.some((f) => f.code === "duplicate_payment"))
      edges.push({ type: "duplicate_conflict", rows: [i + 1], explanation: "Exact duplicate of an earlier row; both can succeed on-chain (no idempotency)." });
  });
  // Repair-unblocks-siblings, de-quadratized: group rows by
  // destination+asset ONCE (O(n)) and emit at most one edge per group
  // instead of one edge per repaired row each listing every sibling
  // (O(n^2) time and output when many rows share a destination).
  // `repairRows` names the rows whose plan carries steps; `rows` is
  // the whole sibling group the repair can unblock.
  const byDestAsset = new Map();
  results.forEach((r, i) => {
    const dest = r.input?.destination;
    if (!dest) return;
    const k = `${dest}|${r.input?.assetCode || "XLM"}`;
    if (!byDestAsset.has(k)) byDestAsset.set(k, []);
    byDestAsset.get(k).push(i);
  });
  for (const rows of byDestAsset.values()) {
    if (rows.length < 2) continue;
    const repairRows = rows.filter((i) => plans[i]?.steps?.length);
    if (!repairRows.length) continue;
    edges.push({ type: "repair_unblocks_siblings",
      rows: rows.map((i) => i + 1),
      repairRows: repairRows.map((i) => i + 1),
      explanation: "A repair on the repairRows (e.g. recipient trustline) also unblocks sibling rows to the same destination+asset; dedupe before signing." });
  }
  return edges;
}

// Ordering recommendation: GO first (value at risk minimized if batch is
// interrupted), then sender-repairable, recipient/issuer-blocked, unrepairable
// last. Within a class, larger amounts first so capacity conflicts surface
// on small rows rather than the largest payment. Deterministic.
export function orderingRecommendation(results, plans = []) {
  const rank = { none_needed: 0, risk_only: 1, sender_repairable: 2, repairable_unplanned: 3,
    recipient_blocked: 4, issuer_blocked: 5, unknown: 6, unrepairable: 7 };
  const rows = results.map((r, i) => ({ row: i + 1, status: r.status,
    repairability: repairability(r, plans[i]).class,
    amountStroops: String(parseInputAmountStroops(r.input?.amount) ?? 0n) }));
  const order = [...rows].sort((a, b) =>
    (rank[a.repairability] - rank[b.repairability]) ||
    (BigInt(b.amountStroops) > BigInt(a.amountStroops) ? 1 : -1) || (a.row - b.row));
  return { recommendedOrder: order.map((r) => r.row), rows: order,
    rationale: "Ready rows first, then sender-repairable, then blocked-on-others, unrepairable last; larger amounts first within a class so capacity conflicts hit small rows. Re-run pre-flight after any repair confirms; ordering does not change aggregate capacity." };
}

export function analyzeBatch(results, plans = []) {
  const perRow = results.map((r, i) => ({ row: i + 1, status: r.status,
    risk: explainableRisk(r), repairability: repairability(r, plans[i]),
    responsibleParties: [...new Set(r.findings.filter((f) => f.severity !== "info").map((f) => responsibleParty(f.code)))] }));
  const byParty = {}, byCode = {};
  for (const r of results) for (const f of r.findings) {
    if (f.severity === "info") continue;
    byCode[f.code] = (byCode[f.code] || 0) + 1;
    const p = responsibleParty(f.code); byParty[p] = (byParty[p] || 0) + 1;
  }
  let totalStroops = 0n, atRiskStroops = 0n;
  for (const r of results) { const a = parseInputAmountStroops(r.input?.amount) ?? 0n; totalStroops += a;
    if (r.status !== "GO") atRiskStroops += a; }
  return {
    rows: results.length, perRow, findingsByCode: byCode, findingsByResponsibleParty: byParty,
    dependencies: batchDependencies(results, plans),
    ordering: orderingRecommendation(results, plans),
    valueAtRisk: { totalAmountStroops: String(totalStroops), notReadyAmountStroops: String(atRiskStroops),
      note: "Amounts summed across assets for triage only; not a fiat value." },
    generatedAt: new Date().toISOString(),
    limitations: ["Risk score is triage, not probability.", "Analysis is only as fresh as each verdict's ledger sequence; re-check before signing."],
  };
}
export { fmtStroops };
