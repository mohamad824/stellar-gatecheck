// Horizon resilience: provider-failure simulation through the real
// HorizonProvider + gatecheckOne path (fetch mock injection only).
//
// Scope vs existing suites (no duplication): master-upgrade-perf covers
// the retry/breaker helpers and one provider-level 429; rc2 covers a
// single never-resolving fetch (maxRetries 0) and mock-object failover;
// rc3 covers structured status on exhausted retries, broken fee
// envelopes, and failover provenance with mock providers. This file
// covers what those do not: failure modes end-to-end at verdict level
// (timeout/abort, 429+Retry-After, transient/permanent 500 per read
// role, broken JSON, missing/partial fields, 404 per role), bounded
// retry call counts, breaker behaviour across verdicts, and failover
// between two real HorizonProviders.
//
// Fail-closed contract asserted throughout: partial/failed data must
// never produce GO. Public verdict taxonomy is GO/RISKY/WILL_FAIL/
// ERROR (UNKNOWN is an uncertainty label, not a status): destination
// read failure = ERROR, other-role failure/malformed = RISKY, proven
// absence (404) = WILL_FAIL.
//
// KNOWN GAPS (asserted, currently RED — do not weaken to green):
// core.js gives absent fields legacy/mock defaults (liabilities 0,
// counts 0, signers+thresholds absent unflagged) and HorizonProvider
// passes raw account JSON through without envelope validation, so a
// truncated Horizon account record can still reach GO; and a fee read
// that THROWS (500/timeout/broken JSON) is caught to null in
// gatecheckOne, which recipient-only verdicts treat as "no fee data"
// and stay GO — while a broken fee ENVELOPE (HTTP 200 garbage) is
// malformed and RISKY even recipient-only. The "gap:" tests below pin
// the fail-closed expectation for the Horizon path.
import { test } from "node:test";
import assert from "node:assert/strict";
import { HorizonProvider, FailoverProvider, ProviderError } from "../src/provider.js";
import { gatecheckOne, KNOWN_ISSUERS } from "../src/core.js";

const DEST = "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H";
const SRC = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const USDC = KNOWN_ISSUERS.USDC.issuer;
const FLAGS = { auth_required: false, auth_revocable: true,
  auth_immutable: false, auth_clawback_enabled: false };
const nativeBal = () => ({ asset_type: "native", balance: "100.0000000",
  buying_liabilities: "0.0000000", selling_liabilities: "0.0000000" });
const usdcTl = () => ({ asset_type: "credit_alphanum4", asset_code: "USDC",
  asset_issuer: USDC, balance: "500.0000000", limit: "1000.0000000",
  buying_liabilities: "0.0000000", selling_liabilities: "0.0000000",
  is_authorized: true, is_authorized_to_maintain_liabilities: false,
  is_clawback_enabled: false });
// Full Horizon-shaped account record (every field Horizon always sends).
const acct = (id, over = {}) => ({ id, account_id: id, sequence: "7",
  subentry_count: 1, num_sponsoring: 0, num_sponsored: 0,
  flags: { ...FLAGS }, data: {}, balances: [nativeBal(), usdcTl()],
  signers: [{ key: id, weight: 1, type: "ed25519_public_key" }],
  thresholds: { low_threshold: 0, med_threshold: 0, high_threshold: 0 },
  ...over });
const issuerAcct = () => acct(USDC, { subentry_count: 0, balances: [nativeBal()] });
const ledgerBody = () => ({ _embedded: { records: [{ sequence: 100,
  closed_at: new Date().toISOString(), base_reserve_in_stroops: 5000000 }] } });
const feeBody = () => ({ fee_charged: { mode: "100", p90: "200" } });
const res = (status, body, headers = {}) => ({ status,
  ok: status >= 200 && status < 300,
  headers: { get: (k) => headers[k.toLowerCase()] ?? null },
  json: async () => structuredClone(body) });
const brokenJsonRes = () => ({ status: 200, ok: true,
  headers: { get: () => null },
  json: async () => { throw new SyntaxError("Unexpected token < in JSON"); } });

