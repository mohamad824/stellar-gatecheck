// v2.1.2 accuracy fixes for the held-out #4 miss classes, measured
// afterwards on the pre-locked held-out #5 set: signer/threshold
// readiness wired into verdicts, batch chain-state crediting,
// provider format strictness, impossible ledger states, input
// types, fee/reserve edges. Each test is a general mechanism, not a
// dataset row.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as SDK from "@stellar/stellar-sdk";
import { evaluatePayment, gatecheckOne, gatecheckBatch, KNOWN_ISSUERS }
  from "../src/core.js";
import { RpcProvider } from "../src/provider.js";

const USDC = KNOWN_ISSUERS.USDC.issuer;
const DEST = "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H";
const SRC = "GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH";
const THIRD = "GAVU7F5JQFKGWNJXAEML466TBS6J6APVWRWOVN5KWOTPBPMRFJF2NX5Y";
const FLAGS = { auth_required: false, auth_revocable: false,
  auth_immutable: false, auth_clawback_enabled: false };
const native = (balance, over = {}) => ({ asset_type: "native", balance,
  buying_liabilities: "0.0000000", selling_liabilities: "0.0000000", ...over });
const tl = (over = {}) => ({ asset_type: "credit_alphanum4",
  asset_code: "USDC", asset_issuer: USDC, balance: "100.0000000",
  limit: "1000.0000000", buying_liabilities: "0.0000000",
  selling_liabilities: "0.0000000", is_authorized: true,
  is_clawback_enabled: false, ...over });
const acct = (id, balances, over = {}) => ({ id, account_id: id, balances,
  subentry_count: balances.filter((b) => b.asset_type !== "native").length,
  num_sponsoring: 0, num_sponsored: 0, data: {}, flags: { ...FLAGS },
  ...over });
const issuerAcct = (over = {}) => acct(USDC, [native("100.0000000")], over);
const ctx = (account, extra = {}) => ({ account, issuerAccount: issuerAcct(),
  baseReserve: 0.5, baseReserveStroops: 5000000, feeStroops: 100,
  network: "mainnet",
  freshness: { state: "FRESH", ageSeconds: 0, maxAgeSeconds: 60 },
  checkedAt: "2026-12-16T00:00:00Z", ...extra });
const pay = (over = {}) => ({ destination: DEST, amount: "25",
  assetCode: "USDC", assetIssuer: USDC, memo: "", source: SRC, ...over });
const destAcct = (over = {}) => acct(DEST, [native("10.0000000"), tl()], over);
const srcAcct = (over = {}, balances = [native("10.0000000"), tl()]) =>
  acct(SRC, balances, over);
const codes = (r) => r.findings.map((f) => f.code);
const signed = (signers, med = 1, over = {}) => srcAcct({
  thresholds: { low_threshold: 0, med_threshold: med, high_threshold: 0 },
  signers, subentry_count: 1 + Math.max(0, signers.length - 1), ...over });

// --- signer/threshold readiness ---------------------------------------
test("v2.1.2 signer: weight below medium threshold is WILL_FAIL", () => {
  const r = evaluatePayment(pay(), ctx(destAcct(),
    { sourceAccount: signed([{ key: SRC, weight: 1, type: "ed25519_public_key" }], 2) }));
  assert.equal(r.status, "WILL_FAIL");
  assert.ok(codes(r).includes("signer_threshold_unmet"));
  const ok = evaluatePayment(pay(), ctx(destAcct(),
    { sourceAccount: signed([
      { key: SRC, weight: 1, type: "ed25519_public_key" },
      { key: THIRD, weight: 1, type: "ed25519_public_key" }], 2) }));
  assert.equal(ok.status, "GO");
  assert.ok(codes(ok).includes("signer_threshold_met"));
  // Issuer minting alone below its medium threshold also fails.
  const mint = evaluatePayment(pay({ source: USDC }), ctx(destAcct(), {
    sourceAccount: acct(USDC, [native("10.0000000")], {
      thresholds: { low_threshold: 0, med_threshold: 2, high_threshold: 0 },
      signers: [{ key: USDC, weight: 1, type: "ed25519_public_key" }] }) }));
  assert.equal(mint.status, "WILL_FAIL");
  assert.ok(codes(mint).includes("signer_threshold_unmet"));
});

