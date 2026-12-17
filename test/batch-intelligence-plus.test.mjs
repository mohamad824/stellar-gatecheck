// Batch intelligence-plus: failure groups, per-asset value at risk,
// salvageability, execution phases, top actions, CSV export, and
// plain-language verdict explanations (EN/ID). Offline, pure functions.
import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeBatch, batchIntelligenceCsv, explainVerdict } from "../src/intelligence.js";
import { parseCsvRows } from "../src/csv.js";

const ISSUER_A = "GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH";
const ISSUER_B = "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H";
const DEST = "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H";

// findings: [severity, code] pairs (or full finding objects).
const row = (status, findings, amount = "10", assetCode = "USDC", assetIssuer = ISSUER_A) => ({
  status,
  input: { destination: DEST, amount, assetCode, assetIssuer, source: DEST },
  findings: findings.map((f) => (Array.isArray(f)
    ? { severity: f[0], code: f[1], message: `${f[1]} message`, fix: `${f[1]} fix`, source: "test" }
    : f)),
});

test("failureGroups: grouped by code, distinct rows, no double count, per-asset value", () => {
  const results = [
    // Same code twice on one row: group counts the row (and its value) once.
    row("WILL_FAIL", [["fail", "op_no_trust"], ["fail", "op_no_trust"], ["fail", "op_underfunded"]], "10"),
    row("WILL_FAIL", [["fail", "op_no_trust"]], "5"),
    row("WILL_FAIL", [["fail", "op_no_trust"], ["info", "trustline_ok"]], "7", "EURC", ISSUER_B),
    row("RISKY", [["risk", "duplicate_payment"]], "10"),
  ];
  const a = analyzeBatch(results, []);
  const noTrust = a.failureGroups.find((g) => g.code === "op_no_trust");
  assert.deepEqual(noTrust.rows, [1, 2, 3]);
  assert.equal(noTrust.count, 3);
  assert.equal(noTrust.responsibleParty, "recipient");
  assert.equal(noTrust.severity, "fail");
  assert.deepEqual(noTrust.valueByAsset, [
    { asset: `EURC:${ISSUER_B}`, assetCode: "EURC", assetIssuer: ISSUER_B,
      amount: "7.0000000", amountStroops: "70000000" },
    { asset: `USDC:${ISSUER_A}`, assetCode: "USDC", assetIssuer: ISSUER_A,
      amount: "15.0000000", amountStroops: "150000000" },
  ]);
  // Info findings are not grouped; legacy occurrence count is unchanged.
  assert.ok(!a.failureGroups.some((g) => g.code === "trustline_ok"));
  assert.equal(a.findingsByCode.op_no_trust, 4);
  // Fail groups sort before risk groups.
  assert.equal(a.failureGroups.at(-1).code, "duplicate_payment");
  // Category inference without plans: recipient block outranks sender repair.
  assert.equal(a.perRow[0].salvageability, "blockedRecipient");
  assert.equal(a.perRow[3].salvageability, "unrepairable"); // duplicate hold
});

