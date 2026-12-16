import { HorizonClient, preflightOne, preflightBatch, parseCsv, summarize, sep7PayLink, KNOWN_ISSUERS } from "./src/core.js?v=20261216rc3";
import { buildRepairPlan, buildBatchRepairPlan, repairManifestCsv } from "./src/repair.js?v=20261216rc3";
import { buildStepXdr } from "./src/xdr.js?v=20261216rc3";
import { createTracker, markSubmitted, refreshTracker, trackerSummary } from "./src/tracking.js?v=20261216rc3";
import { auditClaimable, buildReclaimPlan, buildReclaimXdr } from "./src/claimable.js?v=20261216rc3";
import { responsibleParty } from "./src/intelligence.js?v=20261216rc3";
import { optimizeBatch } from "./src/batch-optimizer.js?v=20261216rc3";
import { freshnessPillState, renderWindow, RENDER_CAP, escapeHtml, riskLabel,
  groupFindings, recommendedActions, repairExplanation, batchPreview,
  createSessionActivity, recordInspections, recordBatch, recordProviderCheck,
  recordGuardian, summarizeSession, WEB_BATCH_CAP, WEB_CSV_MAX_BYTES,
  batchCapState, csvFileSizeState, debounce, agedBadgeLabel } from "./src/web-ux.js?v=20261216rc3";

const $ = (id) => document.getElementById(id);
let lastResults = [];
let lastPlans = [];
let trackers = {};
// Network the displayed verdicts were checked on. XDR/tracker
// actions must use the VERDICT's network, never the current select
// value at click time (switching the select after a check would
// otherwise build wrong-network XDR for a mainnet verdict).
let lastNetwork = null;
const verdictNetwork = (r) =>
  r?.provenance?.network || lastNetwork || $("network").value;
const repairOpts = () => ({ sponsor: $("sponsor").value.trim(), correctedMemo: $("correctedMemo").value.trim(), preferClaimable: $("preferClaimable").checked });

const esc = escapeHtml; // one escaping rule for all interpolated HTML
function short(v, head = 10, tail = 6) { const s = String(v ?? ""); return s.length > head + tail + 1 ? `${s.slice(0, head)}…${s.slice(-tail)}` : s; }
function truncCopy(v, label) { return `<span class="mono trunc" title="${esc(v)}">${esc(short(v))}</span><button type="button" class="btn btn-ghost btn-sm copy-val" data-copy="${esc(v)}" aria-label="Copy ${esc(label)}">Copy</button>`; }
function shortenAddrs(s) { return String(s ?? "").replace(/\b[GM][A-Z2-7]{55}\b/g, (a) => short(a)); }
function stepBuildNote(st) {
  if (st.execution === "alternative")
    return "Exclusive alternative: build/sign this INSTEAD of the primary payment step, never in addition (signing both pays twice).";
  if (st.kind === "top_up_sender") return "Instruction only — no XDR exists for funds that do not exist yet.";
  if (!st.signer) return st.signerRole.includes("sponsor")
    ? "Enter a sponsor address above and re-run to build this XDR."
    : "Enter the sender address above and re-run to build this XDR.";
  if (st.kind === "claim_balance") return "Needs the claimable balance id from the confirmed create transaction.";
  return "";
}

const ICONS = {
  GO: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12.5l5 5L20 6.5" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  RISKY: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3L22 20H2L12 3z" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"/><path d="M12 10v5" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/><circle cx="12" cy="17.6" r="1.3" fill="currentColor"/></svg>',
  WILL_FAIL: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5l14 14M19 5L5 19" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"/></svg>',
  ERROR: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2.2"/><path d="M12 7v6" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/><circle cx="12" cy="16.6" r="1.3" fill="currentColor"/></svg>',
};


