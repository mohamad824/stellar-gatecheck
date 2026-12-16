// Stellar Disbursement Platform (SDP) adapter — EXAMPLE integration, not an
// official SDF plugin and with no access to any production SDP instance.
// SDP disbursement instruction CSV columns are a subset of
// [phone, email, id, amount, verification, paymentID, walletAddress]
// (SDP API docs, Upload Disbursement Instructions). Rows without a
// walletAddress cannot be pre-flighted: SDP invites the receiver to
// register a wallet first. Rows with one are gated BEFORE approve/send.
import { parseCsvRows, csvEscape } from "./csv.js";

// RFC 4180 parsing via src/csv.js: quoted commas/quotes, multiline fields,
// BOM, CRLF/LF and ";"-delimited files (auto-detected from the header) all
// parse correctly; malformed CSV throws with the physical line number.
// Values are trimmed (as before); `row` is the logical record number with
// the header as row 1, so it points at the spreadsheet row unless an earlier
// quoted field spans lines. All-empty rows are skipped; a row with extra
// non-empty cells beyond the header throws instead of silently shifting
// payment data, while missing trailing cells read as "".
const SDP_COLUMN_ALIASES = { phone: "phone", phone_number: "phone", email: "email",
  id: "id", amount: "amount", verification: "verification",
  paymentid: "paymentID", payment_id: "paymentID",
  walletaddress: "walletAddress", wallet_address: "walletAddress", wallet: "walletAddress" };
