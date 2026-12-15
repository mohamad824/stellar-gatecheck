// Stellar Disbursement Platform (SDP) adapter — EXAMPLE integration, not an
// official SDF plugin and with no access to any production SDP instance.
// SDP disbursement instruction CSV columns are a subset of
// [phone, email, id, amount, verification, paymentID, walletAddress]
// (SDP API docs, Upload Disbursement Instructions). Rows without a
// walletAddress cannot be pre-flighted: SDP invites the receiver to
// register a wallet first. Rows with one are gated BEFORE approve/send.
export function parseSdpCsv(text) {
  const lines = String(text || "").replace(/^﻿/, "").split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return [];
  const split = (l) => l.split(",").map((c) => c.trim().replace(/^"|"$/g, ""));
  const head = split(lines[0]).map((h) => h.toLowerCase());
  const idx = (names) => { for (const n of names) { const i = head.indexOf(n); if (i >= 0) return i; } return -1; };
  const col = { phone: idx(["phone", "phone_number"]), email: idx(["email"]), id: idx(["id"]), amount: idx(["amount"]),
    verification: idx(["verification"]), paymentID: idx(["paymentid", "payment_id"]), walletAddress: idx(["walletaddress", "wallet_address", "wallet"]) };
  return lines.slice(1).map((l, i) => {
    const c = split(l); const get = (k) => (col[k] >= 0 ? c[col[k]] || "" : "");
    return { row: i + 2, phone: get("phone"), email: get("email"), id: get("id"), amount: get("amount"),
      verification: get("verification"), paymentID: get("paymentID"), walletAddress: get("walletAddress") };
  });
}
// asset: {assetCode, assetIssuer, source} = SDP distribution account + asset.
export function sdpRowsToPayments(rows, asset = {}) {
  return rows.map((r) => r.walletAddress
    ? { sdp: r, payment: { destination: r.walletAddress, amount: r.amount, assetCode: asset.assetCode || "XLM",
        assetIssuer: asset.assetIssuer || "", memo: "", source: asset.source || "" } }
    : { sdp: r, payment: null, gate: "NEEDS_REGISTRATION",
        note: "No walletAddress yet: SDP must invite/register the receiver first; pre-flight runs once a wallet address exists." });
}
// Gate decision for the operator BEFORE approving/starting the disbursement.
export function sdpGate(entries, results, opts = {}) {
  const rows = entries.map((e, i) => {
    if (!e.payment) return { ...pick(e.sdp), gate: "NEEDS_REGISTRATION", note: e.note };
    const r = results[i];
    const gate = !r ? "ERROR" : r.status === "GO" ? "READY" : r.status === "RISKY" ? (opts.allowRisky ? "READY_WITH_RISK" : "HOLD_RISKY")
      : r.status === "WILL_FAIL" ? "HOLD_REPAIRABLE_OR_FIX_DATA" : "HOLD_ERROR";
    return { ...pick(e.sdp), gate, verdict: r && r.status, codes: r ? r.findings.map((f) => f.code) : [],
      provenance: r && r.provenance ? { ledgerSequence: r.provenance.ledgerSequence, checkedAt: r.provenance.checkedAt } : null };
  });
  const holds = rows.filter((r) => r.gate.startsWith("HOLD") || (opts.holdOnNeedsRegistration && r.gate === "NEEDS_REGISTRATION"));
  return {
    decision: holds.length ? "HOLD_DO_NOT_APPROVE_YET" : "APPROVE_TO_SEND",
    summary: rows.reduce((m, r) => ((m[r.gate] = (m[r.gate] || 0) + 1), m), {}),
    rows,
    operatorNote: "Example adapter gate, not an official SDP plugin. HOLD rows: fix data, run the repair grouping per signer, or let SDP registration complete, then re-run pre-flight immediately before approving (ledger state changes).",
  };
}
function pick(r) { return { row: r.row, id: r.id, paymentID: r.paymentID, email: r.email, phone: r.phone, amount: r.amount, walletAddress: r.walletAddress }; }
export function sdpManifestCsv(gate) {
  const head = "row,id,paymentID,email,phone,amount,walletAddress,gate,verdict,codes,ledgerSequence,checkedAt";
  const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  return [head, ...gate.rows.map((r) => [r.row, r.id, r.paymentID, r.email, r.phone, r.amount, r.walletAddress, r.gate, r.verdict || "", (r.codes || []).join(";"),
    r.provenance ? r.provenance.ledgerSequence : "", r.provenance ? r.provenance.checkedAt : ""].map(esc).join(","))].join("\n") + "\n";
}

