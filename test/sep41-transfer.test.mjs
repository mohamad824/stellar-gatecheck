// SEP-41 transfer/allowance/admin simulation (simulateSep41TransferAdmin
// in src/sep41.js) regression tests. Mock RPC only: no network.
// Fail-closed contract: evidence gaps are UNKNOWN, a host-rejected
// transfer simulation is TRANSFER_SIMULATION_FAILED, a generic token
// without admin() is admin.present=null (not a mismatch), and no
// status is ever a "safe" label. Nothing is signed or submitted.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as SDK from "@stellar/stellar-sdk";
import { simulateSep41TransferAdmin, SEP41_TRANSFER_STATUSES }
  from "../src/sep41.js";
import { KNOWN_ISSUERS } from "../src/core.js";

const USDC_ISSUER = KNOWN_ISSUERS.USDC.issuer;
const USDC_SAC = new SDK.Asset("USDC", USDC_ISSUER)
  .contractId(SDK.Networks.PUBLIC);
const FROM = SDK.Keypair.random().publicKey();
const TO = SDK.Keypair.random().publicKey();
const SPENDER = SDK.Keypair.random().publicKey();
const NOW = Date.parse("2026-12-16T03:20:00.000Z");
const LEDGER = 66019908;

function instanceVal(contractId, executableType = "stellar_asset") {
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
                  Buffer.from("ab".repeat(32), "hex")) } },
          storage: [],
        } },
    },
  };
}
const scv = (type, value) => SDK.nativeToScVal(value, { type });
const ok = (retval, auth = []) =>
  ({ latestLedger: LEDGER, result: { retval, auth } });
const authFor = (address) => [{
  credentials: { type: "sorobanCredentialsAddress",
    address: { type: "scAddressTypeAccount",
      accountId: { value: SDK.StrKey.decodeEd25519PublicKey(address) } } },
}];
const hostError = (msg) => ({ latestLedger: LEDGER, error: msg });

// Simulation queue order: minimal verify (decimals/name/symbol/
// balance) then balance_from/balance_to/allowance/transfer/
// transfer_from/approve/burn/burn_from/admin/authorized_from/
// authorized_to/mint/clawback/set_authorized/set_admin.
function defaultSims() {
  return [
    ok(scv("u32", 7)),
    ok(scv("string", `USDC:${USDC_ISSUER}`)),
    ok(scv("string", "USDC")),
    ok(scv("i128", 10000000000n)),
    ok(scv("i128", 10000000000n)),
    ok(scv("i128", 0n)),
    ok(scv("i128", 500000000n)),
    ok(scv("void", null), authFor(FROM)),
    ok(scv("void", null), authFor(SPENDER)),
    ok(scv("void", null), authFor(FROM)),
    ok(scv("void", null), authFor(FROM)),
    ok(scv("void", null), authFor(SPENDER)),
    ok(scv("address", SDK.Address.fromString(USDC_ISSUER))),
    ok(scv("bool", true)),
    ok(scv("bool", true)),
    ok(scv("void", null), authFor(USDC_ISSUER)),
    ok(scv("void", null), authFor(USDC_ISSUER)),
    ok(scv("void", null), authFor(USDC_ISSUER)),
    ok(scv("void", null), authFor(USDC_ISSUER)),
  ];
}
function mockRpc({ sims = null, entries = null,
    executable = "stellar_asset" } = {}) {
  const queue = [...(sims ?? defaultSims())];
  const server = {
    calls: [], sentTransactions: 0,
    async getNetwork() {
      server.calls.push("getNetwork");
      return { passphrase: SDK.Networks.PUBLIC, protocolVersion: 30 };
    },
    async getLatestLedger() {
      server.calls.push("getLatestLedger");
      return { sequence: LEDGER,
        closeTime: String(Math.floor(NOW / 1000) - 5) };
    },
    async getLedgerEntries() {
      server.calls.push("getLedgerEntries");
      return { latestLedger: LEDGER,
        entries: entries ?? [{ val: instanceVal(USDC_SAC, executable),
          liveUntilLedgerSeq: LEDGER + 100000,
          lastModifiedLedgerSeq: LEDGER - 10 }] };
    },
    async getAccount(id) {
      server.calls.push("getAccount");
      return new SDK.Account(id, "12345");
    },
    async simulateTransaction(tx) {
      server.calls.push("simulateTransaction");
      assert.equal(tx.signatures.length, 0,
        "simulation envelope must be unsigned");
      const next = queue.shift();
      if (next instanceof Error) throw next;
      if (next === undefined) throw new Error("mock sim queue empty");
      return next;
    },
    async sendTransaction() {
      server.sentTransactions++;
      throw new Error("sendTransaction must never be called");
    },
  };
  return server;
}
const input = { assetCode: "USDC", assetIssuer: USDC_ISSUER,
  from: FROM, to: TO, spender: SPENDER, amountRaw: "2500000000" };
