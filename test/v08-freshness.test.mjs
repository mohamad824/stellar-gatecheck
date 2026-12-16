// v0.8 P0 false-GO closure: two-sided freshness, ledger regression,
// closing-read failure, ledger-tagged account cache, malformed
// provider schema, per-chunk batch snapshots, secret redaction.
// Every case here was a GO (or crash) before the fix.
import { test } from "node:test";
import assert from "node:assert/strict";
import { HorizonClient, gatecheckOne, gatecheckBatch, evaluatePayment,
  assessFreshness, UNCERTAINTY, KNOWN_ISSUERS } from "../src/core.js";
import { HorizonProvider, RpcProvider } from "../src/provider.js";

const DEST = "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H";
const SRC = "GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH";
const USDC = KNOWN_ISSUERS.USDC.issuer;
const jsonRes = (body) => ({ status: 200, ok: true, json: async () => body });
const tl = (over = {}) => ({ asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: USDC,
  balance: "500.0000000", limit: "10000.0000000", buying_liabilities: "0.0000000",
  selling_liabilities: "0.0000000", is_authorized: true, ...over });
const native = (over = {}) => ({ asset_type: "native", balance: "100.0000000",
  buying_liabilities: "0.0000000", selling_liabilities: "0.0000000", ...over });
const acct = (over = {}) => ({ id: DEST, sequence: "7", subentry_count: 1,
  num_sponsoring: 0, num_sponsored: 0, flags: { auth_required: false, auth_revocable: false, auth_immutable: false, auth_clawback_enabled: false }, data: {},
  balances: [native(), tl()], ...over });
const pay = (over = {}) => ({ destination: DEST, amount: "5", assetCode: "USDC",
  assetIssuer: USDC, memo: "", ...over });
const ledger = (sequence, offsetSeconds = 0, over = {}) => ({ sequence,
  closedAt: new Date(Date.now() + offsetSeconds * 1000).toISOString(),
  baseReserveInStroops: 5000000, ...over });
const codes = (r) => r.findings.map((f) => f.code);

// Custom provider (passthrough shape): ledger reads come from a queue
// or function; an Error entry throws, like a failed closing read.
function mockProvider({ ledgers = [ledger(100)], account = acct(), fee, reserve } = {}) {
  let calls = 0;
  return {
    kind: "horizon", network: "mainnet", base: "mock://x",
    getAccount: async (id) => typeof account === "function" ? account(id)
      : { ...account, id, ...(id === USDC ? { subentry_count: 0,
          balances: account.balances.filter((b) => b.asset_type === "native") } : {}) },
    getLatestLedger: async () => {
      const entry = typeof ledgers === "function" ? ledgers(calls)
        : ledgers[Math.min(calls, ledgers.length - 1)];
      calls++;
      if (entry instanceof Error) throw entry;
      return entry;
    },
    getBaseReserveStroops: async () => reserve === undefined ? 5000000 : reserve,
    getFeeEstimate: async () => fee === undefined
      ? { modeStroops: 100, p90Stroops: 100, modeXlm: "0.0000100", p90Xlm: "0.0000100", source: "mock" }
      : fee,
  };
}
const ctx = (account, extra = {}) => ({ account, issuerAccount: { id: USDC, flags: { auth_required: false, auth_revocable: false, auth_immutable: false, auth_clawback_enabled: false } },
  baseReserve: 0.5, feeStroops: 100, network: "mainnet", freshness: { state: "FRESH", ageSeconds: 0, maxAgeSeconds: 60 }, 
  checkedAt: new Date().toISOString(), ...extra });

// --- Freshness: two-sided -------------------------------------------
test("v08 freshness: future closedAt >60s is STALE, small skew is FRESH", () => {
  const now = "2026-12-16T00:01:00Z";
  assert.equal(assessFreshness({ sequence: 1, closedAt: "2026-12-16T00:01:30Z" }, now).state, UNCERTAINTY.FRESH);
  assert.equal(assessFreshness({ sequence: 1, closedAt: "2026-12-16T00:02:01Z" }, now).state, UNCERTAINTY.STALE);
  assert.equal(assessFreshness({ sequence: 1, closedAt: "2026-12-16T01:01:00Z" }, now).state, UNCERTAINTY.STALE);
  assert.match(assessFreshness({ sequence: 1, closedAt: "2026-12-16T01:01:00Z" }, now).reason, /future/);
});