// Route-counting fetch mock. over[role] = (callNumberForRole) => response
// (or throw / never resolve). Roles: ledger, fee, dest, issuer, source.
// Sleeps are recorded, never actually slept; randomFn () => 1 makes the
// jittered backoff equal its ceiling, so delays are exact.
function harness(over = {}, opts = {}) {
  const calls = { ledger: 0, fee: 0, dest: 0, issuer: 0, source: 0, total: 0 };
  const sleeps = [];
  const route = async (name, healthy) => {
    calls[name]++; calls.total++;
    return over[name] ? over[name](calls[name]) : healthy();
  };
  const fetchFn = async (url, init) => {
    if (url.includes("/ledgers")) return route("ledger", () => res(200, ledgerBody()));
    if (url.includes("/fee_stats")) return route("fee", () => res(200, feeBody()));
    if (url.includes("/accounts/")) {
      const id = url.split("/accounts/")[1];
      if (id === DEST) return route("dest", () => res(200, acct(DEST)));
      if (id === USDC) return route("issuer", () => res(200, issuerAcct()));
      if (id === SRC) return route("source", () => res(200, acct(SRC)));
    }
    calls.total++;
    return res(404, {});
  };
  const provider = new HorizonProvider("mainnet", fetchFn, {
    cacheTtlMs: 0, maxRetries: 2, retryBaseMs: 100,
    sleepFn: async (ms) => { sleeps.push(ms); }, randomFn: () => 1, ...opts });
  return { provider, calls, sleeps };
}
const PAY = { destination: DEST, amount: "5", assetCode: "USDC",
  assetIssuer: USDC, source: SRC };
const PAY_RO = { destination: DEST, amount: "5", assetCode: "USDC",
  assetIssuer: USDC }; // recipient-only (no source)
const codes = (r) => r.findings.map((f) => f.code);
async function verdict(over, opts, input = PAY) {
  const h = harness(over, opts);
  const r = await gatecheckOne(input, h.provider);
  return { r, ...h };
}

test("resilience baseline: healthy Horizon reads reach GO (harness sanity)", async () => {
  const { r, calls } = await verdict({});
  assert.equal(r.status, "GO");
  assert.deepEqual(calls, { ledger: 2, fee: 1, dest: 1, issuer: 1, source: 1, total: 6 });
  const ro = await verdict({}, undefined, PAY_RO);
  assert.equal(ro.r.status, "GO");
});

// --- Timeout / abort ---------------------------------------------------

test("timeout: fetch that never resolves (signal ignored) retries bounded, then PROVIDER_UNAVAILABLE", async () => {
  let calls = 0; const sleeps = [];
  const p = new HorizonProvider("mainnet",
    () => { calls++; return new Promise(() => {}); },
    { timeoutMs: 30, maxRetries: 2, retryBaseMs: 100, cacheTtlMs: 0,
      sleepFn: async (ms) => { sleeps.push(ms); }, randomFn: () => 1 });
  await assert.rejects(() => p.getAccount(DEST), (e) =>
    e instanceof ProviderError && e.code === "PROVIDER_UNAVAILABLE" &&
    /timeout after 30ms/.test(e.message));
  assert.equal(calls, 3); // 1 + maxRetries, never unbounded
  assert.deepEqual(sleeps, [100, 200]); // exponential ceilings, base 100
  assert.equal(p.statsSnapshot().retries, 2);
});

test("timeout: response body that never settles times out the same way", async () => {
  let calls = 0;
  const p = new HorizonProvider("mainnet", async () => { calls++;
    return { status: 200, ok: true, headers: { get: () => null },
      json: () => new Promise(() => {}) }; },
    { timeoutMs: 30, maxRetries: 1, retryBaseMs: 1,
      sleepFn: async () => {}, cacheTtlMs: 0 });
  await assert.rejects(() => p.getAccount(DEST), /timeout after 30ms/);
  assert.equal(calls, 2);
});

