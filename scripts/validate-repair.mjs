#!/usr/bin/env node
// Repair Plan ground truth on Stellar testnet: verdict -> plan -> sign the
// plan's unsigned XDR with in-memory test keys -> re-pre-flight -> payment.
// Writes data/repair-validation.json. Keys are ephemeral, testnet only.
import { writeFileSync } from "node:fs";
import * as SDK from "@stellar/stellar-sdk";
import { HorizonClient, preflightOne, preflightBatch } from "../src/core.js";
import { buildRepairPlan } from "../src/repair.js";
import { buildStepXdr, wrapFeeBump } from "../src/xdr.js";

const server = new SDK.Horizon.Server("https://horizon-testnet.stellar.org");
const client = new HorizonClient("testnet");
const PASS = SDK.Networks.TESTNET;
const results = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function friendbot(kp) {
  const r = await fetch(`https://friendbot.stellar.org/?addr=${kp.publicKey()}`);
  if (!r.ok) throw new Error(`friendbot ${r.status}`);
  await sleep(1500);
}
async function submit(tx, signers) {
  for (const s of signers) tx.sign(s);
  try {
    const res = await server.submitTransaction(tx);
    await sleep(1200);
    return { ok: true, hash: res.hash };
  } catch (e) {
    const codes = e.response?.data?.extras?.result_codes;
    return { ok: false, codes, message: e.message };
  }
}
async function submitXdr(xdr, signers) {
  const tx = SDK.TransactionBuilder.fromXDR(xdr, PASS);
  return submit(tx, signers);
}
async function direct(kp, ops, memo) {
  const acct = await server.loadAccount(kp.publicKey());
  let tx = new SDK.TransactionBuilder(acct, { fee: SDK.BASE_FEE, networkPassphrase: PASS });
  for (const op of ops) tx = tx.addOperation(op);
  if (memo) tx = tx.addMemo(SDK.Memo.text(memo));
  return submit(tx.setTimeout(300).build(), [kp]);
}
function record(name, pass, detail) {
  results.push({ name, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"} ${name} — ${detail}`);
}
const freshClient = () => new HorizonClient("testnet");
async function check(input, opts = {}) {
  return preflightOne(input, freshClient(), { includeContext: true, ...opts });
}

const issuer = SDK.Keypair.random();
const sender = SDK.Keypair.random();
await Promise.all([friendbot(issuer), friendbot(sender)]);
const TOK = new SDK.Asset("TOK", issuer.publicKey());
// Issuer requires authorization (for issuer_authorize scenario) — set later
// per-scenario would affect all; instead use second issuer for auth scenario.
await direct(sender, [SDK.Operation.changeTrust({ asset: TOK, limit: "100000" })]);
await direct(issuer, [SDK.Operation.payment({ destination: sender.publicKey(), asset: TOK, amount: "10000" })]);

async function newRecipient(withTrustline = false, limit = "100000") {
  const kp = SDK.Keypair.random();
  await friendbot(kp);
  if (withTrustline) await direct(kp, [SDK.Operation.changeTrust({ asset: TOK, limit })]);
  return kp;
}
const pay = (dest, amount, extra = {}) => ({ destination: dest, amount: String(amount), assetCode: "TOK", assetIssuer: issuer.publicKey(), source: sender.publicKey(), ...extra });

// 1. No trustline -> recipient changeTrust from plan XDR -> GO -> pay
{
  const r = await newRecipient();
  const input = pay(r.publicKey(), 25);
  const v = await check(input);
  const plan = buildRepairPlan(v);
  const step = plan.steps.find((s) => s.kind === "change_trust");
  const xdr = await buildStepXdr(step, input, freshClient(), SDK);
  const s1 = await submitXdr(xdr, [r]);
  const v2 = await check(input);
  const payStep = plan.steps.find((s) => s.kind === "payment");
  const s2 = await submitXdr(await buildStepXdr(payStep, input, freshClient(), SDK), [sender]);
  record("no_trustline_change_trust", v.status === "WILL_FAIL" && plan.status === "BLOCKED_ON_RECIPIENT" && s1.ok && v2.status === "GO" && s2.ok,
    `verdict ${v.status}, plan ${plan.status}, trust ${s1.hash || JSON.stringify(s1.codes)}, re-verdict ${v2.status}, pay ${s2.hash || ""}`);
}
// 2. Claimable fallback -> claim before trustline fails -> trustline -> claim
{
  const r = await newRecipient();
  const input = pay(r.publicKey(), 25);
  const v = await check(input);
  const plan = buildRepairPlan(v, { preferClaimable: true });
  const step = plan.steps.find((s) => s.kind === "claimable_fallback");
  const s1 = await submitXdr(await buildStepXdr(step, input, freshClient(), SDK), [sender]);
  const balances = await server.claimableBalances().claimant(r.publicKey()).call();
  const bal = balances.records[0];
  const early = await direct(r, [SDK.Operation.claimClaimableBalance({ balanceId: bal.id })]);
  await direct(r, [SDK.Operation.changeTrust({ asset: TOK, limit: "1000" })]);
  const claim = await direct(r, [SDK.Operation.claimClaimableBalance({ balanceId: bal.id })]);
  record("claimable_fallback_claim", s1.ok && !early.ok && JSON.stringify(early.codes).includes("op_no_trust") && claim.ok,
    `create ${s1.hash}, early claim codes ${JSON.stringify(early.codes)}, claim ${claim.hash}`);
}
// 3. Claimable reclaim after window; recipient late claim op_cannot_claim
{
  const r = await newRecipient(true);
  const input = pay(r.publicKey(), 10);
  const v = await check({ ...input, destination: (await newRecipient()).publicKey() }); // verdict shape only
  const plan = buildRepairPlan(v, { preferClaimable: true, claimableWindowSeconds: 20 });
  const step = plan.steps.find((s) => s.kind === "claimable_fallback");
  step.params.destination = r.publicKey();
  const s1 = await submitXdr(await buildStepXdr(step, input, freshClient(), SDK), [sender]);
  const balances = await server.claimableBalances().claimant(r.publicKey()).call();
  const bal = balances.records.find((b) => b.amount === "10.0000000");
  await sleep(26000);
  const late = await direct(r, [SDK.Operation.claimClaimableBalance({ balanceId: bal.id })]);
  const reclaim = await direct(sender, [SDK.Operation.claimClaimableBalance({ balanceId: bal.id })]);
  record("claimable_reclaim_after_window", s1.ok && !late.ok && JSON.stringify(late.codes).includes("op_cannot_claim") && reclaim.ok,
    `create ${s1.hash}, late claim ${JSON.stringify(late.codes)}, reclaim ${reclaim.hash}`);
}
// 4. Line full -> exact raise limit -> GO -> pay; split tranche2 conditional fail
{
  const r = await newRecipient(true, "10");
  await direct(sender, [SDK.Operation.payment({ destination: r.publicKey(), asset: TOK, amount: "5" })]);
  const input = pay(r.publicKey(), 7);
  const v = await check(input);
  const plan = buildRepairPlan(v);
  const raise = plan.steps.find((s) => s.kind === "raise_limit");
  const split = plan.steps.find((s) => s.kind === "split_payment");
  const t1 = await submitXdr(await buildStepXdr(split, input, freshClient(), SDK, { trancheIndex: 0 }), [sender]);
  const t2 = await submitXdr(await buildStepXdr(split, input, freshClient(), SDK, { trancheIndex: 1 }), [sender]);
  const s1 = await submitXdr(await buildStepXdr(raise, input, freshClient(), SDK), [r]);
  const v2 = await check(pay(r.publicKey(), 2));
  record("line_full_raise_and_split", v.status === "WILL_FAIL" && raise.params.exactLimit === "12.0000000" && t1.ok && !t2.ok && s1.ok && v2.status === "GO",
    `exactLimit ${raise.params.exactLimit}, tranche1 ${t1.hash}, tranche2 codes ${JSON.stringify(t2.codes)}, raise ${s1.hash}, re-verdict ${v2.status}`);
}
// 5. Sponsored create + trustline co-sign -> pay; revoke at 0 XLM fails
{
  const r = SDK.Keypair.random(); // not funded
  const input = pay(r.publicKey(), 10);
  const v = await check(input);
  const plan = buildRepairPlan(v, { sponsor: sender.publicKey() });
  const step = plan.steps.find((s) => s.kind === "sponsored_create_trustline");
  const s1 = await submitXdr(await buildStepXdr(step, input, freshClient(), SDK), [sender, r]);
  const v2 = await check(input);
  const s2 = await direct(sender, [SDK.Operation.payment({ destination: r.publicKey(), asset: TOK, amount: "10" })]);
  const revoke = await direct(sender, [
    SDK.Operation.revokeTrustlineSponsorship({ account: r.publicKey(), asset: TOK }),
  ]);
  record("sponsored_create_trustline", v.status === "WILL_FAIL" && s1.ok && v2.status === "GO" && s2.ok && !revoke.ok,
    `setup ${s1.hash}, re-verdict ${v2.status}, pay ${s2.hash}, revoke-at-0 codes ${JSON.stringify(revoke.codes)}`);
}
// 6. Issuer authorize (auth_required issuer)
{
  const iss2 = SDK.Keypair.random(); await friendbot(iss2);
  const TOK2 = new SDK.Asset("TOK", iss2.publicKey());
  await direct(iss2, [SDK.Operation.setOptions({ setFlags: SDK.AuthRequiredFlag })]);
  const r = await newRecipient();
  await direct(r, [SDK.Operation.changeTrust({ asset: TOK2, limit: "1000" })]);
  await direct(sender, [SDK.Operation.changeTrust({ asset: TOK2, limit: "1000" })]);
  // authorize sender first so sender can hold
  await direct(iss2, [SDK.Operation.setTrustLineFlags({ trustor: sender.publicKey(), asset: TOK2, flags: { authorized: true } })]);
  await direct(iss2, [SDK.Operation.payment({ destination: sender.publicKey(), asset: TOK2, amount: "100" })]);
  const input = { destination: r.publicKey(), amount: "7", assetCode: "TOK", assetIssuer: iss2.publicKey(), source: sender.publicKey() };
  const v = await check(input);
  const plan = buildRepairPlan(v);
  const step = plan.steps.find((s) => s.kind === "issuer_authorize");
  const s1 = await submitXdr(await buildStepXdr(step, input, freshClient(), SDK), [iss2]);
  const v2 = await check(input);
  const s2 = await direct(sender, [SDK.Operation.payment({ destination: r.publicKey(), asset: TOK2, amount: "7" })]);
  record("issuer_authorize", plan.status === "BLOCKED_ON_ISSUER" && s1.ok && v2.status === "GO" && s2.ok,
    `plan ${plan.status}, authorize ${s1.hash}, re-verdict ${v2.status}, pay ${s2.hash}`);
}
// 7. Memo required -> blocker without memo; corrected memo pays
{
  const r = await newRecipient();
  await direct(r, [SDK.Operation.manageData({ name: "config.memo_required", value: "1" })]);
  const input = { destination: r.publicKey(), amount: "5", assetCode: "XLM", assetIssuer: "", source: sender.publicKey() };
  const v = await check(input);
  const p1 = buildRepairPlan(v);
  const p2 = buildRepairPlan(v, { correctedMemo: "INV-42" });
  const step = p2.steps.find((s) => s.kind === "memo_correction");
  const s1 = await submitXdr(await buildStepXdr(step, input, freshClient(), SDK), [sender]);
  record("memo_correction", v.status === "WILL_FAIL" && p1.blockers.length > 0 && s1.ok,
    `blocker without memo: ${p1.blockers[0]?.slice(0, 60)}…, corrected pay ${s1.hash}`);
}
// 8. Look-alike replace issuer (custom registry: TOK known = real issuer)
{
  const fake = SDK.Keypair.random(); await friendbot(fake);
  const FAKE = new SDK.Asset("TOK", fake.publicKey());
  const r = await newRecipient(true);
  await direct(r, [SDK.Operation.changeTrust({ asset: FAKE, limit: "1000" })]);
  await direct(sender, [SDK.Operation.changeTrust({ asset: FAKE, limit: "1000" })]);
  await direct(fake, [SDK.Operation.payment({ destination: sender.publicKey(), asset: FAKE, amount: "100" })]);
  const input = { destination: r.publicKey(), amount: "7", assetCode: "TOK", assetIssuer: fake.publicKey(), source: sender.publicKey() };
  const registry = { TOK: { issuer: issuer.publicKey(), name: "Real TOK" } };
  const v = await check(input, { registry });
  const plan = buildRepairPlan(v, { registry });
  const step = plan.steps.find((s) => s.kind === "replace_issuer");
  const s1 = await submitXdr(await buildStepXdr(step, input, freshClient(), SDK), [sender]);
  record("replace_lookalike_issuer", v.status === "RISKY" && step.params.afterIssuer === issuer.publicKey() && s1.ok,
    `verdict ${v.status}, corrected pay ${s1.hash}`);
}
// 9. Fee-bump: sender spendable native 0 above reserve, sponsor pays fee
{
  const poor = SDK.Keypair.random();
  // create with exactly 1.5 XLM (reserve for account+trustline), no fee headroom
  await direct(sender, [SDK.Operation.createAccount({ destination: poor.publicKey(), startingBalance: "1.5000100" })]);
  await direct(poor, [SDK.Operation.changeTrust({ asset: TOK, limit: "1000" })]);
  await direct(sender, [SDK.Operation.payment({ destination: poor.publicKey(), asset: TOK, amount: "50" })]);
  const r = await newRecipient(true);
  const input = { destination: r.publicKey(), amount: "7", assetCode: "TOK", assetIssuer: issuer.publicKey(), source: poor.publicKey() };
  const v = await check(input);
  const plan = buildRepairPlan(v, { sponsor: sender.publicKey() });
  const step = plan.steps.find((s) => s.kind === "fee_bump");
  let s1 = { ok: false };
  if (step) {
    const innerXdr = await buildStepXdr(step, input, freshClient(), SDK);
    const inner = SDK.TransactionBuilder.fromXDR(innerXdr, PASS);
    inner.sign(poor);
    const bumpXdr = wrapFeeBump(inner.toXDR(), sender.publicKey(), SDK, "testnet");
    s1 = await submitXdr(bumpXdr, [sender]);
  }
  record("fee_bump_sponsor", Boolean(step) && s1.ok,
    `codes ${v.findings.map((f) => f.code).join(",")}, fee-bump ${s1.hash || JSON.stringify(s1.codes)}`);
}
// 10. Native create account repair
{
  const r = SDK.Keypair.random();
  const input = { destination: r.publicKey(), amount: "0.5", assetCode: "XLM", assetIssuer: "", source: sender.publicKey() };
  const v = await check(input);
  const plan = buildRepairPlan(v);
  const s1 = await submitXdr(await buildStepXdr(plan.steps[0], input, freshClient(), SDK), [sender]);
  const s2 = await submitXdr(await buildStepXdr(plan.steps[1], input, freshClient(), SDK), [sender]);
  record("create_account_native", plan.status === "GO_AFTER_REPAIR" && s1.ok && s2.ok, `create ${s1.hash}, pay ${s2.hash}`);
}
// 11. Aggregate batch 4+4 into remaining 5 -> raise for total -> both pay
{
  const r = await newRecipient(true, "10");
  await direct(sender, [SDK.Operation.payment({ destination: r.publicKey(), asset: TOK, amount: "5" })]);
  const rows = [pay(r.publicKey(), 4), pay(r.publicKey(), 4)];
  const vs = await preflightBatch(rows, freshClient(), { includeContext: true });
  const plan = buildRepairPlan(vs[1], { aggregateExtraStroops: "40000000" });
  const raise = plan.steps.find((s) => s.kind === "raise_limit");
  const s1 = await submitXdr(await buildStepXdr(raise, rows[1], freshClient(), SDK), [r]);
  const p1 = await direct(sender, [SDK.Operation.payment({ destination: r.publicKey(), asset: TOK, amount: "4" })]);
  const p2 = await direct(sender, [SDK.Operation.payment({ destination: r.publicKey(), asset: TOK, amount: "4" })]);
  record("aggregate_batch_capacity", vs[0].status === "GO" && vs[1].status === "WILL_FAIL" && s1.ok && p1.ok && p2.ok,
    `row verdicts ${vs.map((x) => x.status).join("/")}, raise ${s1.hash}, pays ${p1.hash}/${p2.hash}`);
}
// 12. Negative: stale XDR tx_bad_seq; impossible input no repair XDR
{
  const r = await newRecipient(true);
  const input = pay(r.publicKey(), 3);
  const v = await check(input);
  const plan = buildRepairPlan({ ...v, status: "RISKY", findings: [...v.findings, { severity: "risk", code: "lookalike_issuer", message: "", fix: "", source: "", checkedAt: v.checkedAt }] }, { registry: { TOK: { issuer: issuer.publicKey(), name: "Real TOK" } } });
  const step = plan.steps.find((s) => s.kind === "replace_issuer");
  step.params.assetIssuer = issuer.publicKey();
  const staleXdr = await buildStepXdr(step, input, freshClient(), SDK);
  await direct(sender, [SDK.Operation.payment({ destination: r.publicKey(), asset: TOK, amount: "1" })]); // bump sequence
  const stale = await submitXdr(staleXdr, [sender]);
  const bad = buildRepairPlan(await check({ destination: "GINVALID", amount: "5", assetCode: "XLM", assetIssuer: "" }));
  record("negative_stale_xdr_and_impossible", !stale.ok && JSON.stringify(stale.codes).includes("tx_bad_seq") && bad.status === "WILL_FAIL_NO_REPAIR" && bad.steps.length === 0,
    `stale codes ${JSON.stringify(stale.codes)}, impossible plan ${bad.status} steps ${bad.steps.length}`);
}

const passed = results.filter((r) => r.pass).length;
writeFileSync(new URL("../data/repair-validation.json", import.meta.url),
  JSON.stringify({ network: "testnet", ranAt: new Date().toISOString(), passed, total: results.length, results }, null, 2));
console.log(`\nRepair ground truth: ${passed}/${results.length}`);
process.exitCode = passed === results.length ? 0 : 1;