test("v08 freshness: null/garbage closedAt or sequence is INSUFFICIENT_DATA", () => {
  const now = new Date().toISOString();
  for (const bad of [null, undefined, {}, { sequence: 100, closedAt: null },
    { sequence: 100, closedAt: "garbage" }, { sequence: 100, closedAt: 12345 },
    { sequence: "garbage", closedAt: now }, { sequence: -1, closedAt: now },
    { sequence: 1.5, closedAt: now }, { sequence: 0, closedAt: now },
    { sequence: NaN, closedAt: now }])
    assert.equal(assessFreshness(bad, now).state, UNCERTAINTY.INSUFFICIENT_DATA, JSON.stringify(bad));
  assert.equal(assessFreshness({ sequence: 100, closedAt: now }, "garbage").state,
    UNCERTAINTY.INSUFFICIENT_DATA);
});

test("v08 gatecheck: future-dated ledger is RISKY, never GO", async () => {
  const r = await gatecheckOne(pay(), mockProvider({ ledgers: [ledger(100, 3600)] }));
  assert.equal(r.status, "RISKY");
  assert.ok(codes(r).includes("stale_ledger_data"));
  assert.equal(r.provenance.freshness.state, "STALE");
  const skew = await gatecheckOne(pay(), mockProvider({ ledgers: [ledger(100, 30)] }));
  assert.equal(skew.status, "GO");
});

test("v08 gatecheck: null/garbage closedAt is RISKY INSUFFICIENT_DATA, not GO", async () => {
  for (const closedAt of [null, "garbage", undefined]) {
    const r = await gatecheckOne(pay(), mockProvider({
      ledgers: [{ sequence: 100, closedAt, baseReserveInStroops: 5000000 }] }));
    assert.equal(r.status, "RISKY", String(closedAt));
    assert.ok(codes(r).includes("ledger_unavailable"));
    assert.equal(r.provenance.freshness.state, "INSUFFICIENT_DATA");
    assert.equal(r.provenance.ledgerClosedAt, null);
  }
  // Horizon shape with garbage closed_at: same outcome, no crash.
  const horizon = new HorizonClient("mainnet", async (url) =>
    url.includes("/ledgers") ? jsonRes({ _embedded: { records: [
      { sequence: 100, closed_at: "not-a-date", base_reserve_in_stroops: 5000000 }] } })
    : url.includes("/fee_stats") ? jsonRes({ fee_charged: { mode: "100", p90: "100" } })
    : jsonRes(acct()));
  const r = await gatecheckOne(pay(), horizon);
  assert.equal(r.status, "RISKY");
  assert.equal(r.provenance.freshness.state, "INSUFFICIENT_DATA");
});

test("v08 gatecheck: sequence regression between reads is RISKY", async () => {
  const r = await gatecheckOne(pay(), mockProvider({ ledgers: [ledger(100), ledger(99)] }));
  assert.equal(r.status, "RISKY");
  assert.ok(codes(r).includes("ledger_sequence_regression"));
  assert.equal(r.provenance.snapshot.spanLedgers, -1);
  assert.equal(r.provenance.snapshot.consistent, false);
  assert.equal(r.provenance.ledgerSequence, 100); // opening/account ledger
});

test("v08 gatecheck: closing ledger read failure is RISKY (opening success does not cover it)", async () => {
  const r = await gatecheckOne(pay(), mockProvider({
    ledgers: [ledger(100), new Error("closing read down")] }));
  assert.equal(r.status, "RISKY");
  assert.ok(codes(r).includes("ledger_unavailable"));
  assert.match(r.findings.find((f) => f.code === "ledger_unavailable").message, /closing/);
  assert.equal(r.provenance.ledgerSequence, 100);
  assert.equal(r.provenance.snapshot.ledgerAfter, null);
  assert.equal(r.provenance.freshness.state, "INSUFFICIENT_DATA");
});

