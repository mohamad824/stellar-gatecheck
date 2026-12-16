// P0 regression tests: every critical/high audit finding in
// docs/p0-audit.md has a failing-before / passing-after test here.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as SDK from "@stellar/stellar-sdk";
import { HorizonClient, gatecheckOne, evaluatePayment, KNOWN_ISSUERS } from "../src/core.js";
import { buildRepairPlan, buildRepairPlanFresh } from "../src/repair.js";
import { buildStepXdr, decodeXdrSummary, wrapFeeBump } from "../src/xdr.js";
import { claimantReadiness, auditClaimable } from "../src/claimable.js";
import { createTracker, markSubmitted, refreshTracker, trackerSummary } from "../src/tracking.js";

const DEST = "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H";
const SRC = "GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH";
const USDC = KNOWN_ISSUERS.USDC.issuer;
const jsonRes = (status, body) => ({ status, ok: status >= 200 && status < 300, json: async () => body });
const acctBody = { id: DEST, sequence: "7", subentry_count: 1, num_sponsoring: 0, num_sponsored: 0,
  flags: { auth_required: false, auth_revocable: false, auth_immutable: false, auth_clawback_enabled: false }, data: {}, balances: [
    { asset_type: "native", balance: "100.0000000", selling_liabilities: "0.0000000", buying_liabilities: "0.0000000" },
    { asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: USDC, balance: "500.0000000",
      limit: "1000.0000000", buying_liabilities: "0.0000000", selling_liabilities: "0.0000000", is_authorized: true }] };
const pay = (over = {}) => ({ destination: DEST, amount: "5", assetCode: "USDC", assetIssuer: USDC, memo: "", ...over });
function client(over = {}) {
  return new HorizonClient("mainnet", async (url) => {
    if (url.includes("/ledgers")) return over.ledgers ? over.ledgers() :
      jsonRes(200, { _embedded: { records: [{ sequence: 100, closed_at: new Date().toISOString(), base_reserve_in_stroops: 5000000 }] } });
    if (url.includes("/fee_stats")) return over.fee ? over.fee() : jsonRes(200, { fee_charged: { mode: "100", p90: "100" } });
    if (url.includes("/accounts/")) { const id = url.split("/accounts/")[1];
    return jsonRes(200, { ...acctBody, id,
      ...(id === USDC ? { subentry_count: 0,
        balances: acctBody.balances.filter((b) => b.asset_type === "native") } : {}) }); }
    return jsonRes(404, {});
  });
}

test("P0-2: baseReserve/ledger unreadable -> RISKY, never GO (native + source)", async () => {
  const r = await gatecheckOne({ destination: DEST, amount: "5", assetCode: "XLM", source: SRC },
    client({ ledgers: () => { throw new Error("down"); } }));
  assert.equal(r.status, "RISKY");
  assert.ok(r.findings.some((f) => f.code === "base_reserve_unavailable" && f.uncertainty === "INSUFFICIENT_DATA"));
  assert.ok(r.findings.some((f) => f.code === "ledger_unavailable"));
  assert.equal(r.provenance.freshness.state, "INSUFFICIENT_DATA");
});

test("P0-2: fee estimate unreadable with source -> RISKY, no assumed 100 stroops", async () => {
  const r = await gatecheckOne(pay({ source: SRC }), client({ fee: () => { throw new Error("down"); } }));
  assert.equal(r.status, "RISKY");
  assert.ok(r.findings.some((f) => f.code === "fee_estimate_unavailable"));
  assert.equal(r.feeEstimate, undefined);
});

test("P0-2: stale ledger -> RISKY stale_ledger_data", async () => {
  const old = new Date(Date.now() - 3600_000).toISOString();
  const r = await gatecheckOne(pay(), client({
    ledgers: () => jsonRes(200, { _embedded: { records: [{ sequence: 100, closed_at: old, base_reserve_in_stroops: 5000000 }] } }) }));
  assert.equal(r.status, "RISKY");
  assert.ok(r.findings.some((f) => f.code === "stale_ledger_data" && f.uncertainty === "STALE"));
  assert.equal(r.provenance.freshness.state, "STALE");
});

