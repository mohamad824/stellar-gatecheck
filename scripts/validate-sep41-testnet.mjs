#!/usr/bin/env node
// SEP-41 / SAC transfer+admin ground truth on Stellar TESTNET.
//
// Creates three ephemeral accounts (issuer/alice/bob, secret keys in
// memory only, never written), funds them via friendbot, deploys the
// Stellar Asset Contract for a fresh classic test asset (PF41, issuer
// flags auth_revocable+auth_clawback_enabled set before trustlines),
// then for each step records the library simulation prediction
// (src/sep41.js simulateSep41TransferAdmin / verifySep41Sac, unsigned)
// BEFORE submitting the real signed transaction, and compares.
// Steps: deploy SAC, pre-mint transfer simulation failure, SAC mint,
// transfer, approve+allowance, transfer_from, burn, burn_from,
// clawback, set_authorized freeze (simulation failure + a real
// pre-assembled transaction that fails on-chain), unfreeze+transfer,
// set_admin round-trip with mint by the new admin, and a native-XLM
// SAC transfer. Writes data/sep41-testnet-validation.json (public
// keys + tx hashes only). Testnet only; amounts are raw i128 units
// (7 decimals: 1 token = 10_000_000 raw).
import { writeFileSync } from "node:fs";
import * as SDK from "@stellar/stellar-sdk";
import { verifySep41Sac, simulateSep41TransferAdmin } from "../src/sep41.js";

const RPC_URL = "https://soroban-testnet.stellar.org";
const HORIZON_URL = "https://horizon-testnet.stellar.org";
const PASSPHRASE = SDK.Networks.TESTNET;
const rpc = new SDK.rpc.Server(RPC_URL);
const horizon = new SDK.Horizon.Server(HORIZON_URL);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const RAW = (tokens) => (BigInt(tokens) * 10_000_000n).toString();

const issuer = SDK.Keypair.random();
const alice = SDK.Keypair.random();
const bob = SDK.Keypair.random();
const asset = new SDK.Asset("PF41", issuer.publicKey());
const contractId = asset.contractId(PASSPHRASE);
const nativeSac = SDK.Asset.native().contractId(PASSPHRASE);

const steps = [];
function record(step, prediction, actual, correct, extra = {}) {
  steps.push({ step, prediction, actual, correct, ...extra });
  console.log(`${correct ? "OK " : "BAD"} ${step}: predicted=${prediction} actual=${actual}` +
    (extra.txHash ? ` tx=${extra.txHash}` : ""));
}

async function fund(kp, label) {
  for (let i = 0; i < 8; i++) {
    try {
      const res = await fetch(`https://friendbot.stellar.org?addr=${kp.publicKey()}`);
      if (res.ok) {
        for (let j = 0; j < 20; j++) {
          try { await horizon.loadAccount(kp.publicKey()); return; }
          catch { await sleep(1500); }
        }
      }
    } catch { /* retry */ }
    await sleep(2500 * (i + 1));
  }
  throw new Error(`friendbot failed for ${label}`);
}

// Classic (Horizon) transaction signed by kp.
async function classic(kp, ops, label) {
  const acct = await horizon.loadAccount(kp.publicKey());
  let tx = new SDK.TransactionBuilder(acct,
    { fee: SDK.BASE_FEE, networkPassphrase: PASSPHRASE });
  for (const op of ops) tx = tx.addOperation(op);
  const built = tx.setTimeout(120).build();
  built.sign(kp);
  const res = await horizon.submitTransaction(built);
  console.log(`classic ${label}: tx=${res.hash} ledger=${res.ledger}`);
  return { hash: res.hash, ledger: res.ledger };
}

// Soroban transaction: simulate+assemble via prepareTransaction,
// sign with kp (tx source = kp = the authorizing actor in every
// step below), send, poll to completion.
async function soroban(kp, op, label, { expectSuccess = true } = {}) {
  const acct = await rpc.getAccount(kp.publicKey());
  const tx = new SDK.TransactionBuilder(acct,
    { fee: "100000", networkPassphrase: PASSPHRASE })
    .addOperation(op).setTimeout(300).build();
  const prepared = await rpc.prepareTransaction(tx);
  prepared.sign(kp);
  return sendPrepared(prepared, label, expectSuccess);
}
async function sendPrepared(prepared, label, expectSuccess = true) {
  const sent = await rpc.sendTransaction(prepared);
  if (sent.status === "ERROR")
    throw new Error(`${label} send error: ${JSON.stringify(sent.errorResult ?? sent)}`);
  let got = await rpc.getTransaction(sent.hash);
  for (let i = 0; i < 40 && got.status === "NOT_FOUND"; i++) {
    await sleep(2000);
    got = await rpc.getTransaction(sent.hash);
  }
  console.log(`soroban ${label}: tx=${sent.hash} status=${got.status} ledger=${got.ledger ?? null}`);
  if (expectSuccess && got.status !== "SUCCESS")
    throw new Error(`${label} expected SUCCESS, got ${got.status}`);
  return { hash: sent.hash, status: got.status, ledger: got.ledger ?? null,
           returnValue: got.returnValue ?? null };
}
const call = (cid, method, ...args) => new SDK.Contract(cid).call(method, ...args);
const addr = (a) => SDK.Address.fromString(a).toScVal();
const i128 = (v) => SDK.nativeToScVal(BigInt(v), { type: "i128" });