// Honest session dashboard: in-memory only, counted solely from
// activity observed in this tab. Reloading resets it to empty.
let session = createSessionActivity();
let lastDashboardSignature = null;
function renderDashboard() {
  const d = summarizeSession(session);
  // Render only when something actually changed: the 5s freshness
  // interval calls this every tick, but an unchanged dashboard must
  // not churn the DOM (layout, screen-reader live regions) each time.
  const signature = JSON.stringify([d.hasActivity, d.accountsChecked,
    d.paymentsAnalyzed, d.riskDistribution, d.systemStatus,
    d.recentInspections.map((r) => [r.checkedAt, r.status, r.destination]),
    d.providerHealth, d.batchActivity, d.guardianActivity, d.claimableAudits]);
  if (signature === lastDashboardSignature) return;
  lastDashboardSignature = signature;
  // Empty dashboard stays compact so the checker is close to the hero;
  // it expands only once real session activity exists.
  $("dashboard").classList.toggle("dashboard-empty", !d.hasActivity);
  $("systemStatus").textContent = d.systemStatus;
  const dist = d.riskDistribution;
  const distTotal = Math.max(1, d.paymentsAnalyzed);
  const bar = (label, n, cls) => `<div class="dist-row"><span class="dist-label">${label}</span>
    <span class="dist-track" role="img" aria-label="${label}: ${n} of ${d.paymentsAnalyzed}"><span class="dist-fill ${cls}" style="width:${Math.round((n / distTotal) * 100)}%"></span></span>
    <strong>${n}</strong></div>`;
  $("dashGrid").innerHTML = `
    <div class="dash-stat"><strong>${d.accountsChecked}</strong><span>accounts checked (unique destinations + senders)</span></div>
    <div class="dash-stat"><strong>${d.paymentsAnalyzed}</strong><span>payments analyzed this session</span></div>
    <div class="dash-stat dash-dist"><span class="dash-dist-h">Risk distribution (live; verdicts age into STALE)</span>
      ${d.paymentsAnalyzed ? bar("GO", dist.GO, "dist-go") + bar("RISKY", dist.RISKY, "dist-risk") + bar("WILL FAIL", dist["WILL FAIL"], "dist-fail") + bar("STALE", dist.STALE, "dist-stale")
        : '<p class="sub dash-empty">No verdicts yet — distribution is empty, not estimated.</p>'}</div>
    <div class="dash-stat"><strong>${d.batchActivity.runs}</strong><span>batch runs · ${d.batchActivity.rows} rows · ${d.batchActivity.partialRuns} partial</span></div>
    <div class="dash-stat"><strong>${d.claimableAudits}</strong><span>claimable audits this session</span></div>`;
  $("dashRecent").innerHTML = d.recentInspections.length
    ? `<ul class="dash-list">${d.recentInspections.map((r) => {
        const risk = riskLabel({ status: r.status, checkedAt: r.checkedAt,
          findings: r.codes.map((code) => ({ code })),
          provenance: r.freshnessState ? { freshness: { state: r.freshnessState } } : null });
        return `<li><span class="risk-chip risk-${risk.labelKey}">${risk.label}</span>
          <span>${esc(r.amount)} ${esc(r.assetCode)} → <span class="mono" title="${esc(r.destination)}">${esc(short(r.destination))}</span></span>
          <span class="sub">${esc(r.kind)} · ${esc(r.network || "")} · ${esc(r.checkedAt)}</span></li>`;
      }).join("")}</ul>`
    : '<p class="sub dash-empty">No inspections yet this session.</p>';
  const ph = d.providerHealth;
  $("dashProvider").innerHTML = ph
    ? `<p>${ph.ok ? '<span class="risk-chip risk-GO">REACHABLE</span>' : '<span class="risk-chip risk-WILL_FAIL">FAILED</span>'}
       ${esc(ph.network || "")} · checked ${esc(ph.at)}${ph.latencyMs === null ? "" : ` · ${ph.latencyMs} ms`}
       ${ph.ledgerSequence === null || ph.ledgerSequence === undefined ? "" : ` · ledger ${esc(ph.ledgerSequence)}`}</p>
       <p class="sub">${ph.checks} provider check(s) this session, ${ph.failures} failed${ph.requests === null ? "" : ` · last client: ${ph.requests} requests, ${ph.errors} errors`}${ph.error ? ` · last error: ${esc(ph.error)}` : ""}</p>`
    : '<p class="sub dash-empty">Provider not checked yet this session. Run a check, or use “Check provider now”.</p>';
  const g = d.guardianActivity, b = d.batchActivity;
  $("dashBatchGuardian").innerHTML = (b.runs || g)
    ? `${b.runs ? `<p>Batch: ${b.runs} run(s), ${b.rows} rows, ${b.partialRuns} partial${b.last ? ` · last ${esc(b.last.at)} (${b.last.completed}/${b.last.total} completed${b.last.cancelled ? `, ${b.last.cancelled} cancelled` : ""})` : ""}</p>` : '<p class="sub dash-empty">No batch runs yet this session.</p>'}
       ${g ? `<p>Guardian (unsigned-XDR validation in browser): ${g.total} attempt(s), ${g.ok} valid, ${g.failed} failed · last ${esc(g.last.at)}</p>` : '<p class="sub dash-empty">No guardian XDR validations yet this session.</p>'}`
    : '<p class="sub dash-empty">No batch or guardian activity yet this session.</p>';
}
function noteProviderFromResults(client, network, results) {
  // Record provider health only from a real read outcome: a verdict
  // carrying ledger provenance, or an ERROR verdict. Local-only
  // validation (no network read) records nothing.
  const rows = Array.isArray(results) ? results : [];
  const read = rows.find((r) => r && r.provenance && r.provenance.ledgerSequence !== null && r.provenance.ledgerSequence !== undefined);
  const failed = rows.find((r) => r && r.status === "ERROR");
  if (!read && !failed) return;
  const stats = client && typeof client.statsSnapshot === "function" ? client.statsSnapshot() : null;
  session = recordProviderCheck(session, { network, ok: Boolean(read) && !failed,
    ledgerSequence: read ? read.provenance.ledgerSequence : null,
    requests: stats ? stats.requests : null, errors: stats ? stats.errors : null,
    error: failed && failed.findings && failed.findings[0] ? failed.findings[0].message : null });
}
function noteGuardian(ok, detail) {
  session = recordGuardian(session, { ok, detail });
  renderDashboard();
}

function setBusy(btn, busy, label) {
  if (!btn) return;
  if (busy) {
    btn.dataset.label = btn.textContent;
    btn.disabled = true;
    btn.innerHTML = `<span class="spinner" aria-hidden="true"></span>${esc(label)}`;
  } else {
    btn.disabled = false;
    if (btn.dataset.label) btn.textContent = btn.dataset.label;
  }
}

// One active run at a time: every run button locks while any run
// (single/demo/batch/audit/provider) is in flight, so overlapping
// runs cannot interleave results, session records or renders.
// The batch Cancel button is deliberately not locked.
let activeRun = false;
const RUN_BUTTON_IDS = ["singleBtn", "demoBtn", "heroDemo", "emptyDemo",
  "batchBtn", "auditBtn", "providerCheckBtn"];
function beginRun() {
  if (activeRun) return false;
  activeRun = true;
  for (const id of RUN_BUTTON_IDS) { const b = $(id); if (b) b.disabled = true; }
  return true;
}
function endRun() {
  activeRun = false;
  for (const id of RUN_BUTTON_IDS) { const b = $(id); if (b) b.disabled = false; }
}
function showError(id, message, retryFn) {
  const el = $(id);
  el.textContent = message || "";
  el.hidden = !message;
  if (message && retryFn) {
    const btn = document.createElement("button");
    btn.type = "button"; btn.className = "btn btn-ghost btn-sm retry-btn";
    btn.textContent = "Retry";
    btn.addEventListener("click", () => { showError(id, ""); retryFn(); });
    el.append(" ", btn);
  }
}
function freshnessPill(r) {
  const f = r.provenance && r.provenance.freshness;
  if (!f) return "";
  const checkedAt = r.provenance.checkedAt || "";
  const { stale, ageSeconds } = freshnessPillState(checkedAt);
  if (stale)
    return `<span class="pill fresh-stale" data-checked-at="${esc(checkedAt)}" title="Verdict describes ledger state at check time; re-run before signing">stale · checked ${ageSeconds}s ago — re-run</span>`;
  const age = f.ageSeconds == null ? "" : ` · ledger age ${f.ageSeconds}s`;
  const cls = f.state === "FRESH" ? "fresh-ok" : "fresh-warn";
  return `<span class="pill ${cls}" data-checked-at="${esc(checkedAt)}" title="${esc(f.reason || "Ledger read was fresh at check time")}">freshness: ${esc(f.state)}${age}</span>`;
}
// Pills AND verdict badges age in place: once a verdict is >60s old
// it must stop reading FRESH/GO even if the user never re-runs the
// check. A GO/RISKY badge becomes STALE; WILL FAIL never softens.
setInterval(() => {
  document.querySelectorAll(".pill[data-checked-at]").forEach((el) => {
    const { stale, ageSeconds } = freshnessPillState(el.dataset.checkedAt);
    if (!stale) return;
    const text = `stale · checked ${ageSeconds}s ago — re-run`;
    if (el.textContent === text && el.className === "pill fresh-stale") return;
    el.className = "pill fresh-stale";
    el.textContent = text;
    el.title = "Verdict describes ledger state at check time; re-run before signing";
  });
  document.querySelectorAll("article.verdict[data-checked-at]").forEach((el) => {
    const aged = agedBadgeLabel(el.dataset.riskLabel, el.dataset.checkedAt);
    if (!aged) return;
    el.classList.remove(`risk-${el.dataset.riskLabel}`);
    el.dataset.riskLabel = aged;
    el.classList.add(`risk-${aged}`);
    el.setAttribute("aria-label",
      el.getAttribute("aria-label").replace(/: (GO|RISKY)$/, `: ${aged}`));
    const badge = el.querySelector(".badge");
    if (badge) badge.innerHTML = `${ICONS.RISKY}${aged}`;
    const plain = el.querySelector(".risk-plain");
    if (plain) plain.textContent =
      "This verdict is too old to rely on. Re-run the check to get a current answer before sending.";
  });
  renderDashboard(); // signature-guarded: re-renders only on change (STALE ageing)
}, 5000);