test("abort: signal-honouring fetch (real fetch behaviour) surfaces as timeout, not AbortError", async () => {
  let calls = 0;
  const p = new HorizonProvider("mainnet", (url, { signal }) => { calls++;
    return new Promise((_, rej) => signal.addEventListener("abort",
      () => rej(Object.assign(new Error("aborted"), { name: "AbortError" })),
      { once: true })); },
    { timeoutMs: 30, maxRetries: 0, cacheTtlMs: 0 });
  await assert.rejects(() => p.getAccount(DEST), (e) =>
    e.code === "PROVIDER_UNAVAILABLE" && /timeout/.test(e.message) &&
    e.name !== "AbortError");
  assert.equal(calls, 1);
});

test("timeout: destination read timing out permanently is ERROR verdict, bounded calls", async () => {
  const { r, calls } = await verdict(
    { dest: () => new Promise(() => {}) }, { timeoutMs: 30 });
  assert.equal(r.status, "ERROR");
  assert.ok(codes(r).includes("horizon_error"));
  assert.equal(r.provenance.freshness.state, "PROVIDER_UNAVAILABLE");
  assert.equal(calls.dest, 3);
});

// --- 429 + Retry-After -------------------------------------------------

test("429: Retry-After is the backoff floor at verdict level, then GO", async () => {
  const { r, calls, sleeps } = await verdict({
    dest: (n) => n === 1 ? res(429, {}, { "retry-after": "2" })
      : res(200, acct(DEST)) });
  assert.equal(r.status, "GO");
  assert.equal(calls.dest, 2);
  assert.deepEqual(sleeps, [2000]); // server floor beats 100ms base backoff
});

test("429: hostile Retry-After is capped by maxRetryDelayMs", async () => {
  const sleeps = []; let calls = 0;
  const p = new HorizonProvider("mainnet", async () => (++calls === 1
    ? res(429, {}, { "retry-after": "999" }) : res(200, acct(DEST))),
    { cacheTtlMs: 0, retryBaseMs: 100, maxRetryDelayMs: 5000,
      sleepFn: async (ms) => { sleeps.push(ms); }, randomFn: () => 1 });
  assert.equal((await p.getAccount(DEST)).id, DEST);
  assert.deepEqual(sleeps, [5000]); // capped, not 999000
  assert.equal(calls, 2);
});

test("429: permanent rate-limit on destination is ERROR after bounded retries", async () => {
  const { r, calls, sleeps } = await verdict({
    dest: () => res(429, {}, { "retry-after": "2" }) });
  assert.equal(r.status, "ERROR");
  assert.equal(calls.dest, 3);
  assert.deepEqual(sleeps, [2000, 2000]);
});

// --- 500 / network failure: transient vs permanent, per read role ------

test("500 transient: destination 500,500 then success is GO with exponential backoff", async () => {
  const { r, calls, sleeps, provider } = await verdict({
    dest: (n) => n <= 2 ? res(500, {}) : res(200, acct(DEST)) });
  assert.equal(r.status, "GO");
  assert.equal(calls.dest, 3);
  assert.deepEqual(sleeps, [100, 200]);
  assert.equal(provider.statsSnapshot().retries, 2);
});

test("network throw transient: ECONNRESET once then success is GO", async () => {
  const { r, calls } = await verdict({
    dest: (n) => { if (n === 1) throw new Error("read ECONNRESET");
      return res(200, acct(DEST)); } });
  assert.equal(r.status, "GO");
  assert.equal(calls.dest, 2);
});

test("500 permanent: destination is ERROR, retries bounded at 1+maxRetries", async () => {
  const { r, calls, sleeps } = await verdict({ dest: () => res(500, {}) });
  assert.equal(r.status, "ERROR");
  assert.ok(codes(r).includes("horizon_error"));
  assert.equal(calls.dest, 3);
  assert.deepEqual(sleeps, [100, 200]);
});

