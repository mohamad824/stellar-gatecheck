// P0 provider tests: Horizon isolation, cache TTL, RPC capability
// honesty, legacy-client adaptation, passphrase resolution.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as SDK from "@stellar/stellar-sdk";
import { HorizonProvider, RpcProvider, createProvider, asProvider, ProviderError,
  PROVIDER_CAPABILITIES, resolveNetworkPassphrase, assessFreshness, UNCERTAINTY } from "../src/provider.js";
import { gatecheckOne, KNOWN_ISSUERS } from "../src/core.js";

const DEST = "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H";
const USDC = KNOWN_ISSUERS.USDC.issuer;
const jsonRes = (status, body) => ({ status, ok: status >= 200 && status < 300, json: async () => body });
const ledgerBody = (seq = 100, closedAt = new Date().toISOString()) =>
  ({ _embedded: { records: [{ sequence: seq, closed_at: closedAt, base_reserve_in_stroops: 5000000 }] } });
const acctBody = { id: DEST, sequence: "7", subentry_count: 1, num_sponsoring: 0, num_sponsored: 0,
  flags: { auth_required: false, auth_revocable: false, auth_immutable: false, auth_clawback_enabled: false }, data: {}, balances: [
    { asset_type: "native", balance: "100.0000000", selling_liabilities: "0.0000000", buying_liabilities: "0.0000000" },
    { asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: USDC, balance: "500.0000000",
      limit: "1000.0000000", buying_liabilities: "0.0000000", selling_liabilities: "0.0000000", is_authorized: true }] };
const horizonFetch = (over = {}) => async (url) => {
  if (url.includes("/ledgers")) return over.ledgers ? over.ledgers() : jsonRes(200, ledgerBody());
  if (url.includes("/fee_stats")) return over.fee ? over.fee() : jsonRes(200, { fee_charged: { mode: "100", p90: "200" } });
  if (url.includes("/accounts/")) {
    if (over.account) return over.account(url);
    const id = url.split("/accounts/")[1];
    return jsonRes(200, { ...acctBody, id,
      ...(id === USDC ? { subentry_count: 0,
        balances: acctBody.balances.filter((b) => b.asset_type === "native") } : {}) });
  }
  return jsonRes(404, {});
};

test("provider: Horizon cache has TTL; expiry refetches, fresh bypasses", async () => {
  let now = 1_000_000, calls = 0;
  const p = new HorizonProvider("mainnet", async () => { calls++; return jsonRes(200, acctBody); },
    { cacheTtlMs: 15000, nowFn: () => now });
  await p.getAccount(DEST); await p.getAccount(DEST);
  assert.equal(calls, 1); // deduped inside TTL
  now += 15001;
  await p.getAccount(DEST);
  assert.equal(calls, 2); // expired: no indefinitely stale verdicts
  await p.getAccount(DEST, { fresh: true });
  assert.equal(calls, 3);
  p.clearCache(); await p.getAccount(DEST);
  assert.equal(calls, 4);
});

test("provider: base reserve unreadable is null, never assumed 0.5", async () => {
  const down = new HorizonProvider("mainnet", async () => { throw new Error("down"); });
  await assert.rejects(() => down.getLatestLedger(), (e) => e.code === "PROVIDER_UNAVAILABLE");
  const empty = new HorizonProvider("mainnet", async () => jsonRes(200, { _embedded: { records: [] } }));
  assert.equal(await empty.getLatestLedger(), null);
  assert.equal(await empty.getBaseReserveStroops(), null);
  assert.equal(await empty.baseReserve(), null);
});

test("provider: passphrase resolution refuses silent PUBLIC for custom URL", () => {
  assert.equal(resolveNetworkPassphrase("mainnet"), SDK.Networks.PUBLIC);
  assert.equal(resolveNetworkPassphrase("testnet"), SDK.Networks.TESTNET);
  assert.throws(() => resolveNetworkPassphrase("https://horizon.example.com"), /refusing to default to PUBLIC/);
  assert.equal(resolveNetworkPassphrase("https://horizon.example.com", { networkPassphrase: "Custom ; 2026" }), "Custom ; 2026");
});

test("provider: freshness states FRESH/STALE/INSUFFICIENT_DATA", () => {
  const checkedAt = "2026-12-16T00:01:00Z";
  assert.equal(assessFreshness({ sequence: 1, closedAt: "2026-12-16T00:00:55Z" }, checkedAt).state, UNCERTAINTY.FRESH);
  assert.equal(assessFreshness({ sequence: 1, closedAt: "2026-12-15T23:00:00Z" }, checkedAt).state, UNCERTAINTY.STALE);
  assert.equal(assessFreshness(null, checkedAt).state, UNCERTAINTY.INSUFFICIENT_DATA);
  assert.equal(assessFreshness({ sequence: null, closedAt: null }, checkedAt).state, UNCERTAINTY.INSUFFICIENT_DATA);
});

