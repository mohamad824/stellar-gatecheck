// Master Upgrade Phase Zero + P0/P1 performance/reliability:
// batch dedupe/concurrency/cancellation, provider retry/backoff/
// Retry-After/circuit-breaker/bounded cache, REST amplification
// budget + auth fail-closed + shared provider, MCP queue/mutex.
import { test } from "node:test";
import assert from "node:assert/strict";
import { gatecheckBatch, KNOWN_ISSUERS } from "../src/core.js";
import { HorizonProvider, RpcProvider, parseRetryAfterMs,
  computeRetryDelayMs, createCircuitBreaker } from "../src/provider.js";
import { createRestServer, isLoopbackHost } from "../src/rest.js";
import { createRateLimiter } from "../src/guardian.js";
import { createTaskQueue, createMutex } from "../src/concurrency.js";

const SRC = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const DEST = "GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH";
const ISSUER = KNOWN_ISSUERS.USDC.issuer;
const acct = (id) => ({ id, sequence: "1", subentry_count: 1,
  num_sponsoring: 0, num_sponsored: 0,
  flags: { auth_required: false, auth_revocable: false, auth_immutable: false, auth_clawback_enabled: false },
  data: {}, home_domain: id === ISSUER ? "circle.com" : "example.com",
  balances: [
    { asset_type: "native", balance: "1000.0000000", buying_liabilities: "0.0000000", selling_liabilities: "0.0000000" },
    { asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: ISSUER,
      balance: "1000.0000000", limit: "10000.0000000", buying_liabilities: "0.0000000",
      selling_liabilities: "0.0000000", is_authorized: true }] });
function countingProvider(extra = {}) {
  const calls = { account: new Map(), fee: 0, ledger: 0 };
  const p = { kind: "horizon", network: "mainnet", base: "mock://horizon",
    calls,
    async getAccount(id) { calls.account.set(id, (calls.account.get(id) || 0) + 1);
      return acct(id); },
    async getLatestLedger() { calls.ledger++;
      return { sequence: 123, closedAt: new Date().toISOString(),
        baseReserveInStroops: 5000000 }; },
    async getBaseReserveStroops() { return 5000000; },
    async getFeeEstimate() { calls.fee++;
      return { modeStroops: 100, p90Stroops: 200, modeXlm: "0.0000100",
        p90Xlm: "0.0000200", source: "mock fee" }; },
    ...extra };
  return p;
}
const row = (dest = DEST) => ({ destination: dest, amount: "1",
  assetCode: "USDC", assetIssuer: ISSUER, source: SRC });

test("batch dedupe: shared source/issuer/fee read once per chunk, custom provider", async () => {
  const p = countingProvider();
  const results = await gatecheckBatch(Array.from({ length: 50 }, () => row()), p);
  assert.equal(results.length, 50);
  assert.equal(p.calls.account.get(SRC), 1);
  assert.equal(p.calls.account.get(ISSUER), 1);
  assert.equal(p.calls.account.get(DEST), 1);
  assert.equal(p.calls.fee, 1);
  assert.equal(p.calls.ledger, 2); // opening + closing, one chunk
});

test("batch concurrency: invalid values clamped, no holes, partial failure isolated", async () => {
  for (const concurrency of [0, -5, NaN, 100000]) {
    const p = countingProvider();
    const results = await gatecheckBatch([row(), row(), row()], p, { concurrency });
    assert.equal(results.length, 3);
    assert.ok(results.every((r) => r && r.status), `concurrency=${concurrency}`);
  }
  // One destination's provider failure is one ERROR row, others pass.
  const p = countingProvider({ async getAccount(id) {
    if (id === DEST) throw new Error("boom"); return acct(id); } });
  const results = await gatecheckBatch([row(), row(SRC)], p);
  assert.equal(results[0].status, "ERROR");
  assert.notEqual(results[1].status, "ERROR");
});

