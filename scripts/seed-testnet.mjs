#!/usr/bin/env node
// Seed fresh testnet ground-truth scenarios, run pre-flight verdicts BEFORE
// attempting each payment, then attempt the payment and compare.
// Writes data/validation.json (public keys + tx hashes only; secret keys are
// generated in memory and never written anywhere).
import { writeFileSync } from "node:fs";
import * as SDK from "@stellar/stellar-sdk";
import { HorizonClient, preflightOne, preflightBatch, parseCsv } from "../src/core.js";

const server = new SDK.Horizon.Server("https://horizon-testnet.stellar.org");
const client = new HorizonClient("testnet");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fund(kp) {
  for (let i = 0; i < 6; i++) {
    try {
      const res = await fetch(`https://friendbot.stellar.org?addr=${kp.publicKey()}`);
      if (res.ok) return;
    } catch { /* retry */ }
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
      if (e.constructor.name === "AccountRequiresMemoError" || /requires memo/.test(e.message))
        return { ok: false, hash: null, codes: { sdk: "AccountRequiresMemoError (SEP-29 check blocks submit)" } };
      const codes = e.response?.data?.extras?.result_codes;
      const hash = e.response?.data?.extras?.hash;
      if (codes) return { ok: false, hash: hash || null, codes };
      if (i === 3) return { ok: false, hash: null, codes: { local: String(e.message || e) } };
      await sleep(2500);
    }
  }
}
const pay = (destination, asset, amount) => SDK.Operation.payment({ destination, asset, amount });

const issuer = SDK.Keypair.random(), fakeIssuer = SDK.Keypair.random(),
  clawIssuer = SDK.Keypair.random(), authIssuer = SDK.Keypair.random(), sender = SDK.Keypair.random();
const goRecv = SDK.Keypair.random(), exactRecv = SDK.Keypair.random(), overRecv = SDK.Keypair.random(),
  noTrustRecv = SDK.Keypair.random(), memoRecv = SDK.Keypair.random(), lookalikeRecv = SDK.Keypair.random(),
  clawRecv = SDK.Keypair.random(), authRecv = SDK.Keypair.random(), lowReserveRecv = SDK.Keypair.random(),
  unfunded = SDK.Keypair.random(), unfundedNative = SDK.Keypair.random();
await Promise.all([issuer, fakeIssuer, clawIssuer, authIssuer, sender, goRecv, exactRecv, overRecv,
  noTrustRecv, memoRecv, lookalikeRecv, clawRecv, authRecv, lowReserveRecv].map(fund));

const USDC = new SDK.Asset("USDC", issuer.publicKey());
const FAKE = new SDK.Asset("USDC", fakeIssuer.publicKey());
const CLAW = new SDK.Asset("CLAW", clawIssuer.publicKey());
const AUTH = new SDK.Asset("AUTH", authIssuer.publicKey());
const trust = (kp, asset, limit) => submit(kp, [SDK.Operation.changeTrust({ asset, limit })]);

// Issuer flags first: clawback trustlines must be created after the flag.
await Promise.all([
  submit(clawIssuer, [SDK.Operation.setOptions({ setFlags: SDK.AuthRevocableFlag | SDK.AuthClawbackEnabledFlag })]),
  submit(authIssuer, [SDK.Operation.setOptions({ setFlags: SDK.AuthRequiredFlag | SDK.AuthRevocableFlag })]),
]);
// One tx per source account, all in parallel (sender opens 4 trustlines at once).
await Promise.all([
  submit(sender, [SDK.Operation.changeTrust({ asset: USDC, limit: "100000" }),
    SDK.Operation.changeTrust({ asset: FAKE, limit: "100000" }),
    SDK.Operation.changeTrust({ asset: CLAW, limit: "100000" }),
    SDK.Operation.changeTrust({ asset: AUTH, limit: "100000" })]),
  trust(goRecv, USDC, "1000"), trust(exactRecv, USDC, "10"), trust(overRecv, USDC, "10"),
  submit(memoRecv, [SDK.Operation.changeTrust({ asset: USDC, limit: "1000" }),
    SDK.Operation.manageData({ name: "config.memo_required", value: "1" })]),
  trust(lookalikeRecv, FAKE, "1000"), trust(clawRecv, CLAW, "1000"),
  trust(authRecv, AUTH, "1000"), trust(lowReserveRecv, USDC, "1000"),
]);

