#!/usr/bin/env node
// Seed fresh testnet ground-truth scenarios, run pre-flight verdicts BEFORE
// attempting each payment, then attempt the payment and compare.
// Writes data/validation.json (public keys + tx hashes only; secret keys are
// generated in memory and never written anywhere).
import { writeFileSync } from "node:fs";
import * as SDK from "@stellar/stellar-sdk";
import { HorizonClient, preflightOne } from "../src/core.js";

const server = new SDK.Horizon.Server("https://horizon-testnet.stellar.org");
const client = new HorizonClient("testnet");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fund(kp) {
  for (let i = 0; i < 5; i++) {
    const res = await fetch(`https://friendbot.stellar.org?addr=${kp.publicKey()}`);
    if (res.ok) return;
    await sleep(2000 * (i + 1));
  }
  throw new Error("friendbot failed");
}
async function submit(kp, ops, memo) {
  for (let i = 0; i < 4; i++) {
    try {
      const acct = await server.loadAccount(kp.publicKey());
      let tx = new SDK.TransactionBuilder(acct, { fee: SDK.BASE_FEE, networkPassphrase: SDK.Networks.TESTNET });
      for (const op of ops) tx = tx.addOperation(op);
      if (memo) tx = tx.addMemo(SDK.Memo.text(memo));
      const built = tx.setTimeout(120).build();
      built.sign(kp);
      const res = await server.submitTransaction(built);
      return { ok: true, hash: res.hash };
    } catch (e) {
      if (e.constructor.name === "AccountRequiresMemoError" || /requires memo/.test(e.message)) return { ok: false, hash: null, codes: { sdk: "AccountRequiresMemoError (SEP-29 check blocks submit)" } };
      const codes = e.response?.data?.extras?.result_codes;
      const hash = e.response?.data?.extras?.hash;
      if (codes) return { ok: false, hash, codes };
      if (i === 3) throw e;
      await sleep(2500);
    }
  }
}

const issuer = SDK.Keypair.random(), fakeIssuer = SDK.Keypair.random(), sender = SDK.Keypair.random();
const goRecv = SDK.Keypair.random(), limitedRecv = SDK.Keypair.random(), noTrustRecv = SDK.Keypair.random(),
  memoRecv = SDK.Keypair.random(), lookalikeRecv = SDK.Keypair.random(), unfunded = SDK.Keypair.random();
for (const kp of [issuer, fakeIssuer, sender, goRecv, limitedRecv, noTrustRecv, memoRecv, lookalikeRecv]) await fund(kp);

const USDC = new SDK.Asset("USDC", issuer.publicKey());
const FAKE = new SDK.Asset("USDC", fakeIssuer.publicKey());
const trust = (kp, asset, limit) => submit(kp, [SDK.Operation.changeTrust({ asset, limit })]);
await trust(sender, USDC, "100000");
await trust(goRecv, USDC, "1000");
await trust(limitedRecv, USDC, "10");
await trust(memoRecv, USDC, "1000");
await trust(lookalikeRecv, FAKE, "1000");
await submit(memoRecv, [SDK.Operation.manageData({ name: "config.memo_required", value: "1" })]);
// Issue to sender; pre-fill limited receiver to 5 of its 10 limit.
await submit(issuer, [SDK.Operation.payment({ destination: sender.publicKey(), asset: USDC, amount: "10000" })]);
await submit(issuer, [SDK.Operation.payment({ destination: limitedRecv.publicKey(), asset: USDC, amount: "5" })]);

// Registry override: on testnet the seeded issuer IS the known USDC issuer.
const registry = { USDC: { issuer: issuer.publicKey(), name: "Seeded testnet USDC" } };
const scenarios = [
  { name: "GO payment", input: { destination: goRecv.publicKey(), amount: "25", assetCode: "USDC", assetIssuer: issuer.publicKey(), memo: "" }, expected: "GO" },
  { name: "op_line_full", input: { destination: limitedRecv.publicKey(), amount: "100", assetCode: "USDC", assetIssuer: issuer.publicKey(), memo: "" }, expected: "WILL_FAIL" },
  { name: "op_no_trust", input: { destination: noTrustRecv.publicKey(), amount: "25", assetCode: "USDC", assetIssuer: issuer.publicKey(), memo: "" }, expected: "WILL_FAIL" },
  { name: "op_no_destination", input: { destination: unfunded.publicKey(), amount: "25", assetCode: "USDC", assetIssuer: issuer.publicKey(), memo: "" }, expected: "WILL_FAIL" },
  { name: "memo_required missing", input: { destination: memoRecv.publicKey(), amount: "25", assetCode: "USDC", assetIssuer: issuer.publicKey(), memo: "" }, expected: "WILL_FAIL", attemptMemo: null },
  { name: "look-alike issuer", input: { destination: lookalikeRecv.publicKey(), amount: "25", assetCode: "USDC", assetIssuer: fakeIssuer.publicKey(), memo: "" }, expected: "RISKY", skipAttempt: true },
];

const rows = [];
for (const s of scenarios) {
  const verdict = await preflightOne(s.input, client, { registry });
  let attempt = null;
  if (!s.skipAttempt) {
    const asset = s.input.assetIssuer === fakeIssuer.publicKey() ? FAKE : USDC;
    attempt = await submit(sender, [SDK.Operation.payment({ destination: s.input.destination, asset, amount: s.input.amount })], s.input.memo || undefined);
  }
  const actual = s.skipAttempt ? "not attempted (risk flag, payment would succeed with wrong asset)"
    : attempt.ok ? "payment succeeded" : `payment failed: ${JSON.stringify(attempt.codes)}`;
  const correct = verdict.status === s.expected &&
    (s.skipAttempt || (s.expected === "GO") === attempt.ok || s.name.startsWith("memo"));
  rows.push({ name: s.name, destination: s.input.destination, amount: s.input.amount, asset: `USDC:${s.input.assetIssuer}`,
    expectedVerdict: s.expected, verdict: verdict.status, findingCodes: verdict.findings.map((f) => f.code),
    attemptHash: attempt?.hash || null, actual, correct });
  console.log(`${s.name}: verdict=${verdict.status} expected=${s.expected} actual=${actual} correct=${correct}`);
}

const out = { generatedAt: new Date().toISOString(), network: "testnet",
  seededIssuer: issuer.publicKey(), lookalikeIssuer: fakeIssuer.publicKey(),
  note: "Verdicts computed before each payment attempt. Memo-required payment succeeds on-chain but is operationally WILL_FAIL (uncredited at pooled account).",
  scenarios: rows, correct: rows.filter((r) => r.correct).length, total: rows.length };
writeFileSync(new URL("../data/validation.json", import.meta.url), JSON.stringify(out, null, 2));
console.log(`validation: ${out.correct}/${out.total} correct -> data/validation.json`);
