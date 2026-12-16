import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluatePayment, aggregateBatchCapacity, KNOWN_ISSUERS } from "../src/core.js";
import { buildRepairPlan, buildBatchRepairPlan, repairManifestCsv, repairReceipt } from "../src/repair.js";

const DEST = "GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH";
const SRC = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const ISSUER = KNOWN_ISSUERS.USDC.issuer;
const acct = (balances, extra = {}) => ({ id: DEST, balances,
  subentry_count: balances.filter((b) => b.asset_type !== "native").length,
  num_sponsoring: 0, num_sponsored: 0, data: {}, ...extra });
const nativeBal = { asset_type: "native", balance: "10.0000000" };
function verdict(input, ctx) {
  if (input.source && !("sourceAccount" in ctx))
    ctx = { ...ctx, sourceAccount: { id: input.source, account_id: input.source,
      balances: [{ asset_type: "native", balance: "100.0000000", selling_liabilities: "0.0000000" }],
      subentry_count: 0, num_sponsoring: 0, num_sponsored: 0, data: {} } };
  const r = evaluatePayment(input, { baseReserve: 0.5, network: "testnet", freshness: { state: "FRESH", ageSeconds: 0, maxAgeSeconds: 60 }, ...ctx });
  r.context = { account: ctx.account, sourceAccount: ctx.sourceAccount, baseReserve: 0.5, network: "testnet" };
  return r;
}

test("no trustline -> recipient changeTrust + sender claimable alternative, BLOCKED_ON_RECIPIENT", () => {
  const r = verdict({ destination: DEST, amount: "25", assetCode: "USDC", assetIssuer: ISSUER, source: SRC },
    { account: acct([nativeBal]), issuerAccount: acct([nativeBal], { id: ISSUER, flags: { auth_required: false, auth_revocable: false, auth_immutable: false, auth_clawback_enabled: false } }) });
  const p = buildRepairPlan(r);
  assert.equal(p.status, "BLOCKED_ON_RECIPIENT");
  assert.ok(p.steps.some((s) => s.kind === "change_trust" && s.signerRole === "recipient"));
  assert.ok(p.steps.some((s) => s.kind === "claimable_fallback" && s.reserveLockedXlm === "1.0000000"));
});

test("preferClaimable -> sender claimable first with recovery window", () => {
  const r = verdict({ destination: DEST, amount: "25", assetCode: "USDC", assetIssuer: ISSUER, source: SRC },
    { account: acct([nativeBal]), issuerAccount: acct([nativeBal], { id: ISSUER, flags: { auth_required: false, auth_revocable: false, auth_immutable: false, auth_clawback_enabled: false } }) });
  const p = buildRepairPlan(r, { preferClaimable: true, claimableWindowDays: 7 });
  assert.equal(p.steps[0].kind, "claimable_fallback");
  assert.equal(p.steps[0].params.windowDays, 7);
  assert.ok(p.steps.some((s) => s.kind === "claim_balance"));
});

test("line full -> exact raise limit + split tranches bounded by remaining", () => {
  const tl = { asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: ISSUER, balance: "5.0000000", limit: "10.0000000", buying_liabilities: "0.0000000", is_authorized: true };
  const r = verdict({ destination: DEST, amount: "7", assetCode: "USDC", assetIssuer: ISSUER, source: SRC },
    { account: acct([nativeBal, tl]), issuerAccount: acct([nativeBal], { id: ISSUER, flags: { auth_required: false, auth_revocable: false, auth_immutable: false, auth_clawback_enabled: false } }) });
  const p = buildRepairPlan(r);
  const raise = p.steps.find((s) => s.kind === "raise_limit");
  assert.equal(raise.params.exactLimit, "12.0000000");
  const split = p.steps.find((s) => s.kind === "split_payment");
  assert.deepEqual(split.params.tranches, ["5.0000000", "2.0000000"]);
});

test("no destination non-native -> sponsored create co-sign; native -> create account", () => {
  const r = verdict({ destination: DEST, amount: "25", assetCode: "USDC", assetIssuer: ISSUER, source: SRC }, { account: null });
  const p = buildRepairPlan(r);
  assert.ok(p.steps.some((s) => s.kind === "sponsored_create_trustline" && s.reserveLockedXlm === "1.5000000"));
  const rn = verdict({ destination: DEST, amount: "0.5", assetCode: "XLM", assetIssuer: "", source: SRC }, { account: null });
  const pn = buildRepairPlan(rn);
  assert.equal(pn.steps[0].kind, "create_account");
  assert.equal(pn.steps[0].params.startingBalance, "1.0000000");
  assert.equal(pn.status, "GO_AFTER_REPAIR");
});