test("500 permanent: default retry budget (no maxRetries opt) is also 3 attempts", async () => {
  const { r, calls } = await verdict({ dest: () => res(503, {}) },
    { maxRetries: undefined });
  assert.equal(r.status, "ERROR");
  assert.equal(calls.dest, 3);
});

test("500 permanent per role: ledger/issuer/source/fee failures are RISKY, never GO", async (t) => {
  // Ledger: opening + reserve re-read + closing, 3 attempts each = 9.
  const ledger = await verdict({ ledger: () => res(500, {}) });
  assert.equal(ledger.r.status, "RISKY");
  assert.ok(codes(ledger.r).includes("ledger_unavailable"));
  assert.equal(ledger.calls.ledger, 9);
  const issuer = await verdict({ issuer: () => res(500, {}) });
  assert.equal(issuer.r.status, "RISKY");
  assert.ok(codes(issuer.r).includes("issuer_flags_unavailable"));
  assert.equal(issuer.calls.issuer, 3);
  const source = await verdict({ source: () => res(500, {}) });
  assert.equal(source.r.status, "RISKY");
  assert.ok(codes(source.r).includes("source_unavailable"));
  assert.equal(source.calls.source, 3);
  const fee = await verdict({ fee: () => res(500, {}) });
  assert.equal(fee.r.status, "RISKY");
  assert.ok(codes(fee.r).includes("fee_estimate_unavailable"));
  assert.equal(fee.calls.fee, 3);
});

test("500 asymmetry: only opening or only closing ledger failing still downgrades to RISKY", async () => {
  const closing = await verdict({
    ledger: (n) => n === 1 ? res(200, ledgerBody()) : res(500, {}) });
  assert.equal(closing.r.status, "RISKY");
  assert.ok(codes(closing.r).includes("ledger_unavailable"));
  assert.equal(closing.calls.ledger, 4); // 1 opening + 3 closing attempts
  const opening = await verdict({
    ledger: (n) => n <= 3 ? res(500, {}) : res(200, ledgerBody()) });
  assert.equal(opening.r.status, "RISKY");
  assert.ok(codes(opening.r).includes("ledger_unavailable"));
  // 3 opening attempts + 1 reserve read + 1 closing read.
  assert.equal(opening.calls.ledger, 5);
});

test("400: deterministic client error is not retried, destination ERROR in 1 call", async () => {
  const { r, calls, sleeps } = await verdict({ dest: () => res(400, {}) });
  assert.equal(r.status, "ERROR");
  assert.equal(calls.dest, 1);
  assert.deepEqual(sleeps, []);
});

// --- Broken JSON --------------------------------------------------------

test("broken JSON: destination body unparseable permanently is ERROR, bounded retries", async () => {
  const { r, calls } = await verdict({ dest: () => brokenJsonRes() });
  assert.equal(r.status, "ERROR");
  assert.ok(codes(r).includes("horizon_error"));
  assert.equal(calls.dest, 3);
});

test("broken JSON transient: destination unparseable once then valid is GO", async () => {
  const { r, calls } = await verdict({
    dest: (n) => n === 1 ? brokenJsonRes() : res(200, acct(DEST)) });
  assert.equal(r.status, "GO");
  assert.equal(calls.dest, 2);
});

test("broken JSON: ledger unparseable is RISKY; fee unparseable with source is RISKY", async () => {
  const ledger = await verdict({ ledger: () => brokenJsonRes() });
  assert.equal(ledger.r.status, "RISKY");
  assert.ok(codes(ledger.r).includes("ledger_unavailable"));
  assert.equal(ledger.calls.ledger, 9); // opening+reserve+closing, 3 each
  const fee = await verdict({ fee: () => brokenJsonRes() });
  assert.equal(fee.r.status, "RISKY");
  assert.ok(codes(fee.r).includes("fee_estimate_unavailable"));
  assert.equal(fee.calls.fee, 3);
});

// --- 404 per role --------------------------------------------------------