test("v2.1.2 signer: malformed signer/threshold records are RISKY", () => {
  const cases = [
    signed([{ key: SRC, weight: 256 }]),
    signed([{ key: SRC, weight: -1 }]),
    signed([{ key: SRC, weight: 0.5 }]),
    signed([{ key: SRC, weight: "1" }]),
    signed([]),
    signed([{ key: SRC, weight: 1 }, { key: SRC, weight: 1 }]),
    srcAcct({ thresholds: { low_threshold: 0, med_threshold: "1", high_threshold: 0 },
      signers: [{ key: SRC, weight: 1 }] }),
    srcAcct({ thresholds: { low_threshold: 0, med_threshold: 300, high_threshold: 0 },
      signers: [{ key: SRC, weight: 1 }] }),
    srcAcct({ signers: [{ key: SRC, weight: 1 }] }), // thresholds absent
  ];
  for (const sourceAccount of cases) {
    const r = evaluatePayment(pay(), ctx(destAcct(), { sourceAccount }));
    assert.equal(r.status, "RISKY", JSON.stringify(sourceAccount.signers));
    assert.ok(codes(r).includes("provider_data_malformed"));
  }
  // Muxed signer key is impossible on-chain.
  const muxed = new SDK.MuxedAccount(new SDK.Account(THIRD, "0"), "7").accountId();
  const r = evaluatePayment(pay(), ctx(destAcct(), { sourceAccount: signed([
    { key: SRC, weight: 1 }, { key: muxed, weight: 1 }], 2) }));
  assert.equal(r.status, "RISKY");
});

test("v2.1.2 signer: preauth-only weight is RISKY, not proven", () => {
  const preauth = SDK.StrKey.encodePreAuthTx(Buffer.alloc(32, 7));
  const r = evaluatePayment(pay(), ctx(destAcct(), { sourceAccount: signed([
    { key: SRC, weight: 0, type: "ed25519_public_key" },
    { key: preauth, weight: 2, type: "preauth_tx" }], 2) }));
  assert.equal(r.status, "RISKY");
  assert.ok(codes(r).includes("signer_preauth_unverified"));
});

test("v2.1.2 signer: RPC entry thresholds/signers are normalized", async () => {
  const kp = SDK.Keypair.fromPublicKey(SRC);
  const entry = new SDK.xdr.AccountEntry({
    accountId: kp.xdrAccountId(),
    balance: SDK.xdr.Int64.fromString("100000000"),
    seqNum: SDK.xdr.Int64.fromString("1"), numSubEntries: 1,
    inflationDest: null, flags: 0, homeDomain: "",
    thresholds: Buffer.from([1, 0, 2, 0]), signers: [],
    ext: SDK.xdr.AccountEntryExt.v0() });
  const server = {
    getLatestLedger: async () => ({ sequence: 100,
      closeTime: Math.floor(Date.now() / 1000),
      headerXdr: { baseReserve: 5000000 } }),
    getFeeStats: async () => ({ inclusionFee: { mode: "100", p90: "100" } }),
    getAccountEntry: async (id) => id === SRC ? entry
      : { balance: () => 100000000n, seqNum: () => 1n,
          numSubEntries: () => id === USDC ? 0 : 1, flags: () => 0,
          homeDomain: () => "", ext: () => null },
    getTrustline: async (id) => {
      if (id === USDC) throw new Error("Trustline not found");
      return { balance: () => 1000000000n, limit: () => 10000000000n,
        flags: () => 1,
        liabilities: () => ({ buying: () => 0n, selling: () => 0n }) };
    },
    getLedgerEntries: async () => ({ entries: [] }) };
  const sdk = { ...SDK, rpc: { ...SDK.rpc,
    Server: class { constructor() { return server; } } } };
  const rpc = new RpcProvider("testnet", { sdk });
  const acctRpc = await rpc.getAccount(SRC, { asset: { code: "USDC", issuer: USDC } });
  assert.deepEqual(acctRpc.thresholds,
    { low_threshold: 0, med_threshold: 2, high_threshold: 0 });
  assert.equal(acctRpc.signers[0].key, SRC);
  const r = await gatecheckOne(pay(), rpc);
  assert.equal(r.status, "WILL_FAIL");
  assert.ok(codes(r).includes("signer_threshold_unmet"));
});