test("P0-3: snapshot span across ledgers is recorded; wide span downgrades GO", async () => {
  let seq = 100;
  const wide = client({ ledgers: () => jsonRes(200, { _embedded: { records: [
    { sequence: seq += 10, closed_at: new Date().toISOString(), base_reserve_in_stroops: 5000000 }] } }) });
  const r = await gatecheckOne(pay(), wide);
  assert.equal(r.status, "RISKY");
  assert.ok(r.findings.some((f) => f.code === "snapshot_inconsistent"));
  assert.ok(r.provenance.snapshot.spanLedgers > 2);
  const ok = await gatecheckOne(pay(), client());
  assert.equal(ok.status, "GO");
  assert.equal(ok.provenance.snapshot.consistent, true);
  assert.equal(ok.provenance.freshness.state, "FRESH");
});

test("P0-4: repair refuses stale verdict; buildRepairPlanFresh revalidates", async () => {
  const stale = { status: "WILL_FAIL", input: pay(), checkedAt: new Date(Date.now() - 3600_000).toISOString(),
    findings: [{ severity: "fail", code: "op_no_trust", message: "", fix: "", source: "t" }],
    provenance: { ledgerSequence: 1, freshness: { state: "STALE" } },
    context: { account: acctBody, baseReserve: 0.5, network: "mainnet" } };
  const refused = buildRepairPlan(stale, {});
  assert.equal(refused.status, "WILL_FAIL_NO_REPAIR");
  assert.ok(refused.blockers.some((b) => /stale/i.test(b)));
  // Fresh revalidation: destination now has the trustline -> GO, no steps.
  const plan = await buildRepairPlanFresh(stale, client(), {});
  assert.equal(plan.status, "GO");
  assert.equal(plan.revalidation.previousStatus, "WILL_FAIL");
  assert.equal(plan.revalidation.freshStatus, "GO");
});

test("P0-5: XDR round-trip, custom URL passphrase, split memo preserved", async () => {
  const step = { kind: "split_payment", signer: SRC,
    params: { tranches: ["2.5000000", "2.5000000"], assetCode: "USDC", assetIssuer: USDC, destination: DEST, memo: "invoice-42" } };
  const xdr = await buildStepXdr(step, pay({ memo: "invoice-42", source: SRC }), client(), SDK);
  const summary = decodeXdrSummary(xdr, SDK, "mainnet");
  assert.equal(summary.memo, "invoice-42");
  assert.equal(summary.source, SRC);
  // Custom Horizon URL without passphrase: refuse, never silent PUBLIC.
  const custom = new HorizonClient("https://horizon.example.com", async () => jsonRes(200, acctBody));
  await assert.rejects(() => buildStepXdr(step, pay({ source: SRC }), custom, SDK), /refusing to default to PUBLIC/);
  assert.throws(() => decodeXdrSummary(xdr, SDK, "https://horizon.example.com"), /refusing to default/);
  assert.throws(() => wrapFeeBump(xdr, SRC, SDK, "https://horizon.example.com"), /refusing to default/);
});

test("P0-6: claimable readiness exact at 1-stroop boundary", () => {
  const bal = { asset: `USDC:${USDC}`, amount: "0.2000000" };
  const acct = (limit, balance) => ({ balances: [{ asset_code: "USDC", asset_issuer: USDC,
    limit, balance, buying_liabilities: "0.0000000", is_authorized: true }] });
  assert.equal(claimantReadiness(bal, acct("0.3000000", "0.1000000")).state, "ready");
  assert.equal(claimantReadiness(bal, acct("0.2999999", "0.1000000")).state, "blocked");
  assert.deepEqual(claimantReadiness(bal, acct("0.2999999", "0.1000000")).blockers, ["op_line_full"]);
});

