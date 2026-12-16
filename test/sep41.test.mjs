// Minimal SEP-41/SAC verification (src/sep41.js) regression tests.
// Mock RPC only: no test here touches the network. Live read-only
// evidence is recorded in docs/sep41-sac-verification.md.
// Fail-closed contract: every evidence gap is UNKNOWN, definitive
// absence is NOT_DEPLOYED, definitive disagreement is
// INTERFACE_MISMATCH, and no status is ever a "safe" label.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as SDK from "@stellar/stellar-sdk";
import { verifySep41Sac, unverifiedSep41,
  parseSep41ContractInstance, SEP41_VERIFICATION_STATUSES }
  from "../src/sep41.js";
import { KNOWN_ISSUERS } from "../src/core.js";

const USDC_ISSUER = KNOWN_ISSUERS.USDC.issuer;
const USDC_SAC = new SDK.Asset("USDC", USDC_ISSUER)
  .contractId(SDK.Networks.PUBLIC);
const NATIVE_SAC = SDK.Asset.native().contractId(SDK.Networks.PUBLIC);
const SOURCE = USDC_ISSUER;
const NOW = Date.parse("2026-12-16T03:20:00.000Z");
const LEDGER = 66019908;

// SDK-17-shaped contract-instance entry value.
function instanceVal(contractId, executableType = "stellar_asset",
    wasmHashHex = "ab".repeat(32)) {
  return {
    type: "contractData",
    contractData: {
      ext: { type: "v0" },
      contract: { type: "scAddressTypeContract",
        contractId: { value: SDK.StrKey.decodeContract(contractId) } },
      key: { type: "scvLedgerKeyContractInstance" },
      durability: { name: "persistent", value: 1 },
      val: { type: "scvContractInstance",
        instance: {
          executable: executableType === "stellar_asset"
            ? { type: "contractExecutableStellarAsset" }
            : { type: "contractExecutableWasm",
                wasmHash: { value: Uint8Array.from(
                  Buffer.from(wasmHashHex, "hex")) } },
          storage: [],
        } },
    },
  };
}
const scv = (type, value) => SDK.nativeToScVal(value, { type });

// Mock RPC server. `sims` is a queue of simulateTransaction results
// (or Errors / functions) consumed in call order
// decimals -> name -> symbol -> balance.
function mockRpc({ contractId = USDC_SAC, executable = "stellar_asset",
    entries = null, sims = null, passphrase = SDK.Networks.PUBLIC,
    closeTime = String(Math.floor(NOW / 1000) - 5),
    latestLedger = LEDGER, failAt = null } = {}) {
  const calls = [];
  const defaultSims = [
    { latestLedger, result: { retval: scv("u32", 7), auth: [] } },
    { latestLedger, result: { retval: scv("string",
      contractId === NATIVE_SAC ? "native" : `USDC:${USDC_ISSUER}`),
      auth: [] } },
    { latestLedger, result: { retval: scv("string",
      contractId === NATIVE_SAC ? "native" : "USDC"), auth: [] } },
    { latestLedger, result: { retval: scv("i128", 1234567n), auth: [] } },
  ];
  const queue = [...(sims ?? defaultSims)];
  const maybeFail = (label) => {
    calls.push(label);
    if (failAt === label) throw new Error(`mock ${label} boom`);
  };
  const server = {
    calls,
    sentTransactions: 0,
    async getNetwork() {
      maybeFail("getNetwork");
      return { passphrase, protocolVersion: 30 };
    },
    async getLatestLedger() {
      maybeFail("getLatestLedger");
      return { sequence: latestLedger, closeTime };
    },
    async getLedgerEntries() {
      maybeFail("getLedgerEntries");
      return { latestLedger,
        entries: entries ?? [{ val: instanceVal(contractId, executable),
          liveUntilLedgerSeq: latestLedger + 100000,
          lastModifiedLedgerSeq: latestLedger - 10 }] };
    },
    async getAccount(id) {
      maybeFail("getAccount");
      return new SDK.Account(id, "12345");
    },
    async simulateTransaction(tx) {
      maybeFail("simulateTransaction");
      assert.equal(tx.signatures.length, 0,
        "simulation envelope must be unsigned");
      const next = queue.shift();
      if (next instanceof Error) throw next;
      return typeof next === "function" ? next(tx) : next;
    },
    async sendTransaction() {
      server.sentTransactions++;
      throw new Error("sendTransaction must never be called");
    },
  };
  return server;
}
const verify = (input, opts = {}) => verifySep41Sac(input, {
  sdk: SDK, network: "mainnet", sourceAccount: SOURCE,
  now: () => NOW, ...opts });