// Authorize sender for AUTH (receiver stays unauthorized for now).
await submit(authIssuer, [SDK.Operation.setTrustLineFlags({ trustor: sender.publicKey(), asset: AUTH, flags: { authorized: true } })]);

// Issue balances; pre-fill boundary receivers to 5 of their 10 limit.
await Promise.all([
  submit(issuer, [pay(sender.publicKey(), USDC, "10000"), pay(exactRecv.publicKey(), USDC, "5"), pay(overRecv.publicKey(), USDC, "5")]),
  submit(fakeIssuer, [pay(sender.publicKey(), FAKE, "1000")]),
  submit(clawIssuer, [pay(sender.publicKey(), CLAW, "1000")]),
  submit(authIssuer, [pay(sender.publicKey(), AUTH, "1000")]),
]);
// Drain low-reserve receiver to exactly its minimum (trustline subentry -> min 1.5 XLM).
// A payment cannot take an account below its reserve (op_underfunded), and a
// failed tx fee cannot either (tx_insufficient_balance) — below-reserve is
// unreachable under current protocol; do not label this scenario as such.
{
  const acct = await server.loadAccount(lowReserveRecv.publicKey());
  const bal = Number(acct.balances.find((b) => b.asset_type === "native").balance);
  await submit(lowReserveRecv, [pay(sender.publicKey(), SDK.Asset.native(), (bal - 1.5 - 0.00001).toFixed(7))]);
}

const registry = { USDC: { issuer: issuer.publicKey(), name: "Seeded testnet USDC" } };
const muxedMemo = new SDK.MuxedAccount(await server.loadAccount(memoRecv.publicKey()), "424242").accountId();
const I = issuer.publicKey(), F = fakeIssuer.publicKey();
const inp = (destination, amount, assetCode, assetIssuer, memo = "") => ({ destination, amount, assetCode, assetIssuer, memo });

// expectAttempt: "success" | "fail" | "local" (SDK/build rejects) | "skip"
const scenarios = [
  { name: "GO native XLM", input: inp(goRecv.publicKey(), "5", "XLM", ""), expected: "GO", asset: SDK.Asset.native(), expectAttempt: "success" },
  { name: "GO trustline payment", input: inp(goRecv.publicKey(), "25", "USDC", I), expected: "GO", asset: USDC, expectAttempt: "success" },
  { name: "GO exact trustline boundary (5 of remaining 5)", input: inp(exactRecv.publicKey(), "5", "USDC", I), expected: "GO", asset: USDC, expectAttempt: "success" },
  { name: "op_line_full over by 0.0000001", input: inp(overRecv.publicKey(), "5.0000001", "USDC", I), expected: "WILL_FAIL", asset: USDC, expectAttempt: "fail" },
  { name: "op_no_trust", input: inp(noTrustRecv.publicKey(), "25", "USDC", I), expected: "WILL_FAIL", asset: USDC, expectAttempt: "fail" },
  { name: "op_no_destination (asset)", input: inp(unfunded.publicKey(), "25", "USDC", I), expected: "WILL_FAIL", asset: USDC, expectAttempt: "fail" },
  { name: "op_no_destination (native 0.5 XLM payment op)", input: inp(unfundedNative.publicKey(), "0.5", "XLM", ""), expected: "WILL_FAIL", asset: SDK.Asset.native(), expectAttempt: "fail" },
  { name: "memo_required missing", input: inp(memoRecv.publicKey(), "25", "USDC", I), expected: "WILL_FAIL", asset: USDC, expectAttempt: "fail" },
  { name: "memo_required with memo", input: inp(memoRecv.publicKey(), "25", "USDC", I, "invoice-42"), expected: "GO", asset: USDC, expectAttempt: "success" },
  { name: "muxed destination to memo-required account", input: inp(muxedMemo, "10", "USDC", I), expected: "GO", asset: USDC, expectAttempt: "success" },
  { name: "look-alike issuer (succeeds, wrong asset)", input: inp(lookalikeRecv.publicKey(), "25", "USDC", F), expected: "RISKY", asset: FAKE, expectAttempt: "success" },
  { name: "clawback-enabled trustline (succeeds, issuer can claw back)", input: inp(clawRecv.publicKey(), "25", "CLAW", clawIssuer.publicKey()), expected: "RISKY", asset: CLAW, expectAttempt: "success" },
  { name: "unauthorized trustline (auth_required)", input: inp(authRecv.publicKey(), "25", "AUTH", authIssuer.publicKey()), expected: "WILL_FAIL", asset: AUTH, expectAttempt: "fail" },
  { name: "destination at minimum reserve receives XLM", input: inp(lowReserveRecv.publicKey(), "5", "XLM", ""), expected: "GO", asset: SDK.Asset.native(), expectAttempt: "success" },
  { name: "invalid amount zero", input: inp(goRecv.publicKey(), "0", "USDC", I), expected: "WILL_FAIL", asset: USDC, expectAttempt: "local" },
  { name: "invalid amount negative", input: inp(goRecv.publicKey(), "-5", "USDC", I), expected: "WILL_FAIL", asset: USDC, expectAttempt: "local" },
  { name: "invalid amount 8 decimals", input: inp(goRecv.publicKey(), "1.00000001", "USDC", I), expected: "WILL_FAIL", asset: USDC, expectAttempt: "local" },
  { name: "invalid destination checksum", input: inp(goRecv.publicKey().slice(0, -1) + "A", "25", "USDC", I), expected: "WILL_FAIL", asset: USDC, expectAttempt: "local" },
  { name: "invalid asset code", input: inp(goRecv.publicKey(), "25", "USDC!", I), expected: "WILL_FAIL", asset: null, expectAttempt: "local" },
  { name: "invalid issuer address", input: inp(goRecv.publicKey(), "25", "USDC", "GXXX"), expected: "WILL_FAIL", asset: null, expectAttempt: "local" },
  { name: "memo over 28 bytes", input: inp(goRecv.publicKey(), "25", "USDC", I, "x".repeat(40)), expected: "WILL_FAIL", asset: USDC, expectAttempt: "local" },
];