test("batch cancellation: pre-aborted and mid-flight, explicit ERROR rows, progress complete", async () => {
  const p = countingProvider();
  const ctrl = new AbortController(); ctrl.abort();
  let progress = 0;
  const results = await gatecheckBatch([row(), row(), row()], p,
    { signal: ctrl.signal, onProgress: (d) => { progress = d; } });
  assert.ok(results.every((r) => r.status === "ERROR"
    && r.findings.some((f) => f.code === "cancelled") && r.receipt));
  assert.equal(progress, 3);
  assert.equal(p.calls.ledger, 0); // no network read for cancelled rows

  const ctrl2 = new AbortController();
  const slow = countingProvider({ async getAccount(id) {
    await new Promise((r) => setTimeout(r, 20)); return acct(id); } });
  // snapshotChunkSize 1: per-chunk dedupe resets each row, so every
  // row pays the 20 ms read again (identical rows in one chunk now
  // finish from the dedupe memo before the abort lands).
  const pending = gatecheckBatch(Array.from({ length: 10 }, () => row()), slow,
    { signal: ctrl2.signal, concurrency: 1, snapshotChunkSize: 1 });
  setTimeout(() => ctrl2.abort(), 30);
  const partial = await pending;
  assert.equal(partial.length, 10);
  assert.ok(partial.some((r) => r.findings.some((f) => f.code === "cancelled")));
  assert.ok(partial.every((r) => r && r.status && r.receipt));
});

test("retry helpers: Retry-After parsing and backoff+jitter bounds", () => {
  assert.equal(parseRetryAfterMs("2"), 2000);
  assert.equal(parseRetryAfterMs("garbage"), null);
  assert.equal(parseRetryAfterMs(null), null);
  const future = new Date(Date.now() + 5000).toUTCString();
  assert.ok(parseRetryAfterMs(future) > 3000);
  // Full jitter stays within the exponential ceiling.
  for (let i = 0; i < 50; i++) {
    const d = computeRetryDelayMs(2, { baseMs: 300, randomFn: Math.random });
    assert.ok(d >= 0 && d <= 1200);
  }
  // Retry-After is a floor, capped by maxDelayMs.
  assert.equal(computeRetryDelayMs(0, { retryAfterMs: 5000, randomFn: () => 0 }), 5000);
  assert.equal(computeRetryDelayMs(0,
    { retryAfterMs: 999999, maxDelayMs: 30000, randomFn: () => 0 }), 30000);
});

test("provider retry: 429 honours Retry-After via injected sleep, then succeeds", async () => {
  const sleeps = [];
  let calls = 0;
  const fetchFn = async () => (++calls === 1
    ? { ok: false, status: 429, headers: { get: () => "3" }, json: async () => ({}) }
    : { ok: true, status: 200, headers: { get: () => null },
        json: async () => acct(DEST) });
  const p = new HorizonProvider("mainnet", fetchFn,
    { sleepFn: async (ms) => { sleeps.push(ms); }, randomFn: () => 0 });
  const got = await p.getAccount(DEST);
  assert.equal(got.id, DEST);
  assert.deepEqual(sleeps, [3000]);
  assert.equal(p.statsSnapshot().retries, 1);
});

test("circuit breaker: opens after threshold, fails fast, half-open probe closes", async () => {
  let now = 1000000, calls = 0, fail = true;
  const fetchFn = async () => { calls++;
    return fail ? { ok: false, status: 503, headers: { get: () => null }, json: async () => ({}) }
      : { ok: true, status: 200, headers: { get: () => null }, json: async () => acct(DEST) }; };
  const p = new HorizonProvider("mainnet", fetchFn, {
    maxRetries: 0, nowFn: () => now, sleepFn: async () => {},
    circuitBreaker: { threshold: 2, resetMs: 30000 } });
  await assert.rejects(() => p.getAccount(DEST), /503/);
  await assert.rejects(() => p.getAccount(SRC), /503/);
  const callsWhenOpen = calls;
  await assert.rejects(() => p.getAccount(ISSUER), /circuit breaker open/);
  assert.equal(calls, callsWhenOpen); // fail fast: no upstream call
  assert.equal(p.statsSnapshot().circuitOpenRejections, 1);
  now += 30001; fail = false; // half-open probe succeeds -> closed
  const got = await p.getAccount(DEST);
  assert.equal(got.id, DEST);
  assert.equal(p.statsSnapshot().circuitBreaker.state, "closed");
});