test("provider: legacy mock client adapts; null baseReserve stays unavailable", async () => {
  const legacy = { network: "mock", base: "mock://x",
    account: async () => acctBody, baseReserve: async () => null,
    feeEstimate: async () => null,
    latestLedger: async () => ({ sequence: 5, closedAt: new Date().toISOString() }) };
  const p = asProvider(legacy);
  assert.equal(await p.getBaseReserveStroops(), null);
  assert.equal((await p.getLatestLedger()).sequence, 5);
  assert.equal(createProvider({ kind: "horizon", network: "testnet" }).kind, "horizon");
  assert.throws(() => createProvider({ kind: "nope" }), ProviderError);
});

// Fake RPC server + minimal SDK surface (no network).
function fakeRpc() {
  const entry = { balance: () => 1000000000n, seqNum: () => 42n, numSubEntries: () => 1,
    flags: () => 0, homeDomain: () => "", ext: () => null };
  const tl = { balance: () => 5000000000n, limit: () => 10000000000n, flags: () => 1,
    liabilities: () => ({ buying: () => 0n, selling: () => 0n }) };
  const server = {
    getLatestLedger: async () => ({ sequence: 777, closeTime: Math.floor(Date.now() / 1000), headerXdr: null }),
    getFeeStats: async () => ({ inclusionFee: { mode: "100", p90: "300" } }),
    getAccountEntry: async (id) => { if (id === DEST) return entry;
      if (id === USDC) return { ...entry, numSubEntries: () => 0 };
      throw new Error(`Account not found: ${id}`); },
    getTrustline: async (id) => { if (id === USDC) throw new Error("Trustline not found"); return tl; },
    getTransaction: async () => ({ status: "SUCCESS", ledger: 778, createdAt: Math.floor(Date.now() / 1000) }),
    getLedgerEntries: async () => ({ entries: [] }),
  };
  const sdk = { ...SDK, rpc: { ...SDK.rpc, Server: class { constructor() { return server; } } } };
  return { server, sdk };
}

test("provider: RPC normalized account/ledger/fee/tx via injected SDK", async () => {
  const { server, sdk } = fakeRpc();
  const rpc = new RpcProvider("testnet", { sdk });
  const acct = await rpc.getAccount(DEST, { asset: { code: "USDC", issuer: USDC } });
  assert.equal(acct.sequence, "42");
  assert.equal(acct.balances[0].balance, "100.0000000");
  assert.equal(acct.balances[1].asset_code, "USDC");
  assert.equal(acct.balances[1].is_authorized, true);
  assert.equal(await rpc.getAccount("GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF"), null);
  const ledger = await rpc.getLatestLedger();
  assert.equal(ledger.sequence, 777);
  assert.equal(ledger.baseReserveInStroops, null); // no headerXdr: insufficient, not guessed
  // SDK 17 returns a decoded LedgerHeader object (property access).
  const withHeader = new RpcProvider("testnet", { sdk, rpcServer: { ...server,
    getLatestLedger: async () => ({ sequence: 778, closeTime: Math.floor(Date.now() / 1000),
      headerXdr: { baseReserve: 5000000 } }) } });
  assert.equal((await withHeader.getLatestLedger()).baseReserveInStroops, 5000000);
  assert.equal((await rpc.getFeeEstimate()).p90Stroops, 300);
  assert.equal((await rpc.getTransaction("a".repeat(64))).successful, true);
});

test("provider: RPC capability gaps throw typed errors, never partial data", async () => {
  const { sdk } = fakeRpc();
  const rpc = new RpcProvider("testnet", { sdk });
  for (const fn of [() => rpc.listClaimableBalances({ sponsor: DEST }),
    () => rpc.getAssetStats("USDC", USDC), () => rpc.listAssetsByCode("USDC"),
    () => rpc.getTransactionOperations("a".repeat(64)), () => rpc.preflightPayment({})])
    await assert.rejects(fn, (e) => e instanceof ProviderError && e.code === "CAPABILITY_UNAVAILABLE");
  assert.equal(PROVIDER_CAPABILITIES.rpc.claimableListBySponsorOrClaimant, false);
  const noSdk = new RpcProvider("testnet", {});
  await assert.rejects(() => noSdk.getLatestLedger(), (e) => e.code === "CAPABILITY_UNAVAILABLE");
});

test("provider: gatecheckOne works end-to-end on RPC provider (GO only with readable reserve)", async () => {
  const { server, sdk } = fakeRpc();
  // Without headerXdr base reserve is unreadable: native+source verdict
  // must be RISKY, not GO on an assumed reserve.
  const rpc = new RpcProvider("testnet", { sdk, rpcServer: server });
  const r = await gatecheckOne({ destination: DEST, amount: "5", assetCode: "XLM", source: DEST }, rpc);
  assert.equal(r.status, "RISKY");
  assert.ok(r.findings.some((f) => f.code === "base_reserve_unavailable"));
  assert.equal(r.provenance.provider, "rpc");
  // Issued-asset recipient-only verdict does not depend on reserve: GO.
  const r2 = await gatecheckOne({ destination: DEST, amount: "5", assetCode: "USDC", assetIssuer: USDC }, rpc);
  assert.equal(r2.status, "GO");
});