test("unauthorized -> BLOCKED_ON_ISSUER with authorize step", () => {
  const tl = { asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: ISSUER, balance: "0.0000000", limit: "100.0000000", buying_liabilities: "0.0000000", is_authorized: false };
  const r = verdict({ destination: DEST, amount: "7", assetCode: "USDC", assetIssuer: ISSUER, source: SRC },
    { account: acct([nativeBal, tl]), issuerAccount: acct([nativeBal], { id: ISSUER, flags: { auth_required: true, auth_revocable: false, auth_immutable: false, auth_clawback_enabled: false } }) });
  const p = buildRepairPlan(r);
  assert.equal(p.status, "BLOCKED_ON_ISSUER");
  assert.ok(p.steps.some((s) => s.kind === "issuer_authorize" && s.signer === ISSUER));
});

test("memo required without correction -> no invented memo, blocker; with correction -> sender step", () => {
  const a = acct([nativeBal], { data: { "config.memo_required": Buffer.from("1").toString("base64") } });
  const r = verdict({ destination: DEST, amount: "5", assetCode: "XLM", assetIssuer: "", source: SRC }, { account: a });
  assert.equal(r.status, "WILL_FAIL");
  const p = buildRepairPlan(r);
  assert.ok(p.blockers.some((b) => b.includes("cannot invent")));
  assert.ok(!p.steps.some((s) => s.kind === "memo_correction"));
  const p2 = buildRepairPlan(r, { correctedMemo: "INV-42" });
  assert.ok(p2.steps.some((s) => s.kind === "memo_correction" && s.params.memo === "INV-42"));
  assert.equal(p2.status, "GO_AFTER_REPAIR");
});

test("look-alike -> replace issuer before/after", () => {
  const fake = "GAVU7F5JQFKGWNJXAEML466TBS6J6APVWRWOVN5KWOTPBPMRFJF2NX5Y";
  const tl = { asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: fake, balance: "0.0000000", limit: "100.0000000", buying_liabilities: "0.0000000", is_authorized: true };
  const r = verdict({ destination: DEST, amount: "7", assetCode: "USDC", assetIssuer: fake, source: SRC },
    { account: acct([nativeBal, tl]), issuerAccount: acct([nativeBal], { id: ISSUER, flags: { auth_required: false, auth_revocable: false, auth_immutable: false, auth_clawback_enabled: false } }) });
  const p = buildRepairPlan(r);
  const s = p.steps.find((x) => x.kind === "replace_issuer");
  assert.equal(s.params.beforeIssuer, fake);
  assert.equal(s.params.afterIssuer, ISSUER);
});

test("invalid input -> WILL_FAIL_NO_REPAIR, no steps", () => {
  const r = verdict({ destination: "GINVALID", amount: "5", assetCode: "XLM", assetIssuer: "" }, { account: null });
  const p = buildRepairPlan(r);
  assert.equal(p.status, "WILL_FAIL_NO_REPAIR");
  assert.equal(p.steps.length, 0);
});

test("aggregate capacity: 4+4 into remaining 5 -> second row WILL_FAIL", () => {
  const tl = { asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: ISSUER, balance: "5.0000000", limit: "10.0000000", buying_liabilities: "0.0000000", is_authorized: true };
  const mk = () => verdict({ destination: DEST, amount: "4", assetCode: "USDC", assetIssuer: ISSUER },
    { account: acct([nativeBal, tl]), issuerAccount: acct([nativeBal], { id: ISSUER, flags: { auth_required: false, auth_revocable: false, auth_immutable: false, auth_clawback_enabled: false } }) });
  const rows = [mk(), mk()];
  assert.equal(rows[0].status, "GO"); assert.equal(rows[1].status, "GO");
  aggregateBatchCapacity(rows);
  assert.equal(rows[0].status, "GO");
  assert.equal(rows[1].status, "WILL_FAIL");
  assert.ok(rows[1].findings.some((f) => f.code === "aggregate_op_line_full"));
});

test("batch dedupe + grouping + manifest + receipt", async () => {
  const mk = () => verdict({ destination: DEST, amount: "25", assetCode: "USDC", assetIssuer: ISSUER, source: SRC },
    { account: acct([nativeBal]), issuerAccount: acct([nativeBal], { id: ISSUER, flags: { auth_required: false, auth_revocable: false, auth_immutable: false, auth_clawback_enabled: false } }) });
  const batch = buildBatchRepairPlan([mk(), mk()]);
  assert.ok(batch.dedupedSteps >= 1);
  assert.ok(batch.groupedBySigner.recipient.length >= 1);
  assert.ok(repairManifestCsv(batch).includes("change_trust"));
  const receipt = await repairReceipt(batch.plans[0], "testnet");
  assert.match(receipt.digest, /^[0-9a-f]{64}$/);
});