test("valueAtRiskByAsset + salvageability + executionPlan + topActions", () => {
  const results = [
    row("GO", [["info", "native_payment"]], "100", "XLM", ""),
    row("WILL_FAIL", [["fail", "op_underfunded"]], "10"),
    row("WILL_FAIL", [["fail", "op_no_trust"]], "20"),
    row("WILL_FAIL", [["fail", "op_not_authorized"]], "30"),
    row("RISKY", [["risk", "duplicate_payment"]], "40"),
    row("ERROR", [["fail", "horizon_error"]], "5", "XLM", ""),
    row("RISKY", [["risk", "fee_headroom_below_p90"]], "6", "XLM", ""),
    row("WILL_FAIL", [["fail", "invalid_amount"]], "9", "EURC", ISSUER_B),
  ];
  const plans = [null,
    { status: "GO_AFTER_REPAIR", steps: [{}] },
    { status: "BLOCKED_ON_RECIPIENT", steps: [{}] },
    { status: "BLOCKED_ON_ISSUER", steps: [{}] },
    { status: "WILL_FAIL_NO_REPAIR", steps: [] },
    null, null, null];
  const a = analyzeBatch(results, plans);

  // Backwards-compatible surface is intact.
  for (const k of ["rows", "perRow", "findingsByCode", "findingsByResponsibleParty",
    "dependencies", "ordering", "valueAtRisk", "generatedAt", "limitations",
    "failureGroups", "valueAtRiskByAsset", "salvageability", "executionPlan", "topActions"])
    assert.ok(k in a, k);
  assert.equal(a.valueAtRisk.totalAmountStroops, "2200000000");
  assert.equal(a.valueAtRisk.notReadyAmountStroops, "1200000000");

  // Salvageability partitions every row exactly once.
  assert.deepEqual(a.salvageability.counts, { ready: 1, salvageableSender: 1,
    blockedRecipient: 1, blockedIssuer: 1, unrepairable: 2, unknown: 1, riskOnly: 1 });
  assert.deepEqual(a.salvageability.ready.rows, [1]);
  assert.deepEqual(a.salvageability.unrepairable.rows, [5, 8]);
  assert.equal(Object.values(a.salvageability.counts).reduce((s, n) => s + n, 0), 8);

  // Per-asset amounts: formatted + stroops, never summed across assets.
  const usdc = a.valueAtRiskByAsset.find((e) => e.asset === `USDC:${ISSUER_A}`);
  assert.deepEqual(usdc.total, { amount: "100.0000000", amountStroops: "1000000000" });
  assert.equal(usdc.notReadyAmount, "100.0000000");
  assert.equal(usdc.salvageableAmountStroops, "600000000"); // sender+recipient+issuer
  assert.equal(usdc.unrepairableAmount, "40.0000000");
  assert.equal(usdc.readyAmountStroops, "0");
  const xlm = a.valueAtRiskByAsset.find((e) => e.asset === "XLM");
  assert.equal(xlm.totalAmount, "111.0000000");
  assert.equal(xlm.readyAmount, "100.0000000");
  assert.equal(xlm.notReadyAmount, "11.0000000");
  assert.equal(xlm.unknownAmount, "5.0000000");
  assert.equal(xlm.riskOnlyAmount, "6.0000000");
  const eurc = a.valueAtRiskByAsset.find((e) => e.assetCode === "EURC");
  assert.equal(eurc.unrepairableAmountStroops, "90000000");

  // Execution phases in safe order, covering every row exactly once.
  assert.deepEqual(a.executionPlan.phases.map((p) => p.id),
    ["ready", "sender_repairs_recheck", "recipient_issuer_hold",
      "review_unknown_risk", "duplicates_unrepairable_hold"]);
  assert.deepEqual(a.executionPlan.phases.map((p) => p.rows),
    [[1], [2], [3, 4], [6, 7], [5, 8]]);
  assert.deepEqual(a.executionPlan.phases.flatMap((p) => p.rows).sort((x, y) => x - y),
    [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(a.executionPlan.phases[0].hold, false);
  assert.ok(a.executionPlan.phases.slice(1).every((p) => p.hold));
  assert.match(a.executionPlan.phases[1].action, /re-run gatecheck/);
  assert.match(a.executionPlan.phases[1].action, /only rows that return GO/);
  assert.deepEqual(a.executionPlan.phases[2].valueByAsset[0].amount, "50.0000000");

  // Top actions: fail before risk, sender/operator before external parties.
  assert.deepEqual(a.topActions.map((t) => t.priority),
    a.topActions.map((_, i) => i + 1));
  assert.equal(a.topActions[0].code, "op_underfunded");
  assert.equal(a.topActions[0].responsibleParty, "sender");
  assert.deepEqual(a.topActions.slice(0, 5).map((t) => t.code),
    ["op_underfunded", "invalid_amount", "op_no_trust", "op_not_authorized", "horizon_error"]);
  assert.ok(a.topActions.every((t) => t.action && t.rows.length === t.count));
});

test("batchIntelligenceCsv: sections, escaping, formula defence, round-trip", () => {
  const a = analyzeBatch([
    row("GO", [["info", "native_payment"]], "100", "XLM", ""),
    row("WILL_FAIL", [["fail", "op_no_trust"]], "20"),
  ], [null, { status: "BLOCKED_ON_RECIPIENT", steps: [{}] }]);
  const parsed = parseCsvRows(batchIntelligenceCsv(a));
  assert.deepEqual(parsed[0], ["section", "item", "responsible_party", "severity",
    "count", "rows", "asset", "metric", "amount", "amount_stroops", "detail"]);
  const sections = new Set(parsed.slice(1).map((r) => r[0]));
  assert.deepEqual([...sections].sort(),
    ["asset_risk", "execution_phase", "failure_group", "salvageability"]);
  assert.ok(parsed.some((r) => r[0] === "asset_risk" && r[7] === "salvageable" &&
    r[8] === "20.0000000"));
  assert.ok(parsed.some((r) => r[0] === "execution_phase" &&
    r[1] === "recipient_issuer_hold" && r[5] === "2"));

  // Hostile cell content: commas, quotes, newline, formula starters.
  const evil = batchIntelligenceCsv({
    failureGroups: [{ code: '=evil,"x"', responsibleParty: "sender", severity: "fail",
      count: 1, rows: [1],
      valueByAsset: [{ asset: 'US,DC"X', amount: "1.0000000", amountStroops: "10000000" }] }],
    valueAtRiskByAsset: [{ asset: "=SUM(A1:A2)", rows: [1], rowCount: 1,
      total: { amount: "1.0000000", amountStroops: "10000000" },
      notReady: { amount: "1.0000000", amountStroops: "10000000" } }],
    salvageability: { ready: { count: 1, rows: [1] }, counts: { ready: 1 } },
    executionPlan: { phases: [{ phase: 1, id: "ready", title: "Ready, now",
      action: 'Say "go"\nthen re-check', count: 1, rows: [1] }] },
  });
  const rows = parseCsvRows(evil);
  const group = rows.find((r) => r[0] === "failure_group");
  assert.equal(group[1], `'=evil,"x"`); // formula-injection prefix survives quoting
  assert.equal(group[6], 'US,DC"X'); // exact round-trip
  const assetRisk = rows.filter((r) => r[0] === "asset_risk");
  assert.deepEqual(assetRisk.map((r) => r[7]), ["total", "notReady"]); // partial tolerated
  assert.equal(assetRisk[0][1], "'=SUM(A1:A2)");
  const phase = rows.find((r) => r[0] === "execution_phase");
  assert.equal(phase[10], 'Ready, now — Say "go"\nthen re-check');
  // Empty/partial analysis still yields the header.
  assert.equal(parseCsvRows(batchIntelligenceCsv({})).length, 1);
  assert.equal(parseCsvRows(batchIntelligenceCsv()).length, 1);
});

test("explainVerdict: GO is not a guarantee, EN + ID", () => {
  const go = row("GO", [["info", "trustline_ok"]], "12.5");
  const en = explainVerdict(go, { lang: "en" });
  assert.equal(en.lang, "en");
  assert.match(en.headline, /Ready to send/);
  assert.equal(en.paragraphs.length, 1);
  assert.match(en.paragraphs[0], /12\.5000000 USDC:/);
  assert.match(en.paragraphs[0], /not a guarantee/);
  assert.match(en.nextAction, /Re-check immediately before signing/);
  assert.deepEqual(en.codes, []);

  const id = explainVerdict(go, { lang: "id" });
  assert.match(id.headline, /Siap dikirim/);
  assert.match(id.paragraphs[0], /bukan jaminan/);
  assert.match(id.nextAction, /Periksa ulang tepat sebelum menandatangani/);
  // Default and invalid languages fall back to English.
  assert.equal(explainVerdict(go).lang, "en");
  assert.equal(explainVerdict(go, { lang: "fr" }).lang, "en");
});

test("explainVerdict: per-finding paragraphs, templates, fallback, nextAction", () => {
  const noTrust = row("WILL_FAIL", [["fail", "op_no_trust"]], "20");
  const en = explainVerdict(noTrust, { lang: "en" });
  assert.match(en.headline, /Do not send yet/);
  assert.equal(en.paragraphs.length, 1);
  assert.match(en.paragraphs[0], /no trustline/);
  assert.match(en.nextAction, /Ask the recipient to add a trustline/);
  const id = explainVerdict(noTrust, { lang: "id" });
  assert.match(id.headline, /Jangan kirim dulu/);
  assert.match(id.paragraphs[0], /belum memiliki trustline/);
  assert.match(id.nextAction, /Minta penerima menambahkan trustline/);

  // One paragraph per non-info finding; nextAction follows the first fail,
  // even when a risk finding is listed first.
  const mixed = row("WILL_FAIL",
    [["risk", "duplicate_payment"], ["fail", "op_line_full"], ["info", "trustline_ok"]], "20");
  const m = explainVerdict(mixed, { lang: "id" });
  assert.equal(m.paragraphs.length, 2);
  assert.match(m.paragraphs[0], /dua kali/);
  assert.match(m.nextAction, /menaikkan limit trustline/);
  assert.deepEqual(m.codes, ["duplicate_payment", "op_line_full"]);

  // Unknown code: fallback carries the finding's own message + fix.
  const unknown = row("WILL_FAIL", [{ severity: "fail", code: "brand_new_code",
    message: "Something specific happened.", fix: "Do the specific thing.", source: "test" }]);
  assert.match(explainVerdict(unknown).paragraphs[0], /Something specific happened\. Fix: Do the specific thing\./);
  assert.equal(explainVerdict(unknown).nextAction, "Do the specific thing.");
  assert.match(explainVerdict(unknown, { lang: "id" }).paragraphs[0],
    /Temuan: Something specific happened\. Perbaikan: Do the specific thing\./);

  // ERROR and finding-less verdicts still explain + direct a re-check.
  const err = explainVerdict(row("ERROR", [["fail", "horizon_error"]], "5", "XLM", ""), { lang: "id" });
  assert.match(err.headline, /Belum ada putusan/);
  assert.match(err.nextAction, /Ulangi pemeriksaan/);
  const bare = explainVerdict({ status: "WILL_FAIL", input: {}, findings: [] });
  assert.equal(bare.paragraphs.length, 1);
  assert.match(bare.nextAction, /Do not send/);
});
