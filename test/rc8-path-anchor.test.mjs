// rc.8 regression: (A) advisory path payment quote (Horizon
// /paths strict-send/strict-receive, slippage bound, expiry,
// fail-closed UNKNOWN, repair-plan advisory option) and (B) optional
// read-only receipt-anchor status in the MCP flow (host-only config,
// no automatic signing). All offline: mock providers, no network.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { evaluatePayment, KNOWN_ISSUERS } from "../src/core.js";
import { HorizonProvider, RpcProvider, buildPathsPath }
  from "../src/provider.js";
import { quotePathPayment, quotePathForRepair, parseAssetSpec,
  slippageBoundStroops, assessPathQuoteFreshness,
  pathQuoteAdvisoryOption, attachPathQuoteOption }
  from "../src/path-quote.js";
import { buildRepairPlan, repairReceipt } from "../src/repair.js";
import { DEFAULT_ANCHOR, resolveAnchorConfig, receiptAnchorStatus }
  from "../src/anchor.js";
import { authorizeTool, validateToolArguments, isPolicyGatedCall,
  verifyReceipt } from "../src/guardian.js";
import { createProposal, signingHandoff, paymentDigestFor }
  from "../src/approval.js";

const DEST = "GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH";
const SRC = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const ISSUER = KNOWN_ISSUERS.USDC.issuer;
const EUR_ISSUER = "GDC7SZZBCCFMVMAX34WZE27GQFKZNSFESRTG4CFSMMK3IRBQHSZF5QKB";
const DIGEST = "e018c026742f5559c470a41c7be5aba9a4a1f70a98b405a89bc240ba15460cc5";
const NOW = new Date("2026-12-16T04:00:00.000Z");

const rec = (sourceAmount, destinationAmount, path = [],
  source = { asset_type: "native" },
  destination = { asset_type: "credit_alphanum4", asset_code: "USDC",
    asset_issuer: ISSUER }) => ({
  source_asset_type: source.asset_type,
  source_asset_code: source.asset_code,
  source_asset_issuer: source.asset_issuer,
  source_amount: sourceAmount,
  destination_asset_type: destination.asset_type,
  destination_asset_code: destination.asset_code,
  destination_asset_issuer: destination.asset_issuer,
  destination_amount: destinationAmount, path });
const eurHop = { asset_type: "credit_alphanum4", asset_code: "EURC",
  asset_issuer: EUR_ISSUER };

function mockProvider(records, { ledger = { sequence: 12345,
  closedAt: NOW.toISOString(), baseReserveInStroops: 5000000 } } = {}) {
  return { kind: "horizon", network: "testnet",
    describeSource: () => "mock horizon testnet",
    getAccount: async () => null,
    getLatestLedger: async () => ledger,
    findPaths: async () => records };
}
const strictReceive = (over = {}) => ({ mode: "strict_receive",
  sourceAccount: SRC, destinationAccount: DEST, sourceAsset: "XLM",
  destinationAsset: `USDC:${ISSUER}`, destinationAmount: "25",
  slippageBps: 50, ...over });

// --- A: path quote -------------------------------------------------

test("rc8 path: strict-receive picks cheapest source, bound is sendMax", async () => {
  const q = await quotePathPayment(mockProvider([
    rec("100.0000000", "25.0000000", [eurHop]),
    rec("99.5000000", "25.0000000"),
  ]), strictReceive(), { now: NOW });
  assert.equal(q.state, "QUOTED");
  assert.equal(q.advisory, true);
  assert.equal(q.executionGuaranteed, false);
  assert.equal(q.safetyLabel, null);
  assert.equal(q.sourceAmount, "99.5000000");
  assert.equal(q.destinationAmount, "25.0000000");
  assert.deepEqual(q.bound, { kind: "source_amount_max",
    amount: "99.9975000", slippageBps: 50,
    meaning: q.bound.meaning });
  assert.match(q.bound.meaning, /sendMax/);
  assert.equal(q.alternativesConsidered, 2);
  assert.equal(q.quotedAt, NOW.toISOString());
  assert.equal(q.expiresAt, "2026-12-16T04:00:30.000Z");
  assert.equal(q.freshness.state, "FRESH");
  assert.equal(q.provenance.ledgerSequence, 12345);
  assert.ok(q.prerequisites.some((p) => p.includes("trustline")));
});

