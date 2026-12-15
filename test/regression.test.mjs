import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluatePayment, parseCsv, validateAddress, toStroops, HorizonClient, preflightOne, preflightBatch, KNOWN_ISSUERS } from "../src/core.js";

const USDC = KNOWN_ISSUERS.USDC.issuer;
const DEST = "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H";
const ctx = (account, extra = {}) => ({ account, baseReserve: 0.5, network: "mainnet", checkedAt: "2026-12-15T00:00:00Z", ...extra });
const acct = (balances, extra = {}) => ({ balances, subentry_count: 1, num_sponsoring: 0, num_sponsored: 0, data: {}, ...extra });
const tl = (over = {}) => ({ asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: USDC, balance: "5.0000000", limit: "100.0000000", buying_liabilities: "0.0000000", is_authorized: true, ...over });
const pay = (over = {}) => ({ destination: DEST, amount: "25", assetCode: "USDC", assetIssuer: USDC, memo: "", ...over });

test("regression: exact boundary capacity in stroops, no float error", () => {
  const a = acct([tl({ balance: "0.1000000", limit: "0.3000000" })]);
  assert.equal(evaluatePayment(pay({ amount: "0.2" }), ctx(a)).status, "GO");
  assert.equal(evaluatePayment(pay({ amount: "0.2000001" }), ctx(a)).status, "WILL_FAIL");
  assert.equal(toStroops("0.2"), 2000000n);
  assert.equal(toStroops(".5"), 5000000n);
  assert.equal(toStroops("5"), 50000000n);
});

test("regression: non-canonical amounts fail locally", () => {
  for (const amount of ["0", "-5", "1e3", "0x10", "0.00000001", "25.12345678", "25,5", "NaN", "Infinity", "", "999999999999999999"])
    assert.equal(evaluatePayment(pay({ amount }), ctx(acct([tl()]))).status, "WILL_FAIL", amount);
});

test("regression: invalid asset code / muxed issuer / long memo fail locally", () => {
  for (const assetCode of ["USDC!", "TOOLONGCODE123", "usd c", ""])
    assert.ok(evaluatePayment(pay({ assetCode }), ctx(acct([tl()]))).findings.some((f) => f.code === "invalid_asset_code"), assetCode);
  assert.ok(evaluatePayment(pay({ memo: "x".repeat(29) }), ctx(acct([tl()]))).findings.some((f) => f.code === "invalid_memo"));
  assert.equal(evaluatePayment(pay({ memo: "x".repeat(28) }), ctx(acct([tl()]))).status, "GO");
});

test("regression: clawback flag only risks clawback-enabled trustlines", () => {
  const flags = { issuerAccount: { flags: { auth_clawback_enabled: true } } };
  assert.equal(evaluatePayment(pay(), ctx(acct([tl({ is_clawback_enabled: false })]), flags)).status, "GO");
  assert.equal(evaluatePayment(pay(), ctx(acct([tl({ is_clawback_enabled: true })]), flags)).status, "RISKY");
});

test("regression: issuer 404 is WILL_FAIL, issuer fetch failure is RISKY not silent GO", () => {
  assert.equal(evaluatePayment(pay(), ctx(acct([tl()]), { issuerAccount: null })).status, "WILL_FAIL");
  const r = evaluatePayment(pay(), ctx(acct([tl()]), { issuerAccount: undefined, issuerFlagsUnavailable: true }));
  assert.equal(r.status, "RISKY");
  assert.ok(r.findings.some((f) => f.code === "issuer_flags_unavailable"));
});

test("regression: CSV missing columns never guess positionally; semicolon + BOM", () => {
  const rows = parseCsv("destination,amount\n" + DEST + ",25\n");
  assert.equal(rows[0].assetCode, "XLM"); assert.equal(rows[0].amount, "25");
  const semi = parseCsv("\uFEFFdestination;asset_code;asset_issuer;amount;memo\n" + DEST + ";USDC;" + USDC + ";25;hi\n");
  assert.equal(semi[0].assetCode, "USDC"); assert.equal(semi[0].memo, "hi");
  const messy = parseCsv("destination,asset_code,asset_issuer,amount,memo\n\n" + DEST + ",XLM,,5,\n" + DEST + ",XLM,,5,\n,USDC," + USDC + ",,\n");
  assert.equal(messy.length, 3);
});

test("regression: muxed address must be exactly 69 chars with valid checksum", () => {
  assert.equal(validateAddress("M" + "A".repeat(68)).ok, false);
});

const jsonRes = (status, body) => ({ status, ok: status >= 200 && status < 300, json: async () => body });
const accountBody = acct([tl()]);

test("resilience: 429 then success; failure does not poison cache", async () => {
  let calls = 0;
  const client = new HorizonClient("mainnet", async () => (++calls === 1 ? jsonRes(429, {}) : jsonRes(200, accountBody)));
  assert.equal((await client.account(DEST)).balances.length, 1);
  let fail = true;
  const c2 = new HorizonClient("mainnet", async () => { if (fail) throw new Error("network down"); return jsonRes(200, accountBody); });
  await assert.rejects(() => c2.account(DEST));
  fail = false;
  assert.equal((await c2.account(DEST)).balances.length, 1);
});

test("resilience: slow Horizon times out instead of hanging", async () => {
  const client = new HorizonClient("mainnet", (url, opts) => new Promise((_, rej) => {
    opts.signal.addEventListener("abort", () => { const e = new Error("aborted"); e.name = "AbortError"; rej(e); });
  }), { timeoutMs: 50 });
  await assert.rejects(() => client.account(DEST), /timeout/);
});

test("resilience: batch rows become ERROR, never crash or silent GO", async () => {
  const client = new HorizonClient("mainnet", async () => { throw new Error("network down"); });
  const results = await preflightBatch([pay(), pay({ amount: "-1" })], client);
  assert.equal(results[0].status, "ERROR");
  assert.equal(results[1].status, "WILL_FAIL"); // local format error needs no network
});

test("resilience: issuer fetch failure yields RISKY; baseReserve failure still verdicts", async () => {
  const client = new HorizonClient("mainnet", async (url) => {
    if (url.includes("/ledgers")) throw new Error("down");
    if (url.includes(USDC)) throw new Error("down");
    return jsonRes(200, accountBody);
  });
  const r = await preflightOne(pay(), client);
  assert.equal(r.status, "RISKY");
});

test("resilience: single check persistent Horizon failure is ERROR verdict, never crash/GO", async () => {
  for (const fetchFn of [
    async () => jsonRes(429, {}),
    async () => jsonRes(503, {}),
    async () => { throw new Error("network down"); },
    async () => ({ status: 200, ok: true, json: async () => { throw new Error("bad json"); } }),
  ]) {
    const r = await preflightOne(pay(), new HorizonClient("mainnet", fetchFn));
    assert.equal(r.status, "ERROR");
    assert.equal(r.findings[0].code, "horizon_error");
  }
  // Local format error still WILL_FAIL without network, even when Horizon is down.
  const r = await preflightOne(pay({ amount: "-1" }), new HorizonClient("mainnet", async () => { throw new Error("down"); }));
  assert.equal(r.status, "WILL_FAIL");
});