test("sep41: USDC SAC verified minimal (instance + decimals/name/symbol/balance), never safe, nothing sent", async () => {
  const rpcServer = mockRpc();
  const r = await verify(
    { assetCode: "USDC", assetIssuer: USDC_ISSUER }, { rpcServer });
  assert.equal(r.status, "INTERFACE_VERIFIED_MINIMAL");
  assert.equal(r.verifiedMinimal, true);
  assert.equal(r.contractId, USDC_SAC);
  assert.equal(r.expectedKind, "sac");
  assert.equal(r.observedKind, "stellar_asset_contract");
  assert.equal(r.instance.executableType, "stellar_asset");
  assert.deepEqual(r.metadata, { decimals: 7,
    name: `USDC:${USDC_ISSUER}`, symbol: "USDC",
    balance: { address: SOURCE, amountRaw: "1234567", decimals: 7 } });
  assert.equal(r.confidence, "high");
  assert.equal(r.safetyLabel, null);
  assert.match(r.explanation, /not a safety label/);
  assert.ok(r.limitations.some((l) => /transfer/.test(l)));
  assert.equal(r.provenance.ledgerSequence, LEDGER);
  assert.equal(r.provenance.freshness.state, "FRESH");
  assert.ok(r.checks.every((c) => c.status === "pass"));
  assert.equal(rpcServer.sentTransactions, 0);
});

test("sep41: native XLM SAC verified (name/symbol are 'native', not 'XLM')", async () => {
  const r = await verify({ assetCode: "XLM" },
    { rpcServer: mockRpc({ contractId: NATIVE_SAC }) });
  assert.equal(r.status, "INTERFACE_VERIFIED_MINIMAL");
  assert.equal(r.contractId, NATIVE_SAC);
  assert.equal(r.metadata.name, "native");
  assert.equal(r.metadata.symbol, "native");
  assert.equal(r.safetyLabel, null);
});

test("sep41: generic Wasm SEP-41 verified at medium confidence with wasm hash; SAC expectation on Wasm mismatches", async () => {
  const sims = [
    { latestLedger: LEDGER, result: { retval: scv("u32", 6), auth: [] } },
    { latestLedger: LEDGER, result: { retval: scv("string", "Example Token"), auth: [] } },
    { latestLedger: LEDGER, result: { retval: scv("string", "EXT"), auth: [] } },
    { latestLedger: LEDGER, result: { retval: scv("i128", 0n), auth: [] } },
  ];
  const generic = await verify({ contractId: USDC_SAC },
    { rpcServer: mockRpc({ executable: "wasm", sims }) });
  assert.equal(generic.status, "INTERFACE_VERIFIED_MINIMAL");
  assert.equal(generic.observedKind, "wasm_contract");
  assert.equal(generic.instance.wasmHash, "ab".repeat(32));
  assert.equal(generic.confidence, "medium");
  assert.equal(generic.safetyLabel, null);

  const asSac = await verify(
    { assetCode: "USDC", assetIssuer: USDC_ISSUER },
    { rpcServer: mockRpc({ executable: "wasm" }) });
  assert.equal(asSac.status, "INTERFACE_MISMATCH");
  assert.equal(asSac.reason, "sac_executable_mismatch");
  assert.equal(asSac.verifiedMinimal, false);
});

