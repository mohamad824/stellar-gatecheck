// Muxed contract W... (Protocol 30/CAP-84) + SEP-8 regulated
// assets + SEP-41 read-only allowance check. Mock fetch/RPC only:
// no network, nothing sent to any approval server, nothing signed.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as SDK from "@stellar/stellar-sdk";
import { evaluatePayment, gatecheckOne, verdictReceipt,
  validateAddress, isMuxedAddress, isMuxedContractAddress,
  decodeMuxedContractAddress, encodeMuxedContractAddress,
  KNOWN_ISSUERS } from "../src/core.js";
import { parseStellarTomlCurrencies, verifyIssuerIdentity,
  sep8RegulatedAssetInfo } from "../src/issuer-verification.js";
import { assetIntelligence } from "../src/asset.js";
import { buildRepairPlan } from "../src/repair.js";
import { parseSep7PayUri } from "../src/sep7.js";
import { verifySep41Sac, simulateSep41TransferAdmin,
  checkSep41Allowance, SEP41_ALLOWANCE_STATUSES }
  from "../src/sep41.js";

const USDC = KNOWN_ISSUERS.USDC.issuer;
const DEST = "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H";
const SAC = "CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA";
// SDK 17.5.0 StrKey.encodeMuxedContract vectors for SAC.
const W_ID = "1234567890123456789";
const W = "WAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOEJCCD2H32MBCW6V4";
const W_ZERO = "WAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOAAAAAAAAAAAAB22S";
const W_MAX = "WAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XP7777777777776KA6";

// --- 1. W... StrKey ---------------------------------------------------
test("muxed-w: decode/encode match SDK vectors (id, zero, uint64 max)", () => {
  assert.equal(isMuxedContractAddress(W), true);
  assert.deepEqual(decodeMuxedContractAddress(W),
    { address: W, contractId: SAC, muxedId: W_ID });
  assert.deepEqual(decodeMuxedContractAddress(W_ZERO),
    { address: W_ZERO, contractId: SAC, muxedId: "0" });
  assert.deepEqual(decodeMuxedContractAddress(W_MAX),
    { address: W_MAX, contractId: SAC,
      muxedId: "18446744073709551615" });
  for (const [w, id] of [[W, W_ID], [W_ZERO, 0n],
      [W_MAX, 18446744073709551615n]]) {
    assert.equal(encodeMuxedContractAddress(SAC, id), w);
    // Cross-check against the installed SDK, both directions.
    assert.equal(SDK.StrKey.isValidMuxedContract(w), true);
    const raw = SDK.StrKey.decodeMuxedContract(w);
    assert.equal(Buffer.from(raw.slice(0, 32)).toString("hex"),
      Buffer.from(SDK.StrKey.decodeContract(SAC)).toString("hex"));
    assert.equal(SDK.Address.fromString(w).type, "muxedContract");
    assert.equal(SDK.Address.fromString(w).toString(), w);
  }
  assert.equal(encodeMuxedContractAddress(SAC, -1), null);
  assert.equal(encodeMuxedContractAddress(SAC,
    "18446744073709551616"), null);
  assert.equal(encodeMuxedContractAddress(DEST, 1), null);
  assert.equal(encodeMuxedContractAddress(SAC, 1.5), null);
});

test("muxed-w: corrupted/wrong-shape W is invalid, never base contract", () => {
  const corrupt = `${W.slice(0, -1)}A`;
  assert.equal(isMuxedContractAddress(corrupt), false);
  assert.equal(decodeMuxedContractAddress(corrupt), null);
  assert.equal(decodeMuxedContractAddress(SAC), null);
  assert.equal(decodeMuxedContractAddress(DEST), null);
  assert.equal(decodeMuxedContractAddress(W.toLowerCase()), null);
  assert.equal(decodeMuxedContractAddress(` ${W} `), null);
  assert.equal(decodeMuxedContractAddress(null), null);
  // Classic validation contract unchanged: W is not a classic
  // payment destination for policy/allowlist purposes.
  assert.deepEqual(validateAddress(W), { ok: false, kind: null });
  // Regression: isMuxedAddress previously expected 41 raw bytes
  // for a 69-char StrKey and rejected every valid M... address.
  const muxed = new SDK.MuxedAccount(new SDK.Account(DEST, "1"), "42");
  assert.equal(isMuxedAddress(muxed.accountId()), true);
  assert.equal(validateAddress(muxed.accountId()).kind, "muxed");
});

