// rc.3 audit fixes, core/provider/SDP/FP group:
// (1) reserveUnits = 0 is a legitimate fully-sponsored account;
// (2) aggregateBatchCapacity is sequential — WILL_FAIL rows consume 0;
// (3) input amounts "5."/"+5" canonicalize via a separate input
//     parser; exponent accepted exactly since v2.1.6 (see
//     test/v216-heldout6-fixes.test.mjs); provider parser strict;
// (4) fee severity: below the 100-stroop minimum fails, below p90 is
//     RISKY fee_headroom_below_p90;
// (5) SDP: ERROR/unknown gate holds, exact hold share, duplicate
//     wallet+amount warning/hold, strict-boolean review;
// (6) provider: broken fee envelope is malformed RISKY, pagination
//     next-link anti-traversal, HTTP status on the final error,
//     honest failover provenance per verdict.
import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluatePayment, gatecheckOne, aggregateBatchCapacity,
  flagDuplicatePayments, parseInputAmountStroops, canonicalInputAmount,
  toStroops, sep7PayLink, KNOWN_ISSUERS } from "../src/core.js";
import { HorizonProvider, RpcProvider, FailoverProvider, ProviderError,
  validateFeeEstimate, normalizeProviderError, paginatePages }
  from "../src/provider.js";
import { simulateBatch, aggregateTotals, duplicateGroups }
  from "../src/batch-optimizer.js";
import { parseSdpCsv, sdpRowsToPayments, sdpGate, sdpMiddlewareDecision,
  runSdpWorkflow, SDP_POLICIES } from "../src/sdp.js";
import { createAgentRiskPolicy, evaluateAgentPolicy } from "../src/policy.js";
import { buildRepairPlan } from "../src/repair.js";

const USDC = KNOWN_ISSUERS.USDC.issuer;
const DEST = "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H";
const SRC = "GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH";
const FLAGS = { auth_required: false, auth_revocable: false,
  auth_immutable: false, auth_clawback_enabled: false };
const native = (balance, over = {}) => ({ asset_type: "native", balance,
  buying_liabilities: "0.0000000", selling_liabilities: "0.0000000", ...over });
const tl = (over = {}) => ({ asset_type: "credit_alphanum4", asset_code: "USDC",
  asset_issuer: USDC, balance: "100.0000000", limit: "1000.0000000",
  buying_liabilities: "0.0000000", selling_liabilities: "0.0000000", is_authorized: true, ...over });
const acct = (id, balances, over = {}) => ({ id, account_id: id, balances,
  subentry_count: 1, num_sponsoring: 0, num_sponsored: 0, data: {},
  flags: { ...FLAGS }, ...over });
const ctx = (account, extra = {}) => ({ account,
  issuerAccount: acct(USDC, [native("100.0000000")]),
  baseReserve: 0.5, baseReserveStroops: 5000000, feeStroops: 100,
  network: "mainnet", freshness: { state: "FRESH", ageSeconds: 0, maxAgeSeconds: 60 },
  checkedAt: "2026-12-16T00:00:00Z", ...extra });
const pay = (over = {}) => ({ destination: DEST, amount: "25",
  assetCode: "USDC", assetIssuer: USDC, memo: "", source: SRC, ...over });
const codes = (r) => r.findings.map((f) => f.code);
const goFor = (payment, status = "GO", findings = []) => ({
  status, findings, checkedAt: new Date().toISOString(),
  input: { destination: payment.destination, amount: payment.amount,
    assetCode: payment.assetCode || "XLM",
    assetIssuer: payment.assetIssuer || "", source: payment.source || "" },
  provenance: { ledgerSequence: 7, checkedAt: new Date().toISOString(),
    network: payment.network || "mainnet" } });
const GO = goFor({ destination: DEST, amount: "10", assetCode: "XLM" });