test("sep41: absent instance -> NOT_DEPLOYED (definitive), expired TTL / wrong-contract entry -> UNKNOWN", async () => {
  const absent = await verify(
    { assetCode: "USDC", assetIssuer: USDC_ISSUER },
    { rpcServer: mockRpc({ entries: [] }) });
  assert.equal(absent.status, "NOT_DEPLOYED");
  assert.equal(absent.reason, "contract_instance_absent");
  assert.equal(absent.safetyLabel, null);

  const expired = await verify(
    { assetCode: "USDC", assetIssuer: USDC_ISSUER },
    { rpcServer: mockRpc({ entries: [{
      val: instanceVal(USDC_SAC), liveUntilLedgerSeq: LEDGER - 1,
      lastModifiedLedgerSeq: LEDGER - 10 }] }) });
  assert.equal(expired.status, "UNKNOWN");
  assert.equal(expired.reason, "instance_ttl_expired");

  const wrongContract = await verify(
    { assetCode: "USDC", assetIssuer: USDC_ISSUER },
    { rpcServer: mockRpc({ entries: [{
      val: instanceVal(NATIVE_SAC),
      liveUntilLedgerSeq: LEDGER + 1000,
      lastModifiedLedgerSeq: LEDGER - 10 }] }) });
  assert.equal(wrongContract.status, "UNKNOWN");
  assert.equal(wrongContract.reason, "instance_contract_mismatch");
});

test("sep41: metadata disagreement is INTERFACE_MISMATCH (symbol/decimals/negative balance/return type)", async () => {
  const withSim = (i, sim) => {
    const base = [
      { latestLedger: LEDGER, result: { retval: scv("u32", 7), auth: [] } },
      { latestLedger: LEDGER, result: { retval: scv("string", `USDC:${USDC_ISSUER}`), auth: [] } },
      { latestLedger: LEDGER, result: { retval: scv("string", "USDC"), auth: [] } },
      { latestLedger: LEDGER, result: { retval: scv("i128", 1n), auth: [] } },
    ];
    base[i] = sim;
    return mockRpc({ sims: base });
  };
  const input = { assetCode: "USDC", assetIssuer: USDC_ISSUER };
  const symbol = await verify(input, { rpcServer: withSim(2,
    { latestLedger: LEDGER, result: { retval: scv("string", "USDC.e"), auth: [] } }) });
  assert.equal(symbol.status, "INTERFACE_MISMATCH");
  assert.equal(symbol.reason, "symbol_mismatch");

  const decimals = await verify(input, { rpcServer: withSim(0,
    { latestLedger: LEDGER, result: { retval: scv("u32", 6), auth: [] } }) });
  assert.equal(decimals.status, "INTERFACE_MISMATCH");
  assert.equal(decimals.reason, "decimals_mismatch");

  const negative = await verify(input, { rpcServer: withSim(3,
    { latestLedger: LEDGER, result: { retval: scv("i128", -1n), auth: [] } }) });
  assert.equal(negative.status, "INTERFACE_MISMATCH");
  assert.equal(negative.reason, "balance_negative");

  const wrongType = await verify(input, { rpcServer: withSim(0,
    { latestLedger: LEDGER, result: { retval: scv("string", "7"), auth: [] } }) });
  assert.equal(wrongType.status, "INTERFACE_MISMATCH");
  assert.equal(wrongType.reason, "return_type_mismatch");
  for (const r of [symbol, decimals, negative, wrongType]) {
    assert.equal(r.verifiedMinimal, false);
    assert.equal(r.safetyLabel, null);
  }
});