let renderLimit = RENDER_CAP;
function findingHtml(e, r) {
  const f = (r.findings || []).find((x) => x.code === e.code) || {};
  return `<div class="finding">
    <div class="finding-head">
      <span class="sev sev-${esc(e.severity)}">${esc(e.severity)}</span>
      <code>${esc(e.code)}</code>
      ${e.severity !== "info" ? `<span class="pill resp" title="Who must act to fix this">responsible: ${esc(responsibleParty(e.code))}</span>` : ""}
      ${e.uncertainty ? `<span class="pill resp">uncertainty: ${esc(e.uncertainty)}</span>` : ""}
    </div>
    <div>${esc(e.plain)}</div>
    ${e.technical && e.technical !== e.plain ? `<div class="fix"><strong>Technical:</strong> ${esc(e.technical)}</div>` : ""}
    ${e.action ? `<div class="fix"><strong>Fix:</strong> ${esc(e.action)}</div>` : ""}
    <div class="source">Source: ${esc(e.source || f.source || "-")} · checked ${esc(e.checkedAt || f.checkedAt || "-")}</div>
  </div>`;
}
function verdictSection(title, items, r, emptyText) {
  return `<section class="verdict-section" aria-label="${esc(title)}">
    <h3>${esc(title)} <span class="sub">(${items.length})</span></h3>
    ${items.length ? items.map((e) => findingHtml(e, r)).join("") : `<p class="sub">${esc(emptyText)}</p>`}
  </section>`;
}
// Repair plans are built lazily for the displayed window only: a
// 500-row batch must not pay 500 plan builds to show 100 cards.
// Exports call ensureAllPlans() to materialize every row on demand.
function planFor(i) {
  if (!(i in lastPlans)) {
    try { lastPlans[i] = buildRepairPlan(lastResults[i], repairOpts()); }
    catch { lastPlans[i] = null; }
  }
  return lastPlans[i];
}
function ensureAllPlans() {
  for (let i = 0; i < lastResults.length; i++) planFor(i);
  return lastPlans;
}
function render(results, { scroll = true, limit = RENDER_CAP, record = true, kind = "single", network = null, labels = null } = {}) {
  renderLimit = limit;
  lastResults = results;
  lastNetwork = network ||
    results.find((r) => r?.provenance?.network)?.provenance.network ||
    lastNetwork;
  lastPlans = [];
  trackers = {};
  const shownCount = Math.min(results.length, limit);
  for (let i = 0; i < shownCount; i++) {
    const p = planFor(i);
    if (p && p.steps.length) trackers[i] = createTracker(p);
  }
  if (record && results.length) {
    session = recordInspections(session, results, { kind, network: network || $("network").value });
    renderDashboard();
  }
  const s = summarize(results);
  const dist = { GO: 0, RISKY: 0, "WILL FAIL": 0, STALE: 0 };
  for (const r of results) dist[riskLabel(r).label]++;
  $("summary").innerHTML = [
    `<span class="stat"><span class="dot dot-muted"></span><strong>${s.total}</strong> checked</span>`,
    `<span class="stat"><span class="dot dot-go"></span><strong>${dist.GO}</strong> GO</span>`,
    `<span class="stat"><span class="dot dot-risk"></span><strong>${dist.RISKY}</strong> RISKY</span>`,
    `<span class="stat"><span class="dot dot-fail"></span><strong>${dist["WILL FAIL"]}</strong> WILL FAIL</span>`,
    dist.STALE ? `<span class="stat"><span class="dot dot-muted"></span><strong>${dist.STALE}</strong> STALE</span>` : "",
    `<span class="stat sub">underlying verdicts: ${s.GO} GO · ${s.RISKY} RISKY · ${s.WILL_FAIL} WILL FAIL${s.ERROR ? ` · ${s.ERROR} ERROR` : ""}</span>`,
  ].join("");
  $("exportJson").disabled = $("exportCsv").disabled = $("exportManifest").disabled = !results.length;
  if (results.length > 1) {
    try {
      // Optimizer runs on the displayed window only (same bound as
      // repair plans); when truncated the summary says so explicitly
      // instead of presenting window numbers as whole-batch numbers.
      const winResults = results.slice(0, shownCount);
      const opt = optimizeBatch(winResults, winResults.map((_, i) => planFor(i)));
      const overCap = [...opt.aggregates.bySenderAsset, ...opt.aggregates.byDestinationAsset]
        .filter((g) => g.fitsAggregate === false).length;
      $("summary").innerHTML += [
        `<span class="stat"><strong>${opt.duplicates.length}</strong> duplicate groups</span>`,
        `<span class="stat"><strong>${overCap}</strong> aggregates over capacity</span>`,
        `<span class="stat">signers: ${esc(opt.signerGroups.map((g) => `${g.signerRole} ${g.stepCount}`).join(", ") || "none")}</span>`,
        `<span class="stat">safe order: ${esc(opt.ordering.recommendedOrder.join(" → "))}</span>`,
        opt.fees.totalModeFeeXlm ? `<span class="stat">est. fees ${esc(opt.fees.totalModeFeeXlm)} XLM</span>` : "",
        shownCount < results.length
          ? `<span class="stat sub">optimizer stats cover first ${shownCount} of ${results.length} rows shown; exports cover all rows</span>` : "",
      ].join("");
    } catch { /* summary extras are best-effort; verdicts already rendered */ }
  }

  const win = renderWindow(results.length, renderLimit);
  $("results").innerHTML = results.length ? results.slice(0, win.shown).map((r, i) => {
    const risk = riskLabel(r);
    const groups = groupFindings(r);
    const actions = recommendedActions(r, lastPlans[i]);
    const repair = lastPlans[i] && lastPlans[i].status !== "GO"
      ? repairExplanation(r, lastPlans[i]) : null;
    const icon = risk.label === "GO" ? ICONS.GO : risk.label === "RISKY" || risk.label === "STALE" ? ICONS.RISKY : ICONS.WILL_FAIL;
    return `
    <article class="verdict ${esc(r.status)} risk-${risk.labelKey}" data-risk-label="${risk.label}" data-checked-at="${esc(r.checkedAt || (r.provenance && r.provenance.checkedAt) || "")}" aria-label="Payment ${i + 1}: ${risk.label}">
      <div class="verdict-top">
        <span class="badge">${icon}${risk.label}</span>
        ${labels && labels[i] ? `<span class="pill demo-label">${esc(labels[i])}</span>` : ""}
        <span class="pill resp" title="Original verdict status; presentation label never replaces it">verdict: ${esc(r.status.replace("_", " "))}</span>
        <span class="verdict-amount">${esc(r.input.amount)} ${esc(r.input.assetCode)}</span>
        <span class="verdict-dest">→ ${truncCopy(r.input.destination, "destination")}</span>
        ${freshnessPill(r)}
      </div>
      <p class="risk-plain">${esc(risk.plain)}</p>
      <p class="source">Technical: ${esc(risk.technical)}${r.input.assetIssuer ? ` · issuer ${esc(short(r.input.assetIssuer))}` : ""}${r.input.source ? ` · sender ${esc(short(r.input.source))}` : ""}${r.input.memo ? ` · memo “${esc(r.input.memo)}”` : ""}</p>
      ${repair ? `
      <div class="repair">
        <div class="repair-head"><strong>Repair center: ${esc(repair.status.replaceAll("_", " "))}</strong><span>${esc(repair.note || "")}</span></div>
        <p><strong>What is wrong:</strong> ${repair.whatWrong.length ? esc(repair.whatWrong.join(" ")) : "See failed checks above."}</p>
        <p><strong>Why it matters:</strong> ${esc(repair.why)}</p>
        <p class="sub">Total reserve locked by repair steps: ${repair.totalReserveLockedXlm === null ? "unverified (base reserve unreadable)" : `${esc(repair.totalReserveLockedXlm)} XLM`}
          · approval needed from: ${esc(repair.approvalRoles.join(", ") || "nobody")}</p>
        ${repair.blockers.map((b) => `<div class="finding"><span class="sev sev-fail">blocker</span> ${esc(b)}</div>`).join("")}
        <ol class="repair-steps">
        ${lastPlans[i].steps.map((st, j) => `
          <li>
            <div><span class="pill">${esc(st.signerRole)}</span> <strong>${esc(st.title)}</strong>
            <span class="track-status" id="track-${i}-${j}">unsigned</span></div>
            <div><strong>What changes:</strong> ${esc(repair.steps[j].change)}</div>
            <div title="${esc(st.detail)}">${esc(shortenAddrs(st.detail))}</div>
            <div class="source"><strong>Resource:</strong> ${esc(repair.steps[j].resource)}</div>
            <div class="source"><strong>Approval:</strong> ${esc(repair.steps[j].approval)}</div>
            ${repair.steps[j].prerequisites.length ? `<div class="source"><strong>Before this step:</strong> ${esc(repair.steps[j].prerequisites.join("; "))}</div>` : ""}
            ${st.warning ? `<div class="fix"><strong>Warning:</strong> ${esc(st.warning)}</div>` : ""}
            <div class="verdict-actions">
              ${st.signer && st.kind !== "top_up_sender" ? `
              <button type="button" class="btn btn-ghost btn-sm step-xdr" data-i="${i}" data-j="${j}">${st.execution === "alternative" ? "Build XDR (alternative — instead, not in addition)" : "Build unsigned XDR"}</button>
              <button type="button" class="btn btn-ghost btn-sm step-mark" data-i="${i}" data-j="${j}">Mark submitted (tx hash)</button>
              <button type="button" class="btn btn-ghost btn-sm step-check" data-i="${i}" data-j="${j}">Check confirmation</button>
              ${stepBuildNote(st) ? `<span class="step-note">${esc(stepBuildNote(st))}</span>` : ""}` : `
              <button type="button" class="btn btn-ghost btn-sm" disabled aria-disabled="true">Build unsigned XDR</button>
              <span class="step-note">${esc(stepBuildNote(st))}</span>`}
            </div>
            <div class="mono xdrOut" id="xdr-${i}-${j}" aria-live="polite"></div>
          </li>`).join("")}
        </ol>
        <div class="source">Sign in your own wallet — Pre-Flight never signs or submits. Rebuild XDR after any sequence change; re-run pre-flight after each confirmed step.</div>
      </div>` : ""}
      ${r.status === "GO" ? `
      <div class="verdict-actions">
        <button type="button" class="btn btn-ghost btn-sm copy-sep7" data-i="${i}">Copy SEP-7 link</button>
        <button type="button" class="btn btn-ghost btn-sm xdr" data-i="${i}">Build unsigned XDR</button>
        <span class="sep7 mono trunc" title="${esc(sep7PayLink(r.input))}">${esc(short(sep7PayLink(r.input), 72, 10))}</span>
      </div>
      <div class="mono xdrOut" aria-live="polite"></div>` : ""}
      <details class="verdict-details"><summary>Why — failed checks (${groups.failed.length}), warnings (${groups.warnings.length}), evidence (${groups.evidence.length}) &amp; recommended actions</summary>
      ${verdictSection("Failed checks", groups.failed, r, "No failed checks.")}
      ${verdictSection("Warnings", groups.warnings, r, "No warnings.")}
      <section class="verdict-section" aria-label="Evidence">
        <h3>Evidence <span class="sub">(${groups.evidence.length})</span></h3>
        ${groups.evidence.length ? groups.evidence.map((e) => findingHtml(e, r)).join("") : '<p class="sub">No supporting evidence findings.</p>'}
        ${r.feeEstimate ? `<div class="source">Fee estimate: mode ${esc(r.feeEstimate.modeXlm)} XLM · p90 ${esc(r.feeEstimate.p90Xlm)} XLM</div>` : ""}
        ${r.provenance ? `<div class="source">Provenance: ledger ${esc(r.provenance.ledgerSequence ?? "n/a (local)")} closed ${esc(r.provenance.ledgerClosedAt ?? "-")} · checked ${esc(r.provenance.checkedAt)} · ${esc(r.provenance.source)}</div>
        <div class="source">Validity: re-check after ${esc(r.provenance.validity.recommendedRecheckAfterSeconds)}s. ${esc(r.provenance.validity.warning)}</div>` : ""}
        ${r.receipt ? `<div class="source">Receipt sha256: ${truncCopy(r.receipt.digest, "receipt digest")}</div>` : ""}
      </section>
      <section class="verdict-section" aria-label="Recommended actions">
        <h3>Recommended actions</h3>
        ${actions.length ? `<ol class="action-list">${actions.map((a) => `<li>${esc(a)}</li>`).join("")}</ol>` : '<p class="sub">No action needed beyond re-checking before signing.</p>'}
      </section>
      </details>
    </article>`;
  }).join("")
    : `<div class="empty"><p><strong>No rows to check.</strong></p><p class="sub">Add a destination or paste CSV rows, then run again.</p></div>`;
  if (win.hasMore) {
    const more = document.createElement("div");
    more.className = "render-cap-note";
    more.innerHTML = `<p class="sub">Showing ${win.shown} of ${results.length} verdicts (render cap; summary and exports cover all rows).</p>`;
    const btn = document.createElement("button");
    btn.type = "button"; btn.className = "btn btn-ghost";
    btn.textContent = `Show ${Math.min(RENDER_CAP, win.hidden)} more verdicts`;
    btn.addEventListener("click", () => render(lastResults, { scroll: false, limit: win.nextLimit, record: false }));
    more.append(btn);
    $("results").append(more);
  }

  document.querySelectorAll(".copy-val").forEach((btn) => btn.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(btn.dataset.copy); btn.textContent = "Copied"; }
    catch { btn.textContent = "Copy failed"; }
    setTimeout(() => { btn.textContent = "Copy"; }, 2000);
  }));
  document.querySelectorAll(".xdr").forEach((btn) => btn.addEventListener("click", async () => {
    const out = btn.closest(".verdict").querySelector(".xdrOut");
    setBusy(btn, true, "Building…");
    out.textContent = "";
    try {
      const xdr = await buildUnsignedXdr(lastResults[Number(btn.dataset.i)].input, verdictNetwork(lastResults[Number(btn.dataset.i)]));
      out.textContent = xdr;
      noteGuardian(true, "payment XDR built and round-trip validated");
    } catch (e) {
      out.textContent = `XDR build unavailable in browser (${e.message}); use the SEP-7 link above or the CLI.`;
      noteGuardian(false, e.message);
    } finally { setBusy(btn, false); }
  }));
  document.querySelectorAll(".copy-sep7").forEach((btn) => btn.addEventListener("click", async () => {
    const link = sep7PayLink(lastResults[Number(btn.dataset.i)].input);
    try { await navigator.clipboard.writeText(link); btn.textContent = "Copied"; }
    catch { btn.textContent = "Copy failed — select the link"; }
    setTimeout(() => { btn.textContent = "Copy SEP-7 link"; }, 2200);
  }));

  document.querySelectorAll(".step-xdr").forEach((btn) => btn.addEventListener("click", async () => {
    const i = Number(btn.dataset.i), j = Number(btn.dataset.j);
    const out = $(`xdr-${i}-${j}`); setBusy(btn, true, "Building…");
    try {
      const SDK = await import("https://cdn.jsdelivr.net/npm/@stellar/stellar-sdk@17.5.0/+esm");
      const step = lastPlans[i].steps[j];
      const opts = step.kind === "claim_balance" ? { balanceId: (prompt("Paste the claimable balance id from the confirmed create transaction:") || "").trim() } : {};
      if (step.kind === "claim_balance" && !opts.balanceId) throw new Error("balance id required — take it from the confirmed createClaimableBalance transaction");
      out.textContent = await buildStepXdr(step, lastResults[i].input, new HorizonClient(verdictNetwork(lastResults[i])), SDK, opts);
      btn.textContent = "Rebuild unsigned XDR";
      noteGuardian(true, `repair step XDR built (${step.kind})`);
    } catch (e) { out.textContent = `XDR build failed: ${e.message}`; noteGuardian(false, e.message); }
    finally { btn.disabled = false; }
  }));
  document.querySelectorAll(".step-mark").forEach((btn) => btn.addEventListener("click", () => {
    const i = Number(btn.dataset.i), j = Number(btn.dataset.j);
    const hash = prompt("Paste the submitted transaction hash (64 hex):");
    if (!hash) return;
    try { markSubmitted(trackers[i], lastPlans[i].steps[j].id, hash.trim()); $(`track-${i}-${j}`).textContent = "submitted"; }
    catch (e) { alert(e.message); }
  }));
  document.querySelectorAll(".step-check").forEach((btn) => btn.addEventListener("click", async () => {
    const i = Number(btn.dataset.i), j = Number(btn.dataset.j);
    setBusy(btn, true, "Checking…");
    try {
      await refreshTracker(trackers[i], new HorizonClient(verdictNetwork(lastResults[i])));
      const s = trackerSummary(trackers[i]);
      $(`track-${i}-${j}`).textContent = trackers[i].steps[j].status + (s.allConfirmed ? " — all confirmed, re-run pre-flight" : "");
    } catch (e) { alert(e.message); }
    finally { setBusy(btn, false); }
  }));
  if (scroll) $("resultsCard").scrollIntoView({ behavior: "smooth", block: "start" });
}

