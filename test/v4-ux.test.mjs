// V4 product UX: honest session dashboard, risk-label mapping,
// plain-language findings, repair-center explanation, batch preview.
// Presentation only — verdict schema/statuses are never changed here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  escapeHtml, riskLabel, explainFinding, groupFindings, recommendedActions,
  repairExplanation, batchPreview, createSessionActivity, recordInspections,
  recordBatch, recordProviderCheck, recordGuardian, summarizeSession,
  SESSION_CAPS, BATCH_PREVIEW_SAMPLE,
} from "../src/web-ux.js";
import { buildRepairPlan } from "../src/repair.js";

const NOW = Date.parse("2026-12-16T01:00:00.000Z");
const fresh = new Date(NOW - 5_000).toISOString();
const old = new Date(NOW - 300_000).toISOString();
const verdict = (status, findings = [], checkedAt = fresh, freshness = "FRESH") => ({
  status, checkedAt, findings,
  input: { destination: "GDEST", amount: "25", assetCode: "USDC", assetIssuer: "GISS", memo: "", source: "" },
  provenance: { checkedAt, ledgerSequence: 123, freshness: { state: freshness } },
});

test("riskLabel maps GO/RISKY/WILL FAIL/STALE honestly, underlying kept", () => {
  assert.equal(riskLabel(verdict("GO"), NOW).label, "GO");
  assert.equal(riskLabel(verdict("RISKY", [{ severity: "risk", code: "lookalike_issuer" }]), NOW).label, "RISKY");
  assert.equal(riskLabel(verdict("WILL_FAIL", [{ severity: "fail", code: "op_no_trust" }]), NOW).label, "WILL FAIL");
  assert.equal(riskLabel(verdict("ERROR", [{ severity: "fail", code: "horizon_error" }]), NOW).label, "WILL FAIL");
  // Aged GO/RISKY become STALE; aged WILL_FAIL stays WILL FAIL (never softened).
  const staleGo = riskLabel(verdict("GO", [], old), NOW);
  assert.equal(staleGo.label, "STALE");
  assert.equal(staleGo.underlying, "GO");
  assert.equal(riskLabel(verdict("RISKY", [], old), NOW).label, "STALE");
  const staleFail = riskLabel(verdict("WILL_FAIL", [], old), NOW);
  assert.equal(staleFail.label, "WILL FAIL");
  assert.equal(staleFail.stale, true);
  // Stale ledger data at check time is STALE even when just checked.
  assert.equal(riskLabel(verdict("RISKY",
    [{ severity: "risk", code: "stale_ledger_data" }], fresh, "STALE"), NOW).label, "STALE");
  // Unknown/garbage status never becomes GO.
  assert.equal(riskLabel(null, NOW).label, "WILL FAIL");
  assert.equal(riskLabel({ status: "MAYBE" }, NOW).label, "WILL FAIL");
  // Mapping is presentation only: input untouched.
  const v = verdict("WILL_FAIL");
  riskLabel(v, NOW);
  assert.equal(v.status, "WILL_FAIL");
});

test("findings group into failed/warnings/evidence with plain language", () => {
  const v = verdict("WILL_FAIL", [
    { severity: "fail", code: "op_no_trust", message: "no trustline", fix: "open one", source: "Horizon", checkedAt: fresh },
    { severity: "risk", code: "lookalike_issuer", message: "look-alike", fix: "verify issuer", source: "registry", checkedAt: fresh },
    { severity: "info", code: "known_issuer", message: "known", source: "registry", checkedAt: fresh },
    { severity: "info", code: "brand_new_code", message: "mystery" },
  ]);
  const g = groupFindings(v);
  assert.equal(g.failed.length, 1);
  assert.equal(g.warnings.length, 1);
  assert.equal(g.evidence.length, 2);
  assert.match(g.failed[0].plain, /not opted in/);
  assert.equal(g.failed[0].technical, "no trustline");
  assert.equal(g.failed[0].action, "open one");
  assert.match(g.evidence[1].plain, /technical detail/); // unknown code: no invented meaning
  const actions = recommendedActions(v, null, NOW);
  assert.ok(actions.includes("open one") && actions.includes("verify issuer"));
  assert.equal(explainFinding(null).group, "evidence");
});

