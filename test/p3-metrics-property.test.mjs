import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as SDK from "@stellar/stellar-sdk";
import { toStroops, fmtStroops, validateAddress, canonicalJson,
  evaluatePayment, gatecheckOne, KNOWN_ISSUERS } from "../src/core.js";
import { HorizonProvider, RpcProvider, assessFreshness } from "../src/provider.js";
import { sanitizeFailureRecord } from "../src/failure-intelligence.js";
import { confusionMetrics, latencyMetrics, benchmarkMetrics } from "../src/metrics.js";

// Deterministic RNG (mulberry32): property tests must be reproducible.
function rng(seed) { return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0;
  let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
  t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
  return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

test("P3 property: stroop round-trip for random amounts", () => {
  const rand = rng(42);
  for (let i = 0; i < 500; i++) {
    const stroops = BigInt(Math.floor(rand() * 1e15));
    assert.equal(toStroops(fmtStroops(stroops)), stroops);
  }
  for (const bad of ["1e3", "-1", "1,000", "0.00000001", "", "abc", "1."])
    assert.equal(toStroops(bad), null, bad);
});

test("P3 property: single-char mutation breaks StrKey checksum", () => {
  const rand = rng(7);
  const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  for (let i = 0; i < 100; i++) {
    const addr = SDK.Keypair.random().publicKey();
    assert.equal(validateAddress(addr).ok, true);
    const pos = 1 + Math.floor(rand() * 50);
    const repl = B32[Math.floor(rand() * 32)];
    if (repl === addr[pos]) continue;
    const mutated = addr.slice(0, pos) + repl + addr.slice(pos + 1);
    assert.equal(validateAddress(mutated).ok, false, mutated);
  }
});

test("P3 property: capacity monotonicity (bigger amount never improves verdict)", () => {
  const rand = rng(99);
  const issuer = KNOWN_ISSUERS.USDC.issuer;
  const dest = SDK.Keypair.random().publicKey();
  const rank = { GO: 0, RISKY: 1, WILL_FAIL: 2, ERROR: 3 };
  for (let i = 0; i < 200; i++) {
    const limit = 1 + Math.floor(rand() * 1000);
    const balance = Math.floor(rand() * limit);
    const ctx = { network: "mainnet", freshness: { state: "FRESH", ageSeconds: 0, maxAgeSeconds: 60 }, baseReserveStroops: 5000000,
      checkedAt: new Date().toISOString(),
      account: { id: dest, subentry_count: 1, num_sponsoring: 0, num_sponsored: 0, data: {},
        balances: [{ asset_type: "credit_alphanum4", asset_code: "USDC",
          asset_issuer: issuer, balance: String(balance), limit: String(limit),
          buying_liabilities: "0.0000000", selling_liabilities: "0.0000000", is_authorized: true }] },
      issuerAccount: { id: issuer, flags: { auth_required: false, auth_revocable: false, auth_immutable: false, auth_clawback_enabled: false }, home_domain: "circle.com" } };
    let prev = -1;
    for (const amt of ["0.5", "10", "100", "500", "2000"]) {
      const v = evaluatePayment({ destination: dest, amount: amt,
        assetCode: "USDC", assetIssuer: issuer }, ctx);
      assert.ok(rank[v.status] >= prev, `${amt} improved verdict`);
      prev = rank[v.status];
    }
  }
});

test("P3 property: sanitized records never retain sensitive keys; canonical JSON stable", () => {
  const rand = rng(3);
  const sensitive = ["memo", "secretKey", "email", "phone", "signature", "password"];
  for (let i = 0; i < 100; i++) {
    const raw = { code: "op_no_trust", network: "mainnet" };
    for (const k of sensitive) if (rand() > 0.5) raw[k] = "x".repeat(10);
    const clean = sanitizeFailureRecord(raw);
    for (const k of sensitive) assert.equal(k in clean, false);
  }
  assert.equal(canonicalJson({ b: 1, a: { d: 2, c: 3 } }),
    canonicalJson({ a: { c: 3, d: 2 }, b: 1 }));
  // Freshness: older ledger never fresher.
  const now = "2026-12-16T01:00:00Z";
  assert.equal(assessFreshness({ sequence: 1, closedAt: "2026-12-16T00:59:30Z" }, now).state, "FRESH");
  assert.equal(assessFreshness({ sequence: 1, closedAt: "2026-12-16T00:00:00Z" }, now).state, "STALE");
});

test("P3 metrics: confusion/latency bounds + recorded-data recomputation", () => {
  const m = confusionMetrics([
    { expected: "GO", verdict: "GO" }, { expected: "WILL_FAIL", verdict: "GO" },
    { expected: "GO", verdict: "RISKY" }, { expected: "RISKY", verdict: "RISKY" }]);
  assert.deepEqual([m.tp, m.fp, m.tn, m.fn], [1, 1, 1, 1]);
  assert.equal(m.falsePositiveRate, 0.5); assert.equal(m.falseNegativeRate, 0.5);
  const lat = latencyMetrics([10, 20, 30]);
  assert.equal(lat.medianMs, 20); assert.ok(lat.throughputRowsPerSecSerial > 0);
  assert.equal(latencyMetrics([]).medianMs, null);
  const read = (f) => JSON.parse(readFileSync(new URL(`../data/${f}`, import.meta.url), "utf8"));
  const bench = read("benchmark.json");
  const metrics = benchmarkMetrics(bench, read("repair-validation.json"),
    read("claimable-validation.json"));
  // Recomputed from rows must match the published summary (real data).
  assert.equal(metrics.overall.confusion.accuracy, bench.summary.gatecheck.accuracy);
  assert.equal(metrics.overall.confusion.falsePositiveRate,
    bench.summary.gatecheck.falsePositiveRate);
  assert.equal(metrics.repairCorrectness.passed, 12);
  assert.equal(metrics.requestCount.total, null); // not recorded: not invented
  assert.match(metrics.rpcPreflightPayment.note, /17\.5\.0/);
  assert.match(metrics.rpcPreflightPayment.note, /Do not claim/);
});

test("P3 provider consistency: Horizon vs RPC agree on same fixture", async () => {
  const DEST = "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H";
  const USDC = KNOWN_ISSUERS.USDC.issuer;
  const jsonRes = (body) => ({ status: 200, ok: true, json: async () => body });
  const acctBody = { id: DEST, sequence: "7", subentry_count: 1,
    num_sponsoring: 0, num_sponsored: 0, flags: { auth_required: false, auth_revocable: false, auth_immutable: false, auth_clawback_enabled: false }, data: {}, balances: [
      { asset_type: "native", balance: "100.0000000", selling_liabilities: "0.0000000", buying_liabilities: "0.0000000" },
      { asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: USDC,
        balance: "500.0000000", limit: "1000.0000000", buying_liabilities: "0.0000000",
        selling_liabilities: "0.0000000", is_authorized: true }] };
  const horizon = new HorizonProvider("testnet", async (url) => {
    if (url.includes("/ledgers")) return jsonRes({ _embedded: { records: [
      { sequence: 100, closed_at: new Date().toISOString(), base_reserve_in_stroops: 5000000 }] } });
    if (url.includes("/fee_stats")) return jsonRes({ fee_charged: { mode: "100", p90: "200" } });
    const id = url.split("/accounts/")[1];
    return jsonRes({ ...acctBody, id,
      ...(id === USDC ? { subentry_count: 0,
        balances: acctBody.balances.filter((b) => b.asset_type === "native") } : {}) });
  });
  const entry = { balance: () => 1000000000n, seqNum: () => 7n, numSubEntries: () => 1,
    flags: () => 0, homeDomain: () => "", ext: () => null };
  const tl = { balance: () => 5000000000n, limit: () => 10000000000n, flags: () => 1,
    liabilities: () => ({ buying: () => 0n, selling: () => 0n }) };
  const server = {
    getLatestLedger: async () => ({ sequence: 100,
      closeTime: Math.floor(Date.now() / 1000), headerXdr: { baseReserve: 5000000 } }),
    getFeeStats: async () => ({ inclusionFee: { mode: "100", p90: "200" } }),
    getAccountEntry: async (id) => id === USDC
        ? { ...entry, numSubEntries: () => 0 } : entry,
    getTrustline: async (id) => { if (id === USDC) throw new Error("Trustline not found"); return tl; },
    getLedgerEntries: async () => ({ entries: [] }) };
  const sdk = { ...SDK, rpc: { ...SDK.rpc, Server: class { constructor() { return server; } } } };
  const rpc = new RpcProvider("testnet", { sdk });
  for (const input of [
    { destination: DEST, amount: "5", assetCode: "USDC", assetIssuer: USDC },
    { destination: DEST, amount: "9999", assetCode: "USDC", assetIssuer: USDC },
    { destination: DEST, amount: "5", assetCode: "XLM", source: DEST }]) {
    const h = await gatecheckOne(input, horizon);
    const r = await gatecheckOne(input, rpc);
    assert.equal(r.status, h.status, JSON.stringify(input));
    const failCodes = (x) => x.findings.filter((f) => f.severity === "fail")
      .map((f) => f.code).sort();
    assert.deepEqual(failCodes(r), failCodes(h), JSON.stringify(input));
  }
  // Request counting is real: Horizon fetches were counted, cache hits too.
  const stats = horizon.statsSnapshot();
  assert.ok(stats.requests > 0);
});