async function buildUnsignedXdr(input, network) {
  const SDK = await import("https://cdn.jsdelivr.net/npm/@stellar/stellar-sdk@17.5.0/+esm");
  const provider = new HorizonClient(network);
  // Source is a placeholder read-only account; the signer replaces it in their wallet.
  const placeholder = await provider.getAccount("GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF");
  if (!placeholder) throw new Error("placeholder source account unreadable");
  const source = new SDK.Account("GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF", placeholder.sequence);
  const asset = input.assetCode === "XLM" ? SDK.Asset.native() : new SDK.Asset(input.assetCode, input.assetIssuer);
  let tx = new SDK.TransactionBuilder(source, {
    fee: SDK.BASE_FEE,
    networkPassphrase: network === "testnet" ? SDK.Networks.TESTNET : SDK.Networks.PUBLIC,
  }).addOperation(SDK.Operation.payment({ destination: input.destination, asset, amount: String(input.amount) }));
  if (input.memo) tx = tx.addMemo(SDK.Memo.text(input.memo));
  const built = tx.setTimeout(300).build();
  const xdr = built.toXDR();
  // Round-trip validate before presenting (P0).
  const decoded = SDK.TransactionBuilder.fromXDR(xdr, network === "testnet" ? SDK.Networks.TESTNET : SDK.Networks.PUBLIC);
  if (decoded.operations.length !== 1 || decoded.operations[0].type !== "payment")
    throw new Error("built XDR failed round-trip validation");
  return xdr;
}