// --- (1) reserveUnits = 0 fully sponsored -----------------------------
test("rc3-1: fully sponsored destination (units=0) is not malformed", () => {
  // 2 + 1 subentry - 3 sponsored = 0 units -> minimum reserve 0.
  const dest = acct(DEST, [native("0.1000000")],
    { subentry_count: 1, num_sponsored: 3 });
  const r = evaluatePayment(
    { destination: DEST, amount: "5", assetCode: "XLM", assetIssuer: "", memo: "" },
    ctx(dest));
  assert.equal(r.status, "GO");
  assert.ok(!codes(r).includes("provider_data_malformed"));
  assert.ok(!codes(r).includes("destination_below_min_reserve"));
  assert.match(r.findings.find((f) => f.code === "native_payment").message,
    /minimum reserve 0\.0000000 XLM/);
});

test("rc3-1: fully sponsored sender spends its whole balance; negative units malformed", () => {
  const src = acct(SRC, [native("1.0000100")],
    { subentry_count: 0, num_sponsored: 2 }); // units 0, reserve 0
  const dest = acct(DEST, [native("5.0000000")]);
  const r = evaluatePayment(
    { destination: DEST, amount: "1", assetCode: "XLM", assetIssuer: "",
      memo: "", source: SRC },
    ctx(dest, { sourceAccount: src, feeStroops: 100 }));
  assert.equal(r.status, "GO"); // 1 + 100 stroops exactly = balance
  const bad = evaluatePayment(
    { destination: DEST, amount: "1", assetCode: "XLM", assetIssuer: "", memo: "" },
    ctx(acct(DEST, [native("5.0000000")], { subentry_count: 0, num_sponsored: 3 })));
  assert.equal(bad.status, "RISKY"); // units -1 impossible on-chain
  assert.ok(codes(bad).includes("provider_data_malformed"));
});

test("rc3-1: batch-optimizer reserve formula: units=0 spendable, negative unknown", () => {
  const row = (srcOver, amount = "5") => ({ status: "GO", findings: [],
    input: { destination: DEST, amount, assetCode: "XLM", assetIssuer: "",
      memo: "", source: SRC },
    feeEstimate: { modeStroops: 100, p90Stroops: 100 },
    context: { baseReserveStroops: 5000000, feeStroops: 100,
      account: acct(DEST, [native("10.0000000")]),
      sourceAccount: acct(SRC, [native("6.0000000")], srcOver) } });
  const sponsored = row({ subentry_count: 0, num_sponsored: 2 });
  assert.equal(simulateBatch([sponsored]).rows[0].outcome, "expected_success");
  const totals = aggregateTotals([sponsored]);
  assert.equal(totals.bySenderAsset[0].capacity, "6.0000000"); // no reserve held
  assert.equal(totals.bySenderAsset[0].fitsAggregate, true);
  // Negative units: spendable unknown -> uncertain, never inflated.
  const negative = row({ subentry_count: 0, num_sponsored: 3 }, "5.4");
  const sim = simulateBatch([negative]);
  assert.equal(sim.rows[0].outcome, "uncertain");
  assert.ok(sim.rows[0].codes.includes("reserve_unknown"));
  assert.equal(aggregateTotals([negative]).bySenderAsset[0].capacity, null);
  // String counts must not concatenate into a giant reserve.
  const stringy = row({ subentry_count: "1", num_sponsored: 0 });
  assert.equal(aggregateTotals([stringy]).bySenderAsset[0].capacity, null);
});

// --- (2) aggregateBatchCapacity sequential (B08) ----------------------
const aggRow = (amount, status = "GO", over = {}) => ({ status,
  findings: status === "WILL_FAIL"
    ? [{ severity: "fail", code: "memo_required_missing" }] : [],
  checkedAt: "2026-12-16T00:00:00Z",
  input: { destination: DEST, amount, assetCode: "USDC",
    assetIssuer: USDC, memo: "", source: SRC },
  context: { baseReserveStroops: 5000000, feeStroops: 100,
    account: acct(DEST, [native("10.0000000"),
      tl({ balance: "0.0000000", limit: over.destLimit ?? "10.0000000" })]),
    sourceAccount: acct(SRC, [native("100.0000000"),
      tl({ balance: over.srcBalance ?? "1000.0000000", limit: "1000.0000000" })]) } });