test("circuit breaker unit: single half-open probe, disable switch", () => {
  let now = 0;
  const b = createCircuitBreaker({ threshold: 1, resetMs: 1000, nowFn: () => now });
  b.onFailure();
  assert.equal(b.tryAcquire(), false);
  now = 1001;
  assert.equal(b.tryAcquire(), true);  // probe claimed
  assert.equal(b.tryAcquire(), false); // concurrent callers still blocked
  b.onSuccess();
  assert.equal(b.tryAcquire(), true);
  assert.equal(createCircuitBreaker(false).tryAcquire(), true);
});

test("provider cache: bounded LRU and in-flight dedupe", async () => {
  let calls = 0;
  const fetchFn = async (url) => { calls++;
    await new Promise((r) => setTimeout(r, 5));
    const id = url.split("/accounts/")[1];
    return { ok: true, status: 200, headers: { get: () => null },
      json: async () => acct(id) }; };
  const p = new HorizonProvider("mainnet", fetchFn, { maxCacheEntries: 3 });
  // Concurrent identical fresh reads join one in-flight fetch.
  const [a, b] = await Promise.all([
    p.get(`/accounts/${DEST}`, { fresh: true }),
    p.get(`/accounts/${DEST}`, { fresh: true })]);
  assert.equal(a.id, DEST); assert.equal(b.id, DEST);
  assert.equal(calls, 1);
  assert.equal(p.statsSnapshot().dedupedInFlight, 1);
  for (const id of [SRC, ISSUER, DEST, SRC]) await p.getAccount(id);
  assert.ok(p.statsSnapshot().cacheEntries <= 3);
});

test("rpc provider: bounded cache + breaker fail-fast", async () => {
  let calls = 0;
  const server = { getLatestLedger: async () => { calls++;
    throw new Error("rpc down"); } };
  const p = new RpcProvider("mainnet", { rpcServer: server,
    circuitBreaker: { threshold: 1, resetMs: 60000 } });
  await assert.rejects(() => p.getLatestLedger({ fresh: true }), /rpc down/);
  await assert.rejects(() => p.getLatestLedger({ fresh: true }),
    /circuit breaker open/);
  assert.equal(calls, 1);
});

test("rate limiter: weighted cost charged, oversized single cost refused", () => {
  const rl = createRateLimiter({ maxPerMinute: 10, now: () => 1000 });
  assert.equal(rl.check("ip", 6).allowed, true);
  assert.equal(rl.check("ip", 6).allowed, false);
  assert.equal(rl.check("ip", 4).allowed, true);
  assert.equal(rl.check("other", 11).allowed, false);
  assert.equal(rl.check("other", 1).allowed, true);
});

async function withServer(opts, fn) {
  const srv = createRestServer(opts);
  await new Promise((r) => srv.listen(0, r));
  try { await fn(`http://127.0.0.1:${srv.address().port}`); }
  finally { srv.close(); }
}
const post = async (base, path, body, headers = {}) => {
  const res = await fetch(base + path, { method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body) });
  return { status: res.status, json: await res.json() };
};