test("v08 gatecheck: opening ledger read failure is RISKY, provenance claims no account ledger", async () => {
  const r = await gatecheckOne(pay(), mockProvider({
    ledgers: [new Error("opening read down"), ledger(100)] }));
  assert.equal(r.status, "RISKY");
  assert.ok(codes(r).includes("ledger_unavailable"));
  assert.equal(r.provenance.ledgerSequence, null);
  assert.equal(r.provenance.snapshot.ledgerBefore, null);
  assert.equal(r.provenance.snapshot.ledgerAfter, 100);
});

// --- Ledger-tagged account cache ------------------------------------
function horizonCacheFixture() {
  const state = { seq: 100, trustline: true, destCalls: 0 };
  const fetchFn = async (url) => {
    if (url.includes("/ledgers")) return jsonRes({ _embedded: { records: [
      { sequence: state.seq, closed_at: new Date().toISOString(), base_reserve_in_stroops: 5000000 }] } });
    if (url.includes("/fee_stats")) return jsonRes({ fee_charged: { mode: "100", p90: "100" } });
    if (url.includes(DEST)) state.destCalls++;
    const id = url.split("/accounts/")[1];
    return jsonRes(acct({ id, subentry_count: id === USDC || !state.trustline ? 0 : 1,
      balances: state.trustline && id !== USDC ? [native(), tl()] : [native()] }));
  };
  return { state, client: new HorizonClient("mainnet", fetchFn) };
}

test("v08 cache: account refetched once ledger moves >2; provenance is the account ledger", async () => {
  const { state, client } = horizonCacheFixture();
  const r1 = await gatecheckOne(pay(), client);
  assert.equal(r1.status, "GO");
  assert.equal(r1.provenance.ledgerSequence, 100);
  assert.equal(state.destCalls, 1);
  // Ledger +2, trustline gone on-chain: cache still within lag, but
  // provenance must claim ledger 100 (when the account was read).
  state.seq = 102; state.trustline = false;
  const r2 = await gatecheckOne(pay(), client);
  assert.equal(state.destCalls, 1); // cache hit within lag
  assert.equal(r2.provenance.ledgerSequence, 100);
  assert.equal(r2.provenance.snapshot.accountLedgerSequence, 100);
  assert.equal(r2.provenance.snapshot.ledgerBefore, 102);
  // Ledger +3 from the tag: refetch, see the missing trustline.
  state.seq = 103;
  const r3 = await gatecheckOne(pay(), client);
  assert.equal(state.destCalls, 2);
  assert.equal(r3.status, "WILL_FAIL");
  assert.ok(codes(r3).includes("op_no_trust"));
  assert.equal(r3.provenance.ledgerSequence, 103);
});

test("v08 cache: provider tags cached_at_ledger and refetches past lag", async () => {
  const { state, client } = horizonCacheFixture();
  await client.getLatestLedger({ fresh: true });
  const a1 = await client.getAccount(DEST);
  assert.equal(a1.cached_at_ledger, 100);
  state.seq = 102;
  await client.getLatestLedger({ fresh: true });
  const a2 = await client.getAccount(DEST);
  assert.equal(a2.cached_at_ledger, 100);
  assert.equal(state.destCalls, 1);
  state.seq = 103;
  await client.getLatestLedger({ fresh: true });
  const a3 = await client.getAccount(DEST);
  assert.equal(a3.cached_at_ledger, 103);
  assert.equal(state.destCalls, 2);
});

// --- Malformed provider schema --------------------------------------
test("v08 malformed: balances missing/garbage is RISKY, never crash/GO/op_no_trust", () => {
  for (const account of [acct({ balances: undefined }), acct({ balances: "nope" }),
    acct({ balances: [] }), acct({ balances: [null] }),
    acct({ balances: [{ asset_type: 7 }] }), "garbage-account", 42]) {
    const r = evaluatePayment(pay(), ctx(account));
    assert.equal(r.status, "RISKY", JSON.stringify(account));
    assert.ok(codes(r).includes("provider_data_malformed"));
    assert.ok(!codes(r).includes("op_no_trust"));
    assert.ok(!codes(r).includes("trustline_ok"));
  }
});