test("rc3-2 B08: WILL_FAIL row consumes zero destination capacity", () => {
  const rows = aggregateBatchCapacity(
    [aggRow("8", "WILL_FAIL"), aggRow("8"), aggRow("8")]);
  assert.deepEqual(rows.map((r) => r.status),
    ["WILL_FAIL", "GO", "WILL_FAIL"]);
  assert.ok(codes(rows[2]).includes("aggregate_op_line_full"));
});

test("rc3-2 B08: aggregate-failed row consumes zero; later smaller row fits", () => {
  const rows = aggregateBatchCapacity([aggRow("6"), aggRow("6"), aggRow("4")]);
  assert.deepEqual(rows.map((r) => r.status), ["GO", "WILL_FAIL", "GO"]);
});

test("rc3-2 B08: sender pool sequential; cross-pool failure consumes neither", () => {
  const srcRows = aggregateBatchCapacity(
    [aggRow("6", "GO", { destLimit: "1000.0000000", srcBalance: "10.0000000" }),
     aggRow("6", "GO", { destLimit: "1000.0000000", srcBalance: "10.0000000" }),
     aggRow("4", "GO", { destLimit: "1000.0000000", srcBalance: "10.0000000" })]);
  assert.deepEqual(srcRows.map((r) => r.status), ["GO", "WILL_FAIL", "GO"]);
  assert.ok(codes(srcRows[1]).includes("aggregate_op_underfunded"));
  // Row 2 fails destination (6+6 > 10) but would fit sender (cap 10):
  // it must consume from NEITHER pool, so row 3 (6+4 = 10 both) fits.
  const cross = aggregateBatchCapacity(
    [aggRow("6", "GO", { srcBalance: "10.0000000" }),
     aggRow("6", "GO", { srcBalance: "10.0000000" }),
     aggRow("4", "GO", { srcBalance: "10.0000000" })]);
  assert.deepEqual(cross.map((r) => r.status), ["GO", "WILL_FAIL", "GO"]);
});

// --- (3) amount input canonicalization --------------------------------
test("rc3-3: input parser accepts 5./+5 and exact exponent; provider parser strict", () => {
  for (const [input, stroops] of [["5.", 50000000n], ["+5", 50000000n],
      ["+5.", 50000000n], ["+.5", 5000000n], [".5", 5000000n],
      ["5.50", 55000000n], [" 5 ", 50000000n]])
    assert.equal(parseInputAmountStroops(input), stroops, input);
  for (const bad of ["-5", "5,000", "+", ".", "5..0", "",
      "5.00000001", "0x10", "1e-8", "1e1000000"])
    assert.equal(parseInputAmountStroops(bad), null, bad);
  assert.equal(canonicalInputAmount("5."), "5");
  assert.equal(canonicalInputAmount("+5.50"), "5.5");
  assert.equal(canonicalInputAmount(".5"), "0.5");
  assert.equal(canonicalInputAmount("10.0000000"), "10");
  assert.equal(canonicalInputAmount("1e3"), "1000");
  // Provider-data parser is NOT loosened.
  assert.equal(toStroops("5."), null);
  assert.equal(toStroops("+5"), null);
  assert.equal(validateFeeEstimate("+100", "200", "x").malformed, true);
});

test("rc3-3: verdict canonicalizes amount incl. exponent; provider balance 5. malformed", () => {
  const dest = acct(DEST, [native("10.0000000"), tl()]);
  const src = acct(SRC, [native("10.0000000"), tl()]);
  for (const [amount, canonical] of [["5.", "5"], ["+5", "5"], ["+5.50", "5.5"]]) {
    const r = evaluatePayment(pay({ amount }), ctx(dest, { sourceAccount: src }));
    assert.equal(r.status, "GO", amount);
    assert.equal(r.input.amount, canonical);
  }
  const exp = evaluatePayment(pay({ amount: "2.5e1" }),
    ctx(dest, { sourceAccount: src }));
  assert.equal(exp.status, "GO");
  assert.equal(exp.input.amount, "25");
  const subStroop = evaluatePayment(pay({ amount: "1e-8" }),
    ctx(dest, { sourceAccount: src }));
  assert.equal(subStroop.status, "WILL_FAIL");
  assert.ok(codes(subStroop).includes("invalid_amount"));
  // A provider trustline balance spelled "5." is malformed data.
  const badDest = acct(DEST, [native("10.0000000"), tl({ balance: "5." })]);
  const bad = evaluatePayment(pay(), ctx(badDest, { sourceAccount: src }));
  assert.equal(bad.status, "RISKY");
  assert.ok(codes(bad).includes("provider_data_malformed"));
  // SEP-7 carries the canonical amount.
  assert.match(sep7PayLink(pay({ amount: "+5." })), /amount=5(&|$)/);
});