test("repairExplanation: what/why/change/resource/approval from a real plan", () => {
  const dest = "GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH";
  const src = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
  const v = { status: "WILL_FAIL", checkedAt: fresh,
    input: { destination: dest, amount: "25", assetCode: "USDC",
      assetIssuer: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN", memo: "", source: src },
    findings: [{ severity: "fail", code: "op_no_trust", message: "no trustline", fix: "open", source: "Horizon", checkedAt: fresh }],
    context: { baseReserve: 0.5 } };
  const plan = buildRepairPlan(v, {});
  assert.ok(plan.steps.length >= 1);
  const ex = repairExplanation(v, plan, NOW);
  assert.match(ex.whatWrong.join(" "), /not opted in/);
  assert.ok(ex.why.length > 10);
  assert.equal(ex.steps.length, plan.steps.length);
  for (const st of ex.steps) {
    assert.ok(st.change.length > 5, st.kind);
    assert.match(st.resource, /reserve|Reserve/);
    assert.match(st.approval, /approval|signature|No signature/);
  }
  assert.ok(ex.approvalRoles.length >= 1);
  assert.ok(ex.totalReserveLockedXlm === null || Number(ex.totalReserveLockedXlm) >= 0);
  // Unreadable reserve stays unverified, never invented.
  const unknown = repairExplanation(v, { status: "X", note: "", blockers: [],
    steps: [{ kind: "change_trust", title: "t", detail: "d", signerRole: "recipient",
      signer: dest, reserveLockedXlm: null, feePayer: "recipient", prerequisites: [] }] }, NOW);
  assert.equal(unknown.totalReserveLockedXlm, null);
  assert.match(unknown.steps[0].resource, /unverified/);
});

test("batchPreview counts duplicates/incomplete/totals and caps sample", () => {
  const rows = Array.from({ length: 9 }, (_, i) => ({
    destination: `G${i}`, amount: "2", assetCode: "XLM", assetIssuer: "", memo: "", source: "" }));
  rows.push({ ...rows[0] }); // exact duplicate
  rows.push({ destination: "", amount: "", assetCode: "USDC", assetIssuer: "GISS" });
  const pv = batchPreview(rows);
  assert.equal(pv.total, 11);
  assert.equal(pv.uniqueDestinations, 9);
  assert.equal(pv.duplicates, 1);
  assert.equal(pv.incomplete, 1);
  assert.equal(pv.sample.length, BATCH_PREVIEW_SAMPLE);
  assert.equal(pv.sampleHidden, 11 - BATCH_PREVIEW_SAMPLE);
  assert.deepEqual(pv.totalsByAsset.find((t) => t.asset === "XLM"), { asset: "XLM", total: "20" });
  assert.equal(batchPreview(null).total, 0);
  assert.equal(batchPreview("nope").total, 0);
});

test("session dashboard: empty stays empty, counts only recorded activity", () => {
  const empty = summarizeSession(createSessionActivity(), NOW);
  assert.equal(empty.hasActivity, false);
  assert.equal(empty.accountsChecked, 0);
  assert.equal(empty.paymentsAnalyzed, 0);
  assert.deepEqual(empty.riskDistribution, { GO: 0, RISKY: 0, "WILL FAIL": 0, STALE: 0 });
  assert.equal(empty.providerHealth, null);
  assert.equal(empty.guardianActivity, null);
  assert.match(empty.systemStatus, /No activity yet/);

  let s = createSessionActivity();
  s = recordInspections(s, [
    verdict("GO"), verdict("WILL_FAIL", [{ severity: "fail", code: "op_no_trust" }]),
    { ...verdict("GO", [], old), input: { destination: "GOTHER", amount: "1", assetCode: "XLM", source: "GSRC" } },
  ], { kind: "batch", network: "mainnet" });
  s = recordBatch(s, { total: 3, completed: 2, cancelled: 1, partial: true, network: "mainnet" });
  s = recordProviderCheck(s, { network: "mainnet", ok: true, latencyMs: 42.4, ledgerSequence: 123, requests: 7, errors: 0 });
  s = recordGuardian(s, { ok: true, detail: "xdr ok" });
  s = recordGuardian(s, { ok: false, detail: "bad" });
  const d = summarizeSession(s, NOW);
  assert.equal(d.paymentsAnalyzed, 3);
  assert.equal(d.accountsChecked, 3); // GDEST, GOTHER, GSRC
  assert.deepEqual(d.riskDistribution, { GO: 1, RISKY: 0, "WILL FAIL": 1, STALE: 1 });
  assert.equal(d.recentInspections.length, 3);
  assert.equal(d.batchActivity.runs, 1);
  assert.equal(d.batchActivity.partialRuns, 1);
  assert.equal(d.providerHealth.ok, true);
  assert.equal(d.providerHealth.latencyMs, 42);
  assert.equal(d.guardianActivity.total, 2);
  assert.equal(d.guardianActivity.failed, 1);
  // Failed provider check surfaces in system status.
  const down = summarizeSession(recordProviderCheck(s, { network: "mainnet", ok: false, error: "boom" }), NOW);
  assert.match(down.systemStatus, /provider check failed/);
  assert.equal(down.providerHealth.failures, 1);
});

test("session records are capped (no unbounded growth)", () => {
  let s = createSessionActivity();
  const many = Array.from({ length: SESSION_CAPS.inspections + 25 }, () => verdict("GO"));
  s = recordInspections(s, many, {});
  assert.equal(s.inspections.length, SESSION_CAPS.inspections);
  for (let i = 0; i < SESSION_CAPS.batches + 5; i++) s = recordBatch(s, { total: 1 });
  assert.equal(s.batches.length, SESSION_CAPS.batches);
  const d = summarizeSession(s, NOW);
  assert.ok(d.recentInspections.length <= 8);
});

test("escapeHtml neutralizes markup in every interpolated value", () => {
  assert.equal(escapeHtml(`<img src=x onerror="a'b">&`),
    "&lt;img src=x onerror=&quot;a&#39;b&quot;&gt;&amp;");
  assert.equal(escapeHtml(null), "");
  assert.equal(escapeHtml(0), "0");
});

test("web wiring: dashboard, hierarchy, preview/cancel, caps, escaping", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  for (const id of ["dashboard", "dashGrid", "dashRecent", "dashProvider",
    "dashBatchGuardian", "systemStatus", "providerCheckBtn",
    "batchPreview", "batchCancelBtn", "progressPartial"])
    assert.ok(html.includes(`id="${id}"`), `index.html #${id}`);
  assert.match(html, /No inspections yet this session/);
  assert.match(html, /Provider not checked yet this session/);
  assert.match(html, /nothing is stored/);
  // Real provider check + cancellation signal + partial reporting.
  assert.match(app, /getLatestLedger\(\{ fresh: true \}\)/);
  assert.match(app, /signal: controller\.signal/);
  assert.match(app, /Partial results:/);
  assert.match(app, /updateBatchPreview/);
  // Hierarchy + repair center sections.
  for (const label of ["Failed checks", "Warnings", "Evidence",
    "Recommended actions", "Repair center", "What is wrong", "Why it matters",
    "What changes", "Resource:", "Approval:"])
    assert.ok(app.includes(label), `app.js: ${label}`);
  // Show-more re-render must not double-count session activity.
  assert.match(app, /record: false/);
  // One escaping rule; render cap retained.
  assert.match(app, /const esc = escapeHtml/);
  assert.match(app, /renderWindow\(results\.length/);
  // Responsive + accessible dashboard styles.
  assert.match(css, /\.dash-grid/);
  assert.match(css, /@media \(max-width:640px\)[\s\S]*\.dash-grid/);
  assert.match(html, /aria-live="polite"/);
  assert.match(html, /role="status"/);
});