test("v08 malformed: is_authorized missing/garbage is not authorized", () => {
  for (const value of [undefined, null, "true", 1, "yes"]) {
    const bad = tl(); if (value === undefined) delete bad.is_authorized; else bad.is_authorized = value;
    const r = evaluatePayment(pay(), ctx(acct({ balances: [native(), bad] })));
    assert.equal(r.status, "RISKY", String(value));
    assert.ok(codes(r).includes("provider_data_malformed"));
    assert.ok(!codes(r).includes("trustline_ok"));
    assert.ok(!codes(r).includes("op_not_authorized"));
  }
  // Sender side too.
  const srcBad = tl(); delete srcBad.is_authorized;
  const r = evaluatePayment(pay({ source: SRC }),
    ctx(acct(), { sourceAccount: acct({ balances: [native(), srcBad] }) }));
  assert.equal(r.status, "RISKY");
  assert.ok(!codes(r).includes("sender_funded"));
});

test("v08 malformed: memo_required garbage is not 'not required'", () => {
  for (const value of ["!!!not-base64!!!", btoa("yes"), btoa(""), "", 1, null, true, {}]) {
    const account = acct({ subentry_count: 2, data: { "config.memo_required": value } });
    const withMemo = evaluatePayment(pay({ memo: "42" }), ctx(account));
    assert.equal(withMemo.status, "RISKY", JSON.stringify(value));
    assert.ok(codes(withMemo).includes("provider_data_malformed"));
    const noMemo = evaluatePayment(pay(), ctx(account));
    assert.equal(noMemo.status, "RISKY", JSON.stringify(value)); // unknown, not WILL_FAIL, not GO
  }
  // Valid values still work exactly.
  assert.equal(evaluatePayment(pay(), ctx(acct({ subentry_count: 2, data: { "config.memo_required": btoa("0") } }))).status, "GO");
  assert.equal(evaluatePayment(pay(), ctx(acct({ subentry_count: 2, data: { "config.memo_required": btoa("1") } }))).status, "WILL_FAIL");
  // data envelope missing entirely: memo requirement unknown.
  const noData = acct(); delete noData.data;
  assert.equal(evaluatePayment(pay(), ctx(noData)).status, "RISKY");
});

test("v08 malformed: trustline limit/balance/liabilities garbage", () => {
  for (const bad of [tl({ limit: "abc" }), tl({ limit: undefined }), tl({ balance: "-5" }),
    tl({ balance: "1e3" }), tl({ buying_liabilities: "-1" }), tl({ buying_liabilities: "x" }),
    tl({ limit: null })]) {
    const r = evaluatePayment(pay(), ctx(acct({ balances: [native(), bad] })));
    assert.equal(r.status, "RISKY", JSON.stringify(bad));
    assert.ok(codes(r).includes("provider_data_malformed"));
    assert.ok(!codes(r).includes("op_line_full"));
    assert.ok(!codes(r).includes("trustline_ok"));
  }
  const dup = evaluatePayment(pay(), ctx(acct({ balances: [native(), tl(), tl()] })));
  assert.equal(dup.status, "RISKY");
  assert.ok(codes(dup).includes("provider_data_malformed"));
});

test("v08 malformed: native balance/subentry counts garbage", () => {
  const xlm = { destination: DEST, amount: "5", assetCode: "XLM", assetIssuer: "", memo: "" };
  for (const account of [acct({ balances: [tl()] }),
    acct({ balances: [native({ balance: "abc" })] }),
    acct({ balances: [native({ balance: "-1" })] }),
    acct({ subentry_count: "x" }), acct({ subentry_count: -1 }),
    acct({ subentry_count: 1.5 }), acct({ num_sponsored: 99 })]) {
    const r = evaluatePayment(xlm, ctx(account));
    assert.equal(r.status, "RISKY", JSON.stringify(account));
    assert.ok(codes(r).includes("provider_data_malformed"));
  }
});