test("rc8 path: strict-send picks max destination, bound is destMin floor", async () => {
  const q = await quotePathPayment(mockProvider([
    rec("100.0000000", "24.0000000", [eurHop]),
    rec("100.0000000", "25.0000001"),
  ]), { mode: "strict_send", sourceAsset: "XLM",
    destinationAsset: `USDC:${ISSUER}`, destinationAccount: DEST,
    sourceAmount: "100", slippageBps: 100 }, { now: NOW });
  assert.equal(q.state, "QUOTED");
  assert.equal(q.destinationAmount, "25.0000001");
  assert.equal(q.bound.kind, "destination_amount_min");
  // floor(250000001 * 9900 / 10000) = 247500000 stroops
  assert.equal(q.bound.amount, "24.7500000");
  assert.equal(q.sourceAccountCheckedByHorizon, false);
});

test("rc8 path: slippage bound math is exact (ceil up / floor down)", () => {
  assert.equal(slippageBoundStroops(1n, 1, "strict_receive"), 2n);
  assert.equal(slippageBoundStroops(3n, 5000, "strict_send"), 1n);
  assert.equal(slippageBoundStroops(100000000n, 0, "strict_receive"),
    100000000n);
});

test("rc8 path: no path / 404 / wrong pair are UNKNOWN, never invented", async () => {
  for (const [records, reason] of [
    [[], "no_path_found"], [null, "no_path_found"],
    [[rec("10.0000000", "25.0000000", [],
      { asset_type: "credit_alphanum4", asset_code: "EURC",
        asset_issuer: EUR_ISSUER })], "no_path_for_asset_pair"],
  ]) {
    const q = await quotePathPayment(mockProvider(records),
      strictReceive(), { now: NOW });
    assert.equal(q.state, "UNKNOWN", reason);
    assert.equal(q.reason, reason);
    assert.equal(q.bound, null);
    assert.equal(q.path, null);
    assert.equal(q.executionGuaranteed, false);
  }
});

test("rc8 path: malformed data poisons the quote (fail-closed)", async () => {
  const cases = [
    [rec("99.0000000", "25.0000000"), rec("garbage", "25.0000000")],
    [rec("99.0000000", "24.0000000")], // fixed amount not echoed
    [rec("99.0000000", "25.0000000",
      [{ asset_type: "credit_alphanum12", asset_code: "EURC",
        asset_issuer: EUR_ISSUER }])], // code/type length mismatch
    [rec("0.0000000", "25.0000000")],
    [rec("99.0000000", "25.0000000", Array(6).fill(eurHop))],
    ["not-a-record"],
  ];
  for (const records of cases) {
    const q = await quotePathPayment(mockProvider(records),
      strictReceive(), { now: NOW });
    assert.equal(q.state, "UNKNOWN");
    assert.equal(q.reason, "malformed_path_data");
  }
  const notArray = await quotePathPayment(
    mockProvider({ nope: true }), strictReceive(), { now: NOW });
  assert.equal(notArray.reason, "malformed_path_data");
});

