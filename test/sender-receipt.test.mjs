import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluatePayment, parseCsv, canonicalJson, verdictReceipt, HorizonClient, gatecheckOne, KNOWN_ISSUERS } from "../src/core.js";

const USDC = KNOWN_ISSUERS.USDC.issuer;
const DEST = "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H";
const SRC = "GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH";
const ctx = (account, extra = {}) => ({ account, issuerAccount: { id: USDC, account_id: USDC, flags: { auth_required: false, auth_revocable: false, auth_immutable: false, auth_clawback_enabled: false } }, baseReserve: 0.5, feeStroops: 100, network: "mainnet", freshness: { state: "FRESH", ageSeconds: 0, maxAgeSeconds: 60 }, checkedAt: "2026-12-16T00:00:00Z", ...extra });
const acct = (balances, extra = {}) => ({ id: DEST, balances, subentry_count: 1, num_sponsoring: 0, num_sponsored: 0, data: {}, ...extra });
const native = (balance, over = {}) => ({ asset_type: "native", balance, selling_liabilities: "0.0000000", ...over });
const tl = (over = {}) => ({ asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: USDC, balance: "100.0000000", limit: "1000.0000000", buying_liabilities: "0.0000000", selling_liabilities: "0.0000000", is_authorized: true, ...over });
const pay = (over = {}) => ({ destination: DEST, amount: "25", assetCode: "USDC", assetIssuer: USDC, memo: "", source: SRC, ...over });
const destAcct = () => acct([native("10.0000000"), tl()]);

test("sender: funded asset sender is GO, underfunded is op_underfunded", () => {
  const ok = evaluatePayment(pay(), ctx(destAcct(), { sourceAccount: acct([native("10.0000000"), tl()], { id: SRC }) }));
  assert.equal(ok.status, "GO");
  assert.ok(ok.findings.some((f) => f.code === "sender_funded"));
  const poor = evaluatePayment(pay(), ctx(destAcct(), { sourceAccount: acct([native("10.0000000"), tl({ balance: "10.0000000" })], { id: SRC }) }));
  assert.equal(poor.status, "WILL_FAIL");
  assert.ok(poor.findings.some((f) => f.code === "op_underfunded"));
  const liabilities = evaluatePayment(pay(), ctx(destAcct(), { sourceAccount: acct([native("10.0000000"), tl({ balance: "30.0000000", selling_liabilities: "10.0000000" })], { id: SRC }) }));
  assert.equal(liabilities.status, "WILL_FAIL");
});

test("sender: no trustline / unauthorized / missing / unreadable", () => {
  const noTl = evaluatePayment(pay(), ctx(destAcct(), { sourceAccount: acct([native("10.0000000")], { id: SRC }) }));
  assert.ok(noTl.findings.some((f) => f.code === "op_src_no_trust"));
  const unauth = evaluatePayment(pay(), ctx(destAcct(), { sourceAccount: acct([native("10.0000000"), tl({ is_authorized: false })], { id: SRC }) }));
  assert.ok(unauth.findings.some((f) => f.code === "op_src_not_authorized"));
  const missing = evaluatePayment(pay(), ctx(destAcct(), { sourceAccount: null }));
  assert.ok(missing.findings.some((f) => f.code === "source_not_found"));
  const unreadable = evaluatePayment(pay(), ctx(destAcct(), { sourceUnavailable: true }));
  assert.equal(unreadable.status, "RISKY");
  const invalid = evaluatePayment(pay({ source: "GARBAGE" }), ctx(destAcct(), {}));
  assert.ok(invalid.findings.some((f) => f.code === "invalid_source"));
});

test("sender: native amount+fee vs spendable above reserve, exact boundary", () => {
  // balance 3, reserve (2+1)*0.5=1.5, spendable 1.5; fee 100 stroops
  const src = acct([native("3.0000000")], { id: SRC });
  const p = (amount) => ({ destination: DEST, amount, assetCode: "XLM", assetIssuer: "", memo: "", source: SRC });
  assert.equal(evaluatePayment(p("1.4999900"), ctx(acct([native("5.0000000")]), { sourceAccount: src, feeStroops: 100 })).status, "GO");
  const over = evaluatePayment(p("1.4999901"), ctx(acct([native("5.0000000")]), { sourceAccount: src, feeStroops: 100 }));
  assert.equal(over.status, "WILL_FAIL");
  assert.ok(over.findings.some((f) => f.code === "op_underfunded"));
});

test("sender: asset payment still needs native fee headroom", () => {
  const src = acct([native("1.5000000"), tl()], { id: SRC }); // exactly reserve, no fee headroom
  const r = evaluatePayment(pay(), ctx(destAcct(), { sourceAccount: src, feeStroops: 100 }));
  assert.equal(r.status, "WILL_FAIL");
  assert.ok(r.findings.some((f) => f.code === "sender_fee_underfunded"));
});

test("no source = recipient-only verdict unchanged", () => {
  const r = evaluatePayment(pay({ source: "" }), ctx(destAcct(), {}));
  assert.equal(r.status, "GO");
  assert.ok(!r.findings.some((f) => f.code.startsWith("sender") || f.code.startsWith("op_src")));
});

test("csv: optional source column parsed, absent stays empty", () => {
  const rows = parseCsv(`destination,asset_code,asset_issuer,amount,memo,source\n${DEST},USDC,${USDC},25,,${SRC}`);
  assert.equal(rows[0].source, SRC);
  assert.equal(parseCsv(`destination,amount\n${DEST},5`)[0].source, "");
});

test("receipt: canonical, deterministic, tamper-evident", async () => {
  assert.equal(canonicalJson({ b: 1, a: [2, { d: 4, c: 3 }] }), '{"a":[2,{"c":3,"d":4}],"b":1}');
  const result = { status: "GO", checkedAt: "2026-12-16T00:00:00Z", input: pay(), findings: [{ code: "trustline_ok" }, { code: "sender_funded" }] };
  const r1 = await verdictReceipt(result, "mainnet");
  const r2 = await verdictReceipt(result, "mainnet");
  assert.equal(r1.digest, r2.digest);
  assert.match(r1.digest, /^[0-9a-f]{64}$/);
  const tampered = await verdictReceipt({ ...result, status: "WILL_FAIL" }, "mainnet");
  assert.notEqual(tampered.digest, r1.digest);
});

test("gatecheckOne attaches fee estimate + receipt (mock Horizon)", async () => {
  const fetchFn = async (url) => {
    const body = url.includes("/fee_stats")
      ? { fee_charged: { mode: "100", p90: "200" } }
      : url.includes("/ledgers")
        ? { _embedded: { records: [{ sequence: 100, closed_at: new Date().toISOString(), base_reserve_in_stroops: 5000000 }] } }
        : (() => { const id = url.split("/accounts/")[1]; const body = destAcct();
            return { ...body, id, flags: { auth_required: false, auth_revocable: false, auth_immutable: false, auth_clawback_enabled: false },
              ...(id === USDC ? { subentry_count: 0,
                balances: body.balances.filter((b) => b.asset_type === "native") } : {}) }; })();
    return { status: 200, ok: true, json: async () => body };
  };
  const r = await gatecheckOne(pay(), new HorizonClient("mainnet", fetchFn));
  assert.equal(r.status, "GO");
  assert.equal(r.feeEstimate.p90Stroops, 200);
  assert.match(r.receipt.digest, /^[0-9a-f]{64}$/);
  assert.equal(r.receipt.payment.source, SRC);
});