test("rc3-3: duplicate/aggregate/policy/repair consumers share the input parser", () => {
  const dupRows = [aggRow("5."), aggRow("+5.0")];
  flagDuplicatePayments(dupRows);
  assert.equal(dupRows[1].status, "RISKY");
  assert.ok(codes(dupRows[1]).includes("duplicate_payment"));
  const agg = aggregateBatchCapacity([aggRow("5."), aggRow("+6")]);
  assert.equal(agg[1].status, "WILL_FAIL"); // 5 + 6 > capacity 10
  assert.equal(duplicateGroups([aggRow("5."), aggRow("+5")]).length, 1);
  const policy = createAgentRiskPolicy({ id: "a", network: "mainnet",
    recipientAllowlist: [DEST], allowedAssets: [{ code: "USDC", issuer: USDC }],
    spendingLimits: [{ asset: { code: "USDC", issuer: USDC },
      perTransaction: "100.", daily: "+500" }] });
  const decision = evaluateAgentPolicy(policy,
    { destination: DEST, amount: "+40.", assetCode: "USDC",
      assetIssuer: USDC, network: "mainnet" },
    { spentToday: "100", window: "2026-12-16" });
  assert.equal(decision.decision, "ALLOW");
  const denied = evaluateAgentPolicy(policy,
    { destination: DEST, amount: "4e1", assetCode: "USDC",
      assetIssuer: USDC, network: "mainnet" },
    { spentToday: "100", window: "2026-12-16" });
  assert.equal(denied.decision, "DENY");
  // Repair step params carry the canonical amount.
  const noTrust = evaluatePayment(pay({ amount: "+5." }),
    ctx(acct(DEST, [native("10.0000000")]), { sourceAccount: acct(SRC, [native("10.0000000"), tl()]) }));
  const plan = buildRepairPlan({ ...noTrust,
    context: { baseReserveStroops: 5000000 } });
  const paymentStep = plan.steps.find((s) => s.kind === "payment");
  assert.equal(paymentStep.params.amount, "5");
});

// --- (4) fee severity ---------------------------------------------------
test("rc3-4: asset payment fee headroom: <100 fail, [100,p90) RISKY, >=p90 GO", () => {
  const dest = acct(DEST, [native("10.0000000"), tl()]);
  // subentry 1 -> reserve 1.5; spendable = balance - 1.5.
  const srcWith = (balance) => acct(SRC, [native(balance), tl()]);
  const run = (balance, feeStroops) => evaluatePayment(pay(),
    ctx(dest, { sourceAccount: srcWith(balance), feeStroops }));
  const broke = run("1.5000099", 10000); // spendable 99 stroops
  assert.equal(broke.status, "WILL_FAIL");
  assert.ok(codes(broke).includes("sender_fee_underfunded"));
  const tight = run("1.5000100", 10000); // spendable exactly 100 < p90
  assert.equal(tight.status, "RISKY");
  assert.ok(codes(tight).includes("fee_headroom_below_p90"));
  assert.ok(!codes(tight).includes("sender_fee_underfunded"));
  const comfy = run("1.5010000", 10000); // spendable 10000 = p90
  assert.equal(comfy.status, "GO");
});