test("rc8 path: stale/unreadable ledger and provider failure are UNKNOWN", async () => {
  const stale = await quotePathPayment(mockProvider(
    [rec("99.0000000", "25.0000000")],
    { ledger: { sequence: 1, closedAt: "2026-12-16T03:00:00.000Z" } }),
    strictReceive(), { now: NOW });
  assert.equal(stale.state, "UNKNOWN");
  assert.equal(stale.reason, "stale_or_insufficient_ledger");
  const noLedger = await quotePathPayment(mockProvider(
    [rec("99.0000000", "25.0000000")], { ledger: null }),
    strictReceive(), { now: NOW });
  assert.equal(noLedger.reason, "stale_or_insufficient_ledger");
  const boom = mockProvider([]);
  boom.findPaths = async () => { throw new Error("horizon down"); };
  assert.equal((await quotePathPayment(boom, strictReceive(),
    { now: NOW })).reason, "provider_unavailable");
  const rpc = new RpcProvider("testnet", {});
  const cap = await quotePathPayment(rpc, strictReceive(), { now: NOW });
  assert.equal(cap.state, "UNKNOWN");
  assert.equal(cap.reason, "capability_unavailable");
});

test("rc8 path: invalid requests are UNKNOWN with problems, no throw", async () => {
  for (const req of [
    strictReceive({ sourceAsset: `USDC:${ISSUER}` }), // same asset
    strictReceive({ slippageBps: 50.5 }),
    strictReceive({ slippageBps: 5001 }),
    strictReceive({ destinationAmount: "0" }),
    strictReceive({ destinationAmount: "1.00000001" }),
    strictReceive({ sourceAccount: "not-an-address" }),
    strictReceive({ destinationAsset: "USDC" }), // issued, no issuer
    strictReceive({ mode: "sideways" }),
  ]) {
    const q = await quotePathPayment(mockProvider([]), req, { now: NOW });
    assert.equal(q.state, "UNKNOWN");
    assert.equal(q.reason, "invalid_request");
    assert.ok(q.problems.length >= 1);
  }
  assert.deepEqual(parseAssetSpec("XLM"),
    { code: "XLM", issuer: "", native: true });
  assert.equal(parseAssetSpec(`XLM:${ISSUER}`).native, false);
  assert.equal(parseAssetSpec("USDC"), null);
});

test("rc8 path: expiry is stated and assessed (FRESH -> STALE)", async () => {
  const q = await quotePathPayment(mockProvider(
    [rec("99.0000000", "25.0000000")]), strictReceive(), { now: NOW });
  assert.equal(assessPathQuoteFreshness(q,
    new Date(NOW.getTime() + 10000)).state, "FRESH");
  const stale = assessPathQuoteFreshness(q,
    new Date(NOW.getTime() + 31000));
  assert.equal(stale.state, "STALE");
  assert.match(stale.reason, /re-quote/);
  assert.equal(assessPathQuoteFreshness({ state: "UNKNOWN" }, NOW).state,
    "UNKNOWN");
});

test("rc8 provider: Horizon findPaths URL, fresh bypass, malformed envelope", async () => {
  const urls = [];
  const fetchFn = async (url) => {
    urls.push(url);
    return { ok: true, status: 200, headers: { get: () => null },
      json: async () => ({ _embedded: { records: [] } }) };
  };
  const p = new HorizonProvider("testnet", fetchFn);
  const query = { mode: "strict_receive", sourceAccount: SRC,
    destinationAsset: { code: "USDC", issuer: ISSUER },
    destinationAmount: "25" };
  assert.deepEqual(await p.findPaths(query), []);
  assert.deepEqual(await p.findPaths(query), []);
  assert.equal(urls.length, 2); // fresh: cache bypassed both times
  assert.match(urls[0], /\/paths\/strict-receive\?/);
  assert.match(urls[0], /destination_asset_code=USDC/);
  assert.match(urls[0], new RegExp(`source_account=${SRC}`));
  assert.match(buildPathsPath({ mode: "strict_send",
    sourceAsset: { code: "XLM", issuer: "" }, sourceAmount: "10",
    destinationAsset: { code: "USDC", issuer: ISSUER } }),
    /^\/paths\/strict-send\?.*destination_assets=USDC%3A/);
  const bad = new HorizonProvider("testnet", async () => (
    { ok: true, status: 200, headers: { get: () => null },
      json: async () => ({ nope: true }) }));
  await assert.rejects(() => bad.findPaths(query),
    (e) => e.code === "PROVIDER_UNAVAILABLE");
  await assert.rejects(() => new RpcProvider("testnet", {}).findPaths(query),
    (e) => e.code === "CAPABILITY_UNAVAILABLE");
});

