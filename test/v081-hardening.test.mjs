// v0.8.1 final hardening: version consistency, cryptographic approval,
// exact-XDR binding, REST provider parity, provider outage/timeout/stale
// never GO, security (tamper/replay/expired/wrong-network/modified-XDR/
// malicious MCP args/oversized REST+CSV). All offline, no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import { execFileSync } from "node:child_process";
import * as SDK from "@stellar/stellar-sdk";
import { VERSION } from "../src/version.js";
import { createProposal, verifyApproval, signingHandoff,
  approvalCanonicalPayload, createSignatureApprovalVerifier } from "../src/approval.js";
import { HorizonProvider, RpcProvider } from "../src/provider.js";
import { gatecheckOne, KNOWN_ISSUERS } from "../src/core.js";
import { createRestServer, REST_DEFAULT_VERSION } from "../src/rest.js";
import { validateToolArguments } from "../src/guardian.js";
import { parseCsvRows } from "../src/csv.js";

const DEST = "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H";
const USDC = KNOWN_ISSUERS.USDC.issuer;
const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");

test("v081 version consistency: package, lock, REST, MCP, CLI, docs", () => {
  assert.equal(VERSION, "2.1.5");
  assert.equal(JSON.parse(read("package.json")).version, VERSION);
  assert.equal(JSON.parse(read("package-lock.json")).version, VERSION);
  assert.equal(REST_DEFAULT_VERSION, VERSION);
  assert.match(read("mcp.mjs"), /serverInfo: \{ name: "stellar-gatecheck", version: VERSION \}/);
  assert.equal(execFileSync("node", ["cli.mjs", "--version"],
    { cwd: new URL("..", import.meta.url), encoding: "utf8" }).trim(), VERSION);
  assert.match(read("CHANGELOG.md"), new RegExp(`## ${VERSION.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} `));
  assert.match(read("evidence.html"), new RegExp(`Package version ${VERSION.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
  assert.match(read("README.md"), new RegExp(`v${VERSION.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
});

const result = (status = "GO") => ({ status,
  input: { destination: DEST, amount: "5", assetCode: "XLM", source: DEST },
  receipt: null, provenance: null });
const plan = { status: "GO", steps: [
  { id: "s1", kind: "payment", signerRole: "sender", signer: DEST, title: "Pay", idempotencyKey: "k1" }] };
const approvalFor = (p, over = {}) => ({ decision: "approved", approvedBy: "Zul",
  approvedAt: new Date().toISOString(), proposalDigest: p.proposalDigest,
  network: p.network, paymentDigest: p.paymentDigest, stepsDigest: p.stepsDigest,
  xdrDigest: p.xdrDigest, nonce: p.nonce,
  hostAttestation: { method: "host_session", attestedBy: "Zul",
    attestedAt: new Date().toISOString() }, ...over });
const fresh = (p) => ({ status: "GO", paymentDigest: p?.paymentDigest, checkedAt: new Date().toISOString() });

test("v081 approval: Ed25519 signature verifier, tamper/transplant refused", async () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const spki = publicKey.export({ type: "spki", format: "der" }).toString("base64");
  const verifier = createSignatureApprovalVerifier({ publicKey: spki });
  const p = await createProposal(result(), plan, "testnet");
  const a = approvalFor(p, { hostAttestation: { method: "host_signature",
    attestedBy: "Zul", attestedAt: new Date().toISOString() } });
  a.hostAttestation.signature = cryptoSign(null,
    Buffer.from(approvalCanonicalPayload(p, a)), privateKey).toString("base64");
  assert.equal((await verifyApproval(p, a, { trustedVerifier: verifier })).ok, true);
  // Label-only / unsigned refused even with verifier configured.
  const unsigned = approvalFor(p);
  assert.equal((await verifyApproval(p, unsigned, { trustedVerifier: verifier })).ok, false);
  // Transplant signature to another proposal / wrong network / tampered amount.
  const p2 = await createProposal(result(), plan, "mainnet");
  const transplanted = { ...a, proposalDigest: p2.proposalDigest, network: "mainnet",
    paymentDigest: p2.paymentDigest, stepsDigest: p2.stepsDigest,
    xdrDigest: p2.xdrDigest, nonce: p2.nonce };
  assert.equal((await verifyApproval(p2, transplanted, { trustedVerifier: verifier })).ok, false);
  const tampered = { ...a, approvedBy: "Mallory" };
  assert.equal((await verifyApproval(p, tampered, { trustedVerifier: verifier })).ok, false);
  // Wrong key refused.
  const other = generateKeyPairSync("ed25519");
  const wrongVerifier = createSignatureApprovalVerifier({
    publicKey: other.publicKey.export({ type: "spki", format: "der" }).toString("base64") });
  assert.equal((await verifyApproval(p, a, { trustedVerifier: wrongVerifier })).ok, false);
});

test("v081 approval: exact XDR bound, modified XDR refused at handoff", async () => {
  const xdr = new SDK.TransactionBuilder(new SDK.Account(DEST, "1"),
    { fee: SDK.BASE_FEE, networkPassphrase: SDK.Networks.TESTNET })
    .addOperation(SDK.Operation.payment({ destination: DEST,
      asset: SDK.Asset.native(), amount: "5" })).setTimeout(300).build().toXDR();
  const p = await createProposal(result(), plan, "testnet",
    { unsignedSteps: [{ step: "s1", unsignedXdr: xdr }] });
  assert.ok(p.xdrDigest && p.steps[0].xdrDigest);
  const a = approvalFor(p);
  assert.equal((await verifyApproval(p, a)).ok, true);
  assert.equal((await verifyApproval(p, { ...a, xdrDigest: "0".repeat(64) })).ok, false);
  assert.equal((await verifyApproval(p, { ...a, xdrDigest: undefined })).ok, false);
  const seen = new Set();
  const good = await signingHandoff(p, a, { network: "testnet", freshGatecheck: fresh(p), sdk: SDK,
    seenDigests: seen, unsignedSteps: [{ step: "s1", kind: "payment", unsignedXdr: xdr }] });
  assert.equal(good.ok, true);
  // Replay of the same approval refused.
  const replay = await signingHandoff(p, a, { network: "testnet", freshGatecheck: fresh(p), sdk: SDK,
    seenDigests: seen, unsignedSteps: [{ step: "s1", kind: "payment", unsignedXdr: xdr }] });
  assert.equal(replay.ok, false);
  // Modified XDR refused even with a fresh, valid approval.
  const p2 = await createProposal(result(), plan, "testnet",
    { unsignedSteps: [{ step: "s1", unsignedXdr: xdr }] });
  const modified = await signingHandoff(p2, approvalFor(p2),
    { network: "testnet", freshGatecheck: fresh(p2), sdk: SDK,
      unsignedSteps: [{ step: "s1", kind: "payment", unsignedXdr: xdr + "tampered" }] });
  assert.equal(modified.ok, false);
  assert.match(modified.errors.join(" "), /exact XDR/);
  // Expired proposal + wrong network refused.
  const expired = await createProposal(result(), plan, "testnet", { ttlSeconds: -1 });
  assert.equal((await verifyApproval(expired, approvalFor(expired))).ok, false);
  const wrongNet = await signingHandoff(p2, approvalFor(p2),
    { network: "mainnet", freshGatecheck: fresh(p2), sdk: SDK,
      unsignedSteps: [{ step: "s1", kind: "payment", unsignedXdr: xdr }] });
  assert.equal(wrongNet.ok, false);
});

// --- Provider fixtures (offline) ---
const jsonRes = (status, body) => ({ status, ok: status >= 200 && status < 300,
  json: async () => body });
const ledgerBody = (closedAt = new Date().toISOString()) =>
  ({ _embedded: { records: [{ sequence: 100, closed_at: closedAt,
    base_reserve_in_stroops: 5000000 }] } });
const acctBody = { id: DEST, sequence: "7", subentry_count: 1, num_sponsoring: 0,
  num_sponsored: 0, flags: { auth_required: false, auth_revocable: false, auth_immutable: false, auth_clawback_enabled: false }, data: {}, balances: [
    { asset_type: "native", balance: "100.0000000", selling_liabilities: "0.0000000",
      buying_liabilities: "0.0000000" },
    { asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: USDC,
      balance: "500.0000000", limit: "1000.0000000", buying_liabilities: "0.0000000",
      selling_liabilities: "0.0000000", is_authorized: true }] };
const horizonFetch = (over = {}) => async (url) => {
  if (url.includes("/ledgers")) return over.ledgers ? over.ledgers() : jsonRes(200, ledgerBody());
  if (url.includes("/fee_stats")) return over.fee ? over.fee()
    : jsonRes(200, { fee_charged: { mode: "100", p90: "200" } });
  if (url.includes("/accounts/")) {
    if (over.account) return over.account(url);
    const id = url.split("/accounts/")[1];
    return jsonRes(200, { ...acctBody, id,
      ...(id === USDC ? { subentry_count: 0,
        balances: acctBody.balances.filter((b) => b.asset_type === "native") } : {}) });
  }
  if (url.includes("/assets")) return jsonRes(200, { _embedded: { records: [
    { asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: USDC,
      balances: { authorized: "1000" }, accounts: { authorized: 10 }, flags: {} }] } });
  return jsonRes(404, {});
};
function fakeRpcServer(over = {}) {
  const entry = { balance: () => 1000000000n, seqNum: () => 42n,
    numSubEntries: () => 1, flags: () => 0, homeDomain: () => "", ext: () => null };
  const tl = { balance: () => 5000000000n, limit: () => 10000000000n, flags: () => 1,
    liabilities: () => ({ buying: () => 0n, selling: () => 0n }) };
  return {
    getLatestLedger: async () => ({ sequence: 777,
      closeTime: Math.floor(Date.now() / 1000), headerXdr: { baseReserve: 5000000 } }),
    getFeeStats: async () => ({ inclusionFee: { mode: "100", p90: "300" } }),
    getAccountEntry: async (id) => {
      if (id === DEST || id === USDC) return entry;
      throw new Error(`Account not found: ${id}`); },
    getTrustline: async () => tl,
    getTransaction: async () => ({ status: "SUCCESS", ledger: 778 }),
    getLedgerEntries: async () => ({ entries: [] }),
    ...over };
}
const rpcSdk = (server) => ({ ...SDK,
  rpc: { ...SDK.rpc, Server: class { constructor() { return server; } } } });

async function withRest(opts, fn) {
  const server = createRestServer(opts);
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try { return await fn(base); } finally { server.close(); }
}
const post = async (base, path, body) => {
  const res = await fetch(base + path, { method: "POST",
    headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};

test("v081 REST: Horizon and RPC injected providers, parity + capability 501", async () => {
  const horizon = new HorizonProvider("testnet", horizonFetch());
  await withRest({ provider: horizon }, async (base) => {
    const health = await (await fetch(base + "/health")).json();
    assert.equal(health.version, VERSION);
    const check = await post(base, "/v1/check",
      { destination: DEST, amount: "5", assetCode: "USDC", assetIssuer: USDC,
        network: "testnet", provider: "horizon" });
    assert.equal(check.status, 200); assert.equal(check.body.status, "GO");
    const wrongKind = await post(base, "/v1/check",
      { destination: DEST, amount: "5", network: "testnet", provider: "rpc" });
    assert.equal(wrongKind.status, 501);
    assert.equal(wrongKind.body.code, "capability_unavailable");
  });
  const rpc = new RpcProvider("testnet", { sdk: rpcSdk(fakeRpcServer()) });
  await withRest({ provider: rpc }, async (base) => {
    const check = await post(base, "/v1/check",
      { destination: DEST, amount: "5", assetCode: "USDC", assetIssuer: USDC,
        network: "testnet", provider: "rpc" });
    assert.equal(check.status, 200);
    assert.ok(["GO", "RISKY"].includes(check.body.status),
      `rpc verdict ${check.body.status}`);
    const asset = await post(base, "/v1/asset",
      { assetCode: "USDC", assetIssuer: USDC, network: "testnet", provider: "rpc" });
    assert.equal(asset.status, 501);
    assert.equal(asset.body.code, "capability_unavailable");
  });
  // providerFactory receives (network, requestedKind)
  const seen = [];
  await withRest({ providerFactory: async (network, kind) => {
      seen.push([network, kind]);
      return kind === "rpc" ? new RpcProvider(network, { sdk: rpcSdk(fakeRpcServer()) })
        : new HorizonProvider(network, horizonFetch()); } }, async (base) => {
    const r = await post(base, "/v1/check",
      { destination: DEST, amount: "5", network: "testnet", provider: "rpc" });
    assert.equal(r.status, 200);
    assert.deepEqual(seen, [["testnet", "rpc"]]);
  });
});

test("v081 provider: outage/timeout/stale/missing capability never GO", async () => {
  const pay = { destination: DEST, amount: "5", assetCode: "USDC", assetIssuer: USDC };
  // Outage: account read throws.
  const down = new HorizonProvider("testnet", async () => { throw new Error("down"); },
    { timeoutMs: 50 });
  assert.notEqual((await gatecheckOne(pay, down)).status, "GO");
  // Timeout: fetch never resolves, abort fires.
  const slow = new HorizonProvider("testnet",
    (url, { signal }) => new Promise((_, reject) =>
      signal.addEventListener("abort", () => {
        const e = new Error("aborted"); e.name = "AbortError"; reject(e); })),
    { timeoutMs: 30 });
  assert.notEqual((await gatecheckOne(pay, slow)).status, "GO");
  // Stale ledger: closed long ago.
  const stale = new HorizonProvider("testnet", horizonFetch({
    ledgers: () => jsonRes(200, ledgerBody(new Date(Date.now() - 3600e3).toISOString())) }));
  const staleVerdict = await gatecheckOne(pay, stale);
  assert.notEqual(staleVerdict.status, "GO");
  // RPC missing capability is typed, not partial data.
  const rpc = new RpcProvider("testnet", { sdk: rpcSdk(fakeRpcServer()) });
  await assert.rejects(() => rpc.getAssetStats("USDC", USDC),
    (e) => e.code === "CAPABILITY_UNAVAILABLE");
  // RPC outage on ledger read: verdict downgraded, never GO.
  const rpcDown = new RpcProvider("testnet", { sdk: rpcSdk(fakeRpcServer({
    getLatestLedger: async () => { throw new Error("rpc down"); } })) });
  assert.notEqual((await gatecheckOne(pay, rpcDown)).status, "GO");
});

test("v081 security: malicious MCP args, oversized REST body and CSV", async () => {
  assert.equal(validateToolArguments("gatecheck_check",
    { destination: DEST, amount: "5", memo: "x".repeat(100000) }).valid, false);
  assert.equal(validateToolArguments("gatecheck_batch",
    { payments: Array.from({ length: 501 }, () => ({})) }).valid, false);
  assert.equal(validateToolArguments("validate_xdr",
    { xdr: "A".repeat(200001) }).valid, false);
  assert.equal(validateToolArguments("gatecheck_check",
    { destination: DEST, amount: "5", network: "https://evil.example.com" }).valid, false);
  await withRest({ provider: new HorizonProvider("testnet", horizonFetch()),
    maxBodyBytes: 1024 }, async (base) => {
    const big = await post(base, "/v1/check",
      { destination: DEST, amount: "5", memo: "x".repeat(5000) });
    assert.equal(big.status, 413);
    assert.equal(big.body.code, "body_too_large");
  });
  assert.throws(() => parseCsvRows("a,b\n" + "1,2\n".repeat(10), { maxRows: 5 }),
    /maxRows/);
  assert.throws(() => parseCsvRows("x".repeat(100), { maxBytes: 10 }), /maxBytes/);
  assert.equal(parseCsvRows("a,b\n1,2\n").length, 2);
});