export function parseSdpCsv(text) {
  const records = parseCsvRows(text === null || text === undefined ? "" : String(text));
  if (!records.length) return [];
  const head = records[0].map((h) => h.trim().toLowerCase());
  const col = {};
  head.forEach((h, i) => {
    const field = SDP_COLUMN_ALIASES[h];
    if (!field) return;
    if (col[field] !== undefined)
      throw new Error(`SDP CSV header (row 1): duplicate column for "${field}" ` +
        `("${head[col[field]]}" and "${h}"); refusing to guess which one holds the payment data`);
    col[field] = i;
  });
  if (!Object.keys(col).length)
    throw new Error(`SDP CSV header (row 1): no recognized SDP columns in ` +
      `${JSON.stringify(records[0])}; expected a subset of ` +
      `[phone, email, id, amount, verification, paymentID, walletAddress]`);
  const rows = [];
  records.slice(1).forEach((c, i) => {
    const rowNo = i + 2;
    if (c.every((v) => !v.trim())) return; // blank separator / trailing ",,,," row
    const extra = c.slice(head.length).filter((v) => v.trim());
    if (extra.length)
      throw new Error(`SDP CSV row ${rowNo}: ${c.length} cells for a ${head.length}-column ` +
        `header, extra non-empty cell(s) ${JSON.stringify(extra)}; ` +
        `quote fields containing the delimiter instead of letting columns shift`);
    const get = (k) => (col[k] !== undefined ? (c[col[k]] || "").trim() : "");
    rows.push({ row: rowNo, phone: get("phone"), email: get("email"), id: get("id"),
      amount: get("amount"), verification: get("verification"),
      paymentID: get("paymentID"), walletAddress: get("walletAddress"),
      // Distinguishes "no paymentID column" (allowed: SDP columns are a
      // subset) from "column present but this row's paymentID is empty"
      // (HOLD: the row cannot be reconciled/idempotency-checked).
      hasPaymentIdColumn: col.paymentID !== undefined });
  });
  return rows;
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
export const SDP_DEFAULT_POLICY = "balanced";
export function sdpGate(entries, results, opts = {}) {
  // Default entrypoint policy is balanced everywhere (CLI, workflow,
  // middleware, example, and this gate): a bare sdpGate() call must not
  // silently use stricter RISKY handling than the documented default.
  opts = { ...SDP_POLICIES[SDP_DEFAULT_POLICY], ...opts };
  const list = entries || [], res = results || [];
  // paymentID integrity: a duplicated non-empty paymentID can double-pay
  // or mis-reconcile in SDP; an empty one (when the column exists) cannot
  // be reconciled at all. Both are HOLD rows regardless of verdict.
  const pidCounts = new Map();
  for (const e of list) {
    const pid = String(e?.sdp?.paymentID ?? "").trim();
    if (pid) pidCounts.set(pid, (pidCounts.get(pid) || 0) + 1);
  }
  const pidHold = (sdp) => {
    const pid = String(sdp?.paymentID ?? "").trim();
    if (pid && pidCounts.get(pid) > 1) return "HOLD_DUPLICATE_PAYMENT_ID";
    if (!pid && sdp?.hasPaymentIdColumn) return "HOLD_MISSING_PAYMENT_ID";
    return null;
  };
  const rows = list.map((e, i) => {
    const hold = pidHold(e.sdp);
    if (!e.payment) return { ...pick(e.sdp), gate: hold || "NEEDS_REGISTRATION",
      note: hold ? `paymentID integrity: ${hold}; fix the disbursement file before approving. ${e.note || ""}`.trim() : e.note };
    const r = res[i];
    const codes = r ? (r.findings || []).map((f) => f.code) : [];
    // provider_data_malformed means the verdict rests on unreadable
    // provider data: never READY_WITH_RISK under balanced (or any
    // allowRisky policy) — hold until a healthy provider re-checks.
    const malformed = r && r.status === "RISKY" && codes.includes("provider_data_malformed");
    const gate = hold || (malformed ? "HOLD_PROVIDER_DATA_MALFORMED"
      : !r ? "ERROR" : r.status === "GO" ? "READY" : r.status === "RISKY" ? (opts.allowRisky ? "READY_WITH_RISK" : "HOLD_RISKY")
      : r.status === "WILL_FAIL" ? "HOLD_REPAIRABLE_OR_FIX_DATA" : "HOLD_ERROR");
    return { ...pick(e.sdp), gate, verdict: r && r.status, codes: r ? (r.findings || []).map((f) => f.code) : [],
      provenance: r && r.provenance ? { ledgerSequence: r.provenance.ledgerSequence, checkedAt: r.provenance.checkedAt } : null };
  });
  const holds = rows.filter((r) => r.gate.startsWith("HOLD") || (opts.holdOnNeedsRegistration && r.gate === "NEEDS_REGISTRATION"));
  // An empty batch must never read as approval: zero rows usually means the
  // wrong file, a header-only export, or a parse that dropped everything.
  const empty = rows.length === 0;
  // APPROVE_TO_SEND only when every row is plain READY: any
  // NEEDS_REGISTRATION / READY_WITH_RISK / ERROR row is a warning the
  // operator must see, never a clean approval label.
  const warnings = rows.filter((r) => r.gate !== "READY");
  return {
    decision: empty ? "HOLD_EMPTY_BATCH" : holds.length ? "HOLD_DO_NOT_APPROVE_YET"
      : warnings.length ? "ALLOW_READY_WITH_WARNINGS" : "APPROVE_TO_SEND",
    summary: rows.reduce((m, r) => ((m[r.gate] = (m[r.gate] || 0) + 1), m), {}),
    rows,
    operatorNote: empty
      ? "Empty batch: no disbursement rows were parsed, so there is nothing to approve. Check the file and its header, then re-run. Example adapter gate, not an official SDP plugin."
      : "Example adapter gate, not an official SDP plugin. HOLD rows: fix data, run the repair grouping per signer, or let SDP registration complete, then re-run pre-flight immediately before approving (ledger state changes).",
  };
}
function pick(r) { return { row: r.row, id: r.id, paymentID: r.paymentID, email: r.email, phone: r.phone, amount: r.amount, walletAddress: r.walletAddress, hasPaymentIdColumn: Boolean(r.hasPaymentIdColumn) }; }
export function sdpManifestCsv(gate) {
  const head = "row,id,paymentID,email,phone,amount,walletAddress,gate,verdict,codes,ledgerSequence,checkedAt";
  // csvEscape (src/csv.js): RFC 4180 quoting plus formula-injection defence —
  // a receiver-controlled id/email/paymentID starting with = + - @ (or tab/CR)
  // is apostrophe-prefixed so opening the manifest in a spreadsheet can never
  // execute it as a formula. Legit "+62..." phones gain the apostrophe too;
  // spreadsheets hide it and show the number as text.
  const rows = (gate && gate.rows) || [];
  return [head, ...rows.map((r) => [r.row, r.id, r.paymentID, r.email, r.phone, r.amount, r.walletAddress, r.gate, r.verdict || "", (r.codes || []).join(";"),
    r.provenance ? r.provenance.ledgerSequence : "", r.provenance ? r.provenance.checkedAt : ""].map((v) => csvEscape(v)).join(","))].join("\n") + "\n";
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
// Fail closed on an unknown policy name: a typo ("balancd", "Strict", null)
// must never silently degrade to "balanced" and wave a disbursement through.
function sdpPolicy(policyName) {
  const policy = SDP_POLICIES[policyName];
  if (!policy)
    throw new Error(`Unknown SDP policy ${JSON.stringify(policyName)}: expected one of ` +
      `${Object.keys(SDP_POLICIES).join(", ")} (fail-closed: refusing to fall back to "balanced")`);
  return policy;
}
export function sdpMiddlewareDecision(gate, policyName = SDP_DEFAULT_POLICY) {
  const policy = sdpPolicy(policyName);
  const gateRows = (gate && gate.rows) || [];
  const total = gateRows.length;
  const holds = gateRows.filter((r) => r.gate.startsWith("HOLD") ||
    (policy.holdOnNeedsRegistration && r.gate === "NEEDS_REGISTRATION")).length;
  const holdSharePct = total ? +(100 * holds / total).toFixed(1) : 0;
  // Empty batch: nothing was checked, so READY must not be called either.
  const empty = total === 0;
  // Zero payable (READY*) rows: e.g. every row NEEDS_REGISTRATION under
  // balanced/warn_only previously read as ALLOW with nothing to pay.
  const payable = gateRows.filter((r) => String(r.gate).startsWith("READY")).length;
  const noPayable = !empty && payable === 0;
  // Duplicate paymentID hard-blocks EVERY policy including warn_only:
  // it can double-pay / mis-reconcile in SDP, so it is never a mere
  // warning. Missing paymentID blocks strict/balanced outright.
  const pidCounts = new Map();
  for (const r of gateRows) {
    const pid = String(r.paymentID ?? "").trim();
    if (pid) pidCounts.set(pid, (pidCounts.get(pid) || 0) + 1);
  }
  const duplicatePaymentIds = [...pidCounts.entries()].filter(([, n]) => n > 1).map(([pid]) => pid);
  const missingPaymentId = gateRows.some((r) =>
    !String(r.paymentID ?? "").trim() && r.hasPaymentIdColumn);
  const pidBlocked = duplicatePaymentIds.length > 0 ||
    (policyName !== "warn_only" && missingPaymentId);
  const blocked = empty || noPayable || pidBlocked ||
    (policyName !== "warn_only" && holdSharePct > policy.maxHoldSharePct);
  return { policy: policyName, holds, total, holdSharePct, payable,
    ...(duplicatePaymentIds.length ? { duplicatePaymentIds } : {}),
    ...(empty ? { reason: "EMPTY_BATCH" }
      : noPayable ? { reason: "HOLD_NO_PAYABLE_ROWS" }
      : pidBlocked ? { reason: duplicatePaymentIds.length
          ? "HOLD_DUPLICATE_PAYMENT_ID" : "HOLD_MISSING_PAYMENT_ID" } : {}),
    action: blocked ? "HOLD_DO_NOT_CALL_READY" : "ALLOW_READY_WITH_WARNINGS",
    nextSdpCall: blocked ? null : "PATCH /disbursements/{id}/status (operator wrapper, after re-pre-flight)",
    auditNote: (empty ? "Empty batch: no rows were gated; do not call READY. "
      : noPayable ? "No payable (READY) rows: nothing can be paid yet; do not call READY. "
      : pidBlocked ? "paymentID integrity failure (duplicate or missing paymentID); fix the file and re-run. " : "") +
      "Attach gate manifest + verdict receipts to the Approver review package; SDP does not store Pre-Flight receipts.",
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
export function sdpWorkflowState(entries, gate, repairSummary, policyName = SDP_DEFAULT_POLICY) {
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
export async function runSdpWorkflow({ rows, asset, policyName = SDP_DEFAULT_POLICY,
    preflightFn, buildRepairFn, reviewFn }) {
  const policy = sdpPolicy(policyName); // typo throws before any preflight runs
  const entries = sdpRowsToPayments(rows, asset);
  const payable = entries.filter((e) => e.payment);
  const runGate = async () => {
    const results = await preflightFn(payable.map((e) => e.payment));
    let i = 0;
    const gate = sdpGate(entries, entries.map((e) => e.payment ? results[i++] : null),
      policy);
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
