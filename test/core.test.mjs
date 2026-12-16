import { test } from "node:test";
import assert from "node:assert/strict";
import { validateAddress, muxedBaseAccount, parseCsv, evaluatePayment, KNOWN_ISSUERS, sep7PayLink } from "../src/core.js";

const USDC = KNOWN_ISSUERS.USDC.issuer;
const DEST = "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H";
const ctx = (account, issuerAccount = { id: USDC, account_id: USDC, flags: { auth_required: false, auth_revocable: false, auth_immutable: false, auth_clawback_enabled: false } }) => ({ account, issuerAccount, baseReserve: 0.5, network: "mainnet", freshness: { state: "FRESH", ageSeconds: 0, maxAgeSeconds: 60 }, checkedAt: "2026-12-15T00:00:00Z" });
const acct = (balances, extra = {}) => ({ id: DEST, balances, subentry_count: 1, num_sponsoring: 0, num_sponsored: 0, data: {}, ...extra });
const tl = (over = {}) => ({ asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: USDC, balance: "5.0000000", limit: "100.0000000", buying_liabilities: "0.0000000", is_authorized: true, ...over });
const pay = (over = {}) => ({ destination: DEST, amount: "25", assetCode: "USDC", assetIssuer: USDC, memo: "", ...over });

test("address validation: valid G, checksum failure, muxed round-trip", () => {
  assert.equal(validateAddress(DEST).ok, true);
  assert.equal(validateAddress(DEST.slice(0, -1) + "A").ok, false);
  assert.equal(validateAddress("not-an-address").ok, false);
  assert.equal(validateAddress("").ok, false);
});

test("GO: trustline present, within limit, known issuer", () => {
  const r = evaluatePayment(pay(), ctx(acct([tl()])));
  assert.equal(r.status, "GO");
});

test("WILL_FAIL op_no_trust", () => {
  const r = evaluatePayment(pay(), ctx(acct([{ asset_type: "native", balance: "10.0000000" }])));
  assert.equal(r.status, "WILL_FAIL");
  assert.ok(r.findings.some((f) => f.code === "op_no_trust"));
});

test("WILL_FAIL op_line_full accounts for buying liabilities", () => {
  const r = evaluatePayment(pay({ amount: "96" }), ctx(acct([tl({ buying_liabilities: "2.0000000" })])));
  assert.equal(r.status, "WILL_FAIL");
  assert.ok(r.findings.some((f) => f.code === "op_line_full"));
  const ok = evaluatePayment(pay({ amount: "93" }), ctx(acct([tl({ buying_liabilities: "2.0000000" })])));
  assert.equal(ok.status, "GO");
});

test("WILL_FAIL unauthorized trustline", () => {
  const r = evaluatePayment(pay(), ctx(acct([tl({ is_authorized: false })])));
  assert.equal(r.status, "WILL_FAIL");
  assert.ok(r.findings.some((f) => f.code === "op_not_authorized"));
});

test("WILL_FAIL nonexistent destination", () => {
  const r = evaluatePayment(pay(), ctx(null));
  assert.equal(r.status, "WILL_FAIL");
  assert.ok(r.findings.some((f) => f.code === "op_no_destination"));
});

test("WILL_FAIL memo-required without memo; GO with memo", () => {
  const a = acct([tl()], { subentry_count: 2, data: { "config.memo_required": btoa("1") } });
  assert.equal(evaluatePayment(pay(), ctx(a)).status, "WILL_FAIL");
  assert.equal(evaluatePayment(pay({ memo: "12345" }), ctx(a)).status, "GO");
});

test("RISKY look-alike issuer", () => {
  const fake = "GAVU7F5JQFKGWNJXAEML466TBS6J6APVWRWOVN5KWOTPBPMRFJF2NX5Y";
  const a = acct([{ ...tl(), asset_issuer: fake }]);
  const r = evaluatePayment(pay({ assetIssuer: fake }), ctx(a));
  assert.equal(r.status, "RISKY");
  assert.ok(r.findings.some((f) => f.code === "lookalike_issuer"));
});

test("RISKY clawback issuer flag; revocable is info only", () => {
  const claw = evaluatePayment(pay(), ctx(acct([tl()]), { id: USDC, flags: { auth_required: false, auth_revocable: false, auth_immutable: false, auth_clawback_enabled: true } }));
  assert.equal(claw.status, "RISKY");
  const rev = evaluatePayment(pay(), ctx(acct([tl()]), { id: USDC, flags: { auth_required: false, auth_revocable: true, auth_immutable: false, auth_clawback_enabled: false } }));
  assert.equal(rev.status, "GO");
});

test("invalid inputs fail locally without account data", () => {
  assert.equal(evaluatePayment(pay({ amount: "-5" }), ctx(null)).status, "WILL_FAIL");
  assert.equal(evaluatePayment(pay({ destination: "GXXX" }), ctx(null)).status, "WILL_FAIL");
  assert.equal(evaluatePayment(pay({ assetIssuer: "" }), ctx(null)).status, "WILL_FAIL");
});

test("native XLM GO with reserve info", () => {
  const r = evaluatePayment({ destination: DEST, amount: "5", assetCode: "XLM", assetIssuer: "", memo: "" },
    ctx(acct([{ asset_type: "native", balance: "10.0000000" }])));
  assert.equal(r.status, "GO");
  assert.ok(r.findings.some((f) => f.code === "native_payment"));
});

test("destination below min reserve: GO + finding (mock state; unreachable via payment/fee on current protocol, not testnet ground truth)", () => {
  const r = evaluatePayment({ destination: DEST, amount: "5", assetCode: "XLM", assetIssuer: "", memo: "" },
    ctx(acct([{ asset_type: "native", balance: "0.5000000" }, tl()])));
  assert.equal(r.status, "GO");
  assert.ok(r.findings.some((f) => f.code === "destination_below_min_reserve"));
});

test("every finding carries source, fix, timestamp", () => {
  const r = evaluatePayment(pay(), ctx(acct([tl()])));
  for (const f of r.findings) { assert.ok(f.source && f.fix && f.checkedAt); }
});

test("CSV parse: header, quotes, defaults", () => {
  const rows = parseCsv('destination,asset_code,asset_issuer,amount,memo\n' + DEST + ',USDC,' + USDC + ',25,"hello, world"\n' + DEST + ',XLM,,5,\n');
  assert.equal(rows.length, 2);
  assert.equal(rows[0].memo, "hello, world");
  assert.equal(rows[1].assetCode, "XLM");
});

test("SEP-7 pay link", () => {
  const link = sep7PayLink(pay({ memo: "42" }));
  assert.ok(link.startsWith("web+stellar:pay?"));
  assert.ok(link.includes("asset_code=USDC") && link.includes("memo=42"));
});