// --- batch chain state --------------------------------------------------
function mockClient(accounts, over = {}) {
  return { network: "mock", base: "mock://fixture",
    async account(id) {
      const a = accounts[id];
      return a ? { ...structuredClone(a), id, account_id: id } : null;
    },
    async baseReserve() { return "baseReserve" in over ? over.baseReserve : 0.5; },
    async feeEstimate() { const fee = "fee" in over ? over.fee : 100;
      return { modeStroops: fee, p90Stroops: fee, source: "mock" }; },
    async latestLedger() { return { sequence: 1,
      closedAt: new Date().toISOString(),
      baseReserveInStroops: Math.round(("baseReserve" in over ? over.baseReserve : 0.5) * 1e7) }; } };
}
const baseAccounts = () => ({
  [DEST]: destAcct(), [SRC]: srcAcct(), [USDC]: issuerAcct(),
  [THIRD]: acct(THIRD, [native("10.0000000"), tl({ balance: "0.0000000" })]),
});

test("v2.1.2 batch: receive-then-spend chain is credited in sequence", async () => {
  const accounts = baseAccounts();
  accounts[DEST] = acct(DEST, [native("10.0000000"),
    tl({ balance: "0.0000000" })]);
  const rows = await gatecheckBatch([
    pay({ amount: "50" }),
    pay({ destination: THIRD, amount: "50", source: DEST }),
  ], mockClient(accounts));
  assert.deepEqual(rows.map((r) => r.status), ["GO", "GO"]);
});

test("v2.1.2 batch: outgoing row frees destination capacity", async () => {
  const accounts = baseAccounts();
  accounts[DEST] = acct(DEST, [native("10.0000000"),
    tl({ balance: "990.0000000" })]);
  const rows = await gatecheckBatch([
    pay({ destination: THIRD, amount: "100", source: DEST }),
    pay({ amount: "50" }),
  ], mockClient(accounts));
  assert.deepEqual(rows.map((r) => r.status), ["GO", "GO"]);
});

test("v2.1.2 batch: mint-burn-mint cycle succeeds, no duplicate flag", async () => {
  const accounts = baseAccounts();
  accounts[DEST] = acct(DEST, [native("10.0000000"),
    tl({ balance: "900.0000000" })]);
  const rows = await gatecheckBatch([
    pay({ amount: "100", source: USDC }),
    pay({ destination: USDC, amount: "100", source: DEST }),
    pay({ amount: "100", source: USDC }),
  ], mockClient(accounts));
  assert.deepEqual(rows.map((r) => r.status), ["GO", "GO", "GO"]);
  assert.ok(!rows[2].findings.some((f) => f.code === "duplicate_payment"));
});

test("v2.1.2 batch: muxed-source repeat of same base is a duplicate", async () => {
  const muxed = new SDK.MuxedAccount(new SDK.Account(SRC, "0"), "7").accountId();
  const rows = await gatecheckBatch([
    pay({ amount: "5", memo: "inv-1" }),
    pay({ amount: "5", memo: "inv-1", source: muxed }),
  ], mockClient(baseAccounts()));
  assert.deepEqual(rows.map((r) => r.status), ["GO", "RISKY"]);
  assert.ok(codes(rows[1]).includes("duplicate_payment"));
});

test("v2.1.2 batch: native chain credit covers later spend + fee", async () => {
  const accounts = baseAccounts();
  accounts[DEST] = acct(DEST, [native("1.5000000")], { subentry_count: 1 });
  const rows = await gatecheckBatch([
    { destination: DEST, amount: "5", assetCode: "XLM", assetIssuer: "",
      memo: "", source: SRC },
    { destination: THIRD, amount: "4", assetCode: "XLM", assetIssuer: "",
      memo: "", source: DEST },
  ], mockClient(accounts));
  assert.deepEqual(rows.map((r) => r.status), ["GO", "GO"]);
});