test("sep41: simulation error / auth required / malformed metadata -> UNKNOWN, never mismatch or verified", async () => {
  const input = { assetCode: "USDC", assetIssuer: USDC_ISSUER };
  const simError = await verify(input, { rpcServer: mockRpc({
    sims: [{ latestLedger: LEDGER, error: "HostError: function not found" }] }) });
  assert.equal(simError.status, "UNKNOWN");
  assert.equal(simError.reason, "simulation_failed");

  const auth = await verify(input, { rpcServer: mockRpc({
    sims: [{ latestLedger: LEDGER,
      result: { retval: scv("u32", 7), auth: [{}] } }] }) });
  assert.equal(auth.status, "UNKNOWN");
  assert.equal(auth.reason, "simulation_auth_unexpected");

  const noRetval = await verify(input, { rpcServer: mockRpc({
    sims: [{ latestLedger: LEDGER, result: { auth: [] } }] }) });
  assert.equal(noRetval.status, "UNKNOWN");
  assert.equal(noRetval.reason, "simulation_no_return_value");

  const emptyName = await verify({ contractId: USDC_SAC },
    { rpcServer: mockRpc({ sims: [
      { latestLedger: LEDGER, result: { retval: scv("u32", 7), auth: [] } },
      { latestLedger: LEDGER, result: { retval: scv("string", "  "), auth: [] } },
    ] }) });
  assert.equal(emptyName.status, "UNKNOWN");
  assert.equal(emptyName.reason, "name_malformed");
});

test("sep41: wrong network / stale ledger / RPC failure / timeout -> UNKNOWN with provenance", async () => {
  const input = { assetCode: "USDC", assetIssuer: USDC_ISSUER };
  const wrongNet = await verify(input,
    { rpcServer: mockRpc({ passphrase: SDK.Networks.TESTNET }) });
  assert.equal(wrongNet.status, "UNKNOWN");
  assert.equal(wrongNet.reason, "network_mismatch");

  const stale = await verify(input, { rpcServer: mockRpc({
    closeTime: String(Math.floor(NOW / 1000) - 3600) }) });
  assert.equal(stale.status, "UNKNOWN");
  assert.equal(stale.reason, "stale_ledger");
  assert.equal(stale.provenance.freshness.state, "STALE");

  for (const failAt of ["getNetwork", "getLatestLedger",
      "getLedgerEntries", "getAccount", "simulateTransaction"]) {
    const r = await verify(input, { rpcServer: mockRpc({ failAt }) });
    assert.equal(r.status, "UNKNOWN", failAt);
    assert.equal(r.reason, "rpc_unavailable", failAt);
    assert.equal(r.safetyLabel, null, failAt);
  }

  const slow = mockRpc();
  slow.getNetwork = () => new Promise(() => {});
  const timedOut = await verify(input,
    { rpcServer: slow, timeoutMs: 100 });
  assert.equal(timedOut.status, "UNKNOWN");
  assert.equal(timedOut.reason, "timeout");
});

test("sep41: missing SDK/source/contract and invalid inputs -> UNKNOWN before any RPC call", async () => {
  const rpcServer = mockRpc();
  const noSdk = await verifySep41Sac(
    { assetCode: "USDC", assetIssuer: USDC_ISSUER },
    { rpcServer, sourceAccount: SOURCE, now: () => NOW });
  assert.equal(noSdk.status, "UNKNOWN");
  assert.equal(noSdk.reason, "sdk_required");

  const noSource = await verify(
    { assetCode: "USDC", assetIssuer: USDC_ISSUER },
    { rpcServer, sourceAccount: null });
  assert.equal(noSource.reason, "source_account_required");

  const badContract = await verify({ contractId: "CNOTREAL" },
    { rpcServer });
  assert.equal(badContract.reason, "invalid_contract_id");

  const missing = await verify({}, { rpcServer });
  assert.equal(missing.reason, "missing_contract_or_asset");

  const badIssuer = await verify(
    { assetCode: "USDC", assetIssuer: NATIVE_SAC }, { rpcServer });
  assert.equal(badIssuer.reason, "invalid_asset_issuer");

  assert.deepEqual(rpcServer.calls, [],
    "input validation failures must not touch RPC");
  for (const r of [noSdk, noSource, badContract, missing, badIssuer]) {
    assert.equal(r.status, "UNKNOWN");
    assert.equal(r.verifiedMinimal, false);
    assert.equal(r.safetyLabel, null);
  }
});