$("single").addEventListener("submit", async (e) => {
  e.preventDefault();
  showError("singleError", "");
  const input = { destination: $("dest").value.trim(), amount: $("amount").value.trim(), assetCode: ($("code").value.trim() || "XLM"), assetIssuer: $("issuer").value.trim(), memo: $("memo").value.trim(), source: $("source").value.trim() };
  if (!input.destination || !input.amount) { showError("singleError", "Destination and amount are required."); return; }
  if (!beginRun()) return;
  const runNetwork = $("network").value;
  setBusy($("singleBtn"), true, "Checking…");
  const client = new HorizonClient(runNetwork);
  try {
    const result = await preflightOne(input, client, { includeContext: true });
    noteProviderFromResults(client, runNetwork, [result]);
    render([result], { kind: "single", network: runNetwork });
  } catch (err) {
    session = recordProviderCheck(session, { network: runNetwork, ok: false, error: err.message });
    renderDashboard();
    showError("singleError", `Check failed: ${err.message}. Horizon may be rate-limiting — wait a moment and retry.`, () => $("single").requestSubmit());
  } finally { setBusy($("singleBtn"), false); endRun(); }
});

async function runDemo(btn) {
  if (!beginRun()) return;
  const usdc = KNOWN_ISSUERS.USDC.issuer;
  const holder = "GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH";
  const rows = [
    { destination: holder, amount: "25", assetCode: "USDC", assetIssuer: usdc, memo: "" },
    { destination: holder, amount: "25", assetCode: "USDC", assetIssuer: "GAVU7F5JQFKGWNJXAEML466TBS6J6APVWRWOVN5KWOTPBPMRFJF2NX5Y", memo: "" },
    { destination: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF", amount: "5", assetCode: "XLM", assetIssuer: "", memo: "" },
  ];
  const labels = ["Demo 1 of 3 · Genuine Circle USDC",
    "Demo 2 of 3 · Look-alike “USDC”, wrong issuer",
    "Demo 3 of 3 · Native XLM"];
  $("network").value = "mainnet";
  showError("singleError", "");
  const status = $("demoStatus");
  if (status) status.textContent = "Checking 3 live mainnet payments (read-only)…";
  setBusy(btn, true, "Checking live mainnet…");
  const client = new HorizonClient("mainnet");
  try {
    const results = await preflightBatch(rows, client, { includeContext: true });
    noteProviderFromResults(client, "mainnet", results);
    if (status) status.textContent = "Demo done — verdicts and repair plan below.";
    render(results, { kind: "demo", network: "mainnet", labels });
  } catch (err) {
    session = recordProviderCheck(session, { network: "mainnet", ok: false, error: err.message });
    renderDashboard();
    if (status) status.textContent = "";
    showError("singleError", `Demo failed: ${err.message}. Horizon may be rate-limiting — wait a moment and retry.`);
    $("singleError").scrollIntoView({ behavior: "smooth", block: "center" });
  } finally { setBusy(btn, false); endRun(); }
}
$("demoBtn").addEventListener("click", (e) => runDemo(e.currentTarget));
$("heroDemo").addEventListener("click", (e) => runDemo(e.currentTarget));
$("emptyDemo").addEventListener("click", (e) => runDemo(e.currentTarget));

function updateBatchPreview() {
  const box = $("batchPreview");
  const raw = $("csvText").value;
  const text = raw.trim();
  if (!text) { box.hidden = true; box.innerHTML = ""; return; }
  const sizeState = csvFileSizeState(new TextEncoder().encode(raw).length);
  if (sizeState.tooLarge) {
    box.hidden = false;
    box.innerHTML = `<p class="form-error">${esc(sizeState.warning)}</p>`;
    return;
  }
  let inputs;
  try { inputs = parseCsv(text); }
  catch (err) {
    box.hidden = false;
    box.innerHTML = `<p class="form-error">Preview unavailable: ${esc(err.message)}</p>`;
    return;
  }
  if (!inputs.length) { box.hidden = true; box.innerHTML = ""; return; }
  const pv = batchPreview(inputs);
  const capState = batchCapState(pv.total);
  box.hidden = false;
  box.innerHTML = `<h3>Batch preview <span class="sub">(local parse only — no network read yet)</span></h3>
    ${capState.overCap ? `<p class="form-error">${esc(capState.warning)}</p>` : ""}
    <p>${pv.total} row(s) · ${pv.uniqueDestinations} unique destination(s) · ${pv.uniqueAssets} asset(s)
    · ${pv.duplicates} exact duplicate(s) · ${pv.incomplete} incomplete row(s)</p>
    ${pv.totalsByAsset.length ? `<p class="sub">Totals: ${pv.totalsByAsset.map((t) => `${esc(t.total)} ${esc(t.asset)}`).join(" · ")}</p>` : ""}
    <ul class="dash-list">${pv.sample.map((r) => `<li><span>${esc(r.amount)} ${esc(r.assetCode)} → <span class="mono" title="${esc(r.destination)}">${esc(short(r.destination))}</span></span></li>`).join("")}</ul>
    ${pv.sampleHidden ? `<p class="sub">…and ${pv.sampleHidden} more row(s) not shown in preview.</p>` : ""}`;
}
// Debounced: typing/pasting must not re-parse the whole CSV per keystroke.
$("csvText").addEventListener("input", debounce(updateBatchPreview, 250));
async function loadCsvFile(file) {
  if (!file) return;
  const sizeState = csvFileSizeState(file.size);
  if (sizeState.tooLarge) { showError("batchError", sizeState.warning); return; }
  $("csvText").value = await file.text();
  $("fileName").textContent = file.name;
  showError("batchError", "");
  updateBatchPreview();
}
$("csvFile").addEventListener("change", (e) => loadCsvFile(e.target.files[0]));
const drop = $("dropZone");
["dragenter", "dragover"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add("drag"); }));
["dragleave", "drop"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove("drag"); }));
drop.addEventListener("drop", (e) => loadCsvFile(e.dataTransfer.files[0]));