const simulate = (inp, opts = {}) => simulateSep41TransferAdmin(inp, {
  sdk: SDK, network: "mainnet", now: () => NOW, ...opts });

test("sep41-transfer: full SAC probe simulated (transfer/allowance/approve/burn/admin), auth recorded, nothing sent, never safe", async () => {
  const rpcServer = mockRpc();
  const r = await simulate(input, { rpcServer });
  assert.equal(r.status, "TRANSFER_SIMULATED");
  assert.equal(r.verifiedTransferSimulation, true);
  assert.equal(r.contractId, USDC_SAC);
  assert.deepEqual(r.balances, { from: "10000000000", to: "0" });
  assert.equal(r.allowanceRaw, "500000000");
  assert.equal(r.expirationLedger, LEDGER + 1000);
  assert.equal(r.admin.present, true);
  assert.equal(r.admin.address, USDC_ISSUER);
  assert.equal(r.admin.authorizedFrom, true);
  assert.equal(r.admin.authorizedTo, true);
  assert.equal(r.admin.mintSimulated, true);
  assert.equal(r.admin.clawbackSimulated, true);
  assert.equal(r.admin.setAuthorizedSimulated, true);
  assert.equal(r.admin.setAdminSimulated, true);
  const transfer = r.simulations.find((s) => s.method === "transfer");
  assert.equal(transfer.outcome, "simulated_ok");
  assert.equal(transfer.authRequired, true);
  assert.deepEqual(transfer.authAddresses, [FROM]);
  assert.deepEqual(r.simulations.map((s) => s.method), [
    "balance_from", "balance_to", "allowance", "transfer",
    "transfer_from", "approve", "burn", "burn_from", "admin",
    "authorized_from", "authorized_to", "mint", "clawback",
    "set_authorized", "set_admin"]);
  assert.ok(r.simulations.every((s) => s.outcome === "simulated_ok"));
  assert.equal(r.minimalVerification.status, "INTERFACE_VERIFIED_MINIMAL");
  assert.equal(r.safetyLabel, null);
  assert.match(r.explanation, /not a safety label/);
  assert.equal(rpcServer.sentTransactions, 0);
});

test("sep41-transfer: host-rejected transfer -> TRANSFER_SIMULATION_FAILED with balances, other probes still recorded", async () => {
  const sims = defaultSims();
  sims[7] = hostError("HostError: Error(Contract, #10) insufficient balance");
  const r = await simulate({ ...input, amountRaw: "20000000000" },
    { rpcServer: mockRpc({ sims }) });
  assert.equal(r.status, "TRANSFER_SIMULATION_FAILED");
  assert.equal(r.reason, "transfer_simulation_failed");
  assert.equal(r.verifiedTransferSimulation, false);
  assert.equal(r.balances.from, "10000000000");
  assert.match(r.explanation, /below the amount/);
  assert.equal(r.admin.present, true);
  assert.equal(r.safetyLabel, null);
});

test("sep41-transfer: generic Wasm token without admin() -> admin.present=null, transfer still simulated", async () => {
  const sims = defaultSims();
  sims[1] = ok(scv("string", "Example Token"));
  sims[2] = ok(scv("string", "EXT"));
  sims[12] = hostError("HostError: function admin not found");
  const r = await simulate(
    { contractId: USDC_SAC, from: FROM, to: TO, spender: SPENDER,
      amountRaw: 100n },
    { rpcServer: mockRpc({ sims: sims.slice(0, 13),
        executable: "wasm" }) });
  assert.equal(r.status, "TRANSFER_SIMULATED");
  assert.equal(r.admin.present, null);
  assert.equal(r.admin.address, null);
  assert.equal(r.safetyLabel, null);
});