test("muxed-w: classic verdict rejects W explicitly, id on verdict+receipt", async () => {
  const v = evaluatePayment(
    { destination: W, amount: "1", assetCode: "XLM" },
    { account: null, network: "mainnet",
      checkedAt: "2026-12-17T00:00:00Z" });
  assert.equal(v.status, "WILL_FAIL");
  const f = v.findings.find(
    (x) => x.code === "muxed_contract_destination_not_classic_payment");
  assert.ok(f, JSON.stringify(v.findings));
  assert.match(f.message, /muxed contract \(W\.\.\.\)/);
  assert.ok(f.message.includes(SAC) && f.message.includes(W_ID));
  assert.doesNotMatch(f.message, /checksum failed/);
  assert.match(f.fix, /SEP-41 transfer/);
  assert.deepEqual(v.destinationMuxedContract,
    { address: W, contractId: SAC, muxedId: W_ID });
  const receipt = await verdictReceipt(v, "mainnet");
  assert.deepEqual(receipt.destinationMuxedContract,
    { address: W, contractId: SAC, muxedId: W_ID });
  assert.equal(receipt.payment.destination, W);
  assert.ok(receipt.codes.includes(
    "muxed_contract_destination_not_classic_payment"));
  // No classic repair plan is built for a contract destination.
  const plan = buildRepairPlan(v, { allowStaleVerdict: true });
  assert.equal(plan.status, "WILL_FAIL_NO_REPAIR");
  assert.match(JSON.stringify(plan.blockers), /muxed id/);
  assert.ok(JSON.stringify(plan.blockers).includes(W_ID));
  // Corrupted W keeps the honest checksum failure.
  const bad = evaluatePayment(
    { destination: `${W.slice(0, -1)}A`, amount: "1" },
    { account: null, network: "mainnet" });
  assert.ok(bad.findings.some((x) => x.code === "invalid_destination"));
  assert.equal(bad.destinationMuxedContract, undefined);
});

test("muxed-w: W source/issuer and SEP-7 destination name the real reason", () => {
  const ctx = { account: null, network: "mainnet" };
  const src = evaluatePayment(
    { destination: DEST, amount: "1", source: W }, ctx);
  const sf = src.findings.find((x) => x.code === "invalid_source");
  assert.match(sf.message, /muxed contract \(W\.\.\.\)/);
  assert.ok(sf.message.includes(W_ID));
  const iss = evaluatePayment(
    { destination: DEST, amount: "1", assetCode: "TOK",
      assetIssuer: W }, ctx);
  const isf = iss.findings.find((x) => x.code === "invalid_issuer");
  assert.match(isf.message, /muxed contract \(W\.\.\.\)/);
  assert.match(isf.message, /SEP-41\/SAC-style/);
  const sep7 = parseSep7PayUri(
    `web+stellar:pay?destination=${W}&amount=1`);
  assert.equal(sep7.ok, false);
  assert.match(JSON.stringify(sep7.errors), /muxed contract/);
  assert.ok(JSON.stringify(sep7.errors).includes(W_ID));
});

// --- 2. SEP-8 regulated assets ---------------------------------------
const TOML_REGULATED = [
  'NETWORK_PASSPHRASE="Public Global Stellar Network ; September 2015"',
  "[[CURRENCIES]]",
  'code="USDC"',
  `issuer="${USDC}"`,
  "regulated=true",
  'approval_server="https://approve.example.com/sep8"',
  'approval_criteria="KYC required for all transfers"',
].join("\n");
const TOML_PLAIN = [
  "[[CURRENCIES]]", 'code="USDC"', `issuer="${USDC}"`,
].join("\n");
const tomlRes = (status, text, url) => ({ status,
  ok: status >= 200 && status < 300, url: url || "",
  headers: { get: () => null }, text: async () => text });