$("batchBtn").addEventListener("click", async () => {
  showError("batchError", "");
  let inputs;
  try { inputs = parseCsv($("csvText").value); }
  catch (err) { showError("batchError", `Could not parse CSV: ${err.message}`); return; }
  if (!inputs.length) { showError("batchError", "No rows parsed. Expected columns: destination,asset_code,asset_issuer,amount,memo — or download the sample CSV."); return; }
  const capState = batchCapState(inputs.length);
  if (capState.overCap) { showError("batchError", capState.warning); return; }
  if (!beginRun()) return;
  const runNetwork = $("network").value;
  setBusy($("batchBtn"), true, "Checking batch…");
  const controller = new AbortController();
  const cancelBtn = $("batchCancelBtn");
  cancelBtn.hidden = false; cancelBtn.disabled = false;
  cancelBtn.onclick = () => { controller.abort(); cancelBtn.disabled = true;
    $("progressPartial").textContent = "Cancelling — rows not started yet will be marked cancelled (partial results)."; };
  $("progressPartial").textContent = "";
  $("progressWrap").hidden = false;
  const setProgress = (d, t) => {
    const pct = t ? Math.round((d / t) * 100) : 0;
    $("progressFill").style.width = `${pct}%`;
    $("progressBar").setAttribute("aria-valuenow", String(pct));
    $("progress").textContent = `Checked ${d} of ${t} rows…`;
  };
  setProgress(0, inputs.length);
  const client = new HorizonClient(runNetwork);
  try {
    const results = await preflightBatch(inputs, client,
      { onProgress: setProgress, includeContext: true, signal: controller.signal });
    setProgress(inputs.length, inputs.length);
    const cancelled = results.filter((r) => r.findings.some((f) => f.code === "cancelled")).length;
    const partial = cancelled > 0;
    $("progressPartial").textContent = partial
      ? `Partial results: ${inputs.length - cancelled} of ${inputs.length} rows checked; ${cancelled} cancelled before checking. Exports include the cancelled rows, marked ERROR/cancelled.`
      : `All ${inputs.length} rows checked. Exports (JSON/CSV/repair manifest) cover every row.`;
    noteProviderFromResults(client, runNetwork, results);
    session = recordBatch(session, { total: inputs.length,
      completed: inputs.length - cancelled, cancelled, partial,
      network: runNetwork, counts: summarize(results) });
    render(results, { kind: "batch", network: runNetwork });
  } catch (err) {
    session = recordProviderCheck(session, { network: runNetwork, ok: false, error: err.message });
    renderDashboard();
    showError("batchError", `Batch failed: ${err.message}. Horizon may be rate-limiting — wait a moment and retry.`, () => $("batchBtn").click());
  } finally {
    setBusy($("batchBtn"), false);
    endRun();
    cancelBtn.hidden = true;
    setTimeout(() => { $("progressWrap").hidden = true; }, 4000);
  }
});

