// v2.0.2 evaluation-fix regressions. Each test pins one defect from
// the 10-direction evaluation so it cannot silently return:
// LICENSE completeness, approval TOTAL outflow + exclusive
// alternatives, claimable/createAccount/sponsored/replace-issuer
// handoff, SDP verdict binding/freshness/manifest/filtered payable,
// REST deadline slot lifetime, mobile/web WILL FAIL + run lock +
// verdict network, developer/TS surface.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as SDK from "@stellar/stellar-sdk";
import { createProposal, signingHandoff } from "../src/approval.js";
import { buildRepairPlan, buildBatchRepairPlan } from "../src/repair.js";
import {
  parseSdpCsv, sdpRowsToPayments, sdpGate, sdpManifestCsv,
  sdpManifestHash, sdpMiddlewareDecision,
} from "../src/sdp.js";
import { createRestServer } from "../src/rest.js";
import { riskLabel, summarizeSession, createSessionActivity } from "../src/web-ux.js";

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
const DEST = "GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH";
const OTHER = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
const kp = SDK.Keypair.random();
const SRC = kp.publicKey();
const T0 = Date.now();
const iso = (ms) => new Date(ms).toISOString();

// ---- approval helpers -------------------------------------------------
const resultFor = (amount = "25", over = {}) => ({
  status: "WILL_FAIL",
  input: { destination: DEST, amount, assetCode: "XLM", assetIssuer: "",
    memo: "", source: SRC, ...over },
  findings: [], receipt: null, provenance: { provider: "horizon" },
});
const step = (id, kind, over = {}) => ({
  id, kind, signerRole: "sender", signer: SRC, title: id,
  idempotencyKey: `k-${id}`, params: {}, execution: "primary",
  exclusiveGroup: null, ...over,
});
async function proposalFor(amount, steps, opts = {}, resultOver = {}) {
  return createProposal(resultFor(amount, resultOver),
    { status: "GO_AFTER_REPAIR", steps, repairOptions: opts.repairOptions },
    "testnet", { now: T0, nonce: `n-${Math.random()}`, ...opts });
}
const approvalFor = (p) => ({
  decision: "approved", approvedBy: "Zul", approvedAt: iso(T0),
  proposalDigest: p.proposalDigest, network: p.network,
  paymentDigest: p.paymentDigest, stepsDigest: p.stepsDigest,
  xdrDigest: p.xdrDigest, nonce: p.nonce,
  hostAttestation: { method: "host_session", attestedBy: "Zul",
    attestedAt: iso(T0) },
});
const handoff = (p, unsignedSteps) => signingHandoff(p, approvalFor(p), {
  now: T0, network: "testnet", sdk: SDK, unsignedSteps,
  freshGatecheck: { status: "WILL_FAIL", checkedAt: iso(T0),
    paymentDigest: p.paymentDigest },
});
function buildXdr(ops, source = kp) {
  const b = new SDK.TransactionBuilder(
    new SDK.Account(source.publicKey(), "1"),
    { fee: SDK.BASE_FEE, networkPassphrase: SDK.Networks.TESTNET });
  for (const op of ops) b.addOperation(op);
  return b.setTimeout(3600).build().toXDR();
}
const payOp = (amount, destination = DEST, asset = SDK.Asset.native()) =>
  SDK.Operation.payment({ destination, asset, amount });
const unsigned = (p, xdrs) => p.steps.map((s, i) => ({
  step: s.id, kind: s.kind,
  ...(xdrs[i] ? { unsignedXdr: xdrs[i] } : {}),
}));

// ---- 1) LICENSE -------------------------------------------------------
test("v202: LICENSE is the complete MIT text GitHub recognises", () => {
  const lic = read("LICENSE").replace(/\s+/g, " ");
  assert.match(lic, /^MIT License/);
  assert.match(lic, /Permission is hereby granted, free of charge/);
  assert.match(lic, /THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND/);
  assert.match(lic, /IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE/);
  assert.match(lic, /Copyright \(c\) 2026 mohamad824/);
});

// ---- 2) approval total + exclusivity ----------------------------------
test("v202: split 10 + payment 25 against a 25 approval is rejected", async () => {
  const p = await proposalFor("25", [
    step("split", "split_payment", { execution: "alternative",
      exclusiveGroup: "payment-delivery",
      params: { destination: DEST, tranches: ["10"], assetCode: "XLM" } }),
    step("pay", "payment", { exclusiveGroup: "payment-delivery",
      params: { destination: DEST, amount: "25", assetCode: "XLM" } }),
  ]);
  const h = await handoff(p, unsigned(p,
    [buildXdr([payOp("10")]), buildXdr([payOp("25")])]));
  assert.equal(h.ok, false);
  assert.match(h.errors.join(" "), /total|exclusive|alternative/i);
});

