import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluatePayment, parseCsv, validateAddress, toStroops, HorizonClient, gatecheckOne, gatecheckBatch, KNOWN_ISSUERS, lookupKnownIssuer } from "../src/core.js";

const USDC = KNOWN_ISSUERS.USDC.issuer;
const DEST = "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H";
const ctx = (account, extra = {}) => ({ account, issuerAccount: { id: USDC, account_id: USDC, flags: { auth_required: false, auth_revocable: false, auth_immutable: false, auth_clawback_enabled: false } }, baseReserve: 0.5, network: "mainnet", freshness: { state: "FRESH", ageSeconds: 0, maxAgeSeconds: 60 }, checkedAt: "2026-12-15T00:00:00Z", ...extra });
const acct = (balances, extra = {}) => ({ id: DEST, balances, subentry_count: 1, num_sponsoring: 0, num_sponsored: 0, data: {}, ...extra });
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
  const flags = { issuerAccount: { id: USDC, flags: { auth_required: false, auth_revocable: true, auth_immutable: false, auth_clawback_enabled: true } } };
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
  const results = await gatecheckBatch([pay(), pay({ amount: "-1" })], client);
  assert.equal(results[0].status, "ERROR");
  assert.equal(results[1].status, "WILL_FAIL"); // local format error needs no network
});

test("resilience: issuer fetch failure yields RISKY; baseReserve failure still verdicts", async () => {
  const client = new HorizonClient("mainnet", async (url) => {
    if (url.includes("/ledgers")) throw new Error("down");
    if (url.includes(USDC)) throw new Error("down");
    return jsonRes(200, accountBody);
  });
  const r = await gatecheckOne(pay(), client);
  assert.equal(r.status, "RISKY");
});

test("resilience: single check persistent Horizon failure is ERROR verdict, never crash/GO", async () => {
  for (const fetchFn of [
    async () => jsonRes(429, {}),
    async () => jsonRes(503, {}),
    async () => { throw new Error("network down"); },
    async () => ({ status: 200, ok: true, json: async () => { throw new Error("bad json"); } }),
  ]) {
    const r = await gatecheckOne(pay(), new HorizonClient("mainnet", fetchFn));
    assert.equal(r.status, "ERROR");
    assert.equal(r.findings[0].code, "horizon_error");
  }
  // Local format error still WILL_FAIL without network, even when Horizon is down.
  const r = await gatecheckOne(pay({ amount: "-1" }), new HorizonClient("mainnet", async () => { throw new Error("down"); }));
  assert.equal(r.status, "WILL_FAIL");
});

// --- benchmark gaps closed 2026-12-16: exact duplicates, code casing, XLM look-alike ---
const FAKE_ISSUER = "GAVU7F5JQFKGWNJXAEML466TBS6J6APVWRWOVN5KWOTPBPMRFJF2NX5Y";
const ledgerBody = () => ({ _embedded: { records: [{ sequence: 100, closed_at: new Date().toISOString(), base_reserve_in_stroops: 5000000 }] } });
const batchClient = () => new HorizonClient("mainnet", async (url) =>
  url.includes("/ledgers") ? jsonRes(200, ledgerBody())
  : url.includes("/fee_stats") ? jsonRes(200, { fee_charged: { mode: "100", p90: "100" } })
  : (() => { const id = url.split("/accounts/")[1];
      const balances = [{ asset_type: "native", balance: "100.0000000", selling_liabilities: "0.0000000" },
        ...(id === USDC ? [] : [tl({ balance: "500.0000000", limit: "1000.0000000" })])];
      return jsonRes(200, acct(balances, { id,
        subentry_count: id === USDC ? 0 : 1,
        flags: { auth_required: false, auth_revocable: false, auth_immutable: false, auth_clawback_enabled: false } })); })());
const batchRow = (over = {}) => pay({ amount: "5", memo: "invoice-42", source: DEST, ...over });

test("regression: exact duplicate batch rows are RISKY duplicate_payment, first row unchanged", async () => {
  const rows = await gatecheckBatch([batchRow(), batchRow(), batchRow({ amount: "5.0" })], batchClient());
  assert.deepEqual(rows.map((r) => r.status), ["GO", "RISKY", "RISKY"]);
  assert.ok(!rows[0].findings.some((f) => f.code === "duplicate_payment"));
  for (const r of rows.slice(1)) {
    const f = r.findings.find((x) => x.code === "duplicate_payment");
    assert.ok(f && f.severity === "risk" && f.fix && f.source);
    assert.ok(r.receipt.codes.includes("duplicate_payment"));
  }
  // Native duplicates flag the same way.
  const nat = { destination: DEST, amount: "1", assetCode: "XLM", assetIssuer: "", memo: "", source: DEST };
  const natClient = new HorizonClient("mainnet", async (url) =>
    url.includes("/ledgers") ? jsonRes(200, ledgerBody())
    : url.includes("/fee_stats") ? jsonRes(200, { fee_charged: { mode: "100", p90: "100" } })
    : jsonRes(200, acct([{ asset_type: "native", balance: "100.0000000", selling_liabilities: "0.0000000" }])));
  const natRows = await gatecheckBatch([nat, { ...nat }], natClient);
  assert.deepEqual(natRows.map((r) => r.status), ["GO", "RISKY"]);
});