test("sep41: supplied contractId disagreeing with derived SAC -> INTERFACE_MISMATCH locally", async () => {
  const rpcServer = mockRpc();
  const r = await verify({ assetCode: "USDC", assetIssuer: USDC_ISSUER,
    contractId: NATIVE_SAC }, { rpcServer });
  assert.equal(r.status, "INTERFACE_MISMATCH");
  assert.equal(r.reason, "contract_id_mismatch");
  assert.deepEqual(rpcServer.calls, []);
});

test("sep41: custom RPC URL needs explicit passphrase and public https (SSRF refused)", async () => {
  const input = { assetCode: "USDC", assetIssuer: USDC_ISSUER };
  const noPass = await verify(input,
    { rpcUrl: "https://rpc.example.com" });
  assert.equal(noPass.status, "UNKNOWN");
  assert.equal(noPass.reason, "network_passphrase_required");

  for (const rpcUrl of ["https://127.0.0.1/rpc",
      "https://169.254.169.254/latest/meta-data",
      "http://rpc.example.com", "https://rpc.internal"]) {
    const r = await verify(input,
      { rpcUrl, networkPassphrase: SDK.Networks.PUBLIC });
    assert.equal(r.status, "UNKNOWN", rpcUrl);
    assert.equal(r.reason, "rpc_url_refused", rpcUrl);
  }
});

test("sep41: SAC expectation without asset checks name pattern + symbol agreement", async () => {
  const ok = await verify({ contractId: USDC_SAC, expectedKind: "sac" },
    { rpcServer: mockRpc() });
  assert.equal(ok.status, "INTERFACE_VERIFIED_MINIMAL");
  assert.equal(ok.assetCode, null);

  const badName = await verify(
    { contractId: USDC_SAC, expectedKind: "sac" },
    { rpcServer: mockRpc({ sims: [
      { latestLedger: LEDGER, result: { retval: scv("u32", 7), auth: [] } },
      { latestLedger: LEDGER, result: { retval: scv("string", "Totally Real USD"), auth: [] } },
    ] }) });
  assert.equal(badName.status, "INTERFACE_MISMATCH");
  assert.equal(badName.reason, "sac_name_pattern_mismatch");
});

test("sep41: parseSep41ContractInstance handles SDK17 shape and rejects garbage", () => {
  const ok = parseSep41ContractInstance(instanceVal(USDC_SAC), SDK, USDC_SAC);
  assert.deepEqual(ok, { ok: true, executableType: "stellar_asset",
    wasmHash: null, contractId: USDC_SAC });
  const wasm = parseSep41ContractInstance(
    instanceVal(USDC_SAC, "wasm"), SDK, USDC_SAC);
  assert.equal(wasm.executableType, "wasm");
  assert.equal(wasm.wasmHash, "ab".repeat(32));
  for (const garbage of [null, 42, {}, { type: "account" },
      "not-base64-xdr!!!"]) {
    assert.equal(parseSep41ContractInstance(garbage, SDK, USDC_SAC).ok,
      false, JSON.stringify(garbage));
  }
});

test("sep41: unverifiedSep41 is UNKNOWN-shaped; status list has no safe label", () => {
  const r = unverifiedSep41({ contractId: USDC_SAC });
  assert.equal(r.status, "UNKNOWN");
  assert.equal(r.reason, "not_requested");
  assert.equal(r.verifiedMinimal, false);
  assert.equal(r.safetyLabel, null);
  assert.deepEqual([...SEP41_VERIFICATION_STATUSES],
    ["INTERFACE_VERIFIED_MINIMAL", "INTERFACE_MISMATCH",
     "NOT_DEPLOYED", "UNKNOWN"]);
});
