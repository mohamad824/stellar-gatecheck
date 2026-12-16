// Stellar Disbursement Platform (SDP) adapter — EXAMPLE integration, not an
// official SDF plugin and with no access to any production SDP instance.
// SDP disbursement instruction CSV columns are a subset of
// [phone, email, id, amount, verification, paymentID, walletAddress]
// (SDP API docs, Upload Disbursement Instructions). Rows without a
// walletAddress cannot be pre-flighted: SDP invites the receiver to
// register a wallet first. Rows with one are gated BEFORE approve/send.
import { parseCsvRows, csvEscape } from "./csv.js";
import { parseInputAmountStroops, canonicalInputAmount } from "./core.js";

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
    ? { sdp: r, payment: { destination: r.walletAddress,
        // Canonical input amount ("5."/"+5" -> "5"); the SDP row keeps
        // the operator's original spelling for reconciliation.
        amount: canonicalInputAmount(r.amount) ?? r.amount, assetCode: asset.assetCode || "XLM",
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
  // Boolean opts are STRICT: only === true enables them. A truthy
  // string like "false" (env/JSON plumbing) must never wave RISKY
  // rows through or hold registration rows by accident.
  const merged = { ...SDP_POLICIES[SDP_DEFAULT_POLICY], ...opts };
  const allowRisky = merged.allowRisky === true;
  const holdOnNeedsRegistration = merged.holdOnNeedsRegistration === true;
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
    if (!pid && sdp?.hasPaymentIdColumn === true) return "HOLD_MISSING_PAYMENT_ID";
    return null;
  };
  const rows = list.map((e, i) => {
    const hold = pidHold(e.sdp);
    if (!e.payment) return { ...pick(e.sdp), gate: hold || "NEEDS_REGISTRATION",
      note: hold ? `paymentID integrity: ${hold}; fix the disbursement file before approving. ${e.note || ""}`.trim() : e.note };
    const r = res[i];
    const codes = r && Array.isArray(r.findings) ? r.findings.map((f) => f.code) : [];
    // provider_data_malformed means the verdict rests on unreadable
    // provider data: never READY_WITH_RISK under balanced (or any
    // allowRisky policy) — hold until a healthy provider re-checks.
    const malformed = r && r.status === "RISKY" && codes.includes("provider_data_malformed");
    // ERROR, a missing verdict, and any UNKNOWN verdict status are
    // HOLD: a row nobody checked (or checked into a state this gate
    // does not understand) must never ride along as a mere warning
    // under ALLOW_READY_WITH_WARNINGS.
    const gate = hold || (malformed ? "HOLD_PROVIDER_DATA_MALFORMED"
      : !r ? "HOLD_ERROR"
      : r.status === "GO" ? "READY"
      : r.status === "RISKY" ? (allowRisky ? "READY_WITH_RISK" : "HOLD_RISKY")
      : r.status === "WILL_FAIL" ? "HOLD_REPAIRABLE_OR_FIX_DATA"
      : r.status === "ERROR" ? "HOLD_ERROR"
      : "HOLD_UNKNOWN_VERDICT");
    const note = !r ? "No pre-flight verdict for this row; held until it is checked."
      : gate === "HOLD_UNKNOWN_VERDICT"
        ? `Unknown verdict status ${JSON.stringify(r.status ?? null)}; held fail-closed.`
        : gate === "HOLD_ERROR" && !hold
          ? "Pre-flight reached no verdict (ERROR); held until a healthy provider re-checks."
          : undefined;
    return { ...pick(e.sdp), gate, verdict: r ? r.status ?? null : null, codes,
      ...(note ? { note } : {}),
      provenance: r && r.provenance ? { ledgerSequence: r.provenance.ledgerSequence, checkedAt: r.provenance.checkedAt } : null };
  });
  // Duplicate wallet+amount among PAYABLE rows: the same wallet paid
  // the same amount twice in one disbursement is the classic paste /
  // double-pay error (Stellar has no payment idempotency; distinct
  // paymentIDs do not prove intent). Repeats after the first payable
  // copy are READY_WITH_RISK under allowRisky policies and HOLD under
  // strict. Held/failed rows do not count as the first copy — they
  // will not pay. Amounts compare in stroops via the input parser,
  // so "5." duplicates "+5.0".
  const seenPayable = new Map();
  for (const row of rows) {
    if (row.gate !== "READY" && row.gate !== "READY_WITH_RISK") continue;
    const wallet = String(row.walletAddress ?? "").trim();
    const stroops = parseInputAmountStroops(row.amount);
    if (!wallet || stroops === null || stroops <= 0n) continue;
    const k = `${wallet}|${stroops}`;
    if (!seenPayable.has(k)) { seenPayable.set(k, row.row); continue; }
    row.codes = [...row.codes, "duplicate_wallet_amount"];
    row.note = `Duplicate wallet+amount of row ${seenPayable.get(k)}: same walletAddress and amount in one disbursement can double-pay (no Stellar payment idempotency). Confirm the repeat is intended (e.g. distinct instalments) before approving.`;
    row.gate = allowRisky ? "READY_WITH_RISK" : "HOLD_DUPLICATE_WALLET_AMOUNT";
  }
  const holds = rows.filter((r) => r.gate.startsWith("HOLD") || (holdOnNeedsRegistration && r.gate === "NEEDS_REGISTRATION"));
  // An empty batch must never read as approval: zero rows usually means the
  // wrong file, a header-only export, or a parse that dropped everything.
  const empty = rows.length === 0;
  // APPROVE_TO_SEND only when every row is plain READY: any
  // NEEDS_REGISTRATION / READY_WITH_RISK row is a warning the
  // operator must see, never a clean approval label. ERROR/unknown
  // rows are HOLD above, so they block outright.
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
function pick(r) { return { row: r.row, id: r.id, paymentID: r.paymentID, email: r.email, phone: r.phone, amount: r.amount, walletAddress: r.walletAddress, hasPaymentIdColumn: r.hasPaymentIdColumn === true }; }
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
  const gateRows = (gate && Array.isArray(gate.rows)) ? gate.rows : [];
  const total = gateRows.length;
  // Gate classification is fail-closed: only READY / READY_WITH_RISK
  // are payable, NEEDS_REGISTRATION is known-nonpayable, HOLD_* is a
  // hold. Anything else — "ERROR", an unknown gate string, a missing
  // or non-string gate — is an UNKNOWN gate and holds the batch; it
  // must never be waved through as a warning beside READY rows.
  const gateOf = (r) => (r && typeof r.gate === "string" ? r.gate : "");
  const isHold = (r) => gateOf(r).startsWith("HOLD");
  const isPayable = (r) => gateOf(r) === "READY" || gateOf(r) === "READY_WITH_RISK";
  const isUnknownGate = (r) => !isHold(r) && !isPayable(r) &&
    gateOf(r) !== "NEEDS_REGISTRATION";
  const unknownGateRows = gateRows.filter(isUnknownGate).map((r) => r.row ?? null);
  // ERROR / unknown-verdict rows hard-block EVERY policy including
  // warn_only (like duplicate paymentID): the row was never checked,
  // so calling READY would pay it blind. Ordinary HOLD_* rows remain
  // policy-governed warnings under warn_only.
  const errorGateRows = gateRows
    .filter((r) => gateOf(r) === "HOLD_ERROR" ||
      gateOf(r) === "HOLD_UNKNOWN_VERDICT")
    .map((r) => r.row ?? null);
  const holds = gateRows.filter((r) => isHold(r) || isUnknownGate(r) ||
    (policy.holdOnNeedsRegistration === true && gateOf(r) === "NEEDS_REGISTRATION")).length;
  // Exact share, no rounding: 21/416 = 5.048% exceeds a 5% cap even
  // though it rounds to 5.0 at one decimal. Compare in integers
  // (holds*100 > cap*total) so the boundary cannot round away.
  const holdSharePct = total ? 100 * holds / total : 0;
  const shareExceeded = total > 0 && holds * 100 > policy.maxHoldSharePct * total;
  // Empty batch: nothing was checked, so READY must not be called either.
  const empty = total === 0;
  // Zero payable (READY*) rows: e.g. every row NEEDS_REGISTRATION under
  // balanced/warn_only previously read as ALLOW with nothing to pay.
  const payable = gateRows.filter(isPayable).length;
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
    !String(r.paymentID ?? "").trim() && r.hasPaymentIdColumn === true);
  const pidBlocked = duplicatePaymentIds.length > 0 ||
    (policyName !== "warn_only" && missingPaymentId);
  // Duplicate wallet+amount among payable rows (same rule as sdpGate,
  // re-checked here so a hand-built gate cannot bypass it): a warning
  // under allowRisky policies, a hard hold under strict.
  const seenPayable = new Map(), duplicateWalletAmountRows = [];
  for (const r of gateRows) {
    if (!isPayable(r)) continue;
    const wallet = String(r.walletAddress ?? "").trim();
    const stroops = parseInputAmountStroops(r.amount);
    if (!wallet || stroops === null || stroops <= 0n) continue;
    const k = `${wallet}|${stroops}`;
    if (seenPayable.has(k)) duplicateWalletAmountRows.push(r.row ?? null);
    else seenPayable.set(k, r.row ?? null);
  }
  const duplicateWalletBlocked = duplicateWalletAmountRows.length > 0 &&
    policy.allowRisky !== true;
  const blocked = empty || unknownGateRows.length > 0 ||
    errorGateRows.length > 0 || noPayable || pidBlocked ||
    duplicateWalletBlocked ||
    (policyName !== "warn_only" && shareExceeded);
  const reason = empty ? "EMPTY_BATCH"
    : unknownGateRows.length ? "HOLD_UNKNOWN_GATE"
    : errorGateRows.length ? "HOLD_ERROR"
    : noPayable ? "HOLD_NO_PAYABLE_ROWS"
    : pidBlocked ? (duplicatePaymentIds.length
        ? "HOLD_DUPLICATE_PAYMENT_ID" : "HOLD_MISSING_PAYMENT_ID")
    : duplicateWalletBlocked ? "HOLD_DUPLICATE_WALLET_AMOUNT"
    : blocked ? "HOLD_SHARE_EXCEEDED" : null;
  return { policy: policyName, holds, total, holdSharePct, payable,
    ...(duplicatePaymentIds.length ? { duplicatePaymentIds } : {}),
    ...(duplicateWalletAmountRows.length ? { duplicateWalletAmountRows } : {}),
    ...(unknownGateRows.length ? { unknownGateRows } : {}),
    ...(errorGateRows.length ? { errorGateRows } : {}),
    ...(reason ? { reason } : {}),
    action: blocked ? "HOLD_DO_NOT_CALL_READY" : "ALLOW_READY_WITH_WARNINGS",
    nextSdpCall: blocked ? null : "PATCH /disbursements/{id}/status (operator wrapper, after re-pre-flight)",
    auditNote: (empty ? "Empty batch: no rows were gated; do not call READY. "
      : unknownGateRows.length ? `Unknown gate on row(s) ${unknownGateRows.join(", ")}; held fail-closed, do not call READY. `
      : errorGateRows.length ? `ERROR/unknown verdict on row(s) ${errorGateRows.join(", ")}: the row was never checked; held under every policy, do not call READY. `
      : noPayable ? "No payable (READY) rows: nothing can be paid yet; do not call READY. "
      : pidBlocked ? "paymentID integrity failure (duplicate or missing paymentID); fix the file and re-run. "
      : duplicateWalletAmountRows.length ? `Duplicate wallet+amount on payable row(s) ${duplicateWalletAmountRows.join(", ")}: confirm the repeat is intended before approving. ` : "") +
      "Attach gate manifest + verdict receipts to the Approver review package; SDP does not store Pre-Flight receipts.",
    endorsement: "Independent example adapter; not an official SDF plugin, no production SDP access." };
}
// Reconcile predicted gate rows against observed SDP payment outcomes
// [{paymentID, status: SUCCESS|FAILED|...}] for audit/drift detection.
export function sdpReconcile(gate, outcomes) {
  const byId = new Map(outcomes.map((o) => [o.paymentID || o.id, o.status]));
  const rows = gate.rows.map((r) => {
    const observed = byId.get(r.paymentID) || byId.get(r.id) || null;
    const predictedReady = typeof r.gate === "string" && r.gate.startsWith("READY");
    const drift = observed === "FAILED" && predictedReady ? "predicted_ready_but_failed"
      : observed === "SUCCESS" && typeof r.gate === "string" && r.gate.startsWith("HOLD") ? "held_but_succeeded_elsewhere" : null;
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
  const rawReview = reviewFn ? await reviewFn(state) : { approved: false,
    reviewer: null, note: "no reviewFn supplied: held for human review" };
  // Strict boolean: only approved === true approves. A truthy string
  // ("false" from env/JSON plumbing) or a non-object review is a hold,
  // and the echoed review carries the normalized boolean so no
  // downstream truthiness check can resurrect the approval.
  const review = rawReview && typeof rawReview === "object" && !Array.isArray(rawReview)
    ? { ...rawReview, approved: rawReview.approved === true }
    : { approved: false, reviewer: null,
        note: "reviewFn returned a non-object review: held for human review" };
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