function mockTomlFetch(text, status = 200) {
  const calls = [];
  return { calls, fetchFn: async (url) => {
    calls.push(url); return tomlRes(status, text, url); } };
}

test("sep8: parser reads regulated/approval fields, aliases, strict types", () => {
  const parsed = parseStellarTomlCurrencies(TOML_REGULATED);
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.currencies, [{ code: "USDC", issuer: USDC,
    regulated: true,
    approvalServer: "https://approve.example.com/sep8",
    approvalCriteria: "KYC required for all transfers" }]);
  const upper = parseStellarTomlCurrencies(TOML_REGULATED
    .replace("regulated=", "REGULATED=")
    .replace("approval_server=", "APPROVAL_SERVER=")
    .replace("approval_criteria=", "APPROVAL_CRITERIA="));
  assert.equal(upper.ok, true);
  assert.equal(upper.currencies[0].regulated, true);
  // Plain entry: no SEP-8 fields invented.
  assert.deepEqual(parseStellarTomlCurrencies(TOML_PLAIN).currencies,
    [{ code: "USDC", issuer: USDC }]);
  // Wrong types / duplicate alias = malformed, never half-read.
  for (const bad of [
    TOML_REGULATED.replace("regulated=true", 'regulated="true"'),
    TOML_REGULATED.replace("regulated=true", "regulated=1"),
    `${TOML_REGULATED}\nREGULATED=false`,
    TOML_REGULATED.replace(
      'approval_server="https://approve.example.com/sep8"',
      "approval_server=42"),
  ]) assert.equal(parseStellarTomlCurrencies(bad).ok, false, bad);
  const info = sep8RegulatedAssetInfo(parsed.currencies[0],
    "https://example.com/.well-known/stellar.toml");
  assert.equal(info.regulated, true);
  assert.equal(info.approvalRequired, true);
  assert.equal(info.approvalServerValid, true);
  assert.equal(sep8RegulatedAssetInfo({ code: "USDC", issuer: USDC })
    .regulated, false);
  assert.equal(sep8RegulatedAssetInfo(null), null);
  const noServer = sep8RegulatedAssetInfo(
    { code: "X", issuer: USDC, regulated: true,
      approvalServer: "http://insecure.example.com" });
  assert.equal(noServer.regulated, true);
  assert.equal(noServer.approvalServerValid, false);
});

test("sep8: verifyIssuerIdentity surfaces regulatedAsset, contacts toml only", async () => {
  const { fetchFn, calls } = mockTomlFetch(TOML_REGULATED);
  const r = await verifyIssuerIdentity(
    { assetCode: "USDC", assetIssuer: USDC,
      homeDomain: "example.com" },
    { fetchFn, cache: new Map() });
  assert.equal(r.status, "IDENTITY_VERIFIED");
  assert.equal(r.regulatedAsset.regulated, true);
  assert.equal(r.regulatedAsset.approvalServer,
    "https://approve.example.com/sep8");
  assert.equal(r.regulatedAsset.approvalCriteria,
    "KYC required for all transfers");
  assert.equal(r.safetyLabel, null);
  // Only the stellar.toml was fetched; approval server untouched.
  assert.deepEqual(calls,
    ["https://example.com/.well-known/stellar.toml"]);
  const plain = mockTomlFetch(TOML_PLAIN);
  const p = await verifyIssuerIdentity(
    { assetCode: "USDC", assetIssuer: USDC,
      homeDomain: "example.com" },
    { fetchFn: plain.fetchFn, cache: new Map() });
  assert.equal(p.regulatedAsset.regulated, false);
  assert.deepEqual(p.matchedCurrency, { code: "USDC", issuer: USDC });
  const miss = mockTomlFetch(TOML_REGULATED);
  const m = await verifyIssuerIdentity(
    { assetCode: "NOPE", assetIssuer: USDC,
      homeDomain: "example.com" },
    { fetchFn: miss.fetchFn, cache: new Map() });
  assert.equal(m.status, "IDENTITY_MISMATCH");
  assert.equal(m.regulatedAsset, null);
});

