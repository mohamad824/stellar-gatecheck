// 60-second closed-loop demo: verdict -> repair XDR -> corrected GO,
// plus live re-verification of the recorded testnet repair loop.
// Read-only: nothing is signed or submitted, no keys anywhere.
import { HorizonClient, gatecheckOne, KNOWN_ISSUERS } from "./src/core.js?v=20261216rc3";
import { buildRepairPlan } from "./src/repair.js?v=20261216rc3";
import { attachUnsignedXdr } from "./src/xdr.js?v=20261216rc3";
import { escapeHtml } from "./src/web-ux.js?v=20261216rc3";

const $ = (id) => document.getElementById(id);
const esc = escapeHtml;
const RECIPIENT = "GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH";
const LOOKALIKE_ISSUER = "GAVU7F5JQFKGWNJXAEML466TBS6J6APVWRWOVN5KWOTPBPMRFJF2NX5Y";
// Recorded operator-run seeded testnet loop (data/repair-validation.json,
// scenario no_trustline_change_trust, 2026-12-15). Re-fetched live below.
const TESTNET_LOOP = [
  { label: "Recipient changeTrust (repair executed)", hash: "1e70021cf933c37ce03acdc3cb0caa951ead101c72c54467bc2e3be8fce1dde3" },
  { label: "Payment after re-verdict GO (succeeded)", hash: "5fc8b27279a127a7f2d420be0841d44b143815c035d786f9ff35e5a5192cd8ff" },
];

function findingsList(result) {
  const rows = (result.findings || [])
    .filter((f) => f.severity === "fail" || f.severity === "risk" || f.severity === "warn")
    .map((f) => `<li><code>${esc(f.code)}</code> — ${esc(f.message)}</li>`)
    .join("");
  return rows ? `<ul>${rows}</ul>` : "";
}

function verdictLine(result) {
  const cls = result.status === "GO" ? "tag-go" : result.status === "RISKY" ? "tag-risk" : "tag-fail";
  const ledger = result.provenance?.ledgerSequence;
  return `<p><span class="${cls}">${esc(result.status.replace("_", " "))}</span>
    <span class="sub">checked just now against live mainnet${ledger ? `, ledger ${esc(ledger)}` : ""}. GO is not a guarantee — re-check immediately before signing.</span></p>`;
}

async function run() {
  const btn = $("run60");
  btn.disabled = true;
  const started = performance.now();
  const status = $("status60");
  for (const id of ["step1", "step2", "step3", "step4"]) $(id).classList.remove("active", "done");
  for (const id of ["out1", "out2", "out3", "out4"]) $(id).innerHTML = "";
  try {
    const client = new HorizonClient("mainnet");
    // Verdict input carries no sender (recipient-readiness is the point);
    // the repair plan gets a real read-only account as demo sender so
    // sender-side XDR can be built. Nothing is signed.
    const bad = { destination: RECIPIENT, amount: "25",
      assetCode: "USDC", assetIssuer: LOOKALIKE_ISSUER, memo: "" };

    $("step1").classList.add("active");
    status.textContent = "Step 1 of 4 — checking the look-alike payment on live mainnet…";
    const verdict = await gatecheckOne(bad, client, { includeContext: true });
    $("out1").innerHTML = verdictLine(verdict) + findingsList(verdict);
    $("step1").classList.replace("active", "done");

    $("step2").classList.add("active");
    status.textContent = "Step 2 of 4 — building the repair plan and unsigned XDR per signer…";
    const plan = buildRepairPlan(verdict, { source: RECIPIENT });
    const SDK = await import("https://cdn.jsdelivr.net/npm/@stellar/stellar-sdk@17.5.0/+esm");
    await attachUnsignedXdr(plan, { ...bad, source: RECIPIENT }, client, SDK);
    $("out2").innerHTML = `<p class="sub">Plan status: <code>${esc(plan.status)}</code> ·
      ${plan.steps.length} ordered steps</p><ul>` + plan.steps.map((s) => {
      const xdr = s.unsignedXdr
        ? `<div class="xdr-box"><span class="sub">unsigned XDR (${s.unsignedXdr.length} chars, round-trip validated):</span><br><span class="mono">${esc(s.unsignedXdr.slice(0, 72))}…</span></div>`
        : s.xdrWithheld
          ? `<div class="sub">XDR withheld — exclusive alternative; signing it beside the primary payment would pay twice.</div>`
          : s.xdrError
            ? `<div class="sub">XDR build failed: ${esc(s.xdrError)}</div>`
            : `<div class="sub">Instruction only — no XDR for this step.</div>`;
      return `<li><strong>${esc(s.title)}</strong> <span class="sub">signer: ${esc(s.signerRole)}${s.execution === "alternative" ? " · exclusive alternative" : ""}</span><br><span class="sub">${esc(s.detail)}</span>${xdr}</li>`;
    }).join("") + "</ul>";
    $("step2").classList.replace("active", "done");

    $("step3").classList.add("active");
    status.textContent = "Step 3 of 4 — re-checking the corrected payment (genuine Circle USDC)…";
    const corrected = { ...bad, assetIssuer: KNOWN_ISSUERS.USDC.issuer };
    const go = await gatecheckOne(corrected, client, { includeContext: true });
    $("out3").innerHTML = verdictLine(go) + findingsList(go);
    $("step3").classList.replace("active", "done");

    $("step4").classList.add("active");
    status.textContent = "Step 4 of 4 — re-verifying the recorded testnet repair loop on Horizon…";
    const testnet = new HorizonClient("testnet");
    const rows = [];
    for (const item of TESTNET_LOOP) {
      const tx = await testnet.getTransaction(item.hash);
      rows.push(tx
        ? `<li><strong>${esc(item.label)}</strong><br>
           <a href="https://stellar.expert/explorer/testnet/tx/${esc(item.hash)}" rel="noopener"><span class="mono">${esc(item.hash)}</span></a><br>
           <span class="sub">Horizon testnet says: successful=${esc(tx.successful)}, ledger ${esc(tx.ledger)}, ${esc(tx.createdAt)}</span></li>`
        : `<li><strong>${esc(item.label)}</strong> — <span class="mono">${esc(item.hash)}</span>
           <span class="sub">not readable from Horizon testnet right now (testnet resets erase history; the recorded hash stays in data/repair-validation.json).</span></li>`);
    }
    $("out4").innerHTML = `<ul>${rows.join("")}</ul>
      <p class="sub">Operator-run seeded testnet scenarios (12/12 in
      <a href="https://github.com/mohamad824/stellar-gatecheck/blob/master/data/repair-validation.json">data/repair-validation.json</a>) —
      mechanism evidence, not user traction, not mainnet money.</p>`;
    $("step4").classList.replace("active", "done");

    const secs = ((performance.now() - started) / 1000).toFixed(1);
    status.textContent = `Done in ${secs} s — verdict, repair XDR, corrected GO, and the testnet loop re-verified. Nothing was signed or sent.`;
  } catch (err) {
    status.textContent = `Demo failed: ${err.message}. Horizon may be rate-limiting — wait a moment and retry.`;
  } finally {
    btn.disabled = false;
  }
}

$("run60").addEventListener("click", run);