test("v202: one XDR carrying 3x25 against a 25 approval is rejected", async () => {
  const p = await proposalFor("25", [
    step("pay", "payment",
      { params: { destination: DEST, amount: "25", assetCode: "XLM" } }),
  ]);
  const h = await handoff(p, unsigned(p,
    [buildXdr([payOp("25"), payOp("25"), payOp("25")])]));
  assert.equal(h.ok, false);
  assert.match(h.errors.join(" "), /total/i);
  const ok = await handoff(p, unsigned(p, [buildXdr([payOp("25")])]));
  assert.equal(ok.ok, true, JSON.stringify(ok.errors));
  assert.equal(Number(ok.handoffTotalAmount), 25);
});

test("v202: primary + alternative material is ambiguous even when small", async () => {
  const p = await proposalFor("25", [
    step("pay", "payment", { exclusiveGroup: "payment-delivery",
      params: { destination: DEST, amount: "25", assetCode: "XLM" } }),
    step("split", "split_payment", { execution: "alternative",
      exclusiveGroup: "payment-delivery",
      params: { destination: DEST, tranches: ["5"], assetCode: "XLM" } }),
  ]);
  const both = await handoff(p, unsigned(p,
    [buildXdr([payOp("5")]), buildXdr([payOp("5")])]));
  assert.equal(both.ok, false);
  assert.match(both.errors.join(" "), /exclusive|alternative/i);
  // Alternative alone (primary withheld) is a legitimate choice.
  const altOnly = await handoff(p, unsigned(p,
    [null, buildXdr([payOp("25")])]));
  assert.equal(altOnly.ok, true, JSON.stringify(altOnly.errors));
});

test("v202: claimable claimant object validates; third-party claimant refused", async () => {
  const claimableXdr = (claimants) => buildXdr([
    SDK.Operation.createClaimableBalance({
      asset: SDK.Asset.native(), amount: "25", claimants })]);
  const destClaimant = new SDK.Claimant(DEST,
    SDK.Claimant.predicateUnconditional());
  const reclaim = new SDK.Claimant(SRC,
    SDK.Claimant.predicateNot(
      SDK.Claimant.predicateBeforeRelativeTime("2592000")));
  const p = await proposalFor("25", [
    step("claimable", "claimable_fallback",
      { params: { destination: DEST, amount: "25", assetCode: "XLM",
        assetIssuer: "" } }),
  ]);
  const ok = await handoff(p, unsigned(p,
    [claimableXdr([destClaimant, reclaim])]));
  assert.equal(ok.ok, true, JSON.stringify(ok.errors));
  const thirdParty = await handoff(p, unsigned(p, [claimableXdr([
    destClaimant,
    new SDK.Claimant(OTHER, SDK.Claimant.predicateUnconditional()),
  ])]));
  assert.equal(thirdParty.ok, false);
});

test("v202: createAccount startingBalance counts toward the total", async () => {
  const steps = [
    step("create", "create_account",
      { params: { destination: DEST, startingBalance: "1" } }),
    step("pay", "payment",
      { params: { destination: DEST, amount: "0.5", assetCode: "XLM" } }),
  ];
  const xdrs = [
    buildXdr([SDK.Operation.createAccount(
      { destination: DEST, startingBalance: "1" })]),
    buildXdr([payOp("0.5")]),
  ];
  // 1 + 0.5 outflow against a 0.5 payment approval: fail-closed
  // unless the human explicitly approved the 1.5 total.
  const noTotal = await proposalFor("0.5", steps);
  assert.equal((await handoff(noTotal, unsigned(noTotal, xdrs))).ok, false);
  const withTotal = await proposalFor("0.5", steps,
    { approvedTotalAmount: "1.5" });
  const ok = await handoff(withTotal, unsigned(withTotal, xdrs));
  assert.equal(ok.ok, true, JSON.stringify(ok.errors));
  assert.equal(Number(ok.handoffTotalAmount), 1.5);
});