test("rc3-4: native amount+fee: below amount+min fail, below amount+p90 RISKY", () => {
  const dest = acct(DEST, [native("10.0000000")]);
  const src = acct(SRC, [native("3.0000000")]); // reserve 1.5, spendable 1.5
  const run = (amount, feeStroops) => evaluatePayment(
    { destination: DEST, amount, assetCode: "XLM", assetIssuer: "",
      memo: "", source: SRC },
    ctx(dest, { sourceAccount: src, feeStroops }));
  assert.equal(run("1.4999900", 100).status, "GO"); // exact min-fee fit
  const tight = run("1.4999900", 10000); // fits min, not p90
  assert.equal(tight.status, "RISKY");
  assert.ok(codes(tight).includes("fee_headroom_below_p90"));
  const over = run("1.4999901", 10000); // amount + min fee > spendable
  assert.equal(over.status, "WILL_FAIL");
  assert.ok(codes(over).includes("op_underfunded"));
});

// --- (5) SDP ------------------------------------------------------------
const sdpEntries = (csv) => sdpRowsToPayments(parseSdpCsv(csv),
  { assetCode: "XLM" });

test("rc3-5 S1: SDP ERROR / missing / unknown verdict holds, never warns through", () => {
  const entries = sdpEntries(
    `id,amount,paymentID,walletAddress\n1,10,p1,${DEST}\n2,10,p2,${SRC}\n`);
  for (const bad of [{ status: "ERROR", findings: [] }, null, undefined,
      { status: "MAYBE", findings: [] }, { findings: [] }]) {
    const gate = sdpGate(entries, [GO, bad]);
    assert.match(gate.rows[1].gate, /^HOLD_/, JSON.stringify(bad));
    assert.equal(gate.decision, "HOLD_DO_NOT_APPROVE_YET");
    // ERROR/missing/unknown verdicts hard-block every policy, even
    // warn_only with a filtered payable list: the row was never
    // checked, so the pipeline must stop and re-check, not proceed.
    assert.equal(sdpMiddlewareDecision(gate, "warn_only").action,
      "HOLD_DO_NOT_CALL_READY");
  }
  // Unknown gate strings handed straight to the middleware also hold.
  for (const gateValue of ["ERROR", "WHATEVER", "", undefined, 42]) {
    const d = sdpMiddlewareDecision({ rows: [
      { row: 2, gate: "READY", paymentID: "p1", walletAddress: DEST, amount: "10" },
      { row: 3, gate: gateValue, paymentID: "p2", walletAddress: SRC, amount: "10" },
    ] }, "warn_only");
    assert.equal(d.action, "HOLD_DO_NOT_CALL_READY", String(gateValue));
    assert.equal(d.reason, "HOLD_UNKNOWN_GATE");
    assert.deepEqual(d.unknownGateRows, [3]);
  }
});

test("rc3-5 S2: hold share compared exactly, rounding cannot hide excess", () => {
  // 21/416 = 5.048% > balanced 5% cap; toFixed(1) would read 5.0.
  const rows = [
    ...Array.from({ length: 21 }, (_, i) => ({ row: i + 2,
      gate: "HOLD_RISKY", paymentID: `h${i}`, walletAddress: DEST,
      amount: String(i + 1) })),
    ...Array.from({ length: 395 }, (_, i) => ({ row: 100 + i,
      gate: "READY", paymentID: `p${i}`, walletAddress: SRC,
      amount: String(i + 1) })),
  ];
  const d = sdpMiddlewareDecision({ rows }, "balanced");
  assert.equal(d.holds, 21); assert.equal(d.total, 416);
  assert.ok(d.holdSharePct > 5 && d.holdSharePct < 5.1, d.holdSharePct);
  assert.equal(d.action, "HOLD_DO_NOT_CALL_READY");
  assert.equal(d.reason, "HOLD_SHARE_EXCEEDED");
  // Exactly at the cap (1/20 = 5%) still allows.
  const atCapRows = [
    { row: 2, gate: "HOLD_RISKY", paymentID: "h", walletAddress: DEST, amount: "1" },
    ...Array.from({ length: 19 }, (_, i) => ({ row: 3 + i, gate: "READY",
      paymentID: `p${i}`, walletAddress: SRC, amount: String(i + 1) })),
  ];
  // At the cap but WITHOUT a filtered payable list: fail-closed,
  // READY on the original batch would pay the held row.
  const unfiltered = sdpMiddlewareDecision({ rows: atCapRows }, "balanced");
  assert.equal(unfiltered.holdSharePct, 5);
  assert.equal(unfiltered.action, "HOLD_DO_NOT_CALL_READY");
  assert.equal(unfiltered.reason, "HOLD_ROWS_NOT_FILTERED");
  const atCap = sdpMiddlewareDecision({ rows: atCapRows,
    payableRows: atCapRows.filter((r) => r.gate === "READY") }, "balanced");
  assert.equal(atCap.holdSharePct, 5);
  assert.equal(atCap.action, "ALLOW_READY_WITH_WARNINGS");
  assert.equal(atCap.scope, "filtered_payable_only");
});

