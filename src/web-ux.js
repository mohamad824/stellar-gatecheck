// Pure web-UX helpers (browser + Node tests share this logic).
// Everything here is presentation only: it never changes a verdict,
// the public verdict schema, or a repair plan. Dashboard numbers are
// derived exclusively from activity recorded in this browser session
// (see createSessionActivity) — no seeded or fabricated statistics.

// A verdict describes ledger state at check time; after 60 s the
// freshness pill must say so instead of still reading "FRESH".
export const STALE_AFTER_SECONDS = 60;
export function freshnessPillState(checkedAt, nowMs = Date.now()) {
  const checked = typeof checkedAt === "string" ? Date.parse(checkedAt) : NaN;
  if (Number.isNaN(checked)) return { stale: false, ageSeconds: null };
  const ageSeconds = Math.max(0, Math.floor((nowMs - checked) / 1000));
  return { stale: ageSeconds > STALE_AFTER_SECONDS, ageSeconds };
}
// Batch rendering is capped so a 500-row result cannot freeze the
// page building hundreds of verdict cards at once; the summary and
// exports always cover every row, cards page in on demand.
export const RENDER_CAP = 100;
export function renderWindow(total, limit = RENDER_CAP) {
  const shown = Math.max(0, Math.min(total, limit));
  return { shown, hidden: total - shown, hasMore: total > shown,
    nextLimit: shown + RENDER_CAP };
}

// Web batch bounds, aligned with the REST/MCP batch cap (500 rows) so
// the browser never queues an unbounded number of Horizon reads. The
// cap refuses the run with a warning — rows are never silently dropped.
export const WEB_BATCH_CAP = 500;
export const WEB_CSV_MAX_BYTES = 1_000_000;
export function batchCapState(rowCount, cap = WEB_BATCH_CAP) {
  const total = Math.max(0, Math.floor(Number(rowCount) || 0));
  return { total, cap, overCap: total > cap, excess: Math.max(0, total - cap),
    warning: total > cap
      ? `Batch has ${total} rows, over the web cap of ${cap} rows per run. Split the file and run it in parts — no rows were checked and none were silently dropped.`
      : null };
}
export function csvFileSizeState(sizeBytes, maxBytes = WEB_CSV_MAX_BYTES) {
  const size = Math.max(0, Math.floor(Number(sizeBytes) || 0));
  return { sizeBytes: size, maxBytes, tooLarge: size > maxBytes,
    warning: size > maxBytes
      ? `CSV file is ${size} bytes, over the web limit of ${maxBytes} bytes. Split the file (max ${WEB_BATCH_CAP} rows per run) and load it in parts.`
      : null };
}
// Trailing-edge debounce for the CSV preview: parsing on every
// keystroke re-scans the whole textarea; coalesce bursts instead.
// Timer functions are injectable for tests.
export function debounce(fn, waitMs = 250, timers = {}) {
  const setT = timers.setTimeout || setTimeout;
  const clearT = timers.clearTimeout || clearTimeout;
  let handle = null;
  const debounced = (...args) => {
    if (handle !== null) clearT(handle);
    handle = setT(() => { handle = null; fn(...args); }, waitMs);
  };
  debounced.cancel = () => { if (handle !== null) { clearT(handle); handle = null; } };
  return debounced;
}
// A rendered GO/RISKY badge must age into STALE in place (not only
// the freshness pill): returns the label the badge should show now,
// or null when no change is needed. WILL FAIL never softens.
export function agedBadgeLabel(currentLabel, checkedAt, nowMs = Date.now()) {
  if (currentLabel !== "GO" && currentLabel !== "RISKY") return null;
  return freshnessPillState(checkedAt, nowMs).stale ? "STALE" : null;
}