// --- A: repair-plan advisory integration ---------------------------

function noTrustVerdict() {
  const acct = (balances, extra = {}) => ({ id: DEST, balances,
    subentry_count: 0, num_sponsoring: 0, num_sponsored: 0, data: {},
    ...extra });
  const nativeBal = { asset_type: "native", balance: "10.0000000" };
  const input = { destination: DEST, amount: "25", assetCode: "USDC",
    assetIssuer: ISSUER, source: SRC };
  const r = evaluatePayment(input, { baseReserve: 0.5,
    network: "testnet",
    freshness: { state: "FRESH", ageSeconds: 0, maxAgeSeconds: 60 },
    account: acct([nativeBal]),
    issuerAccount: acct([nativeBal], { id: ISSUER, flags: {
      auth_required: false, auth_revocable: false,
      auth_immutable: false, auth_clawback_enabled: false } }),
    sourceAccount: { id: SRC, account_id: SRC, balances: [nativeBal],
      subentry_count: 0, num_sponsoring: 0, num_sponsored: 0,
      data: {} } });
  r.context = { account: acct([nativeBal]), baseReserve: 0.5,
    network: "testnet" };
  return r;
}

test("rc8 repair: accepted advisory changes no status/step/signer", async () => {
  const verdict = noTrustVerdict();
  const quote = await quotePathForRepair(verdict, mockProvider(
    [rec("99.0000000", "25.0000000")]), { now: NOW });
  assert.equal(quote.state, "QUOTED");
  assert.equal(quote.mode, "strict_receive");
  const plain = buildRepairPlan(verdict);
  const plan = buildRepairPlan(verdict, { pathQuote: quote, now: NOW });
  assert.equal(plan.status, "BLOCKED_ON_RECIPIENT");
  assert.equal(plan.status, plain.status);
  assert.deepEqual(plan.steps.map((s) => s.kind),
    plain.steps.map((s) => s.kind));
  assert.deepEqual(plan.signerSummary, plain.signerSummary);
  assert.equal(plan.advisoryOptions.length, 1);
  const opt = plan.advisoryOptions[0];
  assert.equal(opt.kind, "path_payment");
  assert.equal(opt.advisory, true);
  assert.equal(opt.executionGuaranteed, false);
  assert.equal(opt.accepted, true);
  assert.match(opt.label, /not an execution guarantee/);
  // Receipt digest-binds the advisory; tampering breaks verification.
  const receipt = await repairReceipt(plan, "testnet");
  assert.equal((await verifyReceipt(receipt)).valid, true);
  const tampered = structuredClone(receipt);
  tampered.advisoryOptions[0].quote.bound.amount = "1.0000000";
  assert.equal((await verifyReceipt(tampered)).valid, false);
  // attachPathQuoteOption is the same option on an existing plan.
  const attached = attachPathQuoteOption(plain, quote, { now: NOW });
  assert.equal(attached.advisoryOptions[0].accepted, true);
  assert.equal(attached.status, plain.status);
});

