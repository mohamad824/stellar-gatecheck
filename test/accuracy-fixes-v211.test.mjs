import { test } from "node:test";
import assert from "node:assert/strict";
import * as SDK from "@stellar/stellar-sdk";
import { evaluatePayment, aggregateBatchCapacity, KNOWN_ISSUERS }
  from "../src/core.js";

const USDC = KNOWN_ISSUERS.USDC.issuer;
const DEST = "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H";
const SRC = "GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH";
const flags = (over = {}) => ({ auth_required: false, auth_revocable: false,
  auth_immutable: false, auth_clawback_enabled: false, ...over });
const ctx = (account, extra = {}) => ({ account,
  issuerAccount: { id: USDC, account_id: USDC, flags: flags() },
  baseReserve: 0.5, feeStroops: 100, network: "mainnet",
  freshness: { state: "FRESH", ageSeconds: 0, maxAgeSeconds: 60 },
  checkedAt: "2026-12-16T00:00:00Z", ...extra });
const acct = (balances, extra = {}) => ({ id: DEST, balances,
  subentry_count: 1, num_sponsoring: 0, num_sponsored: 0, data: {}, ...extra });
const native = (balance) => ({ asset_type: "native", balance,
  selling_liabilities: "0.0000000" });
const tl = (over = {}) => ({ asset_type: "credit_alphanum4",
  asset_code: "USDC", asset_issuer: USDC, balance: "100.0000000",
  limit: "1000.0000000", buying_liabilities: "0.0000000",
  selling_liabilities: "0.0000000", is_authorized: true, ...over });
const pay = (over = {}) => ({ destination: DEST, amount: "25",
  assetCode: "USDC", assetIssuer: USDC, memo: "", source: SRC, ...over });
const srcAcct = (balances) => acct(balances, { id: SRC });
const muxedOf = (g, id) =>
  new SDK.MuxedAccount(new SDK.Account(g, "0"), String(id)).accountId();

test("v2.1.1 clawback: trustline flag alone is RISKY, issuer flag off", () => {
  const dest = acct([native("10.0000000"), tl({ is_clawback_enabled: true })]);
  const r = evaluatePayment(pay(), ctx(dest,
    { sourceAccount: srcAcct([native("10.0000000"), tl()]) }));
  assert.equal(r.status, "RISKY");
  assert.ok(r.findings.some((f) => f.code === "issuer_clawback"));
  // Contrast: issuer flag on, trustline not clawback-enabled = GO info.
  const dest2 = acct([native("10.0000000"), tl({ is_clawback_enabled: false })]);
  const r2 = evaluatePayment(pay(), ctx(dest2, {
    issuerAccount: { id: USDC, account_id: USDC,
      flags: flags({ auth_clawback_enabled: true, auth_revocable: true }) },
    sourceAccount: srcAcct([native("10.0000000"), tl()]) }));
  assert.equal(r2.status, "GO");
  assert.ok(r2.findings.some((f) => f.code === "issuer_clawback_not_on_trustline"));
});

test("v2.1.1 muxed source: decoded to base account, not invalid_source", () => {
  const muxedSrc = muxedOf(SRC, 42);
  const r = evaluatePayment(pay({ source: muxedSrc }),
    ctx(acct([native("10.0000000"), tl()]),
      { sourceAccount: srcAcct([native("10.0000000"), tl()]) }));
  assert.equal(r.status, "GO");
  assert.ok(r.findings.some((f) => f.code === "muxed_source"));
  assert.ok(!r.findings.some((f) => f.code === "invalid_source"));
});

test("v2.1.1 native self-payment nets to fee only", () => {
  // balance 3, reserve 1.5, spendable 1.5; amount 2.9 > spendable but
  // below balance: self-payment only needs fee headroom.
  const self = { destination: SRC, amount: "2.9", assetCode: "XLM",
    assetIssuer: "", memo: "", source: SRC };
  const r = evaluatePayment(self, ctx(acct([native("3.0000000")], { id: SRC }),
    { sourceAccount: srcAcct([native("3.0000000")]) }));
  assert.equal(r.status, "GO");
  // Amount above the balance itself still fails the debit check.
  const over = evaluatePayment({ ...self, amount: "3.1" },
    ctx(acct([native("3.0000000")], { id: SRC }),
      { sourceAccount: srcAcct([native("3.0000000")]) }));
  assert.equal(over.status, "WILL_FAIL");
  assert.ok(over.findings.some((f) => f.code === "op_underfunded"));
});

test("v2.1.1 batch: asset row fee charges native pool; self row nets", () => {
  const src = srcAcct([native("1.5000100"), tl({ balance: "1000.0000000" })]);
  // reserve 1.5 -> native spendable exactly 100 stroops = one fee.
  const row = (input, account) => ({ status: "GO", input, findings: [],
    checkedAt: "2026-12-16T00:00:00Z",
    context: { account, sourceAccount: src,
      baseReserveStroops: 5000000, feeStroops: 100 } });
  const dest = acct([native("10.0000000"), tl()]);
  const results = aggregateBatchCapacity([
    row(pay({ amount: "10" }), dest),
    row(pay({ amount: "10", memo: "second" }), dest),
  ]);
  assert.equal(results[0].status, "GO");
  assert.equal(results[1].status, "WILL_FAIL");
  assert.ok(results[1].findings.some(
    (f) => f.code === "aggregate_op_underfunded"));
  // Self asset row consumes no asset capacity and no dest capacity.
  const selfResults = aggregateBatchCapacity([
    row(pay({ destination: SRC, amount: "1000" }),
      acct([native("10.0000000"), tl({ balance: "1000.0000000" })], { id: SRC })),
  ]);
  assert.equal(selfResults[0].status, "GO");
});
