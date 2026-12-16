#!/usr/bin/env node
// Sender-side ground truth on testnet: verdict (with source) computed BEFORE
// each attempt, then the payment is attempted and result codes compared.
// Writes data/sender-validation.json. Keys in memory only, never written.
import { writeFileSync } from "node:fs";
import * as SDK from "@stellar/stellar-sdk";
import { HorizonClient, gatecheckOne } from "../src/core.js";

const server = new SDK.Horizon.Server("https://horizon-testnet.stellar.org");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function fund(kp) {
  for (let i = 0; i < 6; i++) {
    try { const r = await fetch(`https://friendbot.stellar.org?addr=${kp.publicKey()}`); if (r.ok) return; } catch {}
    await sleep(2000 * (i + 1));
  }
  throw new Error("friendbot failed");
}
async function submit(kp, ops) {
  for (let i = 0; i < 4; i++) {
    try {
      const acct = await server.loadAccount(kp.publicKey());
      let tx = new SDK.TransactionBuilder(acct, { fee: SDK.BASE_FEE, networkPassphrase: SDK.Networks.TESTNET });
      for (const op of ops) tx = tx.addOperation(op);
      const built = tx.setTimeout(120).build(); built.sign(kp);
      const res = await server.submitTransaction(built);
      return { ok: true, hash: res.hash, codes: null };
    } catch (e) {
      const codes = e.response?.data?.extras?.result_codes;
      if (codes) return { ok: false, hash: e.response?.data?.extras?.hash || null, codes };
      if (i === 3) return { ok: false, hash: null, codes: { local: String(e.message || e) } };
      await sleep(2500);
    }
  }
}

const issuer = SDK.Keypair.random(), sender = SDK.Keypair.random(),
  poorSender = SDK.Keypair.random(), noTrustSender = SDK.Keypair.random(), recv = SDK.Keypair.random();
await Promise.all([issuer, sender, poorSender, noTrustSender, recv].map(fund));
const TOK = new SDK.Asset("TOK", issuer.publicKey());
// receiver + sender trustlines; sender gets 100 TOK, poorSender gets 5 TOK
await submit(recv, [SDK.Operation.changeTrust({ asset: TOK })]);
await submit(sender, [SDK.Operation.changeTrust({ asset: TOK })]);
await submit(poorSender, [SDK.Operation.changeTrust({ asset: TOK })]);
await submit(issuer, [SDK.Operation.payment({ destination: sender.publicKey(), asset: TOK, amount: "100" }),
  SDK.Operation.payment({ destination: poorSender.publicKey(), asset: TOK, amount: "5" })]);

const scenarios = [
  { name: "sender funded asset GO", from: sender, input: { destination: recv.publicKey(), amount: "25", assetCode: "TOK", assetIssuer: issuer.publicKey(), memo: "", source: sender.publicKey() },
    op: () => SDK.Operation.payment({ destination: recv.publicKey(), asset: TOK, amount: "25" }), expect: "GO" },
  { name: "sender underfunded asset op_underfunded", from: poorSender, input: { destination: recv.publicKey(), amount: "25", assetCode: "TOK", assetIssuer: issuer.publicKey(), memo: "", source: poorSender.publicKey() },
    op: () => SDK.Operation.payment({ destination: recv.publicKey(), asset: TOK, amount: "25" }), expect: "WILL_FAIL", code: "op_underfunded" },
  { name: "sender no trustline op_src_no_trust", from: noTrustSender, input: { destination: recv.publicKey(), amount: "25", assetCode: "TOK", assetIssuer: issuer.publicKey(), memo: "", source: noTrustSender.publicKey() },
    op: () => SDK.Operation.payment({ destination: recv.publicKey(), asset: TOK, amount: "25" }), expect: "WILL_FAIL", code: "op_src_no_trust" },
  { name: "sender native over spendable op_underfunded", from: sender, input: { destination: recv.publicKey(), amount: "999999", assetCode: "XLM", assetIssuer: "", memo: "", source: sender.publicKey() },
    op: () => SDK.Operation.payment({ destination: recv.publicKey(), asset: SDK.Asset.native(), amount: "999999" }), expect: "WILL_FAIL", code: "op_underfunded" },
  { name: "sender native funded GO", from: sender, input: { destination: recv.publicKey(), amount: "10", assetCode: "XLM", assetIssuer: "", memo: "", source: sender.publicKey() },
    op: () => SDK.Operation.payment({ destination: recv.publicKey(), asset: SDK.Asset.native(), amount: "10" }), expect: "GO" },
];

const results = [];
for (const sc of scenarios) {
  const verdict = await gatecheckOne(sc.input, new HorizonClient("testnet")); // fresh client, verdict BEFORE attempt
  const attempt = await submit(sc.from, [sc.op()]);
  const chainCodes = attempt.codes?.operations || [];
  const correct = verdict.status === sc.expect && (sc.expect === "GO" ? attempt.ok : !attempt.ok && chainCodes.includes(sc.code));
  results.push({ name: sc.name, verdictBeforeAttempt: verdict.status, findingCodes: verdict.findings.map((f) => f.code),
    receiptDigest: verdict.receipt?.digest, feeEstimate: verdict.feeEstimate || null,
    attemptOk: attempt.ok, txHash: attempt.hash, chainResultCodes: attempt.codes, correct });
  console.log(`${correct ? "OK " : "BAD"} ${sc.name}: verdict=${verdict.status} attemptOk=${attempt.ok} codes=${JSON.stringify(chainCodes)}`);
}
const out = { generatedAt: new Date().toISOString(), network: "testnet", total: results.length, correct: results.filter((r) => r.correct).length, results };
writeFileSync(new URL("../data/sender-validation.json", import.meta.url), JSON.stringify(out, null, 2));
console.log(`sender validation: ${out.correct}/${out.total} correct`);
if (out.correct !== out.total) process.exit(1);