test("rc3-5: duplicate wallet+amount warns (balanced) / holds (strict)", () => {
  const entries = sdpEntries(
    `id,amount,paymentID,walletAddress\n1,10.,p1,${DEST}\n2,+10.0,p2,${DEST}\n3,10,p3,${SRC}\n`);
  assert.equal(entries[0].payment.amount, "10"); // canonicalized
  const verdicts = entries.map((e) => goFor(e.payment));
  const balanced = sdpGate(entries, verdicts);
  assert.deepEqual(balanced.rows.map((r) => r.gate),
    ["READY", "READY_WITH_RISK", "READY"]);
  assert.ok(balanced.rows[1].codes.includes("duplicate_wallet_amount"));
  assert.equal(balanced.decision, "ALLOW_READY_WITH_WARNINGS");
  const strict = sdpGate(entries, verdicts, SDP_POLICIES.strict);
  assert.equal(strict.rows[1].gate, "HOLD_DUPLICATE_WALLET_AMOUNT");
  assert.equal(strict.decision, "HOLD_DO_NOT_APPROVE_YET");
  // Middleware re-checks hand-built gates under strict.
  const hand = { rows: [
    { row: 2, gate: "READY", paymentID: "p1", walletAddress: DEST, amount: "10" },
    { row: 3, gate: "READY", paymentID: "p2", walletAddress: DEST, amount: "10." },
  ] };
  assert.equal(sdpMiddlewareDecision(hand, "strict").reason,
    "HOLD_DUPLICATE_WALLET_AMOUNT");
  const warn = sdpMiddlewareDecision(hand, "balanced");
  assert.deepEqual(warn.duplicateWalletAmountRows, [3]);
  assert.equal(warn.action, "ALLOW_READY_WITH_WARNINGS");
  // A held first copy does not make the only payable copy a duplicate.
  const heldFirst = sdpGate(entries, [
    goFor(entries[0].payment, "WILL_FAIL"), verdicts[1], verdicts[2]]);
  assert.equal(heldFirst.rows[1].gate, "READY");
});

test("rc3-5: strict booleans — review approval and gate opts", async () => {
  const entries = sdpEntries(
    `id,amount,paymentID,walletAddress\n1,10,p1,${DEST}\n`);
  const risky = [goFor(entries[0].payment, "RISKY", [{ code: "x" }])];
  // "false" string must not enable allowRisky.
  assert.equal(sdpGate(entries, risky, { allowRisky: "false" }).rows[0].gate,
    "HOLD_RISKY");
  assert.equal(sdpGate(entries, risky, { allowRisky: true }).rows[0].gate,
    "READY_WITH_RISK");
  const rows = parseSdpCsv(`id,amount,paymentID,walletAddress\n1,10,p1,${DEST}\n`);
  for (const reviewFn of [
      async () => ({ approved: "false", reviewer: "op" }),
      async () => ({ approved: "true", reviewer: "op" }),
      async () => ({ approved: 1, reviewer: "op" }),
      async () => "approved",
      async () => null]) {
    const run = await runSdpWorkflow({ rows, asset: { assetCode: "XLM" },
      gatecheckFn: async (payments) => payments.map((p) => goFor(p)), reviewFn });
    assert.equal(run.finalDecision, "HOLD_AWAITING_REVIEW");
    assert.equal(run.review.approved, false);
    assert.equal(run.revalidated, false);
  }
  const approved = await runSdpWorkflow({ rows, asset: { assetCode: "XLM" },
    gatecheckFn: async (payments) => payments.map((p) => goFor(p)),
    reviewFn: async () => ({ approved: true, reviewer: "op" }) });
  assert.equal(approved.review.approved, true);
  assert.equal(approved.revalidated, true);
});