test("404: destination/issuer/source absence is WILL_FAIL, exactly 1 call, no retry", async () => {
  const dest = await verdict({ dest: () => res(404, {}) });
  assert.equal(dest.r.status, "WILL_FAIL");
  assert.ok(codes(dest.r).includes("op_no_destination"));
  assert.equal(dest.calls.dest, 1);
  assert.equal(dest.r.provenance.notFoundReads[0].role, "destination");
  assert.equal(dest.r.provenance.notFoundReads[0].cached, false);
  const issuer = await verdict({ issuer: () => res(404, {}) });
  assert.equal(issuer.r.status, "WILL_FAIL");
  assert.ok(codes(issuer.r).includes("issuer_not_found"));
  assert.equal(issuer.calls.issuer, 1);
  const source = await verdict({ source: () => res(404, {}) });
  assert.equal(source.r.status, "WILL_FAIL");
  assert.ok(codes(source.r).includes("source_not_found"));
  assert.equal(source.calls.source, 1);
});

test("404: ledger endpoint 404 is RISKY (freshness unprovable), not GO", async () => {
  const { r, calls } = await verdict({ ledger: () => res(404, {}) });
  assert.equal(r.status, "RISKY");
  assert.ok(codes(r).includes("ledger_unavailable"));
  assert.equal(calls.ledger, 3); // opening + reserve + closing, no retries
});

// --- Partial / missing fields: required-field cases (fail-closed) -------

const mutDest = (fn) => () => { const a = acct(DEST); fn(a); return res(200, a); };
const mutIssuer = (fn) => () => { const a = issuerAcct(); fn(a); return res(200, a); };

test("partial data: missing required fields never reach GO", async (t) => {
  const cases = [
    ["dest data{} missing (memo_required unknowable)",
      { dest: mutDest((a) => delete a.data) }, "RISKY"],
    ["dest balances missing",
      { dest: mutDest((a) => delete a.balances) }, "RISKY"],
    ["dest balances empty array",
      { dest: mutDest((a) => { a.balances = []; }) }, "RISKY"],
    ["dest id/account_id missing (wrong-account guard)",
      { dest: mutDest((a) => { delete a.id; delete a.account_id; }) }, "RISKY"],
    ["dest trustline is_authorized missing",
      { dest: mutDest((a) => delete a.balances[1].is_authorized) }, "RISKY"],
    ["dest trustline limit missing",
      { dest: mutDest((a) => delete a.balances[1].limit) }, "RISKY"],
    ["dest trustline balance missing",
      { dest: mutDest((a) => delete a.balances[1].balance) }, "RISKY"],
    ["dest body {} (empty object)",
      { dest: () => res(200, {}) }, "RISKY"],
    ["dest body [] (array)",
      { dest: () => res(200, []) }, "RISKY"],
    ["dest body string",
      { dest: () => res(200, "garbage") }, "RISKY"],
    // 200 with null body is read as not-found: fail-closed direction
    // (WILL_FAIL), though semantically it is not a proven 404.
    ["dest body null on HTTP 200",
      { dest: () => res(200, null) }, "WILL_FAIL"],
    ["issuer flags {} partial",
      { issuer: mutIssuer((a) => { a.flags = {}; }) }, "RISKY"],
    ["issuer flags missing",
      { issuer: mutIssuer((a) => delete a.flags) }, "RISKY"],
    ["issuer body {}",
      { issuer: () => res(200, {}) }, "RISKY"],
    ["ledger records empty",
      { ledger: () => res(200, { _embedded: { records: [] } }) }, "RISKY"],
    ["ledger closed_at missing",
      { ledger: () => res(200, { _embedded: { records: [
        { sequence: 100, base_reserve_in_stroops: 5000000 }] } }) }, "RISKY"],
    ["ledger base_reserve missing (source named)",
      { ledger: () => res(200, { _embedded: { records: [
        { sequence: 100, closed_at: new Date().toISOString() }] } }) }, "RISKY"],
    ["fee p90 missing",
      { fee: () => res(200, { fee_charged: { mode: "100" } }) }, "RISKY"],
    ["fee mode garbage",
      { fee: () => res(200, { fee_charged: { mode: "x", p90: "200" } }) }, "RISKY"],
  ];
  for (const [name, over, expected] of cases) {
    await t.test(name, async () => {
      const { r } = await verdict(over);
      assert.notEqual(r.status, "GO", `${name} reached GO`);
      assert.equal(r.status, expected, `${name}: ${codes(r).join(",")}`);
    });
  }
});