test("v202: sponsored co-signer sequence validates; deviation refused", async () => {
  const asset = new SDK.Asset("USDC", OTHER);
  const steps = [
    step("sponsored", "sponsored_create_trustline",
      { signerRole: "sponsor+recipient",
        params: { destination: DEST, assetCode: "USDC",
          assetIssuer: OTHER, limit: "100.0000000" } }),
    step("pay", "payment",
      { params: { destination: DEST, amount: "25", assetCode: "USDC",
        assetIssuer: OTHER } }),
  ];
  const sponsoredXdr = (startingBalance) => buildXdr([
    SDK.Operation.beginSponsoringFutureReserves({ sponsoredId: DEST }),
    SDK.Operation.createAccount({ destination: DEST, startingBalance }),
    SDK.Operation.changeTrust({ asset, source: DEST }),
    SDK.Operation.endSponsoringFutureReserves({ source: DEST }),
  ]);
  const p = await proposalFor("25", steps, {},
    { assetCode: "USDC", assetIssuer: OTHER });
  const ok = await handoff(p, unsigned(p,
    [sponsoredXdr("0"), buildXdr([payOp("25", DEST, asset)])]));
  assert.equal(ok.ok, true, JSON.stringify(ok.errors));
  const deviant = await handoff(p, unsigned(p,
    [sponsoredXdr("1"), buildXdr([payOp("25", DEST, asset)])]));
  assert.equal(deviant.ok, false);
});

test("v202: replace-issuer uses digest-bound params; legacy fails closed", async () => {
  const known = new SDK.Asset("USDC", OTHER);
  const lookAlike = { assetCode: "USDC", assetIssuer: SRC };
  const withParams = await proposalFor("25", [
    step("replace", "replace_issuer",
      { params: { destination: DEST, amount: "25", assetCode: "USDC",
        assetIssuer: OTHER } }),
  ], {}, lookAlike);
  const ok = await handoff(withParams, unsigned(withParams,
    [buildXdr([payOp("25", DEST, known)])]));
  assert.equal(ok.ok, true, JSON.stringify(ok.errors));
  const legacy = await proposalFor("25", [
    step("replace", "replace_issuer", { params: {} }),
  ], {}, lookAlike);
  const refused = await handoff(legacy, unsigned(legacy,
    [buildXdr([payOp("25", DEST, known)])]));
  assert.equal(refused.ok, false);
});

test("v202: preferClaimable is bound and rebuilds the same plan", async () => {
  const result = {
    status: "WILL_FAIL", checkedAt: iso(T0),
    input: { destination: DEST, amount: "25", assetCode: "USDC",
      assetIssuer: OTHER, memo: "", source: SRC },
    findings: [{ code: "op_no_trust" }], context: {},
  };
  const claimablePlan = buildRepairPlan(result, { preferClaimable: true });
  assert.equal(claimablePlan.repairOptions.preferClaimable, true);
  assert.equal(claimablePlan.steps[0].kind, "claimable_fallback");
  assert.equal(claimablePlan.steps[0].execution, "primary");
  const p = await createProposal(result, claimablePlan, "testnet",
    { now: T0, nonce: "n-pref" });
  assert.equal(p.repairOptions.preferClaimable, true);
  const rebuilt = buildRepairPlan(result, p.repairOptions);
  assert.equal(rebuilt.steps[0].kind, "claimable_fallback");

  // Default plan: claimable is an exclusive alternative, withheld
  // from batch signing groups.
  const batch = buildBatchRepairPlan([result]);
  const groupedKinds = Object.values(batch.groupedBySigner || {})
    .flatMap((g) => (g.steps || g).map((s) => s.kind));
  assert.ok(!groupedKinds.includes("claimable_fallback"),
    `alternative leaked into signing groups: ${groupedKinds}`);
  assert.ok((batch.alternativeSteps || [])
    .some((s) => s.kind === "claimable_fallback"));
});

// ---- 3) SDP gate -------------------------------------------------------
const sdpEntries = () => sdpRowsToPayments(parseSdpCsv(
  `id,amount,paymentID,walletAddress\n1,10,p1,${DEST}\n2,10,p2,${OTHER}\n`),
  { assetCode: "USDC", assetIssuer: OTHER, source: SRC,
    network: "testnet" });
const boundVerdict = (payment, over = {}) => ({
  status: "GO", findings: [], checkedAt: iso(T0),
  input: { destination: payment.destination, amount: payment.amount,
    assetCode: payment.assetCode, assetIssuer: payment.assetIssuer,
    source: payment.source },
  provenance: { ledgerSequence: 7, checkedAt: iso(T0),
    network: "testnet" },
  ...over,
});