function download(name, text, type) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click();
  URL.revokeObjectURL(a.href);
}
$("exportJson").addEventListener("click", () => download("preflight-report.json", JSON.stringify({ summary: summarize(lastResults), results: lastResults.map(({ context, ...r }) => r), repairPlans: ensureAllPlans() }, null, 2), "application/json"));
$("exportManifest").addEventListener("click", () => { ensureAllPlans(); download("repair-manifest.csv", repairManifestCsv(buildBatchRepairPlan(lastResults, repairOpts())), "text/csv"); });
$("exportCsv").addEventListener("click", () => {
  const lines = ["destination,asset_code,asset_issuer,amount,memo,verdict,codes"];
  for (const r of lastResults) lines.push([r.input.destination, r.input.assetCode, r.input.assetIssuer, r.input.amount, r.input.memo, r.status, r.findings.map((f) => f.code).join(";")].map((x) => `"${String(x ?? "").replace(/"/g, '""')}"`).join(","));
  download("preflight-report.csv", lines.join("\n"), "text/csv");
});

let lastAudit = null;
let lastAuditNetwork = null;
$("claimableForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  showError("auditError", "");
  const address = $("auditAddress").value.trim();
  if (!address) { showError("auditError", "Address is required."); return; }
  if (!beginRun()) return;
  const runNetwork = $("auditNetwork").value;
  setBusy($("auditBtn"), true, "Auditing…");
  try {
    const client = new HorizonClient(runNetwork);
    lastAuditNetwork = runNetwork;
    lastAudit = await auditClaimable(client, { [$("auditRole").value]: address, limit: 200 });
    session = { ...session, claimableAudits: session.claimableAudits + 1 };
    const auditStats = typeof client.statsSnapshot === "function" ? client.statsSnapshot() : null;
    session = recordProviderCheck(session, { network: runNetwork, ok: true,
      requests: auditStats ? auditStats.requests : null, errors: auditStats ? auditStats.errors : null });
    renderDashboard();
    const plan = buildReclaimPlan(lastAudit.rows, address);
    const by = lastAudit.summary.byClass;
    $("auditSummary").innerHTML = [
      `<span class="stat"><strong>${lastAudit.summary.total}</strong> balances</span>`,
      ...Object.entries(by).map(([k, v]) => `<span class="stat"><strong>${v}</strong> ${esc(k.replaceAll("_", " "))}</span>`),
      `<span class="stat"><strong>${lastAudit.summary.reserveLockedXlm}</strong> XLM reserve locked</span>`,
      `<span class="stat"><strong>${plan.eligibleCount}</strong> reclaimable by you now</span>`,
    ].join("");
    const auditWin = renderWindow(lastAudit.rows.length);
    $("auditResults").innerHTML = lastAudit.rows.length ? lastAudit.rows.slice(0, auditWin.shown).map((r) => `
      <article class="verdict ${r.class === "PROVABLY_DEAD" ? "WILL_FAIL" : r.class === "CLAIMABLE_NOW" || r.class.startsWith("RECOVERABLE") ? "GO" : "RISKY"}">
        <div class="verdict-top"><span class="badge">${esc(r.class.replaceAll("_", " "))}</span>
        <span class="verdict-amount">${esc(r.amount)} ${esc(r.asset.split(":")[0])}</span>
        <span class="verdict-dest">reserve ${esc(r.reserveLockedXlm)} XLM · id ${truncCopy(r.id, "balance id")}</span></div>
        <div class="finding">${esc(r.reasons.join("; "))}</div>
        ${r.claimants.map((c) => `<div class="source">${c.isSponsor ? "sponsor" : "claimant"} ${esc(short(c.destination))} · ${esc(c.predicate)} · now: ${c.trueNow} · ever: ${c.everTrue}${c.blockers.length ? ` · blocked: ${esc(c.blockers.join(", "))}` : ""}</div>`).join("")}
      </article>`).join("")
      : `<div class="empty"><p><strong>No claimable balances found for this address.</strong></p></div>`;
    if (auditWin.hasMore)
      $("auditResults").insertAdjacentHTML("beforeend",
        `<p class="sub">Showing ${auditWin.shown} of ${lastAudit.rows.length} balances (render cap; summary covers all).</p>`);
    $("auditXdrBtn").disabled = !plan.chunks.length;
    document.querySelectorAll("#auditResults .copy-val").forEach((btn) => btn.addEventListener("click", async () => {
      try { await navigator.clipboard.writeText(btn.dataset.copy); btn.textContent = "Copied"; }
      catch { btn.textContent = "Copy failed"; }
      setTimeout(() => { btn.textContent = "Copy"; }, 2000);
    }));
  } catch (err) {
    showError("auditError", `Audit failed: ${err.message}. Horizon may be rate-limiting — wait a moment and retry.`);
  } finally { setBusy($("auditBtn"), false); endRun(); }
});
$("auditXdrBtn").addEventListener("click", async () => {
  if (!lastAudit) return;
  const address = $("auditAddress").value.trim();
  const plan = buildReclaimPlan(lastAudit.rows, address);
  setBusy($("auditXdrBtn"), true, "Building…");
  try {
    const SDK = await import("https://cdn.jsdelivr.net/npm/@stellar/stellar-sdk@17.5.0/+esm");
    $("auditXdrOut").textContent = await buildReclaimXdr(plan.chunks[0], address, new HorizonClient(lastAuditNetwork || $("auditNetwork").value), SDK);
  } catch (err) { $("auditXdrOut").textContent = `XDR build failed: ${err.message}`; }
  finally { setBusy($("auditXdrBtn"), false); }
});