// --- Partial data: known gaps (currently GO; asserted fail-closed) ------

const mutSource = (fn) => () => { const a = acct(SRC); fn(a); return res(200, a); };

test("gap: fee read failure recipient-only must not reach GO", async (t) => {
  // Broken fee envelope (200 garbage) is RISKY recipient-only by stated
  // policy; a fee read that throws must not be weaker. Currently the
  // throw is caught to null and recipient-only verdicts stay GO.
  for (const [name, over] of [
    ["fee 500 permanent, recipient-only", { fee: () => res(500, {}) }],
    ["fee broken JSON, recipient-only", { fee: () => brokenJsonRes() }],
    ["fee timeout, recipient-only",
      { fee: () => new Promise(() => {}) }],
  ]) {
    await t.test(name, async () => {
      const { r, calls } = await verdict(over, { timeoutMs: 30 }, PAY_RO);
      assert.equal(calls.fee, 3);
      assert.notEqual(r.status, "GO", `${name} reached GO`);
      assert.equal(r.status, "RISKY");
    });
  }
});

test("gap: truncated Horizon account fields must not reach GO", async (t) => {
  // Every field below is always present in a real Horizon account
  // record and feeds a verdict check (capacity, spendable, reserve,
  // authorization). Absent = truncated/corrupt upstream data on the
  // Horizon path, not a legacy mock shape. Currently core defaults
  // them (0 / unflagged) and the verdict is GO.
  const cases = [
    ["dest trustline liabilities missing (capacity overstated)",
      { dest: mutDest((a) => { delete a.balances[1].buying_liabilities;
        delete a.balances[1].selling_liabilities; }) }],
    ["dest native balance entry missing (balances truncated)",
      { dest: mutDest((a) => { a.balances = [a.balances[1]]; }) }],
    ["dest subentry/sponsoring counts missing",
      { dest: mutDest((a) => { delete a.subentry_count;
        delete a.num_sponsoring; delete a.num_sponsored; }) }],
    ["source signers+thresholds missing (authorization unknowable)",
      { source: mutSource((a) => { delete a.signers; delete a.thresholds; }) }],
    ["source subentry/sponsoring counts missing (reserve understated)",
      { source: mutSource((a) => { delete a.subentry_count;
        delete a.num_sponsoring; delete a.num_sponsored; }) }],
    ["source native liabilities missing (spendable overstated)",
      { source: mutSource((a) => { delete a.balances[0].buying_liabilities;
        delete a.balances[0].selling_liabilities; }) }],
    ["source trustline liabilities missing (spendable overstated)",
      { source: mutSource((a) => { delete a.balances[1].buying_liabilities;
        delete a.balances[1].selling_liabilities; }) }],
  ];
  for (const [name, over] of cases) {
    await t.test(name, async () => {
      const { r } = await verdict(over);
      assert.notEqual(r.status, "GO", `${name} reached GO`);
      assert.equal(r.status, "RISKY", `${name}: ${codes(r).join(",")}`);
    });
  }
});

// --- Circuit breaker across verdicts -------------------------------------