test("rc8 repair: expired/UNKNOWN/mismatched quotes are rejected options", async () => {
  const verdict = noTrustVerdict();
  const quote = await quotePathForRepair(verdict, mockProvider(
    [rec("99.0000000", "25.0000000")]), { now: NOW });
  const expired = buildRepairPlan(verdict,
    { pathQuote: quote, now: new Date(NOW.getTime() + 60000) });
  assert.equal(expired.advisoryOptions[0].accepted, false);
  assert.match(expired.advisoryOptions[0].rejectionReason, /stale/);
  const unknown = await quotePathForRepair(verdict, mockProvider([]),
    { now: NOW });
  const plan = buildRepairPlan(verdict, { pathQuote: unknown, now: NOW });
  assert.equal(plan.advisoryOptions[0].accepted, false);
  assert.match(plan.advisoryOptions[0].rejectionReason, /UNKNOWN/);
  const wrongAmount = pathQuoteAdvisoryOption(quote,
    { ...verdict.input, amount: "30" }, { now: NOW });
  assert.equal(wrongAmount.accepted, false);
  assert.match(wrongAmount.rejectionReason, /does not equal/);
  assert.deepEqual(buildRepairPlan(verdict).advisoryOptions, []);
});

// --- B: anchor status ----------------------------------------------

test("rc8 anchor: default config matches data/anchor.json (testnet only)", () => {
  const data = JSON.parse(readFileSync(
    new URL("../data/anchor.json", import.meta.url), "utf8"));
  assert.equal(DEFAULT_ANCHOR.contractId, data.contractId);
  assert.equal(DEFAULT_ANCHOR.sourceAccount, data.deployer);
  assert.equal(DEFAULT_ANCHOR.network, data.network);
  const cfg = resolveAnchorConfig({});
  assert.equal(cfg.configured, true);
  assert.equal(cfg.network, "testnet");
  const mainnet = resolveAnchorConfig(
    { GATECHECK_ANCHOR_NETWORK: "mainnet" });
  assert.equal(mainnet.configured, false);
  assert.equal(mainnet.reason, "anchor_not_configured_for_network");
  for (const env of [
    { GATECHECK_ANCHOR_NETWORK: "devnet" },
    { GATECHECK_ANCHOR_CONTRACT_ID: "not-a-contract" },
    { GATECHECK_ANCHOR_RPC_URL: "http://evil.example" },
    { GATECHECK_ANCHOR_SOURCE_ACCOUNT: "nope" },
  ]) assert.equal(resolveAnchorConfig(env).configured, false,
    JSON.stringify(env));
});

test("rc8 anchor: receiptAnchorStatus read-only, fail-closed", async () => {
  const anchored = await receiptAnchorStatus(DIGEST, {
    verifyFn: async (o) => {
      assert.equal(o.contractId, DEFAULT_ANCHOR.contractId);
      assert.equal(o.sourceAccount, DEFAULT_ANCHOR.sourceAccount);
      return { state: "ANCHORED", digest: o.digest, anchorer: SRC,
        verdict: "WILL_FAIL", verdictCode: 2, ledger: 6273581,
        timestamp: 1765853158, safetyLabel: "safe" };
    } });
  assert.equal(anchored.state, "ANCHORED");
  assert.equal(anchored.anchorNetwork, "testnet");
  assert.equal(anchored.safetyLabel, null); // never a safety label
  assert.match(anchored.signing, /no anchor transaction was built/);
  const boom = await receiptAnchorStatus(DIGEST,
    { verifyFn: async () => { throw new Error("rpc down"); } });
  assert.equal(boom.state, "UNKNOWN");
  const malformed = await receiptAnchorStatus(DIGEST,
    { verifyFn: async () => ({ state: "PROBABLY" }) });
  assert.equal(malformed.state, "UNKNOWN");
  assert.equal(malformed.reason, "malformed_anchor_result");
  const unconfigured = await receiptAnchorStatus(DIGEST,
    { env: { GATECHECK_ANCHOR_NETWORK: "mainnet" },
      verifyFn: async () => { throw new Error("must not be called"); } });
  assert.equal(unconfigured.state, "UNKNOWN");
  assert.equal(unconfigured.configured, false);
});