const rows = [];
for (const s of scenarios) {
  client.cache.clear();
  const verdict = await preflightOne(s.input, client, { registry });
  let attempt = null, actual;
  if (s.expectAttempt === "local") {
    // Prove the payment cannot even be built/submitted as specified.
    try {
      if (!s.asset) throw new Error("invalid asset specification");
      const op = pay(s.input.destination, s.asset, s.input.amount);
      if (s.input.memo) SDK.Memo.text(s.input.memo);
      // Address checksum / amount are validated by SDK constructors above;
      // if construction passed, submission would be the rejection point.
      attempt = await submit(sender, [op], s.input.memo || undefined);
      actual = attempt.ok ? "payment succeeded (unexpected)" : `rejected: ${JSON.stringify(attempt.codes)}`;
    } catch (e) { actual = `rejected locally: ${e.message}`; }
  } else {
    attempt = await submit(sender, [pay(s.input.destination, s.asset, s.input.amount)], s.input.memo || undefined);
    actual = attempt.ok ? "payment succeeded" : `payment failed: ${JSON.stringify(attempt.codes)}`;
  }
  const attemptMatches = s.expectAttempt === "success" ? attempt?.ok === true
    : s.expectAttempt === "fail" ? attempt?.ok === false
    : !actual.startsWith("payment succeeded");
  const correct = verdict.status === s.expected && attemptMatches;
  rows.push({ name: s.name, destination: s.input.destination, amount: s.input.amount,
    asset: s.input.assetIssuer ? `${s.input.assetCode}:${s.input.assetIssuer}` : s.input.assetCode,
    expectedVerdict: s.expected, verdict: verdict.status, findingCodes: verdict.findings.map((f) => f.code),
    attemptHash: attempt?.hash || null, actual, correct });
  console.log(`${s.name}: verdict=${verdict.status} expected=${s.expected} actual=${actual} correct=${correct}`);
}

