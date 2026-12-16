// UX/load/docs-adoption group: de-quadratized sibling edges, web
// batch cap + preview debounce + file-size check, GO badge ageing,
// repair/optimizer displayed-window bound, REST health outside the
// concurrency cap, byte-counted body cap, generic redacted errors,
// deadline/abort, and wild-account sampling helpers (offline).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { batchDependencies, analyzeBatch } from "../src/intelligence.js";
import { WEB_BATCH_CAP, WEB_CSV_MAX_BYTES, batchCapState, csvFileSizeState,
  debounce, agedBadgeLabel } from "../src/web-ux.js";
import { createRestServer, redactUrlCredentials } from "../src/rest.js";
import { extractPaymentRows, dedupeRows, summarizeWild, WILD_LIMITATIONS }
  from "../scripts/wild-accounts.mjs";

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
const DEST = "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H";
const row = (destination, assetCode = "USDC") => ({
  status: "WILL_FAIL", findings: [{ severity: "fail", code: "op_no_trust" }],
  input: { destination, amount: "5", assetCode, assetIssuer: "GISSUER" } });

test("sibling edges: one edge per destination+asset group, linear output", () => {
  const n = 400;
  const results = Array.from({ length: n }, () => row(DEST));
  const plans = results.map(() => ({ steps: [{ kind: "change_trust" }] }));
  const edges = batchDependencies(results, plans)
    .filter((e) => e.type === "repair_unblocks_siblings");
  assert.equal(edges.length, 1, "not one edge per repaired row");
  assert.equal(edges[0].rows.length, n);
  assert.equal(edges[0].repairRows.length, n);
  // Output size is O(n), not O(n^2).
  assert.ok(JSON.stringify(edges).length < n * 40);
  const a = analyzeBatch(results, plans);
  assert.equal(a.dependencies.filter(
    (e) => e.type === "repair_unblocks_siblings").length, 1);
  // No repair steps -> no sibling edge; singleton group -> none.
  assert.equal(batchDependencies(results, []).filter(
    (e) => e.type === "repair_unblocks_siblings").length, 0);
  assert.equal(batchDependencies([row(DEST)], [{ steps: [{}] }]).filter(
    (e) => e.type === "repair_unblocks_siblings").length, 0);
  // Different assets to one destination stay separate groups.
  const mixed = [row(DEST, "USDC"), row(DEST, "USDC"), row(DEST, "EURC"), row(DEST, "EURC")];
  const mixedEdges = batchDependencies(mixed, mixed.map(() => ({ steps: [{}] })))
    .filter((e) => e.type === "repair_unblocks_siblings");
  assert.equal(mixedEdges.length, 2);
});

test("web batch cap + file size: refuse with warning, never drop rows", () => {
  assert.equal(WEB_BATCH_CAP, 500);
  assert.equal(batchCapState(500).overCap, false);
  const over = batchCapState(501);
  assert.equal(over.overCap, true);
  assert.equal(over.excess, 1);
  assert.match(over.warning, /no rows were checked and none were silently dropped/);
  assert.equal(csvFileSizeState(WEB_CSV_MAX_BYTES).tooLarge, false);
  const big = csvFileSizeState(WEB_CSV_MAX_BYTES + 1);
  assert.equal(big.tooLarge, true);
  assert.match(big.warning, /over the web limit/);
  const app = read("app.js");
  assert.match(app, /batchCapState\(inputs\.length\)/);
  assert.match(app, /csvFileSizeState\(file\.size\)/);
  assert.match(read("index.html"), /Web cap: 500 rows and 1 MB/);
});

test("preview debounce coalesces bursts, cancel drops pending call", () => {
  let nextId = 1;
  const timers = new Map();
  const fake = {
    setTimeout: (fn) => { const id = nextId++; timers.set(id, fn); return id; },
    clearTimeout: (id) => timers.delete(id),
  };
  const calls = [];
  const deb = debounce((v) => calls.push(v), 250, fake);
  deb("a"); deb("b"); deb("c");
  assert.equal(timers.size, 1);
  const fire = [...timers.values()][0]; timers.clear(); fire();
  assert.deepEqual(calls, ["c"]);
  deb("d"); deb.cancel();
  assert.equal(timers.size, 0);
  assert.match(read("app.js"), /debounce\(updateBatchPreview, 250\)/);
});