// --- (6) provider -------------------------------------------------------
const jsonRes = (status, body) => ({ status, ok: status >= 200 && status < 300,
  headers: { get: () => null }, json: async () => body });

test("rc3-6: broken fee envelope is malformed (Horizon + RPC), RISKY recipient-only", async () => {
  for (const body of [{}, { fee_charged: "nope" }, { fee_charged: [] },
      { fee_charged: null }, []]) {
    const horizon = new HorizonProvider("mainnet",
      async () => jsonRes(200, body), { maxRetries: 0 });
    assert.equal((await horizon.getFeeEstimate()).malformed, true,
      JSON.stringify(body));
  }
  const notFound = new HorizonProvider("mainnet",
    async () => jsonRes(404, {}), { maxRetries: 0 });
  assert.equal((await notFound.getFeeEstimate()).malformed, true);
  for (const stats of [{}, { inclusionFee: "nope" }, { inclusionFee: [] }, null]) {
    const rpc = new RpcProvider("testnet", { rpcServer: {
      getFeeStats: async () => stats } });
    assert.equal((await rpc.getFeeEstimate()).malformed, true,
      JSON.stringify(stats));
  }
  // Recipient-only verdict on a broken fee envelope: RISKY, not GO.
  const dest = acct(DEST, [native("10.0000000"), tl()]);
  const horizon = new HorizonProvider("mainnet", async (url) =>
    url.includes("/fee_stats") ? jsonRes(200, { unexpected: true })
    : url.includes("/ledgers") ? jsonRes(200, { _embedded: { records: [
        { sequence: 100, closed_at: new Date().toISOString(),
          base_reserve_in_stroops: 5000000 }] } })
    : jsonRes(200, { ...dest, id: url.split("/accounts/")[1] }),
    { maxRetries: 0 });
  const r = await gatecheckOne(pay({ source: "" }), horizon);
  assert.equal(r.status, "RISKY");
  assert.ok(codes(r).includes("provider_data_malformed"));
  assert.equal(r.feeEstimate, undefined);
});

test("rc3-6: pagination next-link anti-traversal", async () => {
  const page = (href) => ({ _embedded: { records: [{ n: 1 }, { n: 2 }] },
    _links: { next: { href } } });
  const evil = [
    "https://horizon.stellar.org/assets/../accounts/GABC?limit=2",
    "https://horizon.stellar.org/assets/%2e%2e/accounts/GABC?limit=2",
    "https://horizon.stellar.org/assets/..%2faccounts/GABC?limit=2",
    "https://horizon.stellar.org/assets/%2e%2e%2faccounts?limit=2",
    "https://horizon.stellar.org/assetsXYZ?limit=2",
    "https://horizon.stellar.org/assets\\..\\accounts?limit=2",
    "/assets/../accounts/GABC?limit=2",
    "https://horizon.stellar.org/accounts/GABC?limit=2",
  ];
  for (const href of evil) {
    const fetched = [];
    const out = await paginatePages(async (path) => {
      fetched.push(path); return page(href);
    }, "/assets?limit=2", "/assets", { limit: 10, pageSize: 2 });
    assert.equal(out.truncated, true, href);
    assert.equal(out.truncationReason, "invalid_next_link", href);
    assert.deepEqual(fetched, ["/assets?limit=2"], href); // never followed
  }
  // Legit next links still paginate (absolute, relative, sub-path).
  const pages = [page("https://horizon.stellar.org/assets?cursor=abc&limit=2"),
    { _embedded: { records: [{ n: 3 }] }, _links: {} }];
  let i = 0;
  const ok = await paginatePages(async () => pages[i++],
    "/assets?limit=2", "/assets", { limit: 10, pageSize: 2 });
  assert.equal(ok.truncated, false);
  assert.equal(ok.records.length, 3);
});