// Unsigned read simulation (balance/allowance/admin/authorized).
async function readSim(cid, method, args, source) {
  const acct = await rpc.getAccount(source);
  const tx = new SDK.TransactionBuilder(acct,
    { fee: "100000", networkPassphrase: PASSPHRASE })
    .addOperation(call(cid, method, ...args)).setTimeout(60).build();
  const sim = await rpc.simulateTransaction(tx);
  if (sim.error) throw new Error(`${method} sim error: ${sim.error}`);
  const value = SDK.scValToNative(sim.result.retval);
  return typeof value === "bigint" ? value.toString()
    : typeof value === "boolean" || typeof value === "number" ? value
    : value?.toString?.() ?? value;
}
const balanceOf = (who) => readSim(contractId, "balance", [addr(who)], alice.publicKey());
const allowanceOf = () => readSim(contractId, "allowance",
  [addr(alice.publicKey()), addr(bob.publicKey())], alice.publicKey());
const simulate = (amountRaw, extra = {}) => simulateSep41TransferAdmin(
  { assetCode: "PF41", assetIssuer: issuer.publicKey(),
    from: alice.publicKey(), to: bob.publicKey(),
    spender: bob.publicKey(), amountRaw, ...extra },
  { sdk: SDK, network: "testnet", timeoutMs: 60000 });

// --- setup -----------------------------------------------------------
await Promise.all([fund(issuer, "issuer"), fund(alice, "alice"), fund(bob, "bob")]);
console.log(`issuer=${issuer.publicKey()}\nalice=${alice.publicKey()}\nbob=${bob.publicKey()}`);
console.log(`asset=PF41:${issuer.publicKey()} sac=${contractId} nativeSac=${nativeSac}`);

const flagsTx = await classic(issuer, [SDK.Operation.setOptions({
  setFlags: SDK.AuthRevocableFlag | SDK.AuthClawbackEnabledFlag })], "issuer flags");
await Promise.all([
  classic(alice, [SDK.Operation.changeTrust({ asset, limit: "100000" })], "alice trust PF41"),
  classic(bob, [SDK.Operation.changeTrust({ asset, limit: "100000" })], "bob trust PF41"),
]);

// --- deploy SAC ------------------------------------------------------
const deploy = await soroban(issuer,
  SDK.Operation.createStellarAssetContract({ asset }), "deploy PF41 SAC");
record("deploy SAC for PF41 test asset", "SUCCESS", deploy.status,
  deploy.status === "SUCCESS", { txHash: deploy.hash, ledger: deploy.ledger });

const minimal = await verifySep41Sac(
  { assetCode: "PF41", assetIssuer: issuer.publicKey() },
  { sdk: SDK, network: "testnet", sourceAccount: alice.publicKey(),
    timeoutMs: 60000 });
record("verifySep41Sac PF41 SAC", "INTERFACE_VERIFIED_MINIMAL", minimal.status,
  minimal.status === "INTERFACE_VERIFIED_MINIMAL" &&
  minimal.contractId === contractId,
  { detail: { metadata: minimal.metadata, ledger: minimal.provenance.ledgerSequence } });

// --- pre-mint transfer simulation must fail (balance 0) --------------
const preMint = await simulate(RAW(250), { approveAmountRaw: RAW(100) });
record("simulate transfer 250 before mint (balance 0)",
  "TRANSFER_SIMULATION_FAILED", preMint.status,
  preMint.status === "TRANSFER_SIMULATION_FAILED" &&
  preMint.balances.from === "0" && preMint.admin.present === true &&
  preMint.admin.address === issuer.publicKey(),
  { detail: { balances: preMint.balances, allowanceRaw: preMint.allowanceRaw,
              admin: preMint.admin } });

// --- SAC mint 1000 to alice (admin = issuer) -------------------------
const mint = await soroban(issuer,
  call(contractId, "mint", addr(alice.publicKey()), i128(RAW(1000))), "mint 1000 -> alice");