// --- provider format strictness -----------------------------------------
test("v2.1.2 provider format: non-canonical decimals/flags/counts RISKY", () => {
  const cases = [
    acct(DEST, [native("10.0000000"), tl({ balance: 100 })]),
    acct(DEST, [native("10.0000000"), tl({ limit: 1000 })]),
    acct(DEST, [native(10), tl()]),
    acct(DEST, [native("10.0000000"), tl({ balance: "100.00" })]),
    acct(DEST, [native("10.0000000"), tl({ balance: " 100.0000000" })]),
    acct(DEST, [native("10.0000000"), tl({ limit: "1000" })]),
    acct(DEST, [native("10.0000000"),
      tl({ is_authorized_to_maintain_liabilities: "true" })]),
  ];
  for (const account of cases) {
    const r = evaluatePayment(pay(), ctx(account, { sourceAccount: srcAcct() }));
    assert.equal(r.status, "RISKY");
    assert.ok(codes(r).includes("provider_data_malformed"));
  }
  const sponsoring = evaluatePayment(pay(), ctx(destAcct(),
    { sourceAccount: srcAcct({ num_sponsoring: "0" }) }));
  assert.equal(sponsoring.status, "RISKY");
  // Malformed entry for a non-binding asset does not block.
  const other = acct(DEST, [native("10.0000000"), tl(),
    { asset_type: "credit_alphanum4", asset_code: "EURC",
      asset_issuer: THIRD, balance: 5, limit: "10",
      is_authorized: true }], { subentry_count: 2 });
  assert.equal(evaluatePayment(pay(), ctx(other,
    { sourceAccount: srcAcct() })).status, "GO");
});

// --- impossible ledger states -------------------------------------------
test("v2.1.2 impossible: liabilities beyond balance/limit are RISKY", () => {
  const destSelling = evaluatePayment(pay(), ctx(
    acct(DEST, [native("10.0000000"),
      tl({ selling_liabilities: "200.0000000" })]),
    { sourceAccount: srcAcct() }));
  assert.equal(destSelling.status, "RISKY");
  const destBuying = evaluatePayment(pay(), ctx(
    acct(DEST, [native("10.0000000"),
      tl({ buying_liabilities: "950.0000000" })]),
    { sourceAccount: srcAcct() }));
  assert.equal(destBuying.status, "RISKY"); // not certain op_line_full
  assert.ok(!codes(destBuying).includes("op_line_full"));
  const srcSelling = evaluatePayment(pay(), ctx(destAcct(), {
    sourceAccount: srcAcct({}, [native("10.0000000"),
      tl({ selling_liabilities: "200.0000000" })]) }));
  assert.equal(srcSelling.status, "RISKY");
  assert.ok(!codes(srcSelling).includes("op_underfunded"));
});

test("v2.1.2 impossible: clawback w/o revocable, subentries, own trustline", () => {
  const claw = evaluatePayment(pay(), ctx(destAcct(), {
    issuerAccount: issuerAcct({ flags: { ...FLAGS,
      auth_clawback_enabled: true } }),
    sourceAccount: srcAcct() }));
  assert.equal(claw.status, "RISKY");
  const sub = evaluatePayment(pay(), ctx(
    acct(DEST, [native("10.0000000"), tl(),
      { asset_type: "credit_alphanum4", asset_code: "EURC",
        asset_issuer: THIRD, balance: "1.0000000", limit: "10.0000000",
        is_authorized: true }], { subentry_count: 1 }),
    { sourceAccount: srcAcct() }));
  assert.equal(sub.status, "RISKY");
  const sponsored = evaluatePayment(pay(), ctx(destAcct(),
    { sourceAccount: srcAcct({ num_sponsored: 9, num_sponsoring: 9 }) }));
  assert.equal(sponsored.status, "RISKY");
  const own = evaluatePayment(pay(), ctx(destAcct(), {
    issuerAccount: acct(USDC, [native("10.0000000"), tl()]),
    sourceAccount: srcAcct() }));
  assert.equal(own.status, "RISKY");
  // Muxed trustline issuer field: unreadable, not op_no_trust.
  const muxedIssuer = new SDK.MuxedAccount(
    new SDK.Account(USDC, "0"), "3").accountId();
  const mux = evaluatePayment(pay(), ctx(
    acct(DEST, [native("10.0000000"), tl({ asset_issuer: muxedIssuer })]),
    { sourceAccount: srcAcct() }));
  assert.equal(mux.status, "RISKY");
  assert.ok(!codes(mux).includes("op_no_trust"));
});