// Sequential state-change scenarios: authorize -> GO, then freeze -> WILL_FAIL.
for (const [name, setup, expected, expectAttempt] of [
  ["authorized after issuer approval", async () => submit(authIssuer, [SDK.Operation.setTrustLineFlags({ trustor: authRecv.publicKey(), asset: AUTH, flags: { authorized: true } })]), "GO", "success"],
  ["frozen trustline (deauthorized after funding)", async () => submit(authIssuer, [SDK.Operation.setTrustLineFlags({ trustor: authRecv.publicKey(), asset: AUTH, flags: { authorized: false } })]), "WILL_FAIL", "fail"],
]) {
  await setup();
  const input = inp(authRecv.publicKey(), "10", "AUTH", authIssuer.publicKey());
  client.cache.clear();
  const verdict = await preflightOne(input, client, { registry });
  const attempt = await submit(sender, [pay(input.destination, AUTH, input.amount)]);
  const actual = attempt.ok ? "payment succeeded" : `payment failed: ${JSON.stringify(attempt.codes)}`;
  const correct = verdict.status === expected && attempt.ok === (expectAttempt === "success");
  rows.push({ name, destination: input.destination, amount: input.amount, asset: `AUTH:${authIssuer.publicKey()}`,
    expectedVerdict: expected, verdict: verdict.status, findingCodes: verdict.findings.map((f) => f.code),
    attemptHash: attempt.hash || null, actual, correct });
  console.log(`${name}: verdict=${verdict.status} expected=${expected} actual=${actual} correct=${correct}`);
}

// Batch mixed verdicts in one call.
{
  const batchInputs = [
    inp(goRecv.publicKey(), "5", "USDC", I),
    inp(noTrustRecv.publicKey(), "5", "USDC", I),
    inp(lookalikeRecv.publicKey(), "5", "USDC", F),
    inp(goRecv.publicKey(), "-1", "USDC", I),
    inp(memoRecv.publicKey(), "5", "USDC", I),
  ];
  const expected = ["GO", "WILL_FAIL", "RISKY", "WILL_FAIL", "WILL_FAIL"];
  client.cache.clear();
  const results = await preflightBatch(batchInputs, client, { registry });
  const got = results.map((r) => r.status);
  const correct = JSON.stringify(got) === JSON.stringify(expected);
  rows.push({ name: "batch mixed GO/WILL_FAIL/RISKY", destination: "(batch)", amount: "", asset: "USDC",
    expectedVerdict: expected.join(","), verdict: got.join(","), findingCodes: [],
    attemptHash: null, actual: `batch verdicts ${got.join(",")}`, correct });
  console.log(`batch mixed: verdict=${got} expected=${expected} correct=${correct}`);
}

// CSV robustness: missing columns, empty rows, duplicates, quoted memo, semicolons.
{
  const csv = "destination,amount\n" + goRecv.publicKey() + ",25\n\n" + goRecv.publicKey() + ",25\n";
  const parsed = parseCsv(csv);
  const semi = parseCsv("destination;asset_code;asset_issuer;amount;memo\n" + goRecv.publicKey() + ";USDC;" + I + ";25;\"a;b\"\n");
  const correct = parsed.length === 2 && parsed[0].assetCode === "XLM" && parsed[0].amount === "25"
    && semi.length === 1 && semi[0].assetCode === "USDC" && semi[0].memo === "a;b";
  rows.push({ name: "CSV missing columns / empty rows / duplicates / semicolon", destination: "(csv)", amount: "", asset: "",
    expectedVerdict: "PARSE_OK", verdict: correct ? "PARSE_OK" : "PARSE_BAD", findingCodes: [],
    attemptHash: null, actual: `parsed ${parsed.length} rows (XLM default), semicolon memo=${semi[0]?.memo}`, correct });
  console.log(`csv robustness: correct=${correct}`);
}

const out = { generatedAt: new Date().toISOString(), network: "testnet",
  seededIssuer: issuer.publicKey(), lookalikeIssuer: fakeIssuer.publicKey(),
  note: "Verdicts computed before each payment attempt. Memo-required without memo is operationally WILL_FAIL (uncredited at pooled account); SDK SEP-29 check also blocks submit. RISKY payments are attempted and succeed with the flagged asset/flags.",
  scenarios: rows, correct: rows.filter((r) => r.correct).length, total: rows.length };
writeFileSync(new URL("../data/validation.json", import.meta.url), JSON.stringify(out, null, 2));
console.log(`validation: ${out.correct}/${out.total} correct -> data/validation.json`);
if (out.correct !== out.total) process.exitCode = 1;