test("rc3-6: HTTP status structured on the final (retry-exhausted) error", async () => {
  const horizon = new HorizonProvider("mainnet",
    async () => jsonRes(503, {}),
    { maxRetries: 1, retryBaseMs: 0, sleepFn: async () => {},
      circuitBreaker: false });
  await assert.rejects(() => horizon.getAccount(DEST), (e) => {
    assert.ok(e instanceof ProviderError);
    assert.equal(e.status, 503);
    assert.equal(e.retryable, true);
    return true;
  });
  const limited = new HorizonProvider("mainnet",
    async () => jsonRes(429, {}),
    { maxRetries: 0, circuitBreaker: false });
  await assert.rejects(() => limited.getAccount(DEST),
    (e) => e.status === 429 && e.retryable === true);
  // Axios/SDK-shaped errors keep their status through normalization.
  const normalized = normalizeProviderError(
    Object.assign(new Error("boom"), { response: { status: 502 } }),
    { provider: "rpc", operation: "getAccountEntry" });
  assert.equal(normalized.status, 502);
});

test("rc3-6: failover provenance names the serving member per verdict", async () => {
  const dest = acct(DEST, [native("10.0000000"), tl()]);
  const down = { kind: "horizon", network: "mainnet", base: "mock://down",
    describeSource: () => "Horizon mainnet (mock://down)",
    getAccount: async () => { throw new ProviderError(
      "PROVIDER_UNAVAILABLE", "down", null, { status: 503, retryable: true }); },
    getLatestLedger: async () => { throw new ProviderError(
      "PROVIDER_UNAVAILABLE", "down", null, { status: 503, retryable: true }); },
    getFeeEstimate: async () => { throw new ProviderError(
      "PROVIDER_UNAVAILABLE", "down", null, { status: 503, retryable: true }); } };
  const good = { kind: "rpc", network: "mainnet", base: "mock://good",
    describeSource: () => "Stellar RPC mainnet (mock://good)",
    getAccount: async (id) => { const body = structuredClone(dest);
      return { ...body, id, account_id: id,
        ...(id === USDC ? { subentry_count: 0,
          balances: body.balances.filter((b) => b.asset_type === "native") } : {}) }; },
    getLatestLedger: async () => ({ sequence: 100,
      closedAt: new Date().toISOString(), baseReserveInStroops: 5000000 }),
    getBaseReserveStroops: async () => 5000000,
    getFeeEstimate: async () => ({ modeStroops: 100, p90Stroops: 100,
      source: "mock rpc fee" }) };
  const failover = new FailoverProvider([down, good], { cooldownMs: 60000 });
  assert.equal(failover.kind, "horizon"); // primary before any read
  const r = await gatecheckOne(pay({ source: "" }), failover);
  assert.equal(r.status, "GO");
  // Identity follows the member that actually served.
  assert.equal(failover.kind, "rpc");
  assert.equal(failover.base, "mock://good");
  assert.equal(r.provenance.provider, "rpc");
  assert.match(r.provenance.source, /failover\[/);
  assert.match(r.provenance.source, /lastServed=1/);
  assert.equal(r.provenance.failover.lastServed.index, 1);
  assert.equal(r.provenance.failover.lastServed.kind, "rpc");
  const served = r.provenance.failover.servedDuringVerdict;
  assert.equal(served.length, 1);
  assert.equal(served[0].index, 1);
  assert.ok(served[0].calls >= 3); // ledger + account + fee at least
  assert.ok(r.provenance.failover.providers[0].failedCalls >= 1);
  assert.equal(r.provenance.failover.providers[0].servedCalls, 0);
  // Findings are labelled failover, not the primary's kind.
  assert.ok(r.findings.every((f) => !String(f.source).startsWith("Horizon mainnet")));
});