test("GO/RISKY badge ages to STALE; WILL FAIL never softens", () => {
  const t0 = Date.parse("2026-12-16T00:00:00Z");
  const iso = new Date(t0).toISOString();
  assert.equal(agedBadgeLabel("GO", iso, t0 + 59_000), null);
  assert.equal(agedBadgeLabel("GO", iso, t0 + 61_000), "STALE");
  assert.equal(agedBadgeLabel("RISKY", iso, t0 + 61_000), "STALE");
  assert.equal(agedBadgeLabel("BLOCKED", iso, t0 + 3_600_000), null);
  assert.equal(agedBadgeLabel("STALE", iso, t0 + 3_600_000), null);
  assert.equal(agedBadgeLabel("GO", "garbage", t0), null);
  const app = read("app.js");
  assert.match(app, /agedBadgeLabel\(el\.dataset\.riskLabel/);
  assert.match(app, /data-risk-label=/);
});

test("repair/optimizer computed for displayed window; exports materialize all", () => {
  const app = read("app.js");
  assert.match(app, /const shownCount = Math\.min\(results\.length, limit\)/);
  assert.match(app, /optimizeBatch\(winResults/);
  assert.match(app, /optimizer stats cover first/);
  assert.match(app, /ensureAllPlans\(\)/);
  assert.doesNotMatch(app, /results\.map\(\(r\) => \{ try \{ return buildRepairPlan/);
});

async function withServer(opts, fn) {
  const srv = createRestServer(opts);
  await new Promise((r) => srv.listen(0, r));
  try { return await fn(`http://127.0.0.1:${srv.address().port}`, srv); }
  finally { srv.closeAllConnections?.(); srv.close(); }
}
const slowProvider = (gate) => ({ kind: "horizon", network: "mainnet",
  capabilities: { account: true, latestLedger: true, baseReserve: true, feeEstimate: true },
  getAccount: async () => { await gate; return null; },
  getLatestLedger: async () => ({ sequence: 1, closedAt: new Date().toISOString() }),
  getBaseReserveStroops: async () => 5000000,
  getFeeEstimate: async () => null });

test("REST /health answers outside the concurrency cap", async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  await withServer({ provider: slowProvider(gate), maxConcurrentRequests: 1,
    maxPerMinute: 100 }, async (base) => {
    const first = fetch(`${base}/v1/check`, { method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ destination: DEST, amount: "5" }) });
    await new Promise((r) => setTimeout(r, 100));
    const health = await fetch(`${base}/health`);
    assert.equal(health.status, 200, "health not blocked by saturated cap");
    assert.equal((await health.json()).ok, true);
    const second = await fetch(`${base}/v1/check`, { method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ destination: DEST, amount: "5" }) });
    assert.equal(second.status, 503);
    assert.equal((await second.json()).code, "too_many_concurrent_requests");
    release();
    assert.equal((await first).status, 200);
  });
});

test("REST body cap counts bytes, not characters", async () => {
  await withServer({ maxBodyBytes: 100, maxPerMinute: 100 }, async (base) => {
    // 60 euro signs = 60 chars but 180 UTF-8 bytes.
    const body = JSON.stringify({ code: "€".repeat(60) });
    assert.ok(body.length < 100 && Buffer.byteLength(body) > 100);
    const res = await fetch(`${base}/v1/failure-classify`, { method: "POST",
      headers: { "content-type": "application/json" }, body });
    assert.equal(res.status, 413);
    assert.equal((await res.json()).code, "body_too_large");
  });
});

test("REST errors are generic and never leak credentialed URLs", async () => {
  assert.equal(
    redactUrlCredentials("GET https://user:s3cret@rpc.example.com/x?api_key=abc123 failed"),
    "GET https://[redacted]@rpc.example.com/x?api_key=[redacted] failed");
  const provider = { kind: "horizon", network: "mainnet",
    capabilities: { account: true, latestLedger: true, baseReserve: true, feeEstimate: true },
    getAccount: async () => { throw new Error(
      "fetch https://user:s3cret@horizon.example.com/accounts?token=abc123 exploded"); },
    getLatestLedger: async () => ({ sequence: 1, closedAt: new Date().toISOString() }),
    getBaseReserveStroops: async () => 5000000,
    getFeeEstimate: async () => null };
  await withServer({ provider, maxPerMinute: 100 }, async (base) => {
    const res = await fetch(`${base}/v1/check`, { method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ destination: DEST, amount: "5" }) });
    const text = await res.text();
    assert.ok(!text.includes("s3cret") && !text.includes("abc123"), text);
    assert.match(text, /REDACTED|redacted/, "credentialed URL parts are redacted");
    const body = JSON.parse(text);
    // Either a verdict (provider failure classified) or generic error;
    // in both cases no upstream message/URL may appear.
    if (body.code) assert.equal(body.code, "request_failed");
  });
  // Provider factory throwing a credentialed URL -> generic error.
  await withServer({ maxPerMinute: 100,
    providerFactory: async () => { throw new Error(
      "dial https://user:s3cret@rpc.example.com/?api_key=abc123"); } },
  async (base) => {
    const res = await fetch(`${base}/v1/check`, { method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ destination: DEST, amount: "5" }) });
    const body = await res.json();
    assert.equal(body.code, "request_failed");
    assert.match(body.error, /correlation id/);
    assert.ok(body.correlationId);
    assert.ok(!JSON.stringify(body).includes("s3cret"));
  });
});