test("v202: SDP verdict must bind to its row and be fresh", () => {
  const entries = sdpEntries();
  const good = entries.map((e) => boundVerdict(e.payment));
  const gate = sdpGate(entries, good, { now: T0, network: "testnet" });
  assert.deepEqual(gate.rows.map((r) => r.gate), ["READY", "READY"]);

  const mismatches = [
    ["destination", { input: { ...good[0].input, destination: OTHER } }],
    ["amount", { input: { ...good[0].input, amount: "11" } }],
    ["asset", { input: { ...good[0].input, assetIssuer: SRC } }],
    ["source", { input: { ...good[0].input, source: DEST } }],
    ["network", { provenance: { ...good[0].provenance,
      network: "mainnet" } }],
    ["no input", { input: undefined }],
  ];
  for (const [name, over] of mismatches) {
    const g = sdpGate(entries,
      [{ ...good[0], ...over }, good[1]], { now: T0, network: "testnet" });
    assert.equal(g.rows[0].gate, "HOLD_VERDICT_MISMATCH", name);
    assert.ok(g.rows[0].codes.includes("verdict_mismatch"), name);
  }
  const stale = sdpGate(entries,
    [{ ...good[0], checkedAt: iso(T0 - 301_000),
       provenance: { ...good[0].provenance,
         checkedAt: iso(T0 - 301_000) } }, good[1]],
    { now: T0, network: "testnet" });
  assert.equal(stale.rows[0].gate, "HOLD_VERDICT_STALE");
  const future = sdpGate(entries,
    [{ ...good[0], checkedAt: iso(T0 + 120_000),
       provenance: { ...good[0].provenance,
         checkedAt: iso(T0 + 120_000) } }, good[1]],
    { now: T0, network: "testnet" });
  assert.equal(future.rows[0].gate, "HOLD_VERDICT_STALE");
});

test("v202: SDP manifest binds asset/source/network/total/hash/expiry", () => {
  const entries = sdpEntries();
  const gate = sdpGate(entries,
    entries.map((e) => boundVerdict(e.payment)),
    { now: T0, network: "testnet" });
  assert.equal(gate.binding.assetCode, "USDC");
  assert.equal(gate.binding.source, SRC);
  assert.equal(gate.binding.network, "testnet");
  assert.equal(Number(gate.totalAmount), 20);
  assert.equal(Number(gate.payableTotalAmount), 20);
  assert.match(gate.manifestHash, /^[0-9a-f]{64}$/);
  assert.ok(Date.parse(gate.expiresAt) > T0);
  const csv = sdpManifestCsv(gate);
  for (const col of ["assetCode", "assetIssuer", "source", "network",
      "totalAmount", "payableTotalAmount", "generatedAt", "expiresAt",
      "manifestHash"])
    assert.ok(csv.split("\n")[0].includes(col), `manifest column ${col}`);
  assert.ok(csv.includes(gate.manifestHash));
  const tampered = structuredClone(gate);
  tampered.rows[0].amount = "999";
  assert.notEqual(sdpManifestHash(tampered), gate.manifestHash);
  assert.equal(sdpMiddlewareDecision(tampered, "balanced",
    { now: T0 }).reason, "HOLD_MANIFEST_HASH_MISMATCH");
  assert.equal(sdpMiddlewareDecision(gate, "balanced",
    { now: T0 + 301_000 }).reason, "HOLD_MANIFEST_EXPIRED");
});

test("v202: balanced with HOLD needs a filtered payable list", () => {
  // 20 rows, 1 HOLD = exactly the balanced 5% cap.
  const csv = "id,amount,paymentID,walletAddress\n" +
    Array.from({ length: 20 }, (_, i) =>
      `${i + 1},${i + 1},p${i + 1},${i % 2 ? OTHER : DEST}`).join("\n") + "\n";
  const entries = sdpRowsToPayments(parseSdpCsv(csv),
    { assetCode: "USDC", assetIssuer: OTHER, source: SRC,
      network: "testnet" });
  const verdicts = entries.map((e) => boundVerdict(e.payment));
  verdicts[1] = { ...verdicts[1], status: "WILL_FAIL",
    findings: [{ code: "op_no_trust" }] };
  const gate = sdpGate(entries, verdicts, { now: T0, network: "testnet" });
  assert.equal(gate.rows[1].gate, "HOLD_REPAIRABLE_OR_FIX_DATA");
  const unfiltered = sdpMiddlewareDecision(
    { rows: gate.rows }, "balanced", { now: T0 });
  assert.equal(unfiltered.action, "HOLD_DO_NOT_CALL_READY");
  assert.equal(unfiltered.reason, "HOLD_ROWS_NOT_FILTERED");
  const filtered = sdpMiddlewareDecision(gate, "balanced", { now: T0 });
  assert.equal(filtered.action, "ALLOW_READY_WITH_WARNINGS");
  assert.equal(filtered.scope, "filtered_payable_only");
  assert.equal(filtered.payableRows.length, 19);
  assert.ok(!filtered.payableRows.some((r) => r.row === 3));
});

