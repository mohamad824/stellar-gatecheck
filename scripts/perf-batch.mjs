#!/usr/bin/env node
// Deterministic batch performance measurement (mock Horizon, fixed
// per-request latency, no network). Usage:
//   node scripts/perf-batch.mjs [--label baseline] [--latency-ms 2]
//                               [--sizes 10,100,500,1000] [--out file.json]
// Scenario "unique": N distinct destinations, one shared source and
// issuer (typical disbursement). Scenario "duplicates": 500 rows over
// 50 distinct destinations (dedupe/cache pressure). Numbers are from
// this machine and the stated mock latency only — not live Horizon.
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { preflightBatch, KNOWN_ISSUERS } from "../src/core.js";
import { HorizonProvider } from "../src/provider.js";

const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf(name);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : dflt; };
const label = opt("--label", "run");
const latencyMs = Number(opt("--latency-ms", "2"));
const sizes = opt("--sizes", "10,100,500,1000").split(",").map(Number);
const out = opt("--out", null);
const concurrency = Number(opt("--concurrency", "0")) || undefined;
const repeat = Math.max(1, Number(opt("--repeat", "3")) || 1);

// StrKey encode (version byte 48 + 32-byte payload + CRC16-XModem LE,
// RFC4648 base32) so destinations are valid, distinct and stable.
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function crc16(bytes) { let crc = 0;
  for (const b of bytes) { crc ^= b << 8;
    for (let i = 0; i < 8; i++) crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff; }
  return crc; }
function address(i) {
  const payload = createHash("sha256").update(`perf-dest-${i}`).digest();
  const body = Buffer.concat([Buffer.from([48]), payload]);
  const crc = crc16(body);
  const full = Buffer.concat([body, Buffer.from([crc & 0xff, crc >> 8])]);
  let bits = 0, acc = 0, s = "";
  for (const b of full) { acc = (acc << 8) | b; bits += 8;
    while (bits >= 5) { s += B32[(acc >> (bits - 5)) & 31]; bits -= 5; } }
  if (bits) s += B32[(acc << (5 - bits)) & 31];
  return s;
}
const ISSUER = KNOWN_ISSUERS.USDC.issuer;
const SOURCE = address(999999);
const accountJson = (id) => ({ id, sequence: "1", subentry_count: 1,
  num_sponsoring: 0, num_sponsored: 0,
  flags: { auth_required: false, auth_revocable: false, auth_immutable: false, auth_clawback_enabled: false },
  data: {}, home_domain: id === ISSUER ? "circle.com" : "example.com",
  balances: [
    { asset_type: "native", balance: "100000.0000000", buying_liabilities: "0", selling_liabilities: "0" },
    { asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: ISSUER,
      balance: "100000.0000000", limit: "1000000.0000000",
      buying_liabilities: "0", selling_liabilities: "0", is_authorized: true }] });

async function scenario(name, rows) {
  let fetches = 0, inFlight = 0, maxInFlight = 0;
  const fetchFn = async (url) => {
    fetches++; inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
    try {
      await new Promise((r) => setTimeout(r, latencyMs));
      const path = new URL(url).pathname;
      let body;
      if (path === "/ledgers") body = { _embedded: { records: [{
        sequence: 1000, closed_at: new Date().toISOString(),
        base_reserve_in_stroops: 5000000 }] } };
      else if (path === "/fee_stats") body = { fee_charged: { mode: "100", p90: "200" } };
      else if (path.startsWith("/accounts/")) body = accountJson(path.slice(10));
      else return { ok: false, status: 404, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => body };
    } finally { inFlight--; }
  };
  const provider = new HorizonProvider("mainnet", fetchFn);
  if (globalThis.gc) globalThis.gc();
  const memBefore = process.memoryUsage();
  const t0 = performance.now();
  const results = await preflightBatch(rows, provider, { concurrency });
  const ms = performance.now() - t0;
  const memAfter = process.memoryUsage();
  const stats = provider.statsSnapshot();
  const verdicts = {};
  for (const r of results) verdicts[r.status] = (verdicts[r.status] || 0) + 1;
  const lookups = stats.requests + stats.cacheHits;
  return { scenario: name, rows: rows.length, ms: Math.round(ms * 10) / 10,
    rowsPerSec: Math.round(rows.length / (ms / 1000)),
    upstreamRequests: stats.requests, fetches, cacheHits: stats.cacheHits,
    cacheHitRatio: lookups ? Math.round((stats.cacheHits / lookups) * 1000) / 1000 : null,
    retries: stats.retries, errors: stats.errors, maxInFlight,
    heapDeltaMB: Math.round(((memAfter.heapUsed - memBefore.heapUsed) / 1048576) * 100) / 100,
    rssMB: Math.round((memAfter.rss / 1048576) * 100) / 100, verdicts };
}

const row = (i) => ({ destination: address(i), amount: "1",
  assetCode: "USDC", assetIssuer: ISSUER, source: SOURCE });
// Median of `repeat` runs per scenario (shared-CPU variance is high);
// every repeat's ms is kept in repeatsMs for honesty.
async function medianScenario(name, rows) {
  const all = [];
  for (let i = 0; i < repeat; i++) all.push(await scenario(name, rows));
  all.sort((a, b) => a.ms - b.ms);
  const mid = all[Math.floor(all.length / 2)];
  return { ...mid, repeatsMs: all.map((r) => r.ms) };
}
const runs = [];
for (const n of sizes)
  runs.push(await medianScenario("unique", Array.from({ length: n }, (_, i) => row(i))));
runs.push(await medianScenario("duplicates-500-over-50",
  Array.from({ length: 500 }, (_, i) => row(i % 50))));
const report = { label, latencyMs, repeat, concurrency: concurrency ?? "default", node: process.version,
  measuredAt: new Date().toISOString(), runs };
console.log(JSON.stringify(report, null, 2));
if (out) writeFileSync(out, JSON.stringify(report, null, 2) + "\n");