test("REST auth: non-loopback without token refused; token enforced, health exempt", async () => {
  assert.equal(isLoopbackHost("127.0.0.1"), true);
  assert.equal(isLoopbackHost("0.0.0.0"), false);
  assert.throws(() => createRestServer({ host: "0.0.0.0" }), /auth token/);
  const srv = createRestServer({});
  assert.throws(() => srv.listen(0, "0.0.0.0"), /auth token/);
  // Explicit opt-out remains possible for operators behind a proxy.
  createRestServer({ host: "0.0.0.0", allowUnauthenticatedNonLoopback: true });
  await withServer({ provider: countingProvider(), authToken: "s3cret-token" },
    async (base) => {
      const health = await fetch(`${base}/health`);
      assert.equal(health.status, 200);
      const noAuth = await post(base, "/v1/check", row());
      assert.equal(noAuth.status, 401);
      assert.equal(noAuth.json.code, "unauthorized");
      const wrong = await post(base, "/v1/check", row(),
        { authorization: "Bearer wrong-token" });
      assert.equal(wrong.status, 401);
      const okRes = await post(base, "/v1/check", row(),
        { authorization: "Bearer s3cret-token" });
      assert.equal(okRes.status, 200);
    });
});

test("REST amplification: batch charged per row against upstream budget", async () => {
  await withServer({ provider: countingProvider(), maxUpstreamPerMinute: 10 },
    async (base) => {
      const big = await post(base, "/v1/batch",
        { payments: Array.from({ length: 8 }, () => row()) });
      assert.equal(big.status, 200);
      const over = await post(base, "/v1/batch",
        { payments: Array.from({ length: 8 }, () => row()) });
      assert.equal(over.status, 429);
      assert.equal(over.json.code, "upstream_budget_exceeded");
      // Non-ledger routes are not charged.
      const free = await post(base, "/v1/failure-classify", { code: "op_no_trust" });
      assert.equal(free.status, 200);
    });
});

test("REST shared provider: cache persists across requests (no cold provider per request)", async () => {
  let fetches = 0;
  const fetchFn = async (url) => { fetches++;
    const path = new URL(url).pathname;
    const body = path === "/ledgers"
      ? { _embedded: { records: [{ sequence: 123,
          closed_at: new Date().toISOString(), base_reserve_in_stroops: 5000000 }] } }
      : path === "/fee_stats" ? { fee_charged: { mode: "100", p90: "200" } }
      : acct(path.slice(10));
    return { ok: true, status: 200, headers: { get: () => null },
      json: async () => body }; };
  await withServer({ fetchFn }, async (base) => {
    const first = await post(base, "/v1/check", row());
    assert.equal(first.status, 200);
    const afterFirst = fetches;
    const second = await post(base, "/v1/check", row());
    assert.equal(second.status, 200);
    // Second check reuses cached account/fee; only fresh ledger
    // window reads (opening+closing) hit upstream again.
    assert.ok(fetches - afterFirst <= 2,
      `second check fetched ${fetches - afterFirst} upstream requests`);
  });
});

test("MCP queue: bounded concurrency, no head-of-line block, mutex serializes", async () => {
  const q = createTaskQueue({ maxConcurrent: 2 });
  const order = [];
  const slow = q.run(async () => { await new Promise((r) => setTimeout(r, 40));
    order.push("slow"); return "slow"; });
  const fast = q.run(async () => { order.push("fast"); return "fast"; });
  assert.equal(await fast, "fast"); // finishes while slow still runs
  assert.equal(await slow, "slow");
  assert.deepEqual(order, ["fast", "slow"]);
  let active = 0, maxActive = 0;
  await Promise.all(Array.from({ length: 10 }, () => q.run(async () => {
    active++; maxActive = Math.max(maxActive, active);
    await new Promise((r) => setTimeout(r, 5)); active--; })));
  assert.ok(maxActive <= 2);
  await assert.rejects(q.run(async () => { throw new Error("x"); }), /x/);
  assert.equal(await q.run(async () => 1), 1); // queue survives rejection

  const mutex = createMutex();
  const seq = [];
  await Promise.all([1, 2, 3].map((n) => mutex.run(async () => {
    await new Promise((r) => setTimeout(r, 10 - n)); seq.push(n); })));
  assert.deepEqual(seq, [1, 2, 3]);
});