test("circuit breaker: opens under total outage, next verdict fails fast with zero upstream calls, half-open recovers", async () => {
  let now = 1_000_000, down = true;
  // Each role: 500 while down, healthy body once flipped.
  const over = {
    ledger: () => down ? res(500, {}) : res(200, ledgerBody()),
    fee: () => down ? res(500, {}) : res(200, feeBody()),
    dest: () => down ? res(500, {}) : res(200, acct(DEST)),
    issuer: () => down ? res(500, {}) : res(200, issuerAcct()),
    source: () => down ? res(500, {}) : res(200, acct(SRC)),
  };
  const h = harness(over, { maxRetries: 0, nowFn: () => now,
    circuitBreaker: { threshold: 2, resetMs: 30000 } });
  const r1 = await gatecheckOne(PAY, h.provider);
  assert.equal(r1.status, "ERROR");
  assert.equal(h.provider.statsSnapshot().circuitBreaker.state, "open");
  const callsWhenOpen = h.calls.total;
  const r2 = await gatecheckOne(PAY, h.provider);
  assert.equal(r2.status, "ERROR"); // fail-closed while open, never GO
  assert.equal(h.calls.total, callsWhenOpen); // fail fast: no upstream call
  assert.ok(h.provider.statsSnapshot().circuitOpenRejections > 0);
  // Half-open probe after resetMs: upstream healthy again -> GO, closed.
  now += 30001; down = false;
  const r3 = await gatecheckOne(PAY, h.provider);
  assert.equal(r3.status, "GO");
  assert.equal(h.provider.statsSnapshot().circuitBreaker.state, "closed");
});

// --- Failover between two real HorizonProviders --------------------------

test("failover: primary Horizon down, secondary serves whole verdict (GO), primary calls bounded", async () => {
  const down = { ledger: () => res(500, {}), fee: () => res(500, {}),
    dest: () => res(500, {}), issuer: () => res(500, {}),
    source: () => res(500, {}) };
  const prim = harness(down), sec = harness({});
  const f = new FailoverProvider([prim.provider, sec.provider],
    { cooldownMs: 60000 });
  const r = await gatecheckOne(PAY, f);
  assert.equal(r.status, "GO");
  // Opening ledger exhausts primary retries (3), then sticky failover:
  // primary is never touched again inside this verdict.
  assert.equal(prim.calls.total, 3);
  assert.equal(prim.calls.ledger, 3);
  assert.deepEqual(sec.calls,
    { ledger: 2, fee: 1, dest: 1, issuer: 1, source: 1, total: 6 });
  assert.equal(r.provenance.failover.lastServed.index, 1);
  assert.equal(f.statsSnapshot().failovers, 1);
});

test("failover: primary destination 429-exhausted mid-verdict, secondary destination read completes GO", async () => {
  const prim = harness({ dest: () => res(429, {}, { "retry-after": "1" }) });
  const sec = harness({});
  const f = new FailoverProvider([prim.provider, sec.provider],
    { cooldownMs: 60000 });
  const r = await gatecheckOne(PAY, f);
  assert.equal(r.status, "GO");
  assert.equal(prim.calls.dest, 3); // bounded retries before failover
  assert.equal(sec.calls.dest, 1);
  assert.equal(r.provenance.failover.lastServed.index, 1);
});

test("failover: both endpoints down is ERROR with bounded total calls", async () => {
  const down = { ledger: () => res(500, {}), fee: () => res(500, {}),
    dest: () => res(500, {}), issuer: () => res(500, {}),
    source: () => res(500, {}) };
  const prim = harness(down), sec = harness(down);
  const f = new FailoverProvider([prim.provider, sec.provider],
    { cooldownMs: 60000 });
  const r = await gatecheckOne(PAY, f);
  assert.equal(r.status, "ERROR");
  assert.equal(prim.calls.total, 3); // opening ledger only, then sticky
  // Secondary: ledger opening+reserve (6) + dest/issuer/source/fee (3 ea).
  assert.equal(sec.calls.total, 18);
});

test("failover: destination 404 is an answer, not a failover trigger (WILL_FAIL, secondary untouched)", async () => {
  const prim = harness({ dest: () => res(404, {}) });
  const sec = harness({});
  const f = new FailoverProvider([prim.provider, sec.provider],
    { cooldownMs: 60000 });
  const r = await gatecheckOne(PAY, f);
  assert.equal(r.status, "WILL_FAIL");
  assert.ok(codes(r).includes("op_no_destination"));
  assert.equal(sec.calls.total, 0);
});