test("regression: near-duplicates are not duplicates (memo, amount, source, destination)", async () => {
  const rows = await gatecheckBatch([
    batchRow(), batchRow({ memo: "invoice-43" }), batchRow({ amount: "6" }),
    batchRow({ source: USDC }), batchRow({ destination: USDC }),
  ], batchClient());
  assert.ok(rows.every((r) => !r.findings.some((f) => f.code === "duplicate_payment")));
  assert.ok(rows.every((r) => r.status === "GO"));
});

test("regression: duplicate of a failing row is a retry, not a double payment", async () => {
  // Sequential semantics (v2.1.2): a WILL_FAIL row is assumed not
  // submitted, so an identical later row is a retry — no
  // duplicate_payment flag; it still fails on its own arithmetic.
  const rows = await gatecheckBatch([batchRow({ amount: "2000" }), batchRow({ amount: "2000" })], batchClient());
  assert.deepEqual(rows.map((r) => r.status), ["WILL_FAIL", "WILL_FAIL"]);
  assert.ok(!rows[1].findings.some((f) => f.code === "duplicate_payment"));
  assert.ok(!rows[0].findings.some((f) => f.code === "duplicate_payment"));
});

test("regression: lowercase usdc from fake issuer is look-alike + casing RISKY", () => {
  const a = acct([tl({ asset_code: "usdc", asset_issuer: FAKE_ISSUER, balance: "100.0000000", limit: "1000.0000000" })]);
  const r = evaluatePayment(pay({ assetCode: "usdc", assetIssuer: FAKE_ISSUER, amount: "5" }), ctx(a, { issuerAccount: { id: FAKE_ISSUER, account_id: FAKE_ISSUER, flags: { auth_required: false, auth_revocable: false, auth_immutable: false, auth_clawback_enabled: false } } }));
  assert.equal(r.status, "RISKY");
  assert.ok(r.findings.some((f) => f.code === "lookalike_issuer"));
  assert.ok(r.findings.some((f) => f.code === "asset_code_casing"));
  // Same lowercase code from the known issuer is still a different asset.
  const a2 = acct([tl({ asset_code: "usdc", balance: "100.0000000", limit: "1000.0000000" })]);
  const r2 = evaluatePayment(pay({ assetCode: "usdc", amount: "5" }), ctx(a2));
  assert.equal(r2.status, "RISKY");
  assert.ok(r2.findings.some((f) => f.code === "asset_code_casing"));
  assert.ok(!r2.findings.some((f) => f.code === "known_issuer"));
  // Exact code + known issuer stays GO; unknown lowercase code is not flagged.
  assert.equal(evaluatePayment(pay({ amount: "5" }), ctx(acct([tl({ balance: "100.0000000", limit: "1000.0000000" })]))).status, "GO");
  const a3 = acct([tl({ asset_code: "xyz", asset_issuer: FAKE_ISSUER, balance: "100.0000000", limit: "1000.0000000" })]);
  assert.equal(evaluatePayment(pay({ assetCode: "xyz", assetIssuer: FAKE_ISSUER, amount: "5" }), ctx(a3, { issuerAccount: { id: FAKE_ISSUER, account_id: FAKE_ISSUER, flags: { auth_required: false, auth_revocable: false, auth_immutable: false, auth_clawback_enabled: false } } })).status, "GO");
  assert.equal(lookupKnownIssuer(KNOWN_ISSUERS, "usdc").code, "USDC");
  assert.equal(lookupKnownIssuer(KNOWN_ISSUERS, "USDC").exactCase, true);
  assert.equal(lookupKnownIssuer(KNOWN_ISSUERS, "yxlm").code, "yXLM");
  assert.equal(lookupKnownIssuer(KNOWN_ISSUERS, "xyz"), null);
});

test("regression: non-native asset named XLM (with issuer) is look-alike native RISKY", () => {
  for (const assetCode of ["XLM", "xlm"]) {
    const a = acct([tl({ asset_code: assetCode, asset_issuer: FAKE_ISSUER, balance: "100.0000000", limit: "1000.0000000" })]);
    const r = evaluatePayment(pay({ assetCode, assetIssuer: FAKE_ISSUER, amount: "5" }), ctx(a));
    assert.equal(r.status, "RISKY", assetCode);
    assert.ok(r.findings.some((f) => f.code === "lookalike_native" && f.severity === "risk"), assetCode);
  }
  const nat = evaluatePayment({ destination: DEST, amount: "5", assetCode: "XLM", assetIssuer: "", memo: "" },
    ctx(acct([{ asset_type: "native", balance: "10.0000000" }])));
  assert.equal(nat.status, "GO");
  assert.ok(!nat.findings.some((f) => f.code === "lookalike_native"));
});