test("sep41-transfer: invalid from/to/spender/amount/expiration -> UNKNOWN before any RPC call", async () => {
  const rpcServer = mockRpc();
  for (const [inp, reason] of [
    [{ ...input, from: "GNOTREAL" }, "invalid_from_address"],
    [{ ...input, to: "" }, "invalid_to_address"],
    [{ ...input, spender: "CNOTREAL" }, "invalid_spender_address"],
    [{ ...input, amountRaw: "-1" }, "invalid_amount"],
    [{ ...input, amountRaw: "1.5" }, "invalid_amount"],
    [{ ...input, amountRaw: (1n << 127n).toString() }, "invalid_amount"],
    [{ ...input, approveAmountRaw: "x" }, "invalid_approve_amount"],
    [{ ...input, expirationLedger: -1 }, "invalid_expiration_ledger"],
    [{ ...input, expectedAdmin: "nope" }, "invalid_expected_admin"],
  ]) {
    const r = await simulate(inp, { rpcServer });
    assert.equal(r.status, "UNKNOWN", reason);
    assert.equal(r.reason, reason);
    assert.equal(r.safetyLabel, null, reason);
  }
  assert.deepEqual(rpcServer.calls, []);
});

test("sep41-transfer: minimal verification failure passes through, no transfer simulation attempted", async () => {
  const rpcServer = mockRpc({ entries: [] });
  const r = await simulate(input, { rpcServer });
  assert.equal(r.status, "NOT_DEPLOYED");
  assert.equal(r.verifiedTransferSimulation, false);
  assert.deepEqual(r.simulations, []);
  assert.equal(r.safetyLabel, null);
});

test("sep41-transfer: negative allowance -> INTERFACE_MISMATCH; wrong expected admin -> INTERFACE_MISMATCH", async () => {
  const sims = defaultSims();
  sims[6] = ok(scv("i128", -5n));
  const neg = await simulate(input,
    { rpcServer: mockRpc({ sims }) });
  assert.equal(neg.status, "INTERFACE_MISMATCH");
  assert.equal(neg.reason, "allowance_malformed");

  const wrongAdmin = await simulate(
    { ...input, expectedAdmin: FROM },
    { rpcServer: mockRpc() });
  assert.equal(wrongAdmin.status, "INTERFACE_MISMATCH");
  assert.equal(wrongAdmin.reason, "admin_mismatch");
  assert.equal(wrongAdmin.admin.address, USDC_ISSUER);
});

test("sep41-transfer: RPC transport failure during transfer probe -> UNKNOWN, never failed/simulated", async () => {
  const sims = defaultSims();
  sims[7] = new Error("mock RPC boom");
  const r = await simulate(input, { rpcServer: mockRpc({ sims }) });
  assert.equal(r.status, "UNKNOWN");
  assert.equal(r.reason, "rpc_unavailable");
  assert.equal(r.verifiedTransferSimulation, false);
  assert.equal(r.safetyLabel, null);
});

test("sep41-transfer: no spender -> allowance/approve/transfer_from/burn_from skipped; status list has no safe label", async () => {
  const sims = defaultSims();
  // minimal 4 + balance_from/to + transfer + burn + admin surface 7
  const queue = [...sims.slice(0, 6), sims[7], sims[10],
    ...sims.slice(12)];
  const r = await simulate(
    { assetCode: "USDC", assetIssuer: USDC_ISSUER, from: FROM, to: TO,
      amountRaw: "100" },
    { rpcServer: mockRpc({ sims: queue }) });
  assert.equal(r.status, "TRANSFER_SIMULATED");
  assert.equal(r.allowanceRaw, null);
  assert.deepEqual(r.simulations.map((s) => s.method), [
    "balance_from", "balance_to", "transfer", "burn", "admin",
    "authorized_from", "authorized_to", "mint", "clawback",
    "set_authorized", "set_admin"]);
  assert.deepEqual([...SEP41_TRANSFER_STATUSES], [
    "TRANSFER_SIMULATED", "TRANSFER_SIMULATION_FAILED",
    "INTERFACE_MISMATCH", "NOT_DEPLOYED", "UNKNOWN"]);
});