// Single HTML-escaping rule for every interpolated value in the web UI.
export function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// --- Risk report label -------------------------------------------------
// Honest presentation mapping over the existing verdict status
// (GO | RISKY | WILL_FAIL | ERROR); the underlying status is always
// carried alongside so nothing is hidden by the friendlier label.
//   GO        fresh GO verdict
//   RISKY     may succeed, but evidence says be careful
//   WILL FAIL WILL_FAIL (would fail on-chain) or ERROR (no verdict);
//             the web label is the verdict name itself, never a
//             softer synonym like BLOCKED
//   STALE     evidence too old / ledger data stale: re-check first.
//             A stale WILL_FAIL/ERROR stays WILL FAIL (never softened),
//             with stale:true so the UI can still say "re-check".
const STALE_CODES = new Set(["stale_ledger_data", "stale_account_cache",
  "ledger_sequence_regression", "snapshot_inconsistent"]);
export function riskLabel(result, nowMs = Date.now()) {
  const status = result && typeof result.status === "string" ? result.status : "ERROR";
  const checkedAt = (result && (result.checkedAt ||
    (result.provenance && result.provenance.checkedAt))) || "";
  const { stale: aged, ageSeconds } = freshnessPillState(checkedAt, nowMs);
  const freshnessState = result && result.provenance && result.provenance.freshness
    ? result.provenance.freshness.state : null;
  const codes = (result && Array.isArray(result.findings) ? result.findings : [])
    .map((f) => f && f.code);
  const staleData = freshnessState === "STALE" || codes.some((c) => STALE_CODES.has(c));
  const stale = aged || staleData;
  let label;
  if (status === "WILL_FAIL" || status === "ERROR") label = "WILL FAIL";
  else if (stale) label = "STALE";
  else if (status === "RISKY") label = "RISKY";
  else if (status === "GO") label = "GO";
  else label = "WILL FAIL";
  const plain = {
    GO: "Ready to send, based on ledger state at check time. Re-check right before signing — GO is not a guarantee.",
    RISKY: "Might succeed, but something needs your attention first. Read the warnings before sending.",
    "WILL FAIL": status === "ERROR"
      ? "No verdict was reached, so do not send yet. Fix the error or retry the check."
      : "This payment would fail as-is. Fix the failed checks (see the repair center) before sending.",
    STALE: "This verdict is too old to rely on. Re-run the check to get a current answer before sending.",
  }[label];
  // labelKey is the CSS/data-attribute-safe form of the label.
  const labelKey = label.replaceAll(" ", "_");
  return { label, labelKey, underlying: status, stale, ageSeconds, freshnessState, plain,
    technical: `verdict=${status}` +
      (freshnessState ? ` freshness=${freshnessState}` : "") +
      (ageSeconds === null ? "" : ` age=${ageSeconds}s`) };
}