test("REST deadline answers 504 and aborts cooperative batch work", async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  await withServer({ provider: slowProvider(gate), maxPerMinute: 100,
    deadlineMs: 150 }, async (base, srv) => {
    assert.equal(srv.gatecheckDeadlineMs, 150);
    const t0 = Date.now();
    const res = await fetch(`${base}/v1/batch`, { method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ payments: [{ destination: DEST, amount: "5" }] }) });
    assert.equal(res.status, 504);
    assert.equal((await res.json()).code, "deadline_exceeded");
    assert.ok(Date.now() - t0 < 5000, "deadline, not provider, ended the request");
    const schema = await (await fetch(`${base}/v1/schema`)).json();
    assert.equal(schema.limits.deadlineMs, 150);
    assert.equal(schema.limits.healthOutsideConcurrencyCap, true);
    release();
  });
});

test("wild sampling: extraction, per-source cap, honest summary shape", () => {
  const records = [
    { type: "payment", transaction_successful: true, from: "GSRC1", to: "GDST1",
      amount: "5.0000000", asset_type: "native", transaction_hash: "aa",
      created_at: "2026-12-16T00:00:00Z" },
    { type: "payment", transaction_successful: false, from: "GSRC1", to: "GDST2",
      amount: "5", asset_type: "native" },
    { type: "create_account", transaction_successful: true, from: "GSRC1",
      to: "GDST3", amount: "5", asset_type: "native" },
    { type: "payment", transaction_successful: true, from: "GSRC2", to: "GDST1",
      amount: "2", asset_type: "credit_alphanum4", asset_code: "USDC",
      asset_issuer: "GISSUER", transaction_hash: "bb" },
  ];
  const rows = extractPaymentRows(records);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].assetCode, "XLM");
  assert.equal(rows[1].assetIssuer, "GISSUER");
  const bot = Array.from({ length: 20 }, (_, i) => ({
    source: "GBOT", destination: `GDST${i}`, amount: "0.0000001",
    assetCode: "XLM", assetIssuer: "" }));
  assert.equal(dedupeRows(bot, 50).length, 3, "per-source cap stops dust-bot dominance");
  const out = summarizeWild(rows, [
    { status: "GO", findings: [], provenance: { ledgerSequence: 10 } },
    { status: "RISKY", findings: [{ severity: "risk", code: "lookalike_issuer" }],
      provenance: { ledgerSequence: 10 } },
  ], { pagesFetched: 1 }, 12);
  assert.equal(out.kind, "wild_account_measurement_not_ground_truth");
  assert.match(out.methodology.doesNotMeasure, /Accuracy/);
  assert.ok(WILD_LIMITATIONS.some((l) => /Survivorship/.test(l)));
  assert.ok(WILD_LIMITATIONS.some((l) => /Memo unknown/.test(l)));
  assert.equal(out.measured.verdicts.GO, 1);
  assert.equal(out.measured.findingsByCode.lookalike_issuer, 1);
  // Recorded wild data is separated from seeded ground truth.
  const data = JSON.parse(read("data/wild-accounts.json"));
  assert.equal(data.kind, "wild_account_measurement_not_ground_truth");
  assert.ok(data.seededGroundTruthSeparate);
  assert.match(data.seededGroundTruthSeparate.note, /do not combine/);
  assert.ok(data.measured.rows > 0);
});

test("REST responses carry ZAP-baseline security headers", async () => {
  await withServer({ maxPerMinute: 100 }, async (base) => {
    for (const path of ["/health", "/v1/schema", "/nope"]) {
      const res = await fetch(`${base}${path}`);
      assert.equal(res.headers.get("x-content-type-options"), "nosniff", path);
      assert.equal(res.headers.get("cross-origin-resource-policy"), "same-origin", path);
      assert.equal(res.headers.get("cache-control"), "no-store", path);
      await res.text();
    }
  });
});