test("v08 malformed: negative/zero reserve and negative fee never inflate spendable", () => {
  const xlmSrc = { destination: DEST, amount: "99", assetCode: "XLM", assetIssuer: "", memo: "", source: SRC };
  for (const extra of [{ baseReserveStroops: -5000000 }, { baseReserveStroops: 0 },
    { baseReserve: -0.5 }, { baseReserve: "garbage" }]) {
    const r = evaluatePayment(xlmSrc, ctx(acct(), { sourceAccount: acct(), ...extra }));
    assert.equal(r.status, "RISKY", JSON.stringify(extra));
    assert.ok(codes(r).includes("provider_data_malformed"));
    assert.ok(!codes(r).includes("sender_funded"));
  }
  // Malformed fee estimate: still flagged, never consumed — but the
  // amount + 100-stroop protocol minimum fee provably exceeds
  // spendable (99 + min > 98.5) from valid balance/reserve data, so
  // the verdict is a certain WILL_FAIL, not merely RISKY.
  for (const extra of [{ feeStroops: -100000000 }, { feeStroops: 1.5 },
    { feeStroops: "x" }]) {
    const r = evaluatePayment(xlmSrc, ctx(acct(), { sourceAccount: acct(), ...extra }));
    assert.equal(r.status, "WILL_FAIL", JSON.stringify(extra));
    assert.ok(codes(r).includes("provider_data_malformed"));
    assert.ok(codes(r).includes("op_underfunded"));
    assert.ok(!codes(r).includes("sender_funded"));
  }
});

test("v08 malformed: issuer flags garbage is RISKY, not read as truthy/falsy", () => {
  const r = evaluatePayment(pay(), ctx(acct(),
    { issuerAccount: { flags: { auth_clawback_enabled: "false" } } }));
  assert.equal(r.status, "RISKY");
  assert.ok(codes(r).includes("provider_data_malformed"));
  assert.ok(!codes(r).includes("issuer_clawback"));
  const r2 = evaluatePayment(pay(), ctx(acct(), { issuerAccount: { flags: "nope" } }));
  assert.equal(r2.status, "RISKY");
});

test("v08 malformed gatecheck: negative reserve in ledger record", async () => {
  const horizon = new HorizonClient("mainnet", async (url) =>
    url.includes("/ledgers") ? jsonRes({ _embedded: { records: [
      { sequence: 100, closed_at: new Date().toISOString(), base_reserve_in_stroops: -5000000 }] } })
    : url.includes("/fee_stats") ? jsonRes({ fee_charged: { mode: "100", p90: "100" } })
    : jsonRes(acct()));
  const r = await gatecheckOne(pay(), horizon); // recipient-only: still RISKY
  assert.equal(r.status, "RISKY");
  assert.ok(codes(r).includes("provider_data_malformed"));
  assert.equal(await horizon.getBaseReserveStroops(), null);
});

test("v08 malformed gatecheck: negative fee stats, feeEstimate not attached", async () => {
  const horizon = new HorizonClient("mainnet", async (url) =>
    url.includes("/ledgers") ? jsonRes({ _embedded: { records: [
      { sequence: 100, closed_at: new Date().toISOString(), base_reserve_in_stroops: 5000000 }] } })
    : url.includes("/fee_stats") ? jsonRes({ fee_charged: { mode: "-100", p90: "-100" } })
    : jsonRes(acct()));
  const r = await gatecheckOne(pay(), horizon);
  assert.equal(r.status, "RISKY");
  assert.ok(codes(r).includes("provider_data_malformed"));
  assert.equal(r.feeEstimate, undefined);
  const fee = await horizon.getFeeEstimate();
  assert.equal(fee.malformed, true);
  // Custom provider returning a negative fee object: same gate.
  const r2 = await gatecheckOne(pay({ source: SRC }),
    mockProvider({ fee: { modeStroops: -1, p90Stroops: -1 } }));
  assert.equal(r2.status, "RISKY");
  assert.ok(codes(r2).includes("provider_data_malformed"));
});