test("rc8 guardian: anchor/path args validated, host-only params refused", () => {
  assert.equal(authorizeTool("receipt_anchor_status").allowed, true);
  assert.equal(authorizeTool("receipt_anchor_status").policy, "read_only");
  assert.equal(isPolicyGatedCall("receipt_anchor_status",
    { digest: DIGEST }), false);
  assert.deepEqual(validateToolArguments("receipt_anchor_status",
    { digest: DIGEST }), { valid: true, problems: [] });
  for (const args of [
    { digest: DIGEST, contractId: DEFAULT_ANCHOR.contractId },
    { digest: DIGEST, rpcUrl: "https://evil.example" },
    { digest: DIGEST, sourceAccount: SRC },
    { digest: DIGEST, network: "mainnet" },
    { digest: DIGEST, anchorInfo: { state: "ANCHORED" } },
  ]) assert.equal(validateToolArguments("receipt_anchor_status", args)
    .valid, false, JSON.stringify(args));
  assert.equal(validateToolArguments("gatecheck_repair",
    { destination: DEST, amount: "25", includePathQuote: true,
      pathSourceAsset: "XLM", slippageBps: 50 }).valid, true);
  assert.equal(validateToolArguments("gatecheck_repair",
    { destination: DEST, amount: "25", slippageBps: 50.5 }).valid, false);
  assert.equal(validateToolArguments("gatecheck_repair",
    { destination: DEST, amount: "25", includePathQuote: "yes" })
    .valid, false);
  assert.equal(validateToolArguments("gatecheck_signing_handoff",
    { proposal: {}, approval: {}, includeAnchorInfo: true }).valid, true);
  assert.equal(validateToolArguments("gatecheck_signing_handoff",
    { proposal: {}, approval: {},
      anchorInfo: { state: "ANCHORED" } }).valid, false);
});

test("rc8 handoff: anchorInfo optional, sanitized, never auto-signing", async () => {
  const now = new Date();
  const result = { input: { destination: DEST, amount: "5",
      assetCode: "XLM", assetIssuer: "", memo: "", source: "" },
    status: "GO", receipt: { digest: DIGEST }, provenance: null };
  const proposal = await createProposal(result,
    { status: "GO", steps: [] }, "testnet", { now });
  const approval = { decision: "approved", approvedBy: "Zul",
    approvedAt: now.toISOString(), proposalDigest: proposal.proposalDigest,
    network: "testnet", paymentDigest: proposal.paymentDigest,
    stepsDigest: proposal.stepsDigest, xdrDigest: proposal.xdrDigest,
    nonce: proposal.nonce,
    hostAttestation: { method: "host_session", attestedBy: "Zul",
      attestedAt: now.toISOString() } };
  const fresh = { status: "GO", checkedAt: now.toISOString(),
    paymentDigest: await paymentDigestFor("testnet", proposal.payment) };
  const withAnchor = await signingHandoff(proposal, approval,
    { network: "testnet", freshGatecheck: fresh, unsignedSteps: [],
      now, anchorInfo: { state: "ANCHORED", digest: DIGEST,
        anchorer: SRC, verdict: "GO", ledger: 42,
        safetyLabel: "safe", secretSeed: "SXXX", evil: { nested: 1 } } });
  assert.equal(withAnchor.ok, true, JSON.stringify(withAnchor));
  assert.equal(withAnchor.anchorInfo.state, "ANCHORED");
  assert.equal(withAnchor.anchorInfo.safetyLabel, null);
  assert.equal(withAnchor.anchorInfo.secretSeed, undefined);
  assert.equal(withAnchor.anchorInfo.evil, undefined);
  assert.match(withAnchor.anchorInfo.signing, /no anchor transaction/);
  const malformed = await signingHandoff(proposal, approval,
    { network: "testnet", freshGatecheck: fresh, unsignedSteps: [],
      now, anchorInfo: { state: "SURELY" } });
  assert.equal(malformed.ok, true);
  assert.equal(malformed.anchorInfo.state, "UNKNOWN");
  const plain = await signingHandoff(proposal, approval,
    { network: "testnet", freshGatecheck: fresh, unsignedSteps: [], now });
  assert.equal(plain.ok, true);
  assert.equal("anchorInfo" in plain, false);
});