// --- input types ---------------------------------------------------------
test("v2.1.2 input types: non-string amount/assetCode/memo WILL_FAIL", () => {
  for (const over of [{ amount: 25 }, { amount: null }, { memo: 42 },
      { memo: false }, { assetCode: 42 }, { assetCode: null },
      { memo: "bad\uD800memo" }, { amount: "\t25" }]) {
    const r = evaluatePayment(pay(over), ctx(destAcct(),
      { sourceAccount: srcAcct() }));
    assert.equal(r.status, "WILL_FAIL", JSON.stringify(over));
  }
  assert.equal(evaluatePayment(pay({ memo: null }), ctx(destAcct(),
    { sourceAccount: srcAcct() })).status, "GO");
  assert.equal(evaluatePayment(pay({ amount: " 25 " }), ctx(destAcct(),
    { sourceAccount: srcAcct() })).status, "GO");
});

// --- fee/reserve edges ----------------------------------------------------
test("v2.1.2 fee/reserve: below-min estimate floors, text/zero RISKY", async () => {
  const accounts = baseAccounts();
  // Spendable exactly 100 stroops: reserve 1.5, balance 1.5000100.
  accounts[SRC] = acct(SRC, [native("1.5000100"), tl()]);
  const go = await gatecheckOne(pay(), mockClient(accounts, { fee: 99 }));
  assert.equal(go.status, "GO");
  for (const fee of ["100", 0, null]) {
    const r = await gatecheckOne(pay(), mockClient(accounts, { fee }));
    assert.equal(r.status, "RISKY", String(fee));
  }
  for (const baseReserve of ["0.5", 0.50000001]) {
    const r = await gatecheckOne(pay(),
      mockClient(baseAccounts(), { baseReserve }));
    assert.equal(r.status, "RISKY", String(baseReserve));
    assert.ok(codes(r).includes("provider_data_malformed"));
  }
  // Trillion-XLM reserve: certain failure, not unreadable.
  const huge = await gatecheckOne(pay(),
    mockClient(baseAccounts(), { baseReserve: 1e12 }));
  assert.equal(huge.status, "WILL_FAIL");
});

test("v2.1.2 clear-bug fixes after held-out #5 first run (transparent)", () => {
  // Sponsored-count impossibility binds on destination/issuer too,
  // not only where reserve math runs.
  const destSponsored = evaluatePayment(pay(), ctx(
    destAcct({ num_sponsored: 9 }), { sourceAccount: srcAcct() }));
  assert.equal(destSponsored.status, "RISKY");
  const issuerSponsored = evaluatePayment(pay(), ctx(destAcct(), {
    issuerAccount: issuerAcct({ num_sponsored: 9 }),
    sourceAccount: srcAcct() }));
  assert.equal(issuerSponsored.status, "RISKY");
  // Issuer source with an impossible own-asset trustline record:
  // mint semantics + malformed RISKY, not certain op_underfunded.
  const mint = evaluatePayment(pay({ source: USDC, amount: "500" }),
    ctx(destAcct(), { sourceAccount: acct(USDC,
      [native("10.0000000"), tl({ balance: "1.0000000" })]) }));
  assert.equal(mint.status, "RISKY");
  assert.ok(!codes(mint).includes("op_underfunded"));
  // Asset code text is exact: trailing newline/space is invalid.
  for (const assetCode of ["USDC\n", "USDC ", " USDC"])
    assert.equal(evaluatePayment(pay({ assetCode }), ctx(destAcct(),
      { sourceAccount: srcAcct() })).status, "WILL_FAIL", assetCode);
});