// --- Plain-language finding explanations -------------------------------
// Plain sentence first (what it means for a non-expert), technical
// code/message stays visible in the UI next to it.
const PLAIN = {
  invalid_destination: "The destination address is not a valid Stellar address.",
  invalid_amount: "The amount is not a valid positive Stellar amount.",
  invalid_asset_code: "The asset code is not valid (1–12 alphanumeric characters).",
  invalid_issuer: "The issuer address is not a valid Stellar account address.",
  invalid_memo: "The memo is too long or not usable as a text memo.",
  invalid_source: "The sender address is not a valid Stellar address.",
  op_no_destination: "The destination account does not exist yet, so a non-XLM payment cannot land there.",
  destination_below_min_reserve: "The destination exists but sits below the minimum reserve; some operations may still be constrained.",
  op_no_trust: "The recipient has not opted in to hold this asset (no trustline), so the payment would bounce.",
  trustline_ok: "The recipient can hold this asset and has room for this amount.",
  op_line_full: "The recipient's trustline limit is too full to receive this amount.",
  aggregate_op_line_full: "Together with the other batch rows to this recipient, this exceeds their trustline limit.",
  op_not_authorized: "The issuer has not authorized this recipient to hold the asset.",
  issuer_auth_required: "This issuer requires authorization before a trustline can receive funds.",
  issuer_revocable: "The issuer can revoke trustline authorization later.",
  issuer_clawback: "The issuer can claw back this asset from holders.",
  issuer_clawback_not_on_trustline: "Clawback is enabled by the issuer but not set on this trustline.",
  issuer_mint: "The issuer account can mint more of this asset (it is the issuing account).",
  issuer_burn: "Sending this asset back to its issuer burns it.",
  issuer_not_found: "The issuer account does not exist on this network — check the issuer and network.",
  known_issuer: "The issuer matches the known issuer registered for this asset code.",
  lookalike_issuer: "This asset code is issued by an account that is not the known issuer — it may be a worthless look-alike.",
  lookalike_native: "This is an issued asset pretending to be native XLM.",
  asset_code_casing: "The asset code casing differs from the known asset; codes are case-sensitive.",
  memo_required_missing: "The destination requires a memo (often an exchange deposit account) and none was supplied — funds could be uncreditable.",
  memo_required_satisfied: "The destination requires a memo and one was supplied; its content still cannot be verified on-chain.",
  muxed_destination: "The destination is a muxed (M…) address carrying an embedded id.",
  muxed_plus_memo: "Both a muxed id and a memo are set; confirm which identifier the receiver reconciles on.",
  native_payment: "Native XLM payment; no trustline is needed.",
  sender_funded: "The sender can cover this payment and its fee/reserve needs.",
  op_underfunded: "The sender does not hold enough of this asset.",
  aggregate_op_underfunded: "Together with the other batch rows from this sender, this exceeds their balance.",
  sender_fee_underfunded: "The sender cannot cover the network fee / reserve on top of this payment.",
  op_src_no_trust: "The sender has no trustline for this asset, so they cannot hold or send it.",
  op_src_not_authorized: "The issuer has not authorized the sender's trustline.",
  source_not_found: "The sender account does not exist on this network.",
  source_unavailable: "The sender account could not be read, so sender readiness is unverified.",
  duplicate_payment: "This row exactly duplicates an earlier batch row; sending both pays twice.",
  horizon_error: "The ledger provider could not be read, so no verdict was reached.",
  cancelled: "This row was cancelled before it was checked; no verdict was reached.",
  stale_ledger_data: "The ledger data read was stale, so the verdict may not reflect current state.",
  stale_account_cache: "Account state came from an older ledger than the verdict claims; re-check.",
  ledger_sequence_regression: "The provider reported a ledger sequence going backwards; its data cannot be trusted for this verdict.",
  snapshot_inconsistent: "Reads spanned inconsistent ledger snapshots; re-check for a single consistent view.",
  ledger_unavailable: "The latest ledger could not be read, so freshness is unverified.",
  base_reserve_unavailable: "The base reserve could not be read, so reserve math is unverified.",
  fee_estimate_unavailable: "No fee estimate was available; the fee check is unverified.",
  issuer_flags_unavailable: "Issuer freeze/clawback flags could not be read and are unverified.",
  provider_data_malformed: "The provider returned malformed data; dependent checks are unverified.",
};
export function explainFinding(finding) {
  const f = finding && typeof finding === "object" ? finding : {};
  const severity = typeof f.severity === "string" ? f.severity : "info";
  const group = severity === "fail" ? "failed"
    : severity === "risk" ? "warning" : "evidence";
  return {
    group, severity, code: typeof f.code === "string" ? f.code : "unknown",
    plain: PLAIN[f.code] || "See the technical detail below.",
    technical: typeof f.message === "string" ? f.message : "",
    action: typeof f.fix === "string" && f.fix ? f.fix : null,
    source: typeof f.source === "string" ? f.source : null,
    checkedAt: typeof f.checkedAt === "string" ? f.checkedAt : null,
    uncertainty: typeof f.uncertainty === "string" ? f.uncertainty : null,
  };
}
export function groupFindings(result) {
  const out = { failed: [], warnings: [], evidence: [] };
  for (const f of (result && Array.isArray(result.findings) ? result.findings : [])) {
    const e = explainFinding(f);
    out[e.group === "failed" ? "failed" : e.group === "warning" ? "warnings" : "evidence"].push(e);
  }
  return out;
}
// Recommended next actions, in order, deduplicated: failed-check fixes
// first, then warnings, then the standing re-check advice.
export function recommendedActions(result, plan, nowMs = Date.now()) {
  const risk = riskLabel(result, nowMs);
  const groups = groupFindings(result);
  const actions = [];
  const push = (a) => { if (a && !actions.includes(a)) actions.push(a); };
  if (risk.label === "STALE") push("Re-run pre-flight now; this verdict is stale.");
  for (const e of groups.failed) push(e.action || e.plain);
  for (const e of groups.warnings) push(e.action || e.plain);
  if (plan && Array.isArray(plan.blockers)) for (const b of plan.blockers) push(b);
  if (plan && plan.steps && plan.steps.length)
    push(`Follow the ${plan.steps.length} repair step(s) in order, then re-run pre-flight before sending.`);
  if (risk.label === "GO")
    push("Re-run pre-flight immediately before signing; GO describes ledger state at check time only.");
  return actions.slice(0, 12);
}