// --- B: MCP end-to-end (offline: anchor pinned unconfigured) -------

test("rc8 MCP: 19 tools, anchor status + handoff anchorInfo, host-only refused", async () => {
  const child = spawn(process.execPath, ["mcp.mjs"], {
    cwd: new URL("..", import.meta.url).pathname,
    env: { ...process.env, GATECHECK_ANCHOR_NETWORK: "mainnet" },
    stdio: ["pipe", "pipe", "pipe"] });
  const pending = new Map();
  let buf = "";
  child.stdout.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      if (pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    }
  });
  let seq = 0;
  const rpc = (method, params) => new Promise((resolve, reject) => {
    const id = ++seq;
    const timer = setTimeout(() => reject(new Error("mcp timeout")), 20000);
    pending.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method,
      params }) + "\n");
  });
  const call = (name, args) =>
    rpc("tools/call", { name, arguments: args });
  try {
    const list = await rpc("tools/list", {});
    assert.equal(list.result.tools.length, 19);
    assert.ok(list.result.tools.some(
      (t) => t.name === "receipt_anchor_status"));
    const status = await call("receipt_anchor_status", { digest: DIGEST });
    assert.equal(status.error, undefined, JSON.stringify(status));
    const statusOut = JSON.parse(status.result.content[0].text);
    assert.equal(statusOut.state, "UNKNOWN");
    assert.equal(statusOut.reason, "anchor_not_configured_for_network");
    assert.equal(statusOut.configured, false);
    const forged = await call("receipt_anchor_status",
      { digest: DIGEST, contractId: DEFAULT_ANCHOR.contractId });
    assert.match(forged.error.message, /host-only parameter/);
    // Handoff with anchor info: locally-invalid destination keeps
    // this offline (rc.5 pattern); anchor stays UNKNOWN unconfigured.
    const proposed = await call("gatecheck_propose",
      { destination: "not-an-address", amount: "5", network: "testnet" });
    const { proposal } = JSON.parse(proposed.result.content[0].text);
    const approval = { decision: "approved", approvedBy: "Zul",
      approvedAt: new Date().toISOString(),
      proposalDigest: proposal.proposalDigest, network: proposal.network,
      paymentDigest: proposal.paymentDigest,
      stepsDigest: proposal.stepsDigest, xdrDigest: proposal.xdrDigest,
      nonce: proposal.nonce,
      hostAttestation: { method: "host_session", attestedBy: "Zul",
        attestedAt: new Date().toISOString() } };
    const handed = await call("gatecheck_signing_handoff",
      { proposal, approval, network: "testnet", includeAnchorInfo: true });
    assert.equal(handed.error, undefined, JSON.stringify(handed));
    const out = JSON.parse(handed.result.content[0].text);
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.equal(out.anchorInfo.state, "UNKNOWN");
    assert.equal(out.anchorInfo.reason,
      "anchor_not_configured_for_network");
    assert.match(out.anchorInfo.signing, /no anchor transaction/);
  } finally {
    child.stdin.end();
    child.kill();
  }
});

test("rc8 CLI: path-quote usage/UNKNOWN exit codes (offline)", () => {
  const cwd = new URL("..", import.meta.url).pathname;
  const run = (args) => {
    try {
      return { status: 0, out: execFileSync(process.execPath,
        ["cli.mjs", ...args], { cwd, encoding: "utf8", timeout: 20000 }) };
    } catch (e) {
      return { status: e.status, out: `${e.stdout || ""}${e.stderr || ""}` };
    }
  };
  assert.equal(run(["path-quote"]).status, 2);
  const same = run(["path-quote", "--from-asset", "XLM",
    "--to-asset", "XLM", "--amount", "5", "--source", SRC]);
  assert.equal(same.status, 1);
  assert.match(same.out, /UNKNOWN \(invalid_request\)/);
});