record("SAC mint 1000 PF41 to alice (admin issuer)", "SUCCESS", mint.status,
  mint.status === "SUCCESS" && (await balanceOf(alice.publicKey())) === RAW(1000),
  { txHash: mint.hash, ledger: mint.ledger });

// --- simulate then transfer 250 alice -> bob -------------------------
const simTransfer = await simulate(RAW(250), { approveAmountRaw: RAW(100) });
const transferSim = simTransfer.simulations.find((s) => s.method === "transfer");
record("simulate transfer 250 alice->bob", "TRANSFER_SIMULATED", simTransfer.status,
  simTransfer.status === "TRANSFER_SIMULATED" &&
  transferSim.authRequired === true &&
  transferSim.authAddresses.includes(alice.publicKey()),
  { detail: { balances: simTransfer.balances, allowanceRaw: simTransfer.allowanceRaw,
              simulations: simTransfer.simulations.map((s) =>
                ({ method: s.method, outcome: s.outcome })) } });
const transfer = await soroban(alice,
  call(contractId, "transfer", addr(alice.publicKey()), addr(bob.publicKey()),
    i128(RAW(250))), "transfer 250 alice->bob");
record("transfer 250 alice->bob", "SUCCESS", transfer.status,
  transfer.status === "SUCCESS" &&
  (await balanceOf(alice.publicKey())) === RAW(750) &&
  (await balanceOf(bob.publicKey())) === RAW(250),
  { txHash: transfer.hash, ledger: transfer.ledger });

// --- approve 100 to bob (spender), allowance, transfer_from 40 -------
const latest = await rpc.getLatestLedger();
const expiration = latest.sequence + 10000;
const approve = await soroban(alice,
  call(contractId, "approve", addr(alice.publicKey()), addr(bob.publicKey()),
    i128(RAW(100)), SDK.nativeToScVal(expiration, { type: "u32" })),
  "approve bob 100");
record("approve spender bob 100 PF41", "SUCCESS", approve.status,
  approve.status === "SUCCESS" && (await allowanceOf()) === RAW(100),
  { txHash: approve.hash, ledger: approve.ledger, expirationLedger: expiration });

const simFrom = await simulate(RAW(40));
record("simulate transfer 40 (allowance 100)", "TRANSFER_SIMULATED", simFrom.status,
  simFrom.status === "TRANSFER_SIMULATED" && simFrom.allowanceRaw === RAW(100) &&
  simFrom.simulations.find((s) => s.method === "transfer_from")?.outcome === "simulated_ok",
  { detail: { allowanceRaw: simFrom.allowanceRaw } });
const transferFrom = await soroban(bob,
  call(contractId, "transfer_from", addr(bob.publicKey()),
    addr(alice.publicKey()), addr(bob.publicKey()), i128(RAW(40))),
  "transfer_from 40 alice->bob by spender bob");
record("transfer_from 40 by spender bob", "SUCCESS", transferFrom.status,
  transferFrom.status === "SUCCESS" &&
  (await balanceOf(alice.publicKey())) === RAW(710) &&
  (await balanceOf(bob.publicKey())) === RAW(290) &&
  (await allowanceOf()) === RAW(60),
  { txHash: transferFrom.hash, ledger: transferFrom.ledger });

// --- burn 10, burn_from 5 --------------------------------------------
const burn = await soroban(alice,
  call(contractId, "burn", addr(alice.publicKey()), i128(RAW(10))), "burn 10 alice");
record("burn 10 PF41 from alice", "SUCCESS", burn.status,
  burn.status === "SUCCESS" && (await balanceOf(alice.publicKey())) === RAW(700),
  { txHash: burn.hash, ledger: burn.ledger });
const burnFrom = await soroban(bob,
  call(contractId, "burn_from", addr(bob.publicKey()),
    addr(alice.publicKey()), i128(RAW(5))), "burn_from 5 alice by spender bob");
record("burn_from 5 PF41 by spender bob", "SUCCESS", burnFrom.status,
  burnFrom.status === "SUCCESS" &&
  (await balanceOf(alice.publicKey())) === RAW(695) &&
  (await allowanceOf()) === RAW(55),
  { txHash: burnFrom.hash, ledger: burnFrom.ledger });

// --- clawback 15 from alice (admin issuer) ----------------------------
const clawback = await soroban(issuer,
  call(contractId, "clawback", addr(alice.publicKey()), i128(RAW(15))),
  "clawback 15 from alice");