// --- Repair center explanation -----------------------------------------
const STEP_CHANGE = {
  create_account: "Creates the destination account on-chain.",
  sponsored_create_trustline: "Sponsor creates the account and sponsors its trustline reserve (co-signed).",
  change_trust: "Recipient opens/raises a trustline for the asset.",
  raise_limit: "Recipient raises their trustline limit.",
  claimable_fallback: "Sender parks the funds in a claimable balance the recipient can claim later.",
  claim_balance: "Recipient claims the parked claimable balance.",
  issuer_authorize: "Issuer authorizes the recipient's trustline.",
  memo_correction: "Sender re-issues the payment with the corrected memo/muxed id.",
  replace_issuer: "Sender swaps the look-alike issuer for the known issuer (or native XLM).",
  split_payment: "Sender splits the payment into tranches that fit the current limit.",
  fee_bump: "A sponsor wraps the transaction in a fee-bump and pays the fee.",
  top_up_sender: "Instruction only: sender must first receive funds; no transaction exists yet.",
  payment: "The payment itself, once every prior step has confirmed.",
};
export function repairExplanation(result, plan, nowMs = Date.now()) {
  const groups = groupFindings(result);
  const risk = riskLabel(result, nowMs);
  const steps = (plan && Array.isArray(plan.steps) ? plan.steps : []).map((st) => ({
    kind: st.kind, title: st.title, detail: st.detail,
    change: STEP_CHANGE[st.kind] || "See the step detail.",
    signerRole: st.signerRole, signer: st.signer || null,
    approval: st.kind === "top_up_sender"
      ? "No signature: the sender must be funded first."
      : `Needs approval/signature from the ${st.signerRole}` +
        (st.signer ? ` (${st.signer})` : " (address not supplied yet)") +
        ". Pre-Flight never signs.",
    resource: st.reserveLockedXlm === null || st.reserveLockedXlm === undefined
      ? "Reserve locked: unverified (base reserve unreadable)."
      : Number(st.reserveLockedXlm) > 0
        ? `Locks ${st.reserveLockedXlm} XLM reserve; fee paid by ${st.feePayer || st.signerRole}.`
        : `No reserve locked; fee paid by ${st.feePayer || st.signerRole}.`,
    reserveLockedXlm: st.reserveLockedXlm ?? null,
    prerequisites: Array.isArray(st.prerequisites) ? st.prerequisites : [],
    warning: st.warning || null,
  }));
  const reserves = steps.map((s) => s.reserveLockedXlm);
  const totalReserveLockedXlm = reserves.some((r) => r === null)
    ? null
    : reserves.reduce((sum, r) => sum + (Number(r) || 0), 0).toFixed(7);
  return {
    status: plan ? plan.status : null,
    whatWrong: [...groups.failed, ...groups.warnings].map((e) => e.plain),
    why: risk.plain,
    note: plan ? plan.note : null,
    blockers: plan && Array.isArray(plan.blockers) ? plan.blockers : [],
    steps, totalReserveLockedXlm,
    approvalRoles: [...new Set(steps.map((s) => s.signerRole))],
  };
}