const destAcct = { id: DEST, subentry_count: 1, num_sponsoring: 0,
  num_sponsored: 0, data: {}, balances: [
    { asset_type: "native", balance: "10.0000000" },
    { asset_type: "credit_alphanum4", asset_code: "USDC",
      asset_issuer: USDC, balance: "5.0000000",
      limit: "100.0000000", buying_liabilities: "0.0000000",
      is_authorized: true }] };
const issuerAcct = { id: USDC, home_domain: "example.com",
  subentry_count: 0, num_sponsoring: 0, num_sponsored: 0, data: {},
  balances: [{ asset_type: "native", balance: "10.0000000" }],
  flags: { auth_required: false, auth_revocable: false,
    auth_immutable: false, auth_clawback_enabled: false } };
const payUsdc = { destination: DEST, amount: "25",
  assetCode: "USDC", assetIssuer: USDC };
const evalCtx = (extra = {}) => ({ account: destAcct,
  issuerAccount: issuerAcct, baseReserve: 0.5, network: "mainnet",
  freshness: { state: "FRESH", ageSeconds: 0, maxAgeSeconds: 60 },
  checkedAt: "2026-12-17T00:00:00Z", ...extra });

test("sep8: verdict RISKY when regulated, unchanged when proven not, RISKY when unproven", () => {
  const regulated = sep8RegulatedAssetInfo(
    parseStellarTomlCurrencies(TOML_REGULATED).currencies[0],
    "https://example.com/.well-known/stellar.toml");
  const r = evaluatePayment(payUsdc, evalCtx({ regulatedAsset: regulated }));
  assert.equal(r.status, "RISKY");
  const f = r.findings.find((x) => x.code === "sep8_approval_required");
  assert.ok(f);
  assert.match(f.message, /SEP-8 regulated asset/);
  const serverUrl = new URL(
    f.message.match(/approval server (\S+)/)[1]);
  assert.equal(serverUrl.protocol, "https:");
  assert.equal(serverUrl.host, "approve.example.com");
  assert.equal(serverUrl.pathname, "/sep8");
  assert.match(f.message, /KYC required/);
  assert.match(f.message, /sent nothing to that server/);
  assert.match(f.fix, /tx-approve/);
  // Proven non-regulated: identical verdict to no check at all.
  const plain = evaluatePayment(payUsdc, evalCtx());
  assert.equal(plain.status, "GO");
  const checked = evaluatePayment(payUsdc, evalCtx({
    regulatedAsset: sep8RegulatedAssetInfo(
      { code: "USDC", issuer: USDC }) }));
  assert.equal(checked.status, "GO");
  assert.deepEqual(checked.findings.map((x) => x.code),
    plain.findings.map((x) => x.code));
  // Requested but unproven: fail-closed RISKY.
  const unknown = evaluatePayment(payUsdc, evalCtx({
    issuerVerification: { status: "UNKNOWN", reason: "toml_not_found",
      regulatedAsset: null } }));
  assert.equal(unknown.status, "RISKY");
  assert.ok(unknown.findings.some(
    (x) => x.code === "sep8_regulated_status_unknown"));
  // Regulated without a usable approval server is still RISKY.
  const noServer = evaluatePayment(payUsdc, evalCtx({
    regulatedAsset: sep8RegulatedAssetInfo(
      { code: "USDC", issuer: USDC, regulated: true }) }));
  assert.equal(noServer.status, "RISKY");
  assert.match(noServer.findings.find(
    (x) => x.code === "sep8_approval_required").message,
    /no approval_server is advertised/);
});