// --- SDP middleware prototype (operator-side wrapper, NOT an SDP plugin) ---
// SDP has no synchronous veto hook: the gate works because the operator's
// wrapper does not call PATCH /disbursements/{id}/status (DRAFT->READY)
// until the policy passes. Webhooks are async reconciliation triggers only.
export const SDP_POLICIES = {
  strict: { allowRisky: false, holdOnNeedsRegistration: true, maxHoldSharePct: 0 },
  balanced: { allowRisky: true, holdOnNeedsRegistration: false, maxHoldSharePct: 5 },
  warn_only: { allowRisky: true, holdOnNeedsRegistration: false, maxHoldSharePct: 100 },
};
export function sdpMiddlewareDecision(gate, policyName = "balanced") {
  const policy = SDP_POLICIES[policyName] || SDP_POLICIES.balanced;
  const total = gate.rows.length || 1;
  const holds = gate.rows.filter((r) => r.gate.startsWith("HOLD") ||
    (policy.holdOnNeedsRegistration && r.gate === "NEEDS_REGISTRATION")).length;
  const holdSharePct = +(100 * holds / total).toFixed(1);
  const blocked = policyName !== "warn_only" && holdSharePct > policy.maxHoldSharePct;
  return { policy: policyName, holds, total, holdSharePct,
    action: blocked ? "HOLD_DO_NOT_CALL_READY" : "ALLOW_READY_WITH_WARNINGS",
    nextSdpCall: blocked ? null : "PATCH /disbursements/{id}/status (operator wrapper, after re-pre-flight)",
    auditNote: "Attach gate manifest + verdict receipts to the Approver review package; SDP does not store Pre-Flight receipts.",
    endorsement: "Independent example adapter; not an official SDF plugin, no production SDP access." };
}
// Reconcile predicted gate rows against observed SDP payment outcomes
// [{paymentID, status: SUCCESS|FAILED|...}] for audit/drift detection.
export function sdpReconcile(gate, outcomes) {
  const byId = new Map(outcomes.map((o) => [o.paymentID || o.id, o.status]));
  const rows = gate.rows.map((r) => {
    const observed = byId.get(r.paymentID) || byId.get(r.id) || null;
    const predictedReady = r.gate.startsWith("READY");
    const drift = observed === "FAILED" && predictedReady ? "predicted_ready_but_failed"
      : observed === "SUCCESS" && r.gate.startsWith("HOLD") ? "held_but_succeeded_elsewhere" : null;
    return { paymentID: r.paymentID, gate: r.gate, observed, drift };
  });
  return { rows, driftCount: rows.filter((r) => r.drift).length,
    note: "Drift means ledger state changed between gate and execution, or outcomes came from another path; investigate, do not auto-retry blindly." };
}

// --- P2: SDP workflow prototype (operator-side, not an SDP plugin) ---
// Stages: batch -> analysis -> repair -> review -> revalidation -> decision.
// The wrapper must NOT call SDP READY until review approves AND a fresh
// revalidation (immediately before approving) still passes policy.
export const SDP_WORKFLOW_STAGES = ["batch", "analysis", "repair", "review",
  "revalidation", "decision"];
export function sdpWorkflowState(entries, gate, repairSummary, policyName = "balanced") {
  const decision = sdpMiddlewareDecision(gate, policyName);
  return { schema: "stellar-preflight/sdp-workflow@1",
    stage: "review", stages: SDP_WORKFLOW_STAGES,
    rows: entries.length, gateSummary: gate.summary,
    repairGroupedBySigner: repairSummary || {},
    policy: policyName, provisionalDecision: decision,
    reviewChecklist: [
      "HOLD rows reviewed: fix data, complete receiver registration, or accept exclusion",
      "Repair steps grouped by signer assigned to sender/recipient/issuer owners",
      "Manifest + verdict receipts attached to the Approver review package",
      "Revalidation scheduled immediately before PATCH status READY (ledger state moves)"],
    nextStage: "revalidation",
    endorsement: "Independent example adapter; not an official SDF plugin, no production SDP access." };
}
// Full prototype run with injected preflight (keeps this module network-
// free and testable): preflightFn(payments) -> results; buildRepairFn
// (results) -> {plans, groupedBySigner}; reviewFn(state) -> {approved,
// reviewer} (human/operator decision, never auto-approved here).
export async function runSdpWorkflow({ rows, asset, policyName = "balanced",
    preflightFn, buildRepairFn, reviewFn }) {
  const entries = sdpRowsToPayments(rows, asset);
  const payable = entries.filter((e) => e.payment);
  const runGate = async () => {
    const results = await preflightFn(payable.map((e) => e.payment));
    let i = 0;
    const gate = sdpGate(entries, entries.map((e) => e.payment ? results[i++] : null),
      SDP_POLICIES[policyName] || {});
    return { results, gate };
  };
  const first = await runGate();
  const repair = buildRepairFn ? buildRepairFn(first.results) : null;
  const repairSummary = repair ? Object.fromEntries(
    Object.entries(repair.groupedBySigner || {}).map(([k, v]) => [k, v.length])) : {};
  const state = sdpWorkflowState(entries, first.gate, repairSummary, policyName);
  const review = reviewFn ? await reviewFn(state) : { approved: false,
    reviewer: null, note: "no reviewFn supplied: held for human review" };
  if (!review.approved) return { ...state, stage: "review", review,
    finalDecision: "HOLD_AWAITING_REVIEW", revalidated: false };
  // Revalidation: fresh preflight immediately before the READY decision.
  const second = await runGate();
  const decision = sdpMiddlewareDecision(second.gate, policyName);
  return { ...state, stage: "decision", review, revalidated: true,
    revalidationGateSummary: second.gate.summary,
    drift: sdpReconcile(first.gate, second.gate.rows.map((r) => ({
      paymentID: r.paymentID, status: r.gate.startsWith("READY") ? "SUCCESS" : "FAILED" }))),
    finalDecision: decision.action, decision,
    manifestCsv: sdpManifestCsv(second.gate) };
}