record("clawback 15 PF41 from alice (admin issuer)", "SUCCESS", clawback.status,
  clawback.status === "SUCCESS" && (await balanceOf(alice.publicKey())) === RAW(680),
  { txHash: clawback.hash, ledger: clawback.ledger });

// --- freeze bob: simulation fails + pre-assembled tx fails on-chain --
const preAssembledAcct = await rpc.getAccount(alice.publicKey());
const preTx = new SDK.TransactionBuilder(preAssembledAcct,
  { fee: "100000", networkPassphrase: PASSPHRASE })
  .addOperation(call(contractId, "transfer", addr(alice.publicKey()),
    addr(bob.publicKey()), i128(RAW(1)))).setTimeout(300).build();
const prePrepared = await rpc.prepareTransaction(preTx);
prePrepared.sign(alice);

const freeze = await soroban(issuer,
  call(contractId, "set_authorized", addr(bob.publicKey()),
    SDK.nativeToScVal(false, { type: "bool" })), "set_authorized bob false");
const authorizedBob = await readSim(contractId, "authorized",
  [addr(bob.publicKey())], alice.publicKey());
record("set_authorized bob=false (freeze)", "SUCCESS", freeze.status,
  freeze.status === "SUCCESS" && authorizedBob === false,
  { txHash: freeze.hash, ledger: freeze.ledger });

const simFrozen = await simulate(RAW(1));
record("simulate transfer 1 to frozen bob", "TRANSFER_SIMULATION_FAILED",
  simFrozen.status,
  simFrozen.status === "TRANSFER_SIMULATION_FAILED" &&
  simFrozen.admin.authorizedTo === false,
  { detail: { admin: simFrozen.admin } });
const frozenAttempt = await sendPrepared(prePrepared,
  "pre-assembled transfer 1 to frozen bob", false);
record("submit pre-assembled transfer 1 to frozen bob", "FAILED",
  frozenAttempt.status, frozenAttempt.status === "FAILED" &&
  (await balanceOf(alice.publicKey())) === RAW(680),
  { txHash: frozenAttempt.hash, ledger: frozenAttempt.ledger });

const unfreeze = await soroban(issuer,
  call(contractId, "set_authorized", addr(bob.publicKey()),
    SDK.nativeToScVal(true, { type: "bool" })), "set_authorized bob true");
record("set_authorized bob=true (unfreeze)", "SUCCESS", unfreeze.status,
  unfreeze.status === "SUCCESS", { txHash: unfreeze.hash, ledger: unfreeze.ledger });
const transfer1 = await soroban(alice,
  call(contractId, "transfer", addr(alice.publicKey()), addr(bob.publicKey()),
    i128(RAW(1))), "transfer 1 alice->bob after unfreeze");
record("transfer 1 alice->bob after unfreeze", "SUCCESS", transfer1.status,
  transfer1.status === "SUCCESS" &&
  (await balanceOf(alice.publicKey())) === RAW(679) &&
  (await balanceOf(bob.publicKey())) === RAW(291),
  { txHash: transfer1.hash, ledger: transfer1.ledger });

// --- set_admin round-trip: issuer -> bob -> issuer --------------------
const setAdminBob = await soroban(issuer,
  call(contractId, "set_admin", addr(bob.publicKey())), "set_admin bob");
const adminNow = await readSim(contractId, "admin", [], alice.publicKey());
record("set_admin issuer->bob", "SUCCESS", setAdminBob.status,
  setAdminBob.status === "SUCCESS" && adminNow === bob.publicKey(),
  { txHash: setAdminBob.hash, ledger: setAdminBob.ledger });
const mintByBob = await soroban(bob,
  call(contractId, "mint", addr(alice.publicKey()), i128(RAW(7))),
  "mint 7 -> alice by new admin bob");
record("mint 7 PF41 to alice by new admin bob", "SUCCESS", mintByBob.status,
  mintByBob.status === "SUCCESS" && (await balanceOf(alice.publicKey())) === RAW(686),
  { txHash: mintByBob.hash, ledger: mintByBob.ledger });
const setAdminBack = await soroban(bob,
  call(contractId, "set_admin", addr(issuer.publicKey())), "set_admin issuer (back)");
const adminBack = await readSim(contractId, "admin", [], alice.publicKey());
record("set_admin bob->issuer (restore)", "SUCCESS", setAdminBack.status,
  setAdminBack.status === "SUCCESS" && adminBack === issuer.publicKey(),
  { txHash: setAdminBack.hash, ledger: setAdminBack.ledger });

// --- native XLM SAC transfer 1 XLM alice -> bob -----------------------
const nativeMinimal = await verifySep41Sac({ assetCode: "XLM" },
  { sdk: SDK, network: "testnet", sourceAccount: alice.publicKey(),
    timeoutMs: 60000 });