function mockProvider() {
  return { kind: "horizon", network: "mainnet", base: "mock://horizon",
    getAccount: async (id) => id === DEST ? destAcct
      : id === USDC ? issuerAcct : null,
    getLatestLedger: async () => ({ sequence: 1000,
      closedAt: new Date().toISOString(),
      baseReserveInStroops: 5000000 }),
    getBaseReserveStroops: async () => 5000000,
    getFeeEstimate: async () => ({ modeStroops: 100, p90Stroops: 100 }) };
}

test("sep8: gatecheckOne opt-in reads toml only; default and non-regulated unchanged", async () => {
  const baseline = await gatecheckOne(payUsdc, mockProvider());
  assert.equal(baseline.status, "GO");
  assert.equal(baseline.regulatedAsset, undefined);

  const reg = mockTomlFetch(TOML_REGULATED);
  const r = await gatecheckOne(payUsdc, mockProvider(), {
    dynamicIssuerVerification: { fetchFn: reg.fetchFn,
      cache: new Map() } });
  assert.equal(r.status, "RISKY");
  assert.ok(r.findings.some((x) => x.code === "sep8_approval_required"));
  assert.equal(r.regulatedAsset.regulated, true);
  assert.equal(r.issuerVerification.status, "IDENTITY_VERIFIED");
  assert.deepEqual(reg.calls,
    ["https://example.com/.well-known/stellar.toml"]);
  assert.deepEqual(r.receipt.sep8, { regulated: true,
    approvalServer: "https://approve.example.com/sep8",
    approvalServerValid: true });
  assert.ok(r.receipt.codes.includes("sep8_approval_required"));

  const plain = mockTomlFetch(TOML_PLAIN);
  const p = await gatecheckOne(payUsdc, mockProvider(), {
    dynamicIssuerVerification: { fetchFn: plain.fetchFn,
      cache: new Map() } });
  assert.equal(p.status, "GO");
  assert.deepEqual(p.findings.map((x) => x.code),
    baseline.findings.map((x) => x.code));
  assert.equal(p.regulatedAsset.regulated, false);
  assert.equal(p.receipt.sep8, undefined);

  const missing = mockTomlFetch("", 404);
  const u = await gatecheckOne(payUsdc, mockProvider(), {
    dynamicIssuerVerification: { fetchFn: missing.fetchFn,
      cache: new Map() } });
  assert.equal(u.status, "RISKY");
  assert.ok(u.findings.some(
    (x) => x.code === "sep8_regulated_status_unknown"));
});