$("providerCheckBtn").addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  if (!beginRun()) return;
  const network = $("network").value;
  setBusy(btn, true, "Checking provider…");
  const started = performance.now();
  try {
    const client = new HorizonClient(network);
    const ledger = await client.getLatestLedger({ fresh: true });
    const stats = typeof client.statsSnapshot === "function" ? client.statsSnapshot() : null;
    session = recordProviderCheck(session, { network, ok: Boolean(ledger),
      latencyMs: performance.now() - started,
      ledgerSequence: ledger ? ledger.sequence : null,
      requests: stats ? stats.requests : null, errors: stats ? stats.errors : null,
      error: ledger ? null : "provider returned no ledger" });
  } catch (err) {
    session = recordProviderCheck(session, { network, ok: false,
      latencyMs: performance.now() - started, error: err.message });
  } finally { setBusy(btn, false); endRun(); renderDashboard(); }
});
renderDashboard();

// Savings simulation calculator (honest model, assumptions shown).
import("./src/savings.js?v=20261216rc3").then(({ simulateSavings }) => {
  const btn = $("savingsRun"); if (!btn) return;
  btn.addEventListener("click", () => {
    const numOrUndef = (id) => { const v = $(id).value.trim(); return v === "" ? undefined : Number(v); };
    const customPct = numOrUndef("savFailurePct");
    const out = simulateSavings({ paymentsPerBatch: Number($("savPayments").value) || 100,
      batchesPerMonth: Number($("savBatches").value) || 4,
      paymentsPerMonth: numOrUndef("savMonthly"),
      preset: customPct === undefined ? $("savPreset").value : undefined,
      failureRate: customPct === undefined ? undefined : customPct / 100,
      preventionRate: (Number($("savPrevention").value) || 90) / 100,
      costPerFailureUsd: numOrUndef("savCostPerFailure"),
      retryMinutesPerFailure: Number($("savRetry").value) || 15,
      operatorCostPerHourUsd: Number($("savCost").value) || 25 });
    const m = out.perMonth, y = out.perYear;
    $("savingsOut").innerHTML = `<p><strong>Simulation, not proven savings.</strong> ${esc(out.preset)}</p>
      <p>Per month: ${m.payments} payments (${m.expectedFailuresPerBatch} expected failures per batch) ·
      expected recipient failures ${m.expectedRecipientFailures} · avoided ${m.failuresAvoided} ·
      residual failures ${m.residualFailures}</p>
      <p>Loss without pre-flight $${m.expectedLossUsd}/month · residual loss $${m.residualLossUsd} ·
      <strong>savings $${m.totalSavingsUsd}/month</strong> ($${y.totalSavingsUsd}/year; operator-time portion $${m.operatorCostSavedUsd}, fees saved ${m.feesSavedXlm} XLM${m.feesSavedUsd === null ? ", not monetized — no XLM price assumption" : " = $" + m.feesSavedUsd})</p>
      <p>Recovery time: ${m.totalRecoveryHours} h/month without pre-flight · saved ${m.recoveryHoursSaved} h · residual ${m.residualRecoveryHours} h</p>
      <p class="sub">Assumptions (all labelled, replace with your measured values):<br>${out.assumptionLabels.map(esc).join("<br>")}</p>
      <p class="sub">${esc(out.disclaimer)}</p><p class="sub">${out.anchors.map(esc).join("<br>")}</p>`;
  });
}).catch(() => {});