// --- Batch preview -------------------------------------------------------
// Pure preview of parsed CSV rows before any network read: counts,
// duplicates, missing fields, per-asset totals, capped sample.
export const BATCH_PREVIEW_SAMPLE = 5;
export function batchPreview(inputs) {
  const rows = Array.isArray(inputs) ? inputs : [];
  const destinations = new Set(), assets = new Set(), seen = new Set();
  const totals = new Map();
  let duplicates = 0, incomplete = 0;
  for (const r of rows) {
    const row = r && typeof r === "object" ? r : {};
    const dest = String(row.destination ?? "").trim();
    const code = String(row.assetCode ?? "XLM").trim() || "XLM";
    const issuer = String(row.assetIssuer ?? "").trim();
    const amount = String(row.amount ?? "").trim();
    if (dest) destinations.add(dest);
    assets.add(issuer ? `${code}:${issuer}` : code);
    if (!dest || !amount) incomplete++;
    const key = [dest, code, issuer, amount, String(row.memo ?? ""), String(row.source ?? "")].join("|");
    if (seen.has(key)) duplicates++; else seen.add(key);
    const n = Number(amount);
    if (Number.isFinite(n)) {
      const k = issuer ? `${code}:${issuer}` : code;
      totals.set(k, (totals.get(k) || 0) + n);
    }
  }
  return {
    total: rows.length,
    uniqueDestinations: destinations.size,
    uniqueAssets: assets.size,
    duplicates, incomplete,
    totalsByAsset: [...totals.entries()].slice(0, 20)
      .map(([asset, total]) => ({ asset, total: String(total) })),
    sample: rows.slice(0, BATCH_PREVIEW_SAMPLE).map((r) => ({
      destination: String((r && r.destination) ?? ""),
      amount: String((r && r.amount) ?? ""),
      assetCode: String((r && r.assetCode) ?? "XLM"),
      assetIssuer: String((r && r.assetIssuer) ?? ""),
    })),
    sampleHidden: Math.max(0, rows.length - BATCH_PREVIEW_SAMPLE),
  };
}