test("v08 malformed gatecheck: account without balances is RISKY, not ERROR", async () => {
  const broken = acct(); delete broken.balances;
  const horizon = new HorizonClient("mainnet", async (url) =>
    url.includes("/ledgers") ? jsonRes({ _embedded: { records: [
      { sequence: 100, closed_at: new Date().toISOString(), base_reserve_in_stroops: 5000000 }] } })
    : url.includes("/fee_stats") ? jsonRes({ fee_charged: { mode: "100", p90: "100" } })
    : jsonRes(broken));
  const r = await gatecheckOne(pay(), horizon);
  assert.equal(r.status, "RISKY");
  assert.ok(codes(r).includes("provider_data_malformed"));
});

test("v08 malformed: legacy negative baseReserve is flagged, not consumed", async () => {
  const legacy = { network: "mainnet", base: "mock://x",
    account: async () => acct(), baseReserve: async () => -0.5,
    feeEstimate: async () => ({ modeStroops: 100, p90Stroops: 100 }),
    latestLedger: async () => ledger(100, 0, { baseReserveInStroops: undefined }) };
  const r = await gatecheckOne(pay(), legacy);
  assert.equal(r.status, "RISKY");
  assert.ok(codes(r).includes("provider_data_malformed"));
});

test("v08 malformed RPC: garbage closeTime/reserve/fee do not crash or GO", async () => {
  const entry = { balance: () => 1000000000n, seqNum: () => 42n, numSubEntries: () => 1,
    flags: () => 0, homeDomain: () => "", ext: () => null };
  const server = {
    getLatestLedger: async () => ({ sequence: 100, closeTime: "garbage",
      headerXdr: { baseReserve: -5 } }),
    getFeeStats: async () => ({ inclusionFee: { mode: "-1", p90: "-1" } }),
    getAccountEntry: async () => entry,
    getTrustline: async () => ({ balance: () => 5000000000n, limit: () => 10000000000n,
      flags: () => 1, liabilities: () => ({ buying: () => 0n, selling: () => 0n }) }),
    getLedgerEntries: async () => ({ entries: [{ val: { data: () => ({
      dataValue: () => new TextEncoder().encode("yes") }) } }] }),
  };
  const sdk = { rpc: { Server: class { constructor() { return server; } } },
    Asset: class { constructor(code, issuer) { this.code = code; this.issuer = issuer; } },
    xdr: { LedgerKey: { data: (x) => x }, LedgerKeyData: class { constructor(x) { Object.assign(this, x); } } },
    Keypair: { fromPublicKey: () => ({ xdrAccountId: () => ({}) }) } };
  const rpc = new RpcProvider("testnet", { sdk, rpcServer: server });
  const l = await rpc.getLatestLedger();
  assert.equal(l.closedAt, null);
  assert.ok(l.malformedFields.includes("close_time"));
  assert.ok(l.malformedFields.includes("base_reserve_in_stroops"));
  assert.equal((await rpc.getFeeEstimate()).malformed, true);
  const account = await rpc.getAccount(DEST, { asset: { code: "USDC", issuer: USDC } });
  assert.equal(account.memo_required_unavailable, true); // "yes" is not "0"
  const r = await gatecheckOne(pay(), rpc);
  assert.equal(r.status, "RISKY");
});

// --- Per-chunk batch snapshots --------------------------------------
test("v08 batch: 250 rows chunked at 100, total span >2 does not kill GO", async () => {
  // Ledger advances 1 per read: chunk windows 100-101, 102-103,
  // 104-105. Whole-batch span is 5, each chunk span is 1.
  const provider = mockProvider({ ledgers: (call) => ledger(100 + call) });
  const rows = Array.from({ length: 250 }, (_, i) => pay({ amount: "1", memo: `m${i}` }));
  const results = await gatecheckBatch(rows, provider);
  assert.ok(results.every((r) => r.status === "GO"));
  assert.equal(results[0].provenance.ledgerSequence, 100);
  assert.equal(results[100].provenance.ledgerSequence, 102);
  assert.equal(results[200].provenance.ledgerSequence, 104);
  assert.equal(results[0].provenance.snapshot.chunkIndex, 0);
  assert.equal(results[100].provenance.snapshot.chunkIndex, 1);
  assert.equal(results[249].provenance.snapshot.chunkIndex, 2);
  assert.ok(results.every((r) => r.provenance.snapshot.spanLedgers === 1 &&
    r.provenance.snapshot.consistent));
});