test("sep8/asset: assetIntelligence signal; W issuer routed like C", async () => {
  const provider = { ...mockProvider(),
    getAssetStats: async () => null,
    listAssetsByCode: async () => [] };
  const reg = mockTomlFetch(TOML_REGULATED);
  const r = await assetIntelligence(provider, "USDC", USDC, {
    dynamicIssuerVerification: { fetchFn: reg.fetchFn,
      cache: new Map() } });
  assert.equal(r.identity.regulatedAsset.regulated, true);
  const sig = r.riskSignals.find((s) => s.code === "sep8_regulated_asset");
  assert.ok(sig && sig.severity === "high");
  const sigUrl = new URL(
    sig.explanation.match(/https:\/\/[^\s"']+/)[0]);
  assert.equal(sigUrl.host, "approve.example.com");
  assert.deepEqual(reg.calls,
    ["https://example.com/.well-known/stellar.toml"]);

  const w = await assetIntelligence(provider, "TOK", W, {});
  assert.equal(w.identity.verdict, "CONTRACT_ASSET_UNVERIFIED");
  assert.deepEqual(w.identity.muxedContract,
    { address: W, contractId: SAC, muxedId: W_ID });
  assert.ok(w.riskSignals.some(
    (s) => s.code === "muxed_contract_issuer_not_classic_asset"));
  assert.equal(w.identity.dynamicVerification.reason,
    "muxed_contract_issuer");
});

// --- 3. SEP-41 allowance ---------------------------------------------
const FROM = SDK.Keypair.random().publicKey();
const TO = SDK.Keypair.random().publicKey();
const SPENDER = SDK.Keypair.random().publicKey();
const NOW = Date.parse("2026-12-17T00:00:00.000Z");
const LEDGER = 66019908;
const USDC_SAC = new SDK.Asset("USDC", USDC)
  .contractId(SDK.Networks.PUBLIC);
function instanceVal(contractId) {
  return { type: "contractData", contractData: {
    ext: { type: "v0" },
    contract: { type: "scAddressTypeContract",
      contractId: { value: SDK.StrKey.decodeContract(contractId) } },
    key: { type: "scvLedgerKeyContractInstance" },
    durability: { name: "persistent", value: 1 },
    val: { type: "scvContractInstance", instance: {
      executable: { type: "contractExecutableStellarAsset" },
      storage: [] } } } };
}
const scv = (type, value) => SDK.nativeToScVal(value, { type });
const ok = (retval, auth = []) =>
  ({ latestLedger: LEDGER, result: { retval, auth } });
function mockRpc(sims) {
  const queue = [...sims];
  const server = { calls: [], sentTransactions: 0,
    async getNetwork() { server.calls.push("getNetwork");
      return { passphrase: SDK.Networks.PUBLIC, protocolVersion: 30 }; },
    async getLatestLedger() { server.calls.push("getLatestLedger");
      return { sequence: LEDGER,
        closeTime: String(Math.floor(NOW / 1000) - 5) }; },
    async getLedgerEntries() { server.calls.push("getLedgerEntries");
      return { latestLedger: LEDGER, entries: [
        { val: instanceVal(USDC_SAC),
          liveUntilLedgerSeq: LEDGER + 100000,
          lastModifiedLedgerSeq: LEDGER - 10 }] }; },
    async getAccount(id) { server.calls.push("getAccount");
      return new SDK.Account(id, "12345"); },
    async simulateTransaction(tx) {
      server.calls.push("simulateTransaction");
      assert.equal(tx.signatures.length, 0);
      const next = queue.shift();
      if (next instanceof Error) throw next;
      if (next === undefined) throw new Error("mock sim queue empty");
      return next; },
    async sendTransaction() { server.sentTransactions++;
      throw new Error("sendTransaction must never be called"); } };
  return server;
}
const minimalSims = () => [
  ok(scv("u32", 7)), ok(scv("string", `USDC:${USDC}`)),
  ok(scv("string", "USDC")), ok(scv("i128", 10000000000n))];
const allowanceInput = { assetCode: "USDC", assetIssuer: USDC,
  from: FROM, spender: SPENDER };
const checkAllowance = (inp, opts = {}) => checkSep41Allowance(inp, {
  sdk: SDK, network: "mainnet", now: () => NOW, ...opts });

test("allowance: sufficient with caller expiration; amount+expiry recorded", async () => {
  const rpcServer = mockRpc([...minimalSims(), ok(scv("i128", 500n))]);
  const r = await checkAllowance({ ...allowanceInput,
    requiredAmountRaw: "500",
    knownExpirationLedger: LEDGER + 100 }, { rpcServer });
  assert.equal(r.status, "ALLOWANCE_SUFFICIENT");
  assert.equal(r.allowanceRaw, "500");
  assert.equal(r.requiredAmountRaw, "500");
  assert.equal(r.sufficientForRequired, true);
  assert.equal(r.readyForTransferFrom, true);
  assert.equal(r.expirationLedger, LEDGER + 100);
  assert.equal(r.expirationSource, "caller_supplied");
  assert.equal(r.expirationState, "active");
  assert.equal(r.ledgersRemaining, 100);
  assert.equal(r.ledgerSequence, LEDGER);
  assert.equal(r.contractId, USDC_SAC);
  assert.equal(r.safetyLabel, null);
  assert.equal(rpcServer.sentTransactions, 0);
});

test("allowance: insufficient / zero / expired are distinct, never ready", async () => {
  const short = await checkAllowance({ ...allowanceInput,
    requiredAmountRaw: "501" },
    { rpcServer: mockRpc([...minimalSims(), ok(scv("i128", 500n))]) });
  assert.equal(short.status, "ALLOWANCE_INSUFFICIENT");
  assert.equal(short.sufficientForRequired, false);
  assert.equal(short.readyForTransferFrom, false);
  // No expiration supplied: honestly not exposed by SEP-41.
  assert.equal(short.expirationLedger, null);
  assert.equal(short.expirationSource, "not_exposed_by_sep41");
  assert.equal(short.expirationState, "unknown");
  assert.match(short.explanation, /not exposed by SEP-41/);

  const zero = await checkAllowance(allowanceInput,
    { rpcServer: mockRpc([...minimalSims(), ok(scv("i128", 0n))]) });
  assert.equal(zero.status, "ALLOWANCE_INSUFFICIENT");
  assert.equal(zero.reason, "allowance_zero");

  const expired = await checkAllowance({ ...allowanceInput,
    requiredAmountRaw: "1", knownExpirationLedger: LEDGER - 1 },
    { rpcServer: mockRpc([...minimalSims(), ok(scv("i128", 500n))]) });
  assert.equal(expired.status, "ALLOWANCE_EXPIRED");
  assert.equal(expired.expirationState, "expired");
  assert.equal(expired.ledgersRemaining, -1);
  assert.equal(expired.readyForTransferFrom, false);
  // Valid through the expiration ledger itself.
  const lastLedger = await checkAllowance({ ...allowanceInput,
    requiredAmountRaw: "1", knownExpirationLedger: LEDGER },
    { rpcServer: mockRpc([...minimalSims(), ok(scv("i128", 500n))]) });
  assert.equal(lastLedger.status, "ALLOWANCE_SUFFICIENT");
  assert.equal(lastLedger.ledgersRemaining, 0);
});

test("allowance: requireKnownExpiration fails closed before any RPC", async () => {
  const rpcServer = mockRpc([]);
  const r = await checkAllowance(allowanceInput,
    { rpcServer, requireKnownExpiration: true });
  assert.equal(r.status, "UNKNOWN");
  assert.equal(r.reason, "expiration_not_exposed");
  assert.deepEqual(rpcServer.calls, []);
});

test("allowance: sim error/auth/transport/malformed are UNKNOWN or mismatch", async () => {
  const hostErr = await checkAllowance(allowanceInput, { rpcServer:
    mockRpc([...minimalSims(),
      { latestLedger: LEDGER, error: "HostError: no allowance fn" }]) });
  assert.equal(hostErr.status, "UNKNOWN");
  assert.equal(hostErr.reason, "allowance_simulation_failed");
  assert.equal(hostErr.allowanceRaw, null);

  const auth = await checkAllowance(allowanceInput, { rpcServer:
    mockRpc([...minimalSims(), ok(scv("i128", 5n), [{ credentials: {
      type: "sorobanCredentialsAddress",
      address: { type: "scAddressTypeAccount",
        accountId: { value: SDK.StrKey.decodeEd25519PublicKey(FROM) } },
    } }])]) });
  assert.equal(auth.status, "UNKNOWN");
  assert.equal(auth.reason, "simulation_auth_unexpected");

  const transport = await checkAllowance(allowanceInput, { rpcServer:
    mockRpc([...minimalSims(), new Error("mock RPC boom")]) });
  assert.equal(transport.status, "UNKNOWN");
  assert.equal(transport.reason, "rpc_unavailable");

  const negative = await checkAllowance(allowanceInput, { rpcServer:
    mockRpc([...minimalSims(), ok(scv("i128", -5n))]) });
  assert.equal(negative.status, "INTERFACE_MISMATCH");
  assert.equal(negative.reason, "allowance_malformed");

  const wrongType = await checkAllowance(allowanceInput, { rpcServer:
    mockRpc([...minimalSims(), ok(scv("u32", 5))]) });
  assert.equal(wrongType.status, "INTERFACE_MISMATCH");
  assert.equal(wrongType.reason, "allowance_return_type_mismatch");
  for (const r of [hostErr, auth, transport, negative, wrongType]) {
    assert.equal(r.readyForTransferFrom, false);
    assert.equal(r.safetyLabel, null);
  }
  assert.deepEqual([...SEP41_ALLOWANCE_STATUSES], [
    "ALLOWANCE_SUFFICIENT", "ALLOWANCE_INSUFFICIENT",
    "ALLOWANCE_EXPIRED", "INTERFACE_MISMATCH", "NOT_DEPLOYED",
    "UNKNOWN"]);
});

test("allowance: invalid inputs UNKNOWN before RPC; W from/spender preserved", async () => {
  const rpcServer = mockRpc([]);
  for (const [inp, reason] of [
    [{ ...allowanceInput, from: "GNOTREAL" }, "invalid_from_address"],
    [{ ...allowanceInput, spender: "" }, "invalid_spender_address"],
    [{ ...allowanceInput, requiredAmountRaw: "-1" },
      "invalid_required_amount"],
    [{ ...allowanceInput, knownExpirationLedger: -1 },
      "invalid_expiration_ledger"],
  ]) {
    const r = await checkAllowance(inp, { rpcServer });
    assert.equal(r.status, "UNKNOWN", reason);
    assert.equal(r.reason, reason);
  }
  assert.deepEqual(rpcServer.calls, []);

  const wSpender = encodeMuxedContractAddress(USDC_SAC, "777");
  const r = await checkAllowance(
    { assetCode: "USDC", assetIssuer: USDC, from: W,
      spender: wSpender, requiredAmountRaw: "10" },
    { rpcServer: mockRpc([...minimalSims(), ok(scv("i128", 10n))]),
      sourceAccount: FROM });
  assert.equal(r.status, "ALLOWANCE_SUFFICIENT");
  assert.equal(r.from, W);
  assert.deepEqual(r.fromMuxedContract,
    { address: W, contractId: SAC, muxedId: W_ID });
  assert.deepEqual(r.spenderMuxedContract,
    { address: wSpender, contractId: USDC_SAC, muxedId: "777" });
});

test("sep41-w: W balanceFor and W transfer destination; W contractId rejected clearly", async () => {
  const bal = await verifySep41Sac(
    { assetCode: "USDC", assetIssuer: USDC },
    { sdk: SDK, network: "mainnet", now: () => NOW,
      rpcServer: mockRpc(minimalSims()),
      sourceAccount: FROM, balanceFor: W });
  assert.equal(bal.status, "INTERFACE_VERIFIED_MINIMAL");
  assert.equal(bal.metadata.balance.address, W);

  const badContract = await verifySep41Sac({ contractId: W },
    { sdk: SDK, network: "mainnet", now: () => NOW,
      rpcServer: mockRpc([]), sourceAccount: FROM });
  assert.equal(badContract.status, "UNKNOWN");
  assert.equal(badContract.reason, "invalid_contract_id");
  assert.match(badContract.explanation, /muxed contract \(W\.\.\.\)/);
  assert.ok(badContract.explanation.includes(W_ID));

  // minimal 4 + balance_from/to + transfer (no spender, no burn/admin)
  const sims = [...minimalSims(), ok(scv("i128", 1000n)),
    ok(scv("i128", 0n)),
    ok(scv("void", null), [{ credentials: {
      type: "sorobanCredentialsAddress",
      address: { type: "scAddressTypeAccount",
        accountId: { value: SDK.StrKey.decodeEd25519PublicKey(FROM) } },
    } }])];
  const transfer = await simulateSep41TransferAdmin(
    { assetCode: "USDC", assetIssuer: USDC, from: FROM, to: W,
      amountRaw: "100" },
    { sdk: SDK, network: "mainnet", now: () => NOW,
      rpcServer: mockRpc(sims), probeBurn: false, probeAdmin: false });
  assert.equal(transfer.status, "TRANSFER_SIMULATED");
  assert.equal(transfer.to, W);
  assert.deepEqual(transfer.simulations.map((s) => s.method),
    ["balance_from", "balance_to", "transfer"]);
});