// --- Honest session dashboard -------------------------------------------
// In-memory only, capped. Every number is counted from records the UI
// actually observed this session; empty activity stays visibly empty.
export const SESSION_CAPS = { inspections: 200, batches: 50, providerChecks: 50, guardian: 50 };
export function createSessionActivity() {
  return { inspections: [], batches: [], providerChecks: [], guardian: [], claimableAudits: 0 };
}
const capTail = (arr, cap) => arr.slice(Math.max(0, arr.length - cap));
export function recordInspections(state, results, meta = {}) {
  const rows = (Array.isArray(results) ? results : []).map((r) => ({
    destination: String((r && r.input && r.input.destination) ?? ""),
    source: String((r && r.input && r.input.source) ?? ""),
    amount: String((r && r.input && r.input.amount) ?? ""),
    assetCode: String((r && r.input && r.input.assetCode) ?? "XLM"),
    assetIssuer: String((r && r.input && r.input.assetIssuer) ?? ""),
    status: r && typeof r.status === "string" ? r.status : "ERROR",
    codes: (r && Array.isArray(r.findings) ? r.findings : []).map((f) => f && f.code).filter(Boolean),
    freshnessState: r && r.provenance && r.provenance.freshness ? r.provenance.freshness.state : null,
    checkedAt: (r && r.checkedAt) || meta.at || new Date().toISOString(),
    network: meta.network || (r && r.provenance && r.provenance.network) || null,
    kind: meta.kind || "single",
  }));
  return { ...state, inspections: capTail([...state.inspections, ...rows], SESSION_CAPS.inspections) };
}
export function recordBatch(state, batch = {}) {
  const entry = {
    total: Number(batch.total) || 0,
    completed: Number(batch.completed) || 0,
    cancelled: Number(batch.cancelled) || 0,
    partial: Boolean(batch.partial),
    network: batch.network || null,
    at: batch.at || new Date().toISOString(),
    counts: batch.counts && typeof batch.counts === "object" ? { ...batch.counts } : {},
  };
  return { ...state, batches: capTail([...state.batches, entry], SESSION_CAPS.batches) };
}
export function recordProviderCheck(state, check = {}) {
  const entry = {
    network: check.network || null,
    ok: Boolean(check.ok),
    latencyMs: Number.isFinite(check.latencyMs) ? Math.round(check.latencyMs) : null,
    ledgerSequence: check.ledgerSequence ?? null,
    error: check.error ? String(check.error) : null,
    requests: Number.isFinite(check.requests) ? check.requests : null,
    errors: Number.isFinite(check.errors) ? check.errors : null,
    at: check.at || new Date().toISOString(),
  };
  return { ...state, providerChecks: capTail([...state.providerChecks, entry], SESSION_CAPS.providerChecks) };
}
export function recordGuardian(state, event = {}) {
  const entry = {
    action: String(event.action || "unsigned-xdr-validation"),
    ok: Boolean(event.ok),
    detail: event.detail ? String(event.detail) : null,
    at: event.at || new Date().toISOString(),
  };
  return { ...state, guardian: capTail([...state.guardian, entry], SESSION_CAPS.guardian) };
}
export function summarizeSession(state, nowMs = Date.now()) {
  const s = state && typeof state === "object" ? state : createSessionActivity();
  const inspections = Array.isArray(s.inspections) ? s.inspections : [];
  const accounts = new Set();
  const riskDistribution = { GO: 0, RISKY: 0, "WILL FAIL": 0, STALE: 0 };
  for (const r of inspections) {
    if (r.destination) accounts.add(r.destination);
    if (r.source) accounts.add(r.source);
    const label = riskLabel({ status: r.status, checkedAt: r.checkedAt,
      findings: (r.codes || []).map((code) => ({ code })),
      provenance: r.freshnessState ? { freshness: { state: r.freshnessState } } : null }, nowMs).label;
    riskDistribution[label]++;
  }
  const batches = Array.isArray(s.batches) ? s.batches : [];
  const providerChecks = Array.isArray(s.providerChecks) ? s.providerChecks : [];
  const guardian = Array.isArray(s.guardian) ? s.guardian : [];
  const lastProvider = providerChecks.length ? providerChecks[providerChecks.length - 1] : null;
  const hasActivity = inspections.length > 0 || batches.length > 0 ||
    providerChecks.length > 0 || guardian.length > 0 || (s.claimableAudits || 0) > 0;
  return {
    hasActivity,
    accountsChecked: accounts.size,
    paymentsAnalyzed: inspections.length,
    riskDistribution,
    recentInspections: inspections.slice(-8).reverse(),
    batchActivity: {
      runs: batches.length,
      rows: batches.reduce((n, b) => n + (b.total || 0), 0),
      partialRuns: batches.filter((b) => b.partial).length,
      last: batches.length ? batches[batches.length - 1] : null,
    },
    providerHealth: lastProvider ? {
      ...lastProvider,
      checks: providerChecks.length,
      failures: providerChecks.filter((c) => !c.ok).length,
    } : null,
    guardianActivity: guardian.length ? {
      total: guardian.length,
      ok: guardian.filter((g) => g.ok).length,
      failed: guardian.filter((g) => !g.ok).length,
      last: guardian[guardian.length - 1],
    } : null,
    claimableAudits: s.claimableAudits || 0,
    systemStatus: !hasActivity
      ? "No activity yet this session — run a check to populate this dashboard."
      : lastProvider && !lastProvider.ok
        ? "Last provider check failed; verdicts may be unavailable until it recovers."
        : riskDistribution.STALE > 0
          ? `${riskDistribution.STALE} verdict(s) are stale; re-run before signing.`
          : "Session activity recorded locally; nothing is stored or sent anywhere.",
  };
}
