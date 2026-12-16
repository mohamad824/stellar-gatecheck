// v0.9.2 regressions from the independent verdict/provider audit
// (H1-H5): RPC liabilities from ext.v1, exact not-found semantics,
// timeouts covering body/RPC, batch fee+muxed aggregation, fail-closed
// evaluatePayment context, mint/burn, fee floor.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { evaluatePayment, aggregateBatchCapacity, KNOWN_ISSUERS } from "../src/core.js";
import { HorizonProvider, RpcProvider, validateFeeEstimate } from "../src/provider.js";
import { VERSION } from "../src/version.js";

const USDC = KNOWN_ISSUERS.USDC.issuer;
const DEST = "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H";
const SRC = "GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH";
const FRESH = { state: "FRESH", ageSeconds: 0, maxAgeSeconds: 60 };
const flags = { auth_required: false, auth_revocable: false,
  auth_immutable: false, auth_clawback_enabled: false };
const acct = (id, balances) => ({ id, account_id: id, balances,
  subentry_count: 0, num_sponsoring: 0, num_sponsored: 0, data: {} });
const native = (balance, over = {}) => ({ asset_type: "native", balance,
  buying_liabilities: "0.0000000", selling_liabilities: "0.0000000", ...over });
const tl = (over = {}) => ({ asset_type: "credit_alphanum4", asset_code: "USDC",
  asset_issuer: USDC, balance: "100.0000000", limit: "1000.0000000",
  buying_liabilities: "0.0000000", selling_liabilities: "0.0000000",
  is_authorized: true, ...over });

function rpcServer({ entry, trustline, accountError } = {}) {
  return {
    getAccountEntry: async (id) => {
      if (accountError) throw accountError;
      return entry;
    },
    getTrustline: async () => trustline,
    getLatestLedger: async () => ({ sequence: 100, closeTime: Math.floor(Date.now() / 1000) }),
  };
}
const sdkStub = { Asset: class { constructor(code, issuer) { this.code = code; this.issuer = issuer; } } };
const extV1 = (buying, selling) => ({ v1: () => ({ liabilities: () => ({
  buying: () => buying, selling: () => selling }) }) });

test("v092 H1/H2: RPC liabilities read from ext.v1 (native + trustline)", async () => {
  const entry = { balance: () => 1010000000n, seqNum: () => 1n,
    numSubEntries: () => 0, flags: () => 0, homeDomain: () => "",
    ext: () => extV1(0n, 500000000n) };
  const trustline = { balance: () => 100000000n, limit: () => 1000000000n,
    flags: () => 1, ext: () => extV1(20000000n, 0n) };
  const rpc = new RpcProvider("testnet",
    { rpcServer: rpcServer({ entry, trustline }), sdk: sdkStub });
  const a = await rpc.getAccount(SRC, { asset: { code: "USDC", issuer: USDC } });
  assert.equal(a.balances[0].selling_liabilities, "50.0000000");
  assert.equal(a.balances[1].buying_liabilities, "2.0000000");
  assert.equal(a.provider_data_malformed, undefined);
});

test("v092 H3: transient RPC error is unavailable, never not-found", async () => {
  const rpc = new RpcProvider("testnet", { sdk: sdkStub,
    rpcServer: rpcServer({ accountError: new Error("ledger not found: node still syncing") }) });
  await assert.rejects(() => rpc.getAccount(DEST),
    (e) => e.code === "PROVIDER_UNAVAILABLE");
  const rpc2 = new RpcProvider("testnet", { sdk: sdkStub,
    rpcServer: rpcServer({ accountError: new Error(`Account not found: ${DEST}`) }) });
  assert.equal(await rpc2.getAccount(DEST), null);
});

test("v092 H4: Horizon timeout covers body; RPC timeout applies", async () => {
  const horizon = new HorizonProvider("testnet", async () => ({
    ok: true, status: 200, headers: { get: () => null },
    json: () => new Promise(() => {}),
  }), { timeoutMs: 50, maxRetries: 0 });
  await assert.rejects(() => horizon.get("/ledgers?order=desc&limit=1"),
    /timeout|PROVIDER_UNAVAILABLE|AbortError/i);
  const rpc = new RpcProvider("testnet", { sdk: sdkStub, timeoutMs: 50,
    rpcServer: { getLatestLedger: () => new Promise(() => {}) } });
  await assert.rejects(() => rpc.getLatestLedger(),
    (e) => e.code === "PROVIDER_UNAVAILABLE");
});

test("v092 H5: batch aggregation charges cumulative native fees", () => {
  const mk = () => {
    const r = evaluatePayment(
      { destination: DEST, amount: "49", assetCode: "XLM", assetIssuer: "", source: SRC },
      { account: acct(DEST, [native("10.0000000")]),
        sourceAccount: acct(SRC, [native("101.0000000")]),
        baseReserve: 0.5, feeStroops: 100000000, network: "mainnet", freshness: FRESH });
    r.context = { account: acct(DEST, [native("10.0000000")]),
      sourceAccount: acct(SRC, [native("101.0000000")]),
      baseReserveStroops: 5000000, feeStroops: 100000000 };
    return r;
  };
  const rows = [mk(), mk()];
  aggregateBatchCapacity(rows);
  assert.equal(rows[0].status, "GO");
  // Cumulative p90 fee estimates overflow the pool: uncertainty
  // (RISKY), not proven failure — only the minimum fee is certain.
  assert.equal(rows[1].status, "RISKY");
  assert.ok(rows[1].findings.some((f) => f.code === "aggregate_fee_headroom_below_p90"));
});

test("v092 M2/M3/M6: fail-closed context, mint/burn, fee floor", () => {
  const pay = { destination: DEST, amount: "5", assetCode: "USDC", assetIssuer: USDC };
  const noFresh = evaluatePayment(pay, { account: acct(DEST, [native("10.0000000"), tl()]),
    issuerAccount: { id: USDC, account_id: USDC, flags }, baseReserve: 0.5, network: "mainnet" });
  assert.equal(noFresh.status, "RISKY");
  const burn = evaluatePayment({ destination: USDC, amount: "5", assetCode: "USDC", assetIssuer: USDC },
    { account: acct(USDC, [native("10.0000000")]),
      issuerAccount: { id: USDC, account_id: USDC, flags },
      baseReserve: 0.5, network: "mainnet", freshness: FRESH });
  assert.ok(!burn.findings.some((f) => f.code === "op_no_trust"));
  assert.ok(burn.findings.some((f) => f.code === "issuer_burn"));
  assert.equal(validateFeeEstimate("0", "0", "test").malformed, true);
  assert.equal(validateFeeEstimate("100", "100", "test").malformed, undefined);
});

test("v093 version consistency: all surfaces at 2.1.4 + axios override pinned", () => {
  assert.equal(VERSION, "2.1.4");
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.version, "2.1.4");
  assert.equal(pkg.overrides?.axios, "1.22.0");
  const lock = JSON.parse(readFileSync(new URL("../package-lock.json", import.meta.url), "utf8"));
  assert.equal(lock.packages["node_modules/axios"].version, "1.22.0");
  for (const f of ["README.md", "CHANGELOG.md", "evidence.html"])
    assert.ok(readFileSync(new URL(`../${f}`, import.meta.url), "utf8").includes("2.1.4"), f);
});