const nativeSim = await simulateSep41TransferAdmin(
  { assetCode: "XLM", from: alice.publicKey(), to: bob.publicKey(),
    spender: bob.publicKey(), amountRaw: RAW(1) },
  { sdk: SDK, network: "testnet", timeoutMs: 60000 });
record("simulate native SAC transfer 1 XLM alice->bob", "TRANSFER_SIMULATED",
  nativeSim.status,
  nativeMinimal.status === "INTERFACE_VERIFIED_MINIMAL" &&
  nativeSim.status === "TRANSFER_SIMULATED" &&
  nativeSim.contractId === nativeSac,
  { detail: { balances: nativeSim.balances, admin: nativeSim.admin,
              simulations: nativeSim.simulations.map((s) =>
                ({ method: s.method, outcome: s.outcome })) } });
const bobNativeBefore = BigInt(await readSim(nativeSac, "balance",
  [addr(bob.publicKey())], alice.publicKey()));
const nativeTransfer = await soroban(alice,
  call(nativeSac, "transfer", addr(alice.publicKey()), addr(bob.publicKey()),
    i128(RAW(1))), "native SAC transfer 1 XLM alice->bob");
const bobNativeAfter = BigInt(await readSim(nativeSac, "balance",
  [addr(bob.publicKey())], alice.publicKey()));
record("native SAC transfer 1 XLM alice->bob", "SUCCESS", nativeTransfer.status,
  nativeTransfer.status === "SUCCESS" &&
  bobNativeAfter - bobNativeBefore === BigInt(RAW(1)),
  { txHash: nativeTransfer.hash, ledger: nativeTransfer.ledger });

// --- final state cross-check (SAC balance vs classic Horizon) ---------
const finalAlice = await balanceOf(alice.publicKey());
const finalBob = await balanceOf(bob.publicKey());
const finalAllowance = await allowanceOf();
const horizonAlice = (await horizon.loadAccount(alice.publicKey())).balances
  .find((b) => b.asset_code === "PF41");
const horizonBob = (await horizon.loadAccount(bob.publicKey())).balances
  .find((b) => b.asset_code === "PF41");
record("final PF41 balances SAC vs Horizon classic", "686/291 tokens, allowance 55",
  `${finalAlice}/${finalBob} raw, allowance ${finalAllowance} raw`,
  finalAlice === RAW(686) && finalBob === RAW(291) &&
  finalAllowance === RAW(55) &&
  horizonAlice.balance === "686.0000000" && horizonBob.balance === "291.0000000" &&
  horizonAlice.is_clawback_enabled === true,
  { detail: { horizonAlice: horizonAlice.balance, horizonBob: horizonBob.balance,
              aliceClawbackEnabled: horizonAlice.is_clawback_enabled } });

const out = {
  schema: "stellar-preflight/sep41-testnet-validation@1",
  generatedAt: new Date().toISOString(),
  network: "testnet",
  rpcUrl: RPC_URL, horizonUrl: HORIZON_URL,
  asset: { code: "PF41", issuer: issuer.publicKey(), sacContractId: contractId,
           decimals: 7, issuerFlags: ["auth_revocable", "auth_clawback_enabled"] },
  nativeSacContractId: nativeSac,
  accounts: { issuer: issuer.publicKey(), alice: alice.publicKey(),
              bob: bob.publicKey() },
  setupTx: { issuerFlags: flagsTx.hash },
  note: "Ephemeral testnet accounts created and friendbot-funded by this script; secret keys in memory only. Library simulation prediction recorded before each real submission. Amounts raw i128 (1 token = 10000000 raw).",
  steps,
  correct: steps.filter((s) => s.correct).length,
  total: steps.length,
  limitations: [
    "Testnet only, one freshly deployed SAC for a classic test asset plus the native SAC; generic Wasm SEP-41 tokens were not ground-truthed on-chain (mock-tested only).",
    "Simulation assumes authorization; real submissions here used tx source = authorizing actor. Third-party-source auth-entry signing was not exercised.",
    "A simulated_ok admin call (mint/clawback/set_authorized/set_admin) proves call shape with admin auth recorded, not that an arbitrary caller holds admin rights; the real admin steps above were signed by the actual admin.",
  ],
};
writeFileSync(new URL("../data/sep41-testnet-validation.json", import.meta.url),
  JSON.stringify(out, null, 2) + "\n");
console.log(`sep41 testnet validation: ${out.correct}/${out.total} correct -> data/sep41-testnet-validation.json`);
if (out.correct !== out.total) process.exitCode = 1;
