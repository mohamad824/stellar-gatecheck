#!/usr/bin/env node
// Claimable stranded-audit ground truth on Stellar testnet: create balances
// with diverse predicates, audit BEFORE attempting any claim, then attempt
// the claim/reclaim/clawback and compare with the audit class. Keys are
// ephemeral, testnet only. Writes data/claimable-validation.json.
import { writeFileSync } from "node:fs";
import * as SDK from "@stellar/stellar-sdk";
import { HorizonClient } from "../src/core.js";
import { auditClaimable, buildReclaimPlan, buildReclaimXdr } from "../src/claimable.js";

const server = new SDK.Horizon.Server("https://horizon-testnet.stellar.org");
const PASS = SDK.Networks.TESTNET;
const results = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const C = SDK.Claimant;

async function friendbot(kp) {
  const r = await fetch(`https://friendbot.stellar.org/?addr=${kp.publicKey()}`);
  if (!r.ok) throw new Error(`friendbot ${r.status}`);
  await sleep(1200);
}
async function submit(tx, signers) {
  for (const s of signers) tx.sign(s);
  try { const res = await server.submitTransaction(tx); await sleep(1100); return { ok: true, hash: res.hash }; }
  catch (e) { return { ok: false, codes: e.response?.data?.extras?.result_codes }; }
}
async function direct(kp, ops) {
  const acct = await server.loadAccount(kp.publicKey());
  let tx = new SDK.TransactionBuilder(acct, { fee: SDK.BASE_FEE, networkPassphrase: PASS });
  for (const op of ops) tx = tx.addOperation(op);
  return submit(tx.setTimeout(300).build(), [kp]);
}
function record(name, pass, detail) {
  results.push({ name, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"} ${name} — ${detail}`);
}

const issuer = SDK.Keypair.random(), sender = SDK.Keypair.random();
await Promise.all([friendbot(issuer), friendbot(sender)]);
const TOK = new SDK.Asset("TOK", issuer.publicKey());
await direct(sender, [SDK.Operation.changeTrust({ asset: TOK, limit: "100000" })]);
await direct(issuer, [SDK.Operation.payment({ destination: sender.publicKey(), asset: TOK, amount: "10000" })]);

async function recipient(trustline = true) {
  const kp = SDK.Keypair.random(); await friendbot(kp);
  if (trustline) await direct(kp, [SDK.Operation.changeTrust({ asset: TOK, limit: "100000" })]);
  return kp;
}
async function create(claimants, amount = "10", from = sender, asset = TOK) {
  const s = await direct(from, [SDK.Operation.createClaimableBalance({ asset, amount, claimants })]);
  if (!s.ok) throw new Error(`create failed ${JSON.stringify(s.codes)}`);
  const dest = claimants[0].destination;
  const page = await server.claimableBalances().claimant(dest).order("desc").limit(10).call();
  const bal = page.records.find((b) => b.amount === `${amount}.0000000` && b.sponsor === from.publicKey());
  return { hash: s.hash, id: bal.id, record: bal };
}
async function auditRow(id) {
  const audit = await auditClaimable(new HorizonClient("testnet"), { sponsor: sender.publicKey(), limit: 200 });
  return audit.rows.find((r) => r.id === id);
}
const claim = (kp, id) => direct(kp, [SDK.Operation.claimClaimableBalance({ balanceId: id })]);
const nowS = () => Math.floor(Date.now() / 1000);
const abs = (t) => C.predicateBeforeAbsoluteTime(String(t));

// 1. Unconditional, trustline ready -> CLAIMABLE_NOW, claim succeeds.
{
  const r = await recipient();
  const { id } = await create([new C(r.publicKey(), C.predicateUnconditional())]);
  const row = await auditRow(id);
  const s = await claim(r, id);
  record("unconditional_claimable_now", row.class === "CLAIMABLE_NOW" && s.ok,
    `audit ${row.class}, claim ${s.hash || JSON.stringify(s.codes)}`);
}
// 2. abs_before in the past -> PROVABLY_DEAD, claim op_cannot_claim.
{
  const r = await recipient();
  const { id } = await create([new C(r.publicKey(), abs(nowS() - 3600))]);
  const row = await auditRow(id);
  const s = await claim(r, id);
  record("abs_past_provably_dead", row.class === "PROVABLY_DEAD" && !s.ok && JSON.stringify(s.codes).includes("op_cannot_claim"),
    `audit ${row.class}, claim codes ${JSON.stringify(s.codes)}`);
}
// 3. False-stranded trap: OR(dead branch, unconditional) -> CLAIMABLE_NOW.
{
  const r = await recipient();
  const { id } = await create([new C(r.publicKey(), C.predicateOr(abs(nowS() - 3600), C.predicateUnconditional()))]);
  const row = await auditRow(id);
  const s = await claim(r, id);
  record("or_dead_branch_not_stranded", row.class === "CLAIMABLE_NOW" && s.ok,
    `audit ${row.class}, claim ${s.hash || JSON.stringify(s.codes)}`);
}
// 4. AND(future deadline, NOT past deadline) -> CLAIMABLE_NOW.
{
  const r = await recipient();
  const pred = C.predicateAnd(abs(nowS() + 3600), C.predicateNot(abs(nowS() - 3600)));
  const { id } = await create([new C(r.publicKey(), pred)]);
  const row = await auditRow(id);
  const s = await claim(r, id);
  record("and_window_claimable_now", row.class === "CLAIMABLE_NOW" && s.ok,
    `audit ${row.class}, claim ${s.hash || JSON.stringify(s.codes)}`);
}
// 5. NOT future deadline (sole claimant) -> AT_RISK, claim fails now.
{
  const r = await recipient();
  const { id } = await create([new C(r.publicKey(), C.predicateNot(abs(nowS() + 3600)))]);
  const row = await auditRow(id);
  const s = await claim(r, id);
  record("not_future_at_risk", row.class === "AT_RISK" && !s.ok && JSON.stringify(s.codes).includes("op_cannot_claim"),
    `audit ${row.class}, claim codes ${JSON.stringify(s.codes)}`);
}
// 6. Recipient window + sponsor NOT window: after expiry RECOVERABLE_BY_SPONSOR,
//    recipient claim fails, sponsor reclaim via batch XDR succeeds.
{
  const r = await recipient();
  const deadline = nowS() + 15;
  const { id } = await create([
    new C(r.publicKey(), abs(deadline)),
    new C(sender.publicKey(), C.predicateNot(abs(deadline))),
  ]);
  const before = await auditRow(id);
  await sleep(22000);
  const after = await auditRow(id);
  const late = await claim(r, id);
  const audit = await auditClaimable(new HorizonClient("testnet"), { sponsor: sender.publicKey(), limit: 200 });
  const plan = buildReclaimPlan(audit.rows.filter((x) => x.id === id), sender.publicKey());
  const xdr = await buildReclaimXdr(plan.chunks[0], sender.publicKey(), new HorizonClient("testnet"), SDK);
  const reclaim = await submit(SDK.TransactionBuilder.fromXDR(xdr, PASS), [sender]);
  record("sponsor_recovery_after_window",
    before.class === "CLAIMABLE_NOW" && after.class === "RECOVERABLE_BY_SPONSOR" && !late.ok && reclaim.ok,
    `before ${before.class}, after ${after.class}, late ${JSON.stringify(late.codes)}, reclaim ${reclaim.hash || ""}`);
}
// 7. rel_before short window: not dead immediately; PROVABLY_DEAD after it passes.
{
  const r = await recipient();
  const { id, record: rec } = await create([new C(r.publicKey(), C.predicateBeforeRelativeTime("15"))]);
  const before = await auditRow(id);
  await sleep(22000);
  const after = await auditRow(id);
  const s = await claim(r, id);
  record("rel_before_window",
    before.class !== "PROVABLY_DEAD" && after.class === "PROVABLY_DEAD" && !s.ok,
    `horizon predicate ${JSON.stringify(rec.claimants[0].predicate)}, before ${before.class}, after ${after.class}, claim ${JSON.stringify(s.codes)}`);
}
// 8. Claimant without trustline -> CLAIMABLE_NOW + op_no_trust blocker;
//    claim fails op_no_trust, succeeds after changeTrust. Not stranded.
{
  const r = await recipient(false);
  const { id } = await create([new C(r.publicKey(), C.predicateUnconditional())]);
  const row = await auditRow(id);
  const early = await claim(r, id);
  await direct(r, [SDK.Operation.changeTrust({ asset: TOK, limit: "1000" })]);
  const s = await claim(r, id);
  record("no_trustline_blocker_not_stranded",
    row.class === "CLAIMABLE_NOW" && row.claimants[0].blockers.includes("op_no_trust") &&
    !early.ok && JSON.stringify(early.codes).includes("op_no_trust") && s.ok,
    `audit ${row.class} blockers ${row.claimants[0].blockers}, early ${JSON.stringify(early.codes)}, claim ${s.hash || ""}`);
}
// 9. Clawback-enabled + dead predicate -> RECOVERABLE_BY_ISSUER, issuer claws back.
{
  const iss2 = SDK.Keypair.random(); await friendbot(iss2);
  await direct(iss2, [SDK.Operation.setOptions({ setFlags: SDK.AuthRevocableFlag | SDK.AuthClawbackEnabledFlag })]);
  const TOK2 = new SDK.Asset("TOK", iss2.publicKey());
  await direct(sender, [SDK.Operation.changeTrust({ asset: TOK2, limit: "1000" })]);
  await direct(iss2, [SDK.Operation.payment({ destination: sender.publicKey(), asset: TOK2, amount: "100" })]);
  const r = SDK.Keypair.random(); await friendbot(r);
  const { id } = await create([new C(r.publicKey(), abs(nowS() - 3600))], "10", sender, TOK2);
  const row = await auditRow(id);
  const s = await direct(iss2, [SDK.Operation.clawbackClaimableBalance({ balanceId: id })]);
  record("clawback_recoverable_by_issuer",
    row.class === "RECOVERABLE_BY_ISSUER" && row.clawbackEnabled && s.ok,
    `audit ${row.class} clawback=${row.clawbackEnabled}, clawback ${s.hash || JSON.stringify(s.codes)}`);
}
// 10. NOT unconditional -> PROVABLY_DEAD, claim fails.
{
  const r = await recipient();
  const { id } = await create([new C(r.publicKey(), C.predicateNot(C.predicateUnconditional()))]);
  const row = await auditRow(id);
  const s = await claim(r, id);
  record("not_unconditional_dead", row.class === "PROVABLY_DEAD" && !s.ok,
    `audit ${row.class}, claim codes ${JSON.stringify(s.codes)}`);
}
// 11. Nested OR(AND(past, future), NOT past) -> CLAIMABLE_NOW.
{
  const r = await recipient();
  const pred = C.predicateOr(
    C.predicateAnd(abs(nowS() - 3600), abs(nowS() + 3600)),
    C.predicateNot(abs(nowS() - 3600)));
  const { id } = await create([new C(r.publicKey(), pred)]);
  const row = await auditRow(id);
  const s = await claim(r, id);
  record("nested_or_and_not", row.class === "CLAIMABLE_NOW" && s.ok,
    `audit ${row.class}, claim ${s.hash || JSON.stringify(s.codes)}`);
}
// 12. Batch reclaim: two sponsor-recoverable balances, one unsigned XDR, both claimed.
{
  const r = await recipient();
  const mk = () => create([
    new C(r.publicKey(), abs(nowS() - 3600)),
    new C(sender.publicKey(), C.predicateUnconditional()),
  ], "5");
  const a = await mk(), b = await mk();
  const audit = await auditClaimable(new HorizonClient("testnet"), { sponsor: sender.publicKey(), limit: 200 });
  const rows = audit.rows.filter((x) => [a.id, b.id].includes(x.id));
  const plan = buildReclaimPlan(rows, sender.publicKey());
  const xdr = await buildReclaimXdr(plan.chunks[0], sender.publicKey(), new HorizonClient("testnet"), SDK);
  const s = await submit(SDK.TransactionBuilder.fromXDR(xdr, PASS), [sender]);
  record("batch_reclaim_xdr",
    rows.every((x) => x.class === "RECOVERABLE_BY_SPONSOR") && plan.eligibleCount === 2 && s.ok,
    `classes ${rows.map((x) => x.class).join("/")}, eligible ${plan.eligibleCount}, reclaim tx ${s.hash || JSON.stringify(s.codes)}`);
}

const passed = results.filter((r) => r.pass).length;
writeFileSync(new URL("../data/claimable-validation.json", import.meta.url),
  JSON.stringify({ network: "testnet", ranAt: new Date().toISOString(), passed, total: results.length, results }, null, 2));
console.log(`\nClaimable audit ground truth: ${passed}/${results.length}`);
process.exitCode = passed === results.length ? 0 : 1;