test("v08 batch: wide chunk span downgrades only that chunk's rows", async () => {
  const provider = mockProvider({ ledgers: (call) => ledger(100 + call * 10) });
  const rows = [pay({ memo: "a" }), pay({ memo: "b" }), pay({ memo: "c" }), pay({ memo: "d" })];
  const results = await gatecheckBatch(rows, provider, { snapshotChunkSize: 2 });
  assert.ok(results.every((r) => r.status === "RISKY" &&
    codes(r).includes("snapshot_inconsistent")));
});

test("v08 batch: closing failure downgrades its chunk, earlier chunk stays GO", async () => {
  const provider = mockProvider({ ledgers: [
    ledger(100), ledger(101), ledger(102), new Error("closing down")] });
  const rows = [pay({ memo: "a" }), pay({ memo: "b" }), pay({ memo: "c" }), pay({ memo: "d" })];
  const results = await gatecheckBatch(rows, provider, { snapshotChunkSize: 2 });
  assert.deepEqual(results.map((r) => r.status), ["GO", "GO", "RISKY", "RISKY"]);
  assert.ok(codes(results[2]).includes("ledger_unavailable"));
  assert.equal(results[2].provenance.snapshot.ledgerAfter, null);
  assert.equal(results[2].provenance.snapshot.chunkIndex, 1);
  assert.ok(results[2].receipt.codes.includes("ledger_unavailable"));
});

test("v08 batch: duplicate + aggregate checks still span chunks", async () => {
  const dup = await gatecheckBatch(
    [pay({ memo: "x" }), pay({ memo: "y" }), pay({ memo: "x" })],
    mockProvider({}), { snapshotChunkSize: 1 });
  assert.deepEqual(dup.map((r) => r.status), ["GO", "GO", "RISKY"]);
  assert.ok(codes(dup[2]).includes("duplicate_payment"));
  const capped = acct({ balances: [native(), tl({ balance: "0.0000000", limit: "100.0000000" })] });
  const agg = await gatecheckBatch(
    [pay({ amount: "60", memo: "a" }), pay({ amount: "60", memo: "b" })],
    mockProvider({ account: capped }), { snapshotChunkSize: 1 });
  assert.equal(agg[0].status, "GO");
  assert.equal(agg[1].status, "WILL_FAIL");
  assert.ok(codes(agg[1]).includes("aggregate_op_line_full"));
});

// --- Secret redaction ------------------------------------------------
test("v08 secret: verdict.input carries no secret/password/privateKey/seed fields", async () => {
  const secretValue = "S" + "A".repeat(55);
  const input = pay({ secret: secretValue, password: "hunter2-password",
    privateKey: "priv-key-value", seedPhrase: "alpha bravo charlie",
    nested: { seed: "nested-seed-value", note: "keep-me" } });
  const r = await gatecheckOne(input, mockProvider({}));
  assert.equal(r.status, "GO");
  for (const key of ["secret", "password", "privateKey", "seedPhrase"])
    assert.ok(!(key in r.input), key);
  assert.ok(!("seed" in r.input.nested));
  assert.equal(r.input.nested.note, "keep-me");
  const serialized = JSON.stringify(r);
  for (const leaked of [secretValue, "hunter2-password", "priv-key-value",
    "alpha bravo charlie", "nested-seed-value"])
    assert.ok(!serialized.includes(leaked), leaked);
});

test("v08 secret: secret pasted as destination/memo is redacted everywhere", async () => {
  const secretValue = "S" + "B".repeat(55);
  const r = await gatecheckOne(
    { destination: secretValue, amount: "5", assetCode: "XLM", memo: secretValue },
    mockProvider({}));
  assert.equal(r.status, "WILL_FAIL");
  assert.ok(!JSON.stringify(r).includes(secretValue));
  assert.equal(r.input.destination, "[REDACTED]");
  const batch = await gatecheckBatch([pay({ secret: secretValue, memo: "z" })],
    mockProvider({}));
  assert.ok(!JSON.stringify(batch).includes(secretValue));
  assert.ok(!("secret" in batch[0].input));
});