// ---- 4) REST deadline slot ---------------------------------------------
test("v202: REST concurrency slot is held until the handler finishes", async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const provider = { kind: "horizon", network: "mainnet",
    capabilities: { account: true, latestLedger: true,
      baseReserve: true, feeEstimate: true },
    getAccount: async () => { await gate; return null; },
    getLatestLedger: async () => ({ sequence: 1,
      closedAt: new Date().toISOString() }),
    getBaseReserveStroops: async () => 5000000,
    getFeeEstimate: async () => null };
  const srv = createRestServer({ provider, maxConcurrentRequests: 1,
    deadlineMs: 50, maxPerMinute: 100 });
  await new Promise((r) => srv.listen(0, r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const check = () => fetch(`${base}/v1/check`, { method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ destination: DEST, amount: "5" }) });
  try {
    const first = await check();
    assert.equal(first.status, 504, "deadline answers 504");
    await first.text();
    // Handler still running behind the 504: slot must stay occupied.
    const second = await check();
    assert.equal(second.status, 503,
      "slot released by the 504 response instead of handler end");
    await second.text();
    release();
    await new Promise((r) => setTimeout(r, 150));
    const third = await check();
    assert.notEqual(third.status, 503, "slot freed after handler end");
    await third.text();
  } finally {
    release();
    srv.closeAllConnections?.();
    srv.close();
  }
});

// ---- 5/7) web + mobile ---------------------------------------------------
test("v202: web label is WILL FAIL, mobile CSS + run lock + verdict network", () => {
  assert.equal(riskLabel({ status: "WILL_FAIL" }).label, "WILL FAIL");
  assert.equal(riskLabel({ status: "ERROR" }).label, "WILL FAIL");
  assert.deepEqual(
    Object.keys(summarizeSession(createSessionActivity()).riskDistribution).sort(),
    ["GO", "RISKY", "STALE", "WILL FAIL"]);
  const css = read("styles.css");
  assert.match(css, /scroll-padding-top:\s*96px/);
  const mobile = css.slice(css.lastIndexOf("@media (max-width:520px)"));
  assert.match(mobile, /scroll-padding-top:132px/);
  assert.match(mobile, /\.pill\{white-space:normal;overflow-wrap:anywhere/);
  assert.match(mobile, /\.verdict-top\{flex-wrap:wrap\}/);
  const app = read("app.js");
  assert.match(app, /const verdictNetwork = \(r\) =>/);
  assert.match(app, /beginRun\(\)/);
  for (const id of ["singleBtn", "demoBtn", "batchBtn", "auditBtn",
      "providerCheckBtn"])
    assert.ok(app.includes(id), `run lock covers ${id}`);
  assert.ok(!read("index.html").includes("BLOCKED"),
    "index.html still says BLOCKED");
});

// ---- 6) developer / TS ---------------------------------------------------
test("v202: developer surface — pinned TS, typecheck CI, shell-safe docs", () => {
  const pkg = JSON.parse(read("package.json"));
  assert.equal(pkg.devDependencies.typescript, "5.9.3");
  assert.match(pkg.scripts.typecheck, /tsc --noEmit/);
  assert.match(read(".github/workflows/ci.yml"), /npm run typecheck/);
  const coreDts = read("src/core.d.ts");
  assert.match(coreDts, /failover\?: ProvenanceFailover/);
  assert.match(coreDts, /notFoundReads\?: ProvenanceNotFoundRead\[\]/);
  for (const f of ["README.md", "docs/developer-quickstart.md",
      "docs/developer-onboarding.md", "docs/deployment.md",
      "docs/integration-guide.md", "examples/ci-cd/README.md"]) {
    const s = read(f);
    assert.ok(!s.includes("batch payments.csv"),
      `${f} still gates a nonexistent payments.csv`);
    assert.ok(!/<(destination|sender|tujuan|pengirim|issuer|dest|G|sponsor|distribution)[^>]*>/.test(s),
      `${f} still has a shell-hostile <placeholder>`);
  }
  assert.ok(read("README.md").includes("sample-payments.csv"));
  for (const f of ["docs/architecture.md", "docs/deployment.md",
      "docs/quality-gates.md", "docs/security-model.md",
      "examples/typescript/README.md"])
    assert.ok(!/7 dari 35|seven entries|six entries/.test(read(f)),
      `${f} still claims partial TypeScript declarations`);
  assert.ok(!read("docs/market-validation-report.md")
    .includes("blocked on GitHub token scope"),
    "market validation still claims CI is blocked");
});
