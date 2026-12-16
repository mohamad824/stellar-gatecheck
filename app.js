import { HorizonClient, preflightOne, preflightBatch, parseCsv, summarize, sep7PayLink, KNOWN_ISSUERS } from "./src/core.js?v=20261216i";
import { buildRepairPlan, buildBatchRepairPlan, repairManifestCsv } from "./src/repair.js?v=20261216i";
import { buildStepXdr } from "./src/xdr.js?v=20261216i";
import { createTracker, markSubmitted, refreshTracker, trackerSummary } from "./src/tracking.js?v=20261216i";
import { auditClaimable, buildReclaimPlan, buildReclaimXdr } from "./src/claimable.js?v=20261216i";
import { responsibleParty } from "./src/intelligence.js?v=20261216i";
import { optimizeBatch } from "./src/batch-optimizer.js?v=20261216i";
import { freshnessPillState, renderWindow, RENDER_CAP } from "./src/web-ux.js?v=20261216i";

const $ = (id) => document.getElementById(id);
let lastResults = [];
let lastPlans = [];
let trackers = {};
const repairOpts = () => ({ sponsor: $("sponsor").value.trim(), correctedMemo: $("correctedMemo").value.trim(), preferClaimable: $("preferClaimable").checked });

function esc(s) { return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }
function short(v, head = 10, tail = 6) { const s = String(v ?? ""); return s.length > head + tail + 1 ? `${s.slice(0, head)}…${s.slice(-tail)}` : s; }
function truncCopy(v, label) { return `<span class="mono trunc" title="${esc(v)}">${esc(short(v))}</span><button type="button" class="btn btn-ghost btn-sm copy-val" data-copy="${esc(v)}" aria-label="Copy ${esc(label)}">Copy</button>`; }
function shortenAddrs(s) { return String(s ?? "").replace(/\b[GM][A-Z2-7]{55}\b/g, (a) => short(a)); }
function stepBuildNote(st) {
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
// Pills age in place: once a verdict is >60s old it must stop
// reading FRESH even if the user never re-runs the check.
setInterval(() => {
  document.querySelectorAll(".pill[data-checked-at]").forEach((el) => {
    const { stale, ageSeconds } = freshnessPillState(el.dataset.checkedAt);
    if (!stale) return;
    el.className = "pill fresh-stale";
    el.textContent = `stale · checked ${ageSeconds}s ago — re-run`;
    el.title = "Verdict describes ledger state at check time; re-run before signing";
  });
}, 5000);

let renderLimit = RENDER_CAP;
function render(results, { scroll = true, limit = RENDER_CAP } = {}) {
  renderLimit = limit;
  lastResults = results;
  lastPlans = results.map((r) => { try { return buildRepairPlan(r, repairOpts()); } catch { return null; } });
  trackers = {};
  lastPlans.forEach((p, i) => { if (p && p.steps.length) trackers[i] = createTracker(p); });
  const s = summarize(results);
  $("summary").innerHTML = [
    `<span class="stat"><span class="dot dot-muted"></span><strong>${s.total}</strong> checked</span>`,
    `<span class="stat"><span class="dot dot-go"></span><strong>${s.GO}</strong> GO</span>`,
    `<span class="stat"><span class="dot dot-risk"></span><strong>${s.RISKY}</strong> RISKY</span>`,
    `<span class="stat"><span class="dot dot-fail"></span><strong>${s.WILL_FAIL}</strong> WILL FAIL</span>`,
    s.ERROR ? `<span class="stat"><span class="dot dot-fail"></span><strong>${s.ERROR}</strong> ERROR</span>` : "",
  ].join("");
  $("exportJson").disabled = $("exportCsv").disabled = $("exportManifest").disabled = !results.length;
  if (results.length > 1) {
    try {
      const opt = optimizeBatch(results, lastPlans);
      const overCap = [...opt.aggregates.bySenderAsset, ...opt.aggregates.byDestinationAsset]
        .filter((g) => g.fitsAggregate === false).length;
      $("summary").innerHTML += [
        `<span class="stat"><strong>${opt.duplicates.length}</strong> duplicate groups</span>`,
        `<span class="stat"><strong>${overCap}</strong> aggregates over capacity</span>`,
        `<span class="stat">signers: ${esc(opt.signerGroups.map((g) => `${g.signerRole} ${g.stepCount}`).join(", ") || "none")}</span>`,
        `<span class="stat">safe order: ${esc(opt.ordering.recommendedOrder.join(" → "))}</span>`,
        opt.fees.totalModeFeeXlm ? `<span class="stat">est. fees ${esc(opt.fees.totalModeFeeXlm)} XLM</span>` : "",
      ].join("");
    } catch { /* summary extras are best-effort; verdicts already rendered */ }
  }

  const win = renderWindow(results.length, renderLimit);
  $("results").innerHTML = results.length ? results.slice(0, win.shown).map((r, i) => `
    <article class="verdict ${r.status}">
      <div class="verdict-top">
        <span class="badge">${ICONS[r.status] || ""}${r.status.replace("_", " ")}</span>
        <span class="verdict-amount">${esc(r.input.amount)} ${esc(r.input.assetCode)}</span>
        <span class="verdict-dest">→ ${truncCopy(r.input.destination, "destination")}</span>
        ${freshnessPill(r)}
      </div>
      ${r.findings.map((f) => `
      <div class="finding">
        <div class="finding-head">
          <span class="sev sev-${esc(String(f.severity).toLowerCase())}">${esc(f.severity)}</span>
          <code>${esc(f.code)}</code>
          ${f.severity !== "info" ? `<span class="pill resp" title="Who must act to fix this">responsible: ${esc(responsibleParty(f.code))}</span>` : ""}
        </div>
        <div>${esc(f.message)}</div>
        ${f.fix ? `<div class="fix"><strong>Fix:</strong> ${esc(f.fix)}</div>` : ""}
        <div class="source">Source: ${esc(f.source)} · checked ${esc(f.checkedAt)}</div>
      </div>`).join("")}
      ${r.feeEstimate ? `<div class="source">Fee estimate: mode ${esc(r.feeEstimate.modeXlm)} XLM · p90 ${esc(r.feeEstimate.p90Xlm)} XLM</div>` : ""}
      ${r.provenance ? `<div class="source">Provenance: ledger ${esc(r.provenance.ledgerSequence ?? "n/a (local)")} closed ${esc(r.provenance.ledgerClosedAt ?? "-")} · checked ${esc(r.provenance.checkedAt)} · ${esc(r.provenance.source)}</div>
      <div class="source">Validity: re-check after ${esc(r.provenance.validity.recommendedRecheckAfterSeconds)}s. ${esc(r.provenance.validity.warning)}</div>` : ""}
      ${r.receipt ? `<div class="source">Receipt sha256: ${truncCopy(r.receipt.digest, "receipt digest")}</div>` : ""}
      ${lastPlans[i] && lastPlans[i].status !== "GO" ? `
      <div class="repair">
        <div class="repair-head"><strong>Repair plan: ${esc(lastPlans[i].status.replaceAll("_", " "))}</strong><span>${esc(lastPlans[i].note)}</span></div>
        ${lastPlans[i].blockers.map((b) => `<div class="finding"><span class="sev sev-fail">blocker</span> ${esc(b)}</div>`).join("")}
        <ol class="repair-steps">
        ${lastPlans[i].steps.map((st, j) => `
          <li>
            <div><span class="pill">${esc(st.signerRole)}</span> <strong>${esc(st.title)}</strong>
            <span class="track-status" id="track-${i}-${j}">unsigned</span></div>
            <div title="${esc(st.detail)}">${esc(shortenAddrs(st.detail))}</div>
            ${st.warning ? `<div class="fix"><strong>Warning:</strong> ${esc(st.warning)}</div>` : ""}
            <div class="verdict-actions">
              ${st.signer && st.kind !== "top_up_sender" ? `
              <button type="button" class="btn btn-ghost btn-sm step-xdr" data-i="${i}" data-j="${j}">Build unsigned XDR</button>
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
    </article>`).join("")
    : `<div class="empty"><p><strong>No rows to check.</strong></p><p class="sub">Add a destination or paste CSV rows, then run again.</p></div>`;
  if (win.hasMore) {
    const more = document.createElement("div");
    more.className = "render-cap-note";
    more.innerHTML = `<p class="sub">Showing ${win.shown} of ${results.length} verdicts (render cap; summary and exports cover all rows).</p>`;
    const btn = document.createElement("button");
    btn.type = "button"; btn.className = "btn btn-ghost";
    btn.textContent = `Show ${Math.min(RENDER_CAP, win.hidden)} more verdicts`;
    btn.addEventListener("click", () => render(lastResults, { scroll: false, limit: win.nextLimit }));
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
      const xdr = await buildUnsignedXdr(lastResults[Number(btn.dataset.i)].input, $("network").value);
      out.textContent = xdr;
    } catch (e) {
      out.textContent = `XDR build unavailable in browser (${e.message}); use the SEP-7 link above or the CLI.`;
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
      out.textContent = await buildStepXdr(step, lastResults[i].input, new HorizonClient($("network").value), SDK, opts);
      btn.textContent = "Rebuild unsigned XDR";
    } catch (e) { out.textContent = `XDR build failed: ${e.message}`; }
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
      await refreshTracker(trackers[i], new HorizonClient($("network").value));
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
  setBusy($("singleBtn"), true, "Checking…");
  try {
    render([await preflightOne(input, new HorizonClient($("network").value), { includeContext: true })]);
  } catch (err) {
    showError("singleError", `Check failed: ${err.message}. Horizon may be rate-limiting — wait a moment and retry.`, () => $("single").requestSubmit());
  } finally { setBusy($("singleBtn"), false); }
});

async function runDemo(btn) {
  const usdc = KNOWN_ISSUERS.USDC.issuer;
  const holder = "GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH";
  const rows = [
    { destination: holder, amount: "25", assetCode: "USDC", assetIssuer: usdc, memo: "" },
    { destination: holder, amount: "25", assetCode: "USDC", assetIssuer: "GAVU7F5JQFKGWNJXAEML466TBS6J6APVWRWOVN5KWOTPBPMRFJF2NX5Y", memo: "" },
    { destination: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF", amount: "5", assetCode: "XLM", assetIssuer: "", memo: "" },
  ];
  $("network").value = "mainnet";
  showError("singleError", "");
  setBusy(btn, true, "Checking live mainnet…");
  try {
    render(await preflightBatch(rows, new HorizonClient("mainnet"), { includeContext: true }));
  } catch (err) {
    showError("singleError", `Demo failed: ${err.message}. Horizon may be rate-limiting — wait a moment and retry.`);
    $("singleError").scrollIntoView({ behavior: "smooth", block: "center" });
  } finally { setBusy(btn, false); }
}
$("demoBtn").addEventListener("click", (e) => runDemo(e.currentTarget));
$("heroDemo").addEventListener("click", (e) => runDemo(e.currentTarget));
$("emptyDemo").addEventListener("click", (e) => runDemo(e.currentTarget));

async function loadCsvFile(file) {
  if (!file) return;
  $("csvText").value = await file.text();
  $("fileName").textContent = file.name;
  showError("batchError", "");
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
  setBusy($("batchBtn"), true, "Checking batch…");
  $("progressWrap").hidden = false;
  const setProgress = (d, t) => {
    const pct = t ? Math.round((d / t) * 100) : 0;
    $("progressFill").style.width = `${pct}%`;
    $("progressBar").setAttribute("aria-valuenow", String(pct));
    $("progress").textContent = `Checked ${d} of ${t} rows…`;
  };
  setProgress(0, inputs.length);
  try {
    const results = await preflightBatch(inputs, new HorizonClient($("network").value), { onProgress: setProgress, includeContext: true });
    setProgress(inputs.length, inputs.length);
    render(results);
  } catch (err) {
    showError("batchError", `Batch failed: ${err.message}. Horizon may be rate-limiting — wait a moment and retry.`, () => $("batchBtn").click());
  } finally {
    setBusy($("batchBtn"), false);
    setTimeout(() => { $("progressWrap").hidden = true; }, 900);
  }
});

function download(name, text, type) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click();
  URL.revokeObjectURL(a.href);
}
$("exportJson").addEventListener("click", () => download("preflight-report.json", JSON.stringify({ summary: summarize(lastResults), results: lastResults.map(({ context, ...r }) => r), repairPlans: lastPlans }, null, 2), "application/json"));
$("exportManifest").addEventListener("click", () => download("repair-manifest.csv", repairManifestCsv(buildBatchRepairPlan(lastResults, repairOpts())), "text/csv"));
$("exportCsv").addEventListener("click", () => {
  const lines = ["destination,asset_code,asset_issuer,amount,memo,verdict,codes"];
  for (const r of lastResults) lines.push([r.input.destination, r.input.assetCode, r.input.assetIssuer, r.input.amount, r.input.memo, r.status, r.findings.map((f) => f.code).join(";")].map((x) => `"${String(x ?? "").replace(/"/g, '""')}"`).join(","));
  download("preflight-report.csv", lines.join("\n"), "text/csv");
});

let lastAudit = null;
$("claimableForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  showError("auditError", "");
  const address = $("auditAddress").value.trim();
  if (!address) { showError("auditError", "Address is required."); return; }
  setBusy($("auditBtn"), true, "Auditing…");
  try {
    const client = new HorizonClient($("auditNetwork").value);
    lastAudit = await auditClaimable(client, { [$("auditRole").value]: address, limit: 200 });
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
        <span class="verdict-dest">reserve ${r.reserveLockedXlm} XLM · id ${truncCopy(r.id, "balance id")}</span></div>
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
  } finally { setBusy($("auditBtn"), false); }
});
$("auditXdrBtn").addEventListener("click", async () => {
  if (!lastAudit) return;
  const address = $("auditAddress").value.trim();
  const plan = buildReclaimPlan(lastAudit.rows, address);
  setBusy($("auditXdrBtn"), true, "Building…");
  try {
    const SDK = await import("https://cdn.jsdelivr.net/npm/@stellar/stellar-sdk@17.5.0/+esm");
    $("auditXdrOut").textContent = await buildReclaimXdr(plan.chunks[0], address, new HorizonClient($("auditNetwork").value), SDK);
  } catch (err) { $("auditXdrOut").textContent = `XDR build failed: ${err.message}`; }
  finally { setBusy($("auditXdrBtn"), false); }
});

// Savings simulation calculator (honest model, assumptions shown).
import("./src/savings.js?v=20261216i").then(({ simulateSavings }) => {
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