test("P0-6: readiness checks ALL claimant addresses, not first 100", async () => {
  const kp = () => SDK.Keypair.random().publicKey();
  const records = Array.from({ length: 60 }, (_, i) => ({
    id: String(i).padStart(64, "0"), asset: "native", amount: "1.0000000", sponsor: SRC,
    flags: { clawback_enabled: false }, last_modified_time: new Date().toISOString(),
    claimants: [{ destination: kp(), predicate: { unconditional: true } },
                { destination: kp(), predicate: { unconditional: true } }] }));
  let accountCalls = 0;
  const fake = { network: "mainnet", base: "mock://x",
    account: async () => { accountCalls++; return acctBody; },
    latestLedger: async () => ({ sequence: 100, closedAt: new Date().toISOString(), baseReserveInStroops: 5000000 }),
    listClaimableBalances: async () => ({ records, truncated: false }) };
  const audit = await auditClaimable(fake, { sponsor: SRC, limit: 200 });
  assert.equal(audit.readinessChecked, 120);
  assert.equal(accountCalls, 120);
  assert.equal(audit.readinessComplete, true);
});

test("P0-7: tracking overwrite refused, mismatch not confirmed, empty not allConfirmed", async () => {
  const plan = { status: "GO_AFTER_REPAIR", steps: [
    { id: "payment-1", kind: "payment", signerRole: "sender", signer: SRC, reserveLockedXlm: "0", params: {} }] };
  const tracker = createTracker(plan);
  markSubmitted(tracker, "payment-1", "a".repeat(64));
  markSubmitted(tracker, "payment-1", "a".repeat(64)); // idempotent
  assert.throws(() => markSubmitted(tracker, "payment-1", "b".repeat(64)), /refusing to overwrite/);
  assert.equal(trackerSummary(createTracker({ status: "GO", steps: [] })).allConfirmed, false);
  // Successful tx with wrong operation type -> mismatch, not confirmed.
  const wrongOps = { network: "mainnet", base: "mock://x",
    account: async () => acctBody,
    get: async (path) => path.includes("/operations")
      ? { _embedded: { records: [{ type: "change_trust" }] } }
      : { successful: true, ledger: 101, created_at: new Date().toISOString(), fee_charged: "100" } };
  await refreshTracker(tracker, wrongOps);
  assert.equal(tracker.steps[0].status, "mismatch");
  assert.equal(trackerSummary(tracker).allConfirmed, false);
  // Matching operation -> confirmed.
  const tracker2 = createTracker(plan);
  markSubmitted(tracker2, "payment-1", "c".repeat(64));
  const rightOps = { ...wrongOps, get: async (path) => path.includes("/operations")
    ? { _embedded: { records: [{ type: "payment" }] } }
    : { successful: true, ledger: 101, created_at: new Date().toISOString(), fee_charged: "100" } };
  await refreshTracker(tracker2, rightOps);
  assert.equal(tracker2.steps[0].status, "confirmed");
  assert.equal(tracker2.steps[0].verification, "operation_matched");
  assert.equal(trackerSummary(tracker2).allConfirmed, true);
  // Operations unreadable -> stays submitted/unverified by default.
  const tracker3 = createTracker(plan);
  markSubmitted(tracker3, "payment-1", "d".repeat(64));
  const noOps = { ...wrongOps, get: async (path) => {
    if (path.includes("/operations")) throw new Error("down");
    return { successful: true, ledger: 101, created_at: new Date().toISOString(), fee_charged: "100" }; } };
  await refreshTracker(tracker3, noOps);
  assert.equal(tracker3.steps[0].status, "submitted");
  assert.equal(tracker3.steps[0].verification, "unverified");
});

test("P0-2: evaluatePayment direct ctx without fee/reserve data cannot GO with source", () => {
  const r = evaluatePayment(pay({ source: SRC }),
    { account: acctBody, sourceAccount: acctBody, network: "mainnet", checkedAt: new Date().toISOString() });
  assert.equal(r.status, "RISKY");
  assert.ok(r.findings.some((f) => f.code === "fee_estimate_unavailable"));
  assert.ok(r.findings.some((f) => f.code === "base_reserve_unavailable"));
});
