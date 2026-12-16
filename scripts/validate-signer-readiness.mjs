#!/usr/bin/env node
// Signer-readiness ground truth on testnet: a real 2-of-2 multisig
// account is created (friendbot, throwaway keys in memory only, never
// written), readiness is assessed from the Horizon account record
// BEFORE each attempt, then payments are attempted with one signature
// (must fail op_bad_auth) and with both (must succeed). A single-signer
// control account proves the ready path. Writes
// data/signer-validation.json (public keys + hashes only).
import { writeFileSync } from "node:fs";
import * as SDK from "@stellar/stellar-sdk";
import { HorizonProvider } from "../src/provider.js";
import { signerReadinessFromProvider } from "../src/signer-readiness.js";

const server = new SDK.Horizon.Server("https://horizon-testnet.stellar.org");
const provider = new HorizonProvider("testnet");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function fund(kp) {
  for (let i = 0; i < 6; i++) {
    try { const r = await fetch(`https://friendbot.stellar.org?addr=${kp.publicKey()}`); if (r.ok) return; } catch {}
    await sleep(2000 * (i + 1));
  }
  throw new Error("friendbot failed");
}
async function submit(sourceKp, signers, ops) {
  const acct = await server.loadAccount(sourceKp.publicKey());
  let builder = new SDK.TransactionBuilder(acct,
    { fee: SDK.BASE_FEE, networkPassphrase: SDK.Networks.TESTNET });
  for (const op of ops) builder = builder.addOperation(op);
  const tx = builder.setTimeout(120).build();
  for (const kp of signers) tx.sign(kp);
  try {
    const res = await server.submitTransaction(tx);
    return { ok: true, hash: res.hash, codes: null };
  } catch (e) {
    const codes = e.response?.data?.extras?.result_codes || null;
    return { ok: false, hash: e.response?.data?.extras?.hash || null,
      codes: codes || { local: String(e.message || e) } };
  }
}

const master = SDK.Keypair.random(), cosigner = SDK.Keypair.random(),
  control = SDK.Keypair.random(), dest = SDK.Keypair.random();
await Promise.all([master, cosigner, control, dest].map(fund));

// Turn `master` into a 2-of-2 multisig: co-signer weight 1, thresholds
// low 1 / med 2 / high 2. One set_options op; authorization is checked
// against the pre-change thresholds (high 1, master weight 1).
const setup = await submit(master, [master], [SDK.Operation.setOptions({
  signer: { ed25519PublicKey: cosigner.publicKey(), weight: 1 },
  lowThreshold: 1, medThreshold: 2, highThreshold: 2,
})]);
if (!setup.ok) throw new Error(`multisig setup failed: ${JSON.stringify(setup.codes)}`);

const results = [];
async function scenario(name, accountKp, availableKps, expectReadiness, expectOk, expectCode = null) {
  const readiness = await signerReadinessFromProvider(provider, accountKp.publicKey(), {
    operation: "payment", availableSigners: availableKps.map((k) => k.publicKey()),
    providerOpts: { fresh: true },
  });
  const attempt = await submit(accountKp, availableKps, [SDK.Operation.payment({
    destination: dest.publicKey(), asset: SDK.Asset.native(), amount: "1",
  })]);
  const txCode = attempt.codes?.transaction || null;
  const opCodes = attempt.codes?.operations || [];
  const correct = readiness.readiness === expectReadiness && attempt.ok === expectOk
    && (expectCode === null || txCode === expectCode || opCodes.includes(expectCode));
  results.push({ name, account: accountKp.publicKey(),
    availableSigners: availableKps.map((k) => k.publicKey()),
    readinessBeforeAttempt: readiness.readiness, threshold: readiness.threshold,
    thresholds: readiness.thresholds, masterWeight: readiness.masterWeight,
    totalWeight: readiness.totalWeight, multisigRequired: readiness.multisigRequired,
    availableWeight: readiness.available?.availableWeight ?? null,
    shortfall: readiness.available?.shortfall ?? null,
    minimalSignerSets: readiness.minimalSignerSets,
    readAtLedger: readiness.readAtLedger, source: readiness.source,
    attemptOk: attempt.ok, txHash: attempt.hash, chainResultCodes: attempt.codes,
    expectReadiness, expectOk, expectCode, correct });
  console.log(`${correct ? "OK " : "BAD"} ${name}: readiness=${readiness.readiness} attemptOk=${attempt.ok} txCode=${txCode} opCodes=${JSON.stringify(opCodes)}`);
  return readiness;
}

// Structural read first (no availability asserted).
const structural = await signerReadinessFromProvider(provider, master.publicKey(),
  { operation: "payment", providerOpts: { fresh: true } });
console.log(`structural: readiness=${structural.readiness} multisigRequired=${structural.multisigRequired} totalWeight=${structural.totalWeight} threshold=${structural.threshold}`);

await scenario("multisig master-only signature must fail op_bad_auth",
  master, [master], "insufficient_available_weight", false, "op_bad_auth");
await scenario("multisig both signatures succeed",
  master, [master, cosigner], "ready", true);
await scenario("single-signer control succeeds",
  control, [control], "ready", true);

const structuralCorrect = structural.readiness === "structurally_sufficient"
  && structural.multisigRequired === true && structural.totalWeight === 2
  && structural.threshold === 2;
const out = { generatedAt: new Date().toISOString(), network: "testnet",
  multisigAccount: master.publicKey(), cosigner: cosigner.publicKey(),
  controlAccount: control.publicKey(), setupTxHash: setup.hash,
  structural: { readiness: structural.readiness,
    multisigRequired: structural.multisigRequired, totalWeight: structural.totalWeight,
    threshold: structural.threshold, thresholds: structural.thresholds,
    signers: structural.signers, correct: structuralCorrect },
  total: results.length, correct: results.filter((r) => r.correct).length, results,
  note: "Throwaway testnet accounts; secret keys were held in memory only and never written. Readiness was assessed from the Horizon account record before each attempt." };
writeFileSync(new URL("../data/signer-validation.json", import.meta.url),
  JSON.stringify(out, null, 2));
console.log(`signer validation: ${out.correct}/${out.total} scenarios correct, structural ${structuralCorrect ? "OK" : "BAD"}`);
if (out.correct !== out.total || !structuralCorrect) process.exit(1);
