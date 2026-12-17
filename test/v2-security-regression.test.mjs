// RC.9 security & reliability regression suite.
//
// Approval tamper testing (digest / payment / steps / XDR / network /
// nonce / expiry / label-only / forged host attestation) plus the
// surrounding security regressions (reserved tool params, secret
// redaction, CSV formula injection, webhook SSRF) against the real
// public APIs. Everything here is offline: XDR is built locally with
// the SDK, webhook DNS/transport are injected seams, and the host
// signature path uses a throwaway Ed25519 keypair.
//
// Threat model pinned by these tests: digests bind consistency, they
// are not signatures — an attacker who can recompute every digest
// must still fail (a) against an approval issued for the original
// proposal, and (b) against a host signature / trustedVerifier.
// A host_session attestation is host-asserted by design (see
// HOST_IDENTITY_BOUNDARY); what must never pass is a label alone, a
// malformed/mismatched attestation, or a signature transplanted from
// another proposal/payment/network/nonce/expiry.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as SDK from "@stellar/stellar-sdk";
import {
  createProposal, verifyApproval, signingHandoff, paymentDigestFor,
  stepsDigestFor, xdrDigestFor, approvalCanonicalPayload,
  createSignatureApprovalVerifier, MAX_PROPOSAL_TTL_SECONDS,
} from "../src/approval.js";
import {
  validateToolArguments, redactSecrets, verifyReceipt,
} from "../src/guardian.js";
import { isSecretFieldName } from "../src/redact.js";
import { csvEscape, csvRow, parseCsvRows } from "../src/csv.js";
import {
  validateWebhookUrl, createWebhookSender, signWebhookPayload,
  verifyWebhookSignature,
} from "../src/webhooks.js";
import { canonicalJson, sha256Hex } from "../src/core.js";

const DEST = "GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH";
const OTHER = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
const T0 = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const result = (status = "GO", over = {}) => ({
  status,
  input: { destination: DEST, amount: "5", assetCode: "XLM", source: DEST, ...over },
  receipt: null, provenance: { provider: "horizon" },
});
const plan = () => ({ status: "READY", steps: [
  { id: "s1", kind: "payment", signerRole: "sender", signer: DEST, title: "Pay", idempotencyKey: "k1" },
  { id: "s2", kind: "change_trust", signerRole: "recipient", signer: DEST, title: "Trust", idempotencyKey: "k2" },
] });
const att = (over = {}) => ({ method: "host_session", attestedBy: "Zul", attestedAt: iso(T0), ...over });
const approvalFor = (p, over = {}) => ({
  decision: "approved", approvedBy: "Zul", approvedAt: iso(T0),
  proposalDigest: p.proposalDigest, network: p.network,
  paymentDigest: p.paymentDigest, stepsDigest: p.stepsDigest,
  xdrDigest: p.xdrDigest, nonce: p.nonce, hostAttestation: att(), ...over,
});
const freshFor = (p, over = {}) => ({
  status: "GO", checkedAt: iso(T0), paymentDigest: p.paymentDigest, ...over,
});
const unsignedFor = (p) => p.steps.map((s) => ({ step: s.id, kind: s.kind }));
const handoffOpts = (p, over = {}) => ({
  now: T0, network: p.network, freshGatecheck: freshFor(p),
  unsignedSteps: unsignedFor(p), ...over,
});
const makeProposal = (over = {}) => createProposal(
  over.result ?? result(), over.plan ?? plan(), over.network ?? "testnet",
  { now: T0, nonce: "nonce-rc9-1", ...(over.opts ?? {}) });
// Attacker-grade reforge: mutate the body, then recompute every
// digest consistently (digests are public; this must not be enough
// to reuse an approval or a host signature issued for the original).
async function reforge(p, mutate) {
  const { proposalDigest, ...body } = structuredClone(p);
  mutate(body);
  if (body.payment !== undefined && body.network !== undefined)
    body.paymentDigest = await paymentDigestFor(body.network, body.payment);
  if (Array.isArray(body.steps)) {
    body.stepsDigest = await stepsDigestFor(body.steps);
    body.xdrDigest = await xdrDigestFor(body.steps);
  }
  return { ...body, proposalDigest: await sha256Hex(canonicalJson(body)) };
}
const rejects = async (p, a, opts = { now: T0 }) => {
  const v = await verifyApproval(p, a, opts);
  assert.equal(v.ok, false, `expected rejection, got ${JSON.stringify(v)}`);
  assert.ok(v.errors.length > 0);
  return v;
};

// ---------------------------------------------------------------------
test("baseline: untampered proposal + approval verifies and hands off", async () => {
  const p = await makeProposal();
  const a = approvalFor(p);
  assert.equal((await verifyApproval(p, a, { now: T0 })).ok, true);
  const h = await signingHandoff(p, a, handoffOpts(p));
  assert.equal(h.ok, true);
  assert.equal(h.status, "READY_FOR_WALLET_SIGNING");
});

// ---------------------------------------------------------------------
test("digest tamper: any proposal field mutated without reforge is rejected", async () => {
  const p = await makeProposal();
  const a = approvalFor(p);
  const mutations = [
    ["network", (b) => { b.network = "mainnet"; }],
    ["nonce", (b) => { b.nonce = "attacker-nonce"; }],
    ["createdAt", (b) => { b.createdAt = iso(T0 - 60_000); }],
    ["expiresAt extended", (b) => { b.expiresAt = iso(T0 + 86_400_000); }],
    ["status", (b) => { b.status = "APPROVED"; }],
    ["kind", (b) => { b.kind = "gatecheck_receipt"; }],
    ["verdictStatus downgraded", (b) => { b.verdictStatus = "WILL_FAIL"; }],
    ["payment amount", (b) => { b.payment.amount = "500"; }],
    ["payment destination", (b) => { b.payment.destination = OTHER; }],
    ["steps truncated", (b) => { b.steps = b.steps.slice(1); }],
    ["step signer", (b) => { b.steps[0].signer = OTHER; }],
    ["paymentDigest zeroed", (b) => { b.paymentDigest = "0".repeat(64); }],
    ["stepsDigest zeroed", (b) => { b.stepsDigest = "0".repeat(64); }],
    ["xdrDigest zeroed", (b) => { b.xdrDigest = "0".repeat(64); }],
    ["extra field injected", (b) => { b.evil = true; }],
    ["provenance swapped", (b) => { b.provenance = { provider: "rpc" }; }],
  ];
  for (const [name, mutate] of mutations) {
    const t = structuredClone(p); mutate(t);
    await rejects(t, a);
    const h = await signingHandoff(t, a, handoffOpts(p, { network: t.network }));
    assert.equal(h.ok, false, name);
    assert.equal(h.status, "BLOCKED_NO_VALID_APPROVAL", name);
  }
  // Digest spelling attacks on the proposal digest itself.
  for (const d of [p.proposalDigest.toUpperCase(), p.proposalDigest.slice(1),
    "0".repeat(64), "", 42, null])
    await rejects({ ...p, proposalDigest: d }, a);
  // Approval referencing another proposal's digest.
  const other = await makeProposal({ opts: { nonce: "nonce-other" } });
  await rejects(p, approvalFor(p, { proposalDigest: other.proposalDigest }));
  await rejects(p, approvalFor(p, { proposalDigest: undefined }));
});

test("reforge attack: recomputed digests do not revive the original approval", async () => {
  const p = await makeProposal();
  const a = approvalFor(p);
  const forged = await reforge(p, (b) => { b.payment.amount = "500"; });
  // Original approval: proposalDigest no longer matches.
  await rejects(forged, a);
  // Attacker updates only the approval's proposalDigest reference:
  // the payment binding still points at the original payment.
  await rejects(forged, { ...a, proposalDigest: forged.proposalDigest });
  // Attacker updates proposal+payment digests but keeps the old
  // nonce/steps binding from a different proposal.
  const other = await makeProposal({ opts: { nonce: "nonce-other" },
    result: result("GO", { amount: "7" }),
    plan: { status: "READY", steps: [
      { id: "s1", kind: "payment", signerRole: "sender", signer: DEST,
        title: "Different step", idempotencyKey: "k-other" }] } });
  await rejects(forged, { ...a, proposalDigest: forged.proposalDigest,
    paymentDigest: forged.paymentDigest, nonce: other.nonce });
  await rejects(forged, { ...a, proposalDigest: forged.proposalDigest,
    paymentDigest: forged.paymentDigest, stepsDigest: other.stepsDigest });
});

// ---------------------------------------------------------------------
test("payment tamper: every bound payment field is digest-bound", async () => {
  const p = await makeProposal();
  const a = approvalFor(p);
  const variants = [
    { amount: "500" }, { amount: "5.0000001" }, { amount: "0.0000001" },
    { amount: "-5" }, { amount: "5e1" }, { destination: OTHER },
    { destination: DEST.toLowerCase() }, { assetCode: "USDC" },
    { assetCode: "XLM", assetIssuer: OTHER }, { source: OTHER },
    { memo: "attacker" }, { amount: null }, { amount: true },
  ];
  for (const over of variants) {
    const forged = await reforge(p, (b) => { b.payment = { ...b.payment, ...over }; });
    // Approval issued for the original payment must not transfer.
    await rejects(forged, { ...a, proposalDigest: forged.proposalDigest });
    // And the fresh-gatecheck binding must not transfer either.
    const h = await signingHandoff(forged, approvalFor(forged),
      handoffOpts(forged, { freshGatecheck: freshFor(p) }));
    assert.equal(h.ok, false, JSON.stringify(over));
  }
  // Canonical amount spellings are the SAME payment (not a bypass):
  // "5.50" approved, "5.5" proposed (and vice versa) share a digest.
  assert.equal(await paymentDigestFor("testnet", { ...p.payment, amount: "5.50" }),
    await paymentDigestFor("testnet", { ...p.payment, amount: "5.5" }));
  assert.notEqual(await paymentDigestFor("testnet", { ...p.payment, amount: "5.51" }),
    p.paymentDigest);
  assert.equal(await paymentDigestFor("testnet", { ...p.payment, amount: 5 }),
    p.paymentDigest, "numeric 5 is the same payment as \"5\"");
  // Exponent spelling is canonicalized before digesting (v2.1.6):
  // "5e0" is the same payment as "5", "5e1" (variant above) is not.
  assert.equal(await paymentDigestFor("testnet", { ...p.payment, amount: "5e0" }),
    p.paymentDigest, "\"5e0\" is the same payment as \"5\"");
  // Approval-side paymentDigest transplant / omission / type confusion.
  for (const over of [{ paymentDigest: "0".repeat(64) },
    { paymentDigest: undefined }, { paymentDigest: null },
    { paymentDigest: 42 }, { paymentDigest: p.paymentDigest.toUpperCase() }])
    await rejects(p, approvalFor(p, over));
});

// ---------------------------------------------------------------------
test("steps tamper: order, membership, signer, kind and titles are bound", async () => {
  const p = await makeProposal();
  const a = approvalFor(p);
  const stepMutations = [
    (b) => { b.steps.reverse(); },
    (b) => { b.steps = b.steps.slice(1); },
    (b) => { b.steps.push({ ...b.steps[0], id: "s3" }); },
    (b) => { b.steps.push({ ...b.steps[0] }); }, // duplicate step
    (b) => { b.steps[0].kind = "change_trust"; },
    (b) => { b.steps[0].signer = OTHER; },
    (b) => { b.steps[0].signerRole = "recipient"; },
    (b) => { b.steps[0].title = "Pay attacker"; },
    (b) => { b.steps[0].idempotencyKey = "k-attacker"; },
    (b) => { b.steps[0].xdrDigest = "0".repeat(64); },
    (b) => { b.steps[0].id = "sX"; },
  ];
  for (const mutate of stepMutations) {
    const forged = await reforge(p, mutate);
    await rejects(forged, { ...a, proposalDigest: forged.proposalDigest });
  }
  for (const over of [{ stepsDigest: "0".repeat(64) },
    { stepsDigest: undefined }, { xdrDigest: "0".repeat(64) },
    { xdrDigest: undefined }])
    await rejects(p, approvalFor(p, over));
  // Handoff unsignedSteps must match one-for-one, in order.
  const badUnsigned = [
    [], unsignedFor(p).slice(1), [...unsignedFor(p)].reverse(),
    [...unsignedFor(p), { step: "s3", kind: "payment" }],
    [{ step: "s1", kind: "change_trust" }, { step: "s2", kind: "change_trust" }],
    [{ step: "s1", kind: "payment", signer: OTHER }, { step: "s2", kind: "change_trust" }],
    [{ step: "s1", kind: "payment" }, null],
    "not-an-array", [42, 43],
  ];
  for (const unsignedSteps of badUnsigned) {
    const h = await signingHandoff(p, a, handoffOpts(p, { unsignedSteps }));
    assert.equal(h.ok, false, JSON.stringify(unsignedSteps));
    assert.equal(h.status, "BLOCKED_NO_VALID_APPROVAL");
  }
});

// ---------------------------------------------------------------------
const kp = SDK.Keypair.random();
function buildPaymentXdr({ destination = DEST, amount = "5", asset = SDK.Asset.native(),
  source = kp, sign = false, timebounds = null } = {}) {
  let b = new SDK.TransactionBuilder(new SDK.Account(source.publicKey(), "1"),
    { fee: SDK.BASE_FEE, networkPassphrase: SDK.Networks.TESTNET })
    .addOperation(SDK.Operation.payment({ destination, asset, amount }));
  b = timebounds ? b.setTimebounds(timebounds[0], timebounds[1]) : b.setTimeout(3600);
  const tx = b.build();
  if (sign) tx.sign(source);
  return tx.toXDR();
}
async function xdrProposal(xdr) {
  const steps = [{ id: "s1", kind: "payment", signerRole: "sender",
    signer: kp.publicKey(), title: "Pay", idempotencyKey: "k1" }];
  return createProposal(
    result("GO", { source: kp.publicKey() }),
    { status: "READY", steps }, "testnet",
    { now: T0, nonce: "nonce-xdr", unsignedSteps: [{ step: "s1", unsignedXdr: xdr }] });
}

test("xdr tamper: bound XDR substitution and payment mismatch are refused", async () => {
  const goodXdr = buildPaymentXdr();
  const p = await xdrProposal(goodXdr);
  const a = approvalFor(p);
  const okOpts = handoffOpts(p, { sdk: SDK,
    unsignedSteps: [{ step: "s1", kind: "payment", unsignedXdr: goodXdr }] });
  assert.equal((await signingHandoff(p, a, okOpts)).ok, true);
  const substitutions = [
    ["different destination", buildPaymentXdr({ destination: OTHER })],
    ["larger amount", buildPaymentXdr({ amount: "500" })],
    ["smaller amount (not the approved bytes)", buildPaymentXdr({ amount: "1" })],
    ["different asset", buildPaymentXdr({ asset: new SDK.Asset("USDC", OTHER) })],
    ["already signed", buildPaymentXdr({ sign: true })],
    ["expired timebounds", buildPaymentXdr({
      timebounds: [Math.floor(T0 / 1000) - 7200, Math.floor(T0 / 1000) - 3600] })],
    ["garbage", "AAAA"],
    ["missing", undefined],
    ["non-string", 42],
  ];
  for (const [name, xdr] of substitutions) {
    const h = await signingHandoff(p, a, handoffOpts(p, { sdk: SDK,
      unsignedSteps: [{ step: "s1", kind: "payment", unsignedXdr: xdr }] }));
    assert.equal(h.ok, false, name);
  }
  // No SDK: XDR-bearing handoff fails closed, never skips validation.
  const noSdk = await signingHandoff(p, a, handoffOpts(p,
    { unsignedSteps: [{ step: "s1", kind: "payment", unsignedXdr: goodXdr }] }));
  assert.equal(noSdk.ok, false);
  assert.match(noSdk.errors.join(" "), /opts\.sdk/);
  // Unbound XDR (rebuilt at handoff) is still validated against the
  // approved payment: destination/amount/asset/signature all checked.
  const unbound = await makeProposal({ plan: { status: "READY", steps: [
    { id: "s1", kind: "payment", signerRole: "sender", signer: kp.publicKey(),
      title: "Pay", idempotencyKey: "k1" }] },
    result: result("GO", { source: kp.publicKey() }) });
  const ua = approvalFor(unbound);
  const tryXdr = (xdr) => signingHandoff(unbound, ua, handoffOpts(unbound,
    { sdk: SDK, unsignedSteps: [{ step: "s1", kind: "payment", unsignedXdr: xdr }] }));
  assert.equal((await tryXdr(buildPaymentXdr({ amount: "1" }))).ok, true,
    "tranche smaller than approved amount is legitimate");
  for (const xdr of [buildPaymentXdr({ destination: OTHER }),
    buildPaymentXdr({ amount: "5.0000001" }),
    buildPaymentXdr({ asset: new SDK.Asset("USDC", OTHER) }),
    buildPaymentXdr({ sign: true })])
    assert.equal((await tryXdr(xdr)).ok, false);
});

// ---------------------------------------------------------------------
test("network tamper: proposal/approval/handoff/fresh must agree exactly", async () => {
  const p = await makeProposal(); // testnet
  const a = approvalFor(p);
  for (const over of [{ network: "mainnet" }, { network: "TESTNET" },
    { network: undefined }, { network: "" }, { network: null }])
    await rejects(p, approvalFor(p, over));
  const forgedMainnet = await reforge(p, (b) => { b.network = "mainnet"; });
  await rejects(forgedMainnet, { ...a, proposalDigest: forgedMainnet.proposalDigest });
  for (const over of [{ network: "mainnet" }, { network: "TESTNET" },
    { network: undefined }, { network: "" },
    { freshGatecheck: freshFor(p, { network: "mainnet" }) }]) {
    const h = await signingHandoff(p, a, handoffOpts(p, over));
    assert.equal(h.ok, false, JSON.stringify(over));
  }
});

// ---------------------------------------------------------------------
test("nonce & replay: wrong/missing nonce, seenDigests, nonceStore fail-closed", async () => {
  const p = await makeProposal();
  const a = approvalFor(p);
  for (const over of [{ nonce: "attacker" }, { nonce: "" }, { nonce: "   " },
    { nonce: undefined }, { nonce: null }, { nonce: 42 }])
    await rejects(p, approvalFor(p, over));
  // seenDigests: verify does not consume, handoff does, replay fails.
  const seen = new Set();
  assert.equal((await verifyApproval(p, a, { now: T0, seenDigests: seen })).ok, true);
  assert.equal(seen.size, 0);
  assert.equal((await signingHandoff(p, a, handoffOpts(p, { seenDigests: seen }))).ok, true);
  await rejects(p, a, { now: T0, seenDigests: seen });
  assert.equal((await signingHandoff(p, a, handoffOpts(p, { seenDigests: seen }))).ok, false);
  // A refused handoff must not burn a still-valid approval.
  const seen2 = new Set();
  assert.equal((await signingHandoff(p, a, handoffOpts(p,
    { seenDigests: seen2, network: "mainnet" }))).ok, false);
  assert.equal(seen2.size, 0);
  assert.equal((await signingHandoff(p, a, handoffOpts(p, { seenDigests: seen2 }))).ok, true);
  // Malformed replay stores fail closed.
  await rejects(p, a, { now: T0, seenDigests: [] });
  await rejects(p, a, { now: T0, nonceStore: {} });
  await rejects(p, a, { now: T0, nonceStore: { has: () => true, consume: () => true } });
  await rejects(p, a, { now: T0, nonceStore: {
    has: () => { throw new Error("store down"); }, consume: () => true } });
  // Consume-time races/failures block the handoff (atomic gate).
  const raceStore = { has: async () => false, consume: async () => false };
  assert.equal((await signingHandoff(p, a, handoffOpts(p, { nonceStore: raceStore }))).ok, false);
  const downStore = { has: async () => false,
    consume: async () => { throw new Error("store down"); } };
  assert.equal((await signingHandoff(p, a, handoffOpts(p, { nonceStore: downStore }))).ok, false);
  // Working store: first handoff consumes, second is a replay.
  const keys = new Set();
  const store = { has: async (k) => keys.has(k),
    consume: async (k) => (keys.has(k) ? false : (keys.add(k), true)) };
  assert.equal((await signingHandoff(p, a, handoffOpts(p, { nonceStore: store }))).ok, true);
  assert.equal((await signingHandoff(p, a, handoffOpts(p, { nonceStore: store }))).ok, false);
});

// ---------------------------------------------------------------------
test("expiry & timing: proposal TTL, approval age, fresh-gatecheck window", async () => {
  const p = await makeProposal();
  const a = approvalFor(p);
  // Proposal expired at verify/handoff time.
  const afterExpiry = Date.parse(p.expiresAt) + 1000;
  await rejects(p, a, { now: afterExpiry });
  assert.equal((await signingHandoff(p, a, handoffOpts(p, { now: afterExpiry,
    freshGatecheck: freshFor(p, { checkedAt: iso(afterExpiry) }) }))).ok, false);
  // Forged over-long TTL (digests recomputed) is still refused.
  const longLived = await reforge(p, (b) => {
    b.expiresAt = iso(T0 + (MAX_PROPOSAL_TTL_SECONDS + 3600) * 1000); });
  await rejects(longLived, approvalFor(longLived));
  const inverted = await reforge(p, (b) => { b.expiresAt = b.createdAt; });
  await rejects(inverted, approvalFor(inverted));
  // createProposal clamps TTL to the cap; negative TTL never verifies.
  const clamped = await makeProposal({ opts: { ttlSeconds: 86_400 } });
  assert.equal(Date.parse(clamped.expiresAt) - Date.parse(clamped.createdAt),
    MAX_PROPOSAL_TTL_SECONDS * 1000);
  const stillborn = await makeProposal({ opts: { ttlSeconds: -60 } });
  await rejects(stillborn, approvalFor(stillborn));
  // Approval timing attacks.
  for (const over of [
    { approvedAt: iso(T0 - 1000) },                       // before creation
    { approvedAt: iso(Date.parse(p.expiresAt) + 1000) },  // after expiry
    { approvedAt: iso(T0 + 6 * 60_000) },                 // >5m future skew
    { approvedAt: "not-a-date" }, { approvedAt: undefined },
    { approvedAt: T0 },                                   // non-string
    { decision: "rejected" }, { decision: "APPROVED" },
    { decision: true }, { decision: undefined },
  ]) await rejects(p, approvalFor(p, over));
  // Approval stale at handoff (>5m) even inside proposal TTL;
  // exactly 5m is the boundary and still passes.
  const staleAt = T0 + 301_000;
  assert.equal((await signingHandoff(p, a, handoffOpts(p, { now: staleAt,
    freshGatecheck: freshFor(p, { checkedAt: iso(staleAt) }) }))).ok, false);
  const boundaryAt = T0 + 300_000;
  assert.equal((await signingHandoff(p, a, handoffOpts(p, { now: boundaryAt,
    freshGatecheck: freshFor(p, { checkedAt: iso(boundaryAt) }) }))).ok, true);
  // Fresh gatecheck: stale / future / worse / unbound / missing.
  const risky = await makeProposal({ result: result("RISKY") });
  const ra = approvalFor(risky);
  const riskyOpts = (fresh) => handoffOpts(risky, { freshGatecheck: fresh });
  assert.equal((await signingHandoff(risky, ra,
    riskyOpts(freshFor(risky, { status: "RISKY" })))).ok, true);
  for (const fresh of [
    freshFor(risky, { status: "WILL_FAIL" }),
    freshFor(risky, { status: "MAYBE" }),
    freshFor(risky, { checkedAt: iso(T0 - 121_000) }),
    freshFor(risky, { checkedAt: iso(T0 + 60_000) }),
    freshFor(risky, { checkedAt: "not-a-date" }),
    freshFor(risky, { paymentDigest: undefined }),
    freshFor(risky, { paymentDigest: "0".repeat(64) }),
    undefined, null, "GO",
  ]) assert.equal((await signingHandoff(risky, ra, riskyOpts(fresh))).ok, false,
    JSON.stringify(fresh));
  // Exactly 120s old is inside the window.
  assert.equal((await signingHandoff(risky, ra, riskyOpts(
    freshFor(risky, { status: "RISKY", checkedAt: iso(T0 - 120_000) })))).ok, true);
});

// ---------------------------------------------------------------------
test("label-only & forged host attestation never suffice", async () => {
  const p = await makeProposal();
  const labelOnly = approvalFor(p, { hostAttestation: undefined });
  const v = await rejects(p, labelOnly);
  assert.match(v.errors.join(" "), /hostAttestation required/);
  assert.match(v.hostIdentityBoundary, /label alone never suffices/);
  const forgedAttestations = [
    att({ method: "agent" }), att({ method: "human" }), att({ method: "" }),
    att({ method: undefined }), att({ attestedBy: "Attacker" }),
    att({ attestedBy: "" }), att({ attestedBy: "   " }), att({ attestedBy: 42 }),
    att({ attestedAt: "not-a-date" }), att({ attestedAt: undefined }),
    att({ attestedAt: iso(T0 + 6 * 60_000) }),        // future beyond skew
    att({ attestedAt: iso(T0 - 6 * 60_000) }),        // before proposal
    att({ method: "host_signature" }),                // signature missing
    att({ method: "host_signature", signature: "" }),
    att({ method: "host_signature", signature: "   " }),
    att({ method: "host_signature", signature: 42 }),
    "yes", 42, true, [], {},
  ];
  for (const hostAttestation of forgedAttestations)
    await rejects(p, approvalFor(p, { hostAttestation }));
  // approvedBy label attacks (even with a matching attestation).
  for (const approvedBy of ["", "   ", "Zul\u0000", "Zul\nMallory", 42, null, undefined])
    await rejects(p, approvalFor(p, { approvedBy,
      hostAttestation: att({ attestedBy: typeof approvedBy === "string" ? approvedBy : "Zul" }) }));
  // Handoff is equally closed to label-only approvals.
  const h = await signingHandoff(p, labelOnly, handoffOpts(p));
  assert.equal(h.ok, false);
  assert.equal(h.status, "BLOCKED_NO_VALID_APPROVAL");
});

test("trustedVerifier is authoritative and fail-closed on non-affirmative returns", async () => {
  const p = await makeProposal();
  const labelOnly = approvalFor(p, { hostAttestation: undefined });
  for (const verdict of [undefined, null, false, 0, "", "true",
    { ok: "true" }, { ok: 1 }, { ok: false, reason: "no" }, []])
    await rejects(p, labelOnly, { now: T0, trustedVerifier: () => verdict });
  await rejects(p, labelOnly, { now: T0,
    trustedVerifier: () => { throw new Error("verifier exploded"); } });
  await rejects(p, labelOnly, { now: T0, trustedVerifier: "yes" });
  // Affirmative verifier is the alternative identity path...
  assert.equal((await verifyApproval(p, labelOnly,
    { now: T0, trustedVerifier: () => true })).ok, true);
  assert.equal((await verifyApproval(p, labelOnly,
    { now: T0, trustedVerifier: async () => ({ ok: true }) })).ok, true);
  // ...but a valid-looking attestation cannot override its rejection,
  // and a mismatched attestation is rejected on either path.
  await rejects(p, approvalFor(p), { now: T0, trustedVerifier: () => false });
  await rejects(p, approvalFor(p, { hostAttestation: att({ attestedBy: "Mallory" }) }),
    { now: T0, trustedVerifier: () => true });
  await rejects(p, approvalFor(p, { hostAttestation: att({ method: "host_signature" }) }),
    { now: T0, trustedVerifier: () => true });
});

test("host signature: valid Ed25519 passes, transplant/wrong-key/garbage fail", async () => {
  const p = await makeProposal();
  const keyPair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const spki = Buffer.from(await crypto.subtle.exportKey("spki", keyPair.publicKey))
    .toString("base64");
  const verifier = createSignatureApprovalVerifier({ publicKey: spki });
  const sign = async (proposal, approval) => Buffer.from(await crypto.subtle.sign(
    { name: "Ed25519" }, keyPair.privateKey,
    new TextEncoder().encode(approvalCanonicalPayload(proposal, approval)))).toString("base64");
  const signedApproval = async (proposal, over = {}) => {
    const a = approvalFor(proposal, { hostAttestation: undefined, ...over });
    const signature = await sign(proposal, a);
    return { ...a, hostAttestation: { method: "host_signature",
      attestedBy: a.approvedBy, attestedAt: iso(T0), signature } };
  };
  const good = await signedApproval(p);
  assert.equal((await verifyApproval(p, good, { now: T0, trustedVerifier: verifier })).ok, true);
  // Transplant: same signature, reforged proposal (amount changed).
  const forged = await reforge(p, (b) => { b.payment.amount = "500"; });
  const transplanted = { ...good, proposalDigest: forged.proposalDigest,
    paymentDigest: forged.paymentDigest };
  await rejects(forged, transplanted, { now: T0, trustedVerifier: verifier });
  // Transplant across network / nonce / expiry / approver / decision.
  for (const mutate of [
    (b) => { b.network = "mainnet"; },
    (b) => { b.nonce = "nonce-attacker"; },
    (b) => { b.expiresAt = iso(T0 + 1_700_000); },
    (b) => { b.steps.reverse(); },
  ]) {
    const f = await reforge(p, mutate);
    await rejects(f, { ...good, proposalDigest: f.proposalDigest,
      network: f.network, paymentDigest: f.paymentDigest,
      stepsDigest: f.stepsDigest, xdrDigest: f.xdrDigest, nonce: f.nonce },
      { now: T0, trustedVerifier: verifier });
  }
  await rejects(p, { ...good, approvedBy: "Mallory",
    hostAttestation: { ...good.hostAttestation, attestedBy: "Mallory" } },
    { now: T0, trustedVerifier: verifier });
  // Wrong key, garbage signature, missing signature, bad public key.
  const otherKeys = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const wrongVerifier = createSignatureApprovalVerifier({ publicKey: Buffer.from(
    await crypto.subtle.exportKey("spki", otherKeys.publicKey)).toString("base64") });
  await rejects(p, good, { now: T0, trustedVerifier: wrongVerifier });
  for (const signature of ["!!!not-base64!!!", Buffer.from("short").toString("base64"),
    Buffer.alloc(64, 7).toString("base64")])
    await rejects(p, { ...good, hostAttestation: { ...good.hostAttestation, signature } },
      { now: T0, trustedVerifier: verifier });
  await rejects(p, { ...good, hostAttestation: { ...good.hostAttestation, signature: undefined } },
    { now: T0, trustedVerifier: verifier });
  const badKeyVerifier = createSignatureApprovalVerifier({ publicKey: "AAAA" });
  await rejects(p, good, { now: T0, trustedVerifier: badKeyVerifier });
});

// ---------------------------------------------------------------------
test("structural type confusion fails closed (never throws, never hands off)", async () => {
  const p = await makeProposal();
  const a = approvalFor(p);
  const malformed = [
    ["steps string", (b) => { b.steps = "evil"; }],
    ["steps null", (b) => { b.steps = null; }],
    ["steps [null]", (b) => { b.steps = [null]; }],
    ["steps [42]", (b) => { b.steps = [42]; }],
    ["steps [{}]", (b) => { b.steps = [{}]; }],
    ["step id non-string", (b) => { b.steps[0].id = 42; }],
    ["step kind missing", (b) => { delete b.steps[0].kind; }],
    ["step xdrDigest malformed", (b) => { b.steps[0].xdrDigest = "xyz"; }],
    ["payment string", (b) => { b.payment = "evil"; }],
    ["payment null", (b) => { b.payment = null; }],
    ["payment array", (b) => { b.payment = []; }],
    ["kind wrong", (b) => { b.kind = "other"; }],
    ["status pre-approved", (b) => { b.status = "APPROVED"; }],
    ["verdictStatus bogus", (b) => { b.verdictStatus = "SAFE"; }],
    ["version future", (b) => { b.v = 3; }],
  ];
  for (const [name, mutate] of malformed) {
    const forged = await reforge(p, mutate).catch(() => null);
    assert.ok(forged, `${name}: reforge helper itself must not throw`);
    const approval = { ...a, proposalDigest: forged.proposalDigest,
      paymentDigest: forged.paymentDigest, stepsDigest: forged.stepsDigest,
      xdrDigest: forged.xdrDigest, nonce: forged.nonce, network: forged.network };
    const v = await verifyApproval(forged, approval, { now: T0 });
    assert.equal(v.ok, false, name);
    const h = await signingHandoff(forged, approval, {
      now: T0, network: forged.network,
      freshGatecheck: freshFor(forged), unsignedSteps: [] });
    assert.equal(h.ok, false, name);
    assert.equal(h.status, "BLOCKED_NO_VALID_APPROVAL", name);
  }
  // Whole-object confusion + circular structures: errors, not throws.
  for (const bad of [null, undefined, 42, "proposal", [], true])
    assert.equal((await verifyApproval(bad, a, { now: T0 })).ok, false);
  for (const bad of [null, undefined, 42, "approved", [], true])
    assert.equal((await verifyApproval(p, bad, { now: T0 })).ok, false);
  const circular = structuredClone(p); circular.self = circular;
  assert.equal((await verifyApproval(circular, a, { now: T0 })).ok, false);
  assert.equal((await signingHandoff(circular, a, handoffOpts(p))).ok, false);
  // Digest helpers themselves tolerate malformed steps.
  assert.equal(typeof await xdrDigestFor("evil"), "string");
  assert.equal(typeof await xdrDigestFor([null, 42]), "string");
  assert.equal(typeof await stepsDigestFor(undefined), "string");
});

// ---------------------------------------------------------------------
test("reserved params: host-only knobs refused at any depth, exemption is narrow", async () => {
  const p = await makeProposal();
  const reserved = ["now", "clockSkewSeconds", "allowedOpSources",
    "networkPassphrase", "trustedVerifier", "seenDigests", "nonceStore",
    "consumeReplay", "freshGatecheck", "unsignedSteps", "provider", "sdk",
    "authToken", "humanApproval", "policy", "spendingState",
    "recipientAllowlist", "approvalThreshold", "reservationStore",
    "approved", "bypass", "override", "force", "webhookUrl",
    "webhookSecret", "callbackUrl", "contractId", "rpcUrl", "anchorInfo"];
  for (const key of reserved) {
    // Nested inside an open-shaped receipt body (recursive scan).
    const v = validateToolArguments("verify_receipt",
      { receipt: { nested: { [key]: 1 } } });
    assert.equal(v.valid, false, `receipt.${key}`);
    // Top level: unknown/reserved keys are refused, never ignored.
    assert.equal(validateToolArguments("gatecheck_check",
      { destination: DEST, amount: "5", [key]: 1 }).valid, false, `args.${key}`);
  }
  // Inside payments rows, proposal, approval and attestation bodies.
  assert.equal(validateToolArguments("gatecheck_batch",
    { payments: [{ destination: DEST, amount: "5", trustedVerifier: 1 }] }).valid, false);
  assert.equal(validateToolArguments("gatecheck_signing_handoff",
    { proposal: { ...p, trustedVerifier: 1 }, approval: approvalFor(p) }).valid, false);
  assert.equal(validateToolArguments("gatecheck_signing_handoff",
    { proposal: p, approval: { ...approvalFor(p), bypass: true } }).valid, false);
  assert.equal(validateToolArguments("gatecheck_signing_handoff",
    { proposal: p, approval: approvalFor(p, {
      hostAttestation: { ...att(), now: 0 } }) }).valid, false);
  // The one rc.5 exemption: provenance.provider = horizon|rpc at the
  // exact digest-bound path. Any other value/path is still refused.
  assert.equal(validateToolArguments("gatecheck_signing_handoff",
    { proposal: p, approval: approvalFor(p) }).valid, true);
  const evilProvenance = structuredClone(p);
  evilProvenance.provenance = { provider: "evil" };
  assert.equal(validateToolArguments("gatecheck_signing_handoff",
    { proposal: evilProvenance, approval: approvalFor(p) }).valid, false);
  const deepProvider = structuredClone(p);
  deepProvider.provenance = { nested: { provider: "horizon" } };
  assert.equal(validateToolArguments("gatecheck_signing_handoff",
    { proposal: deepProvider, approval: approvalFor(p) }).valid, false);
  // Secret-shaped keys and seed-shaped strings at any depth.
  const seed = SDK.Keypair.random().secret();
  for (const args of [
    { receipt: { secret: "x" } }, { receipt: { a: { privateKey: "x" } } },
    { receipt: { a: { mnemonic: "x" } } }, { receipt: { note: seed } },
    { receipt: { list: [{ note: `leak ${seed}` }] } },
  ]) assert.equal(validateToolArguments("verify_receipt", args).valid, false);
  // Hostile getter in arguments: refused, never throws.
  const hostile = {};
  Object.defineProperty(hostile, "boom", { enumerable: true,
    get() { throw new Error("getter"); } });
  assert.equal(validateToolArguments("verify_receipt", { receipt: hostile }).valid, false);
  // Boolean type confusion: "false" must not enable XDR output.
  assert.equal(validateToolArguments("gatecheck_repair",
    { destination: DEST, amount: "5", includeXdr: "false" }).valid, false);
  assert.equal(validateToolArguments("gatecheck_repair",
    { destination: DEST, amount: "5", includeXdr: false }).valid, true);
});

// ---------------------------------------------------------------------
test("secret redaction: shapes, field names, containers, hostile objects", () => {
  const seed = SDK.Keypair.random().secret();
  const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signaturepart123";
  const shapes = [
    [`leaked ${seed} here`, seed],
    [`Authorization: Bearer abcdefgh12345678`, "abcdefgh12345678"],
    [`Basic dXNlcjpwYXNzd29yZA==`, "dXNlcjpwYXNzd29yZA=="],
    [`token ${jwt} end`, jwt],
    [`https://user:hunter2pass@example.com/path`, "hunter2pass"],
    [`https://example.com/cb?api_key=supersecretvalue&x=1`, "supersecretvalue"],
    [`password=hunter2value`, "hunter2value"],
    [`api_key: "quotedsecretvalue"`, "quotedsecretvalue"],
    [`ghp_${"A".repeat(30)}`, `ghp_${"A".repeat(30)}`],
    [`sk-${"B".repeat(30)}`, `sk-${"B".repeat(30)}`],
    [`AKIA${"C".repeat(16)}`, `AKIA${"C".repeat(16)}`],
  ];
  for (const [input, secret] of shapes) {
    const out = redactSecrets(input);
    assert.ok(!out.includes(secret), input);
    assert.ok(out.includes("[REDACTED]"), input);
  }
  const mnemonic = "legal winner thank year wave sausage worth useful legal winner thank yellow";
  assert.equal(redactSecrets(mnemonic), "[REDACTED]");
  // Field-name vocabulary, any casing/separator; ordinary fields stay.
  const input = { destination: DEST, amount: "5", secret: "a", API_KEY: "b",
    "x-api-key": "c", accessToken: "d", refresh_token: "e", Authorization: "f",
    cookie: "g", session: "h", loginPin: "i", otp: "j", webhookSecret: "k",
    shipping: "visible", author: "visible", pinnedAddress: DEST,
    nested: [{ seedPhrase: mnemonic }, { note: `x ${seed}` }] };
  const out = redactSecrets(input);
  const flat = JSON.stringify(out);
  for (const leaked of [seed, mnemonic, '"a"', '"b"', '"k"'])
    assert.ok(!flat.includes(leaked), leaked);
  assert.equal(out.destination, DEST);
  assert.equal(out.shipping, "visible");
  assert.equal(out.author, "visible");
  assert.equal(out.pinnedAddress, DEST);
  assert.equal(input.secret, "a", "input must not be mutated");
  assert.equal(isSecretFieldName("shipping"), false);
  assert.equal(isSecretFieldName("author"), false);
  assert.equal(isSecretFieldName("access-token"), true);
  // Containers: Map/Set/Error/Uint8Array/circular/shared (DAG) refs.
  const shared = { token: "sharedsecret" };
  const dag = redactSecrets({ a: shared, b: shared });
  assert.equal(dag.a.token, "[REDACTED]");
  assert.equal(dag.b.token, "[REDACTED]");
  const cyclic = { a: 1 }; cyclic.self = cyclic;
  assert.equal(redactSecrets(cyclic).self, "[CIRCULAR]");
  assert.deepEqual(redactSecrets(new Map([["apiKey", "v"], ["dest", DEST]])),
    { apiKey: "[REDACTED]", dest: DEST });
  assert.deepEqual(redactSecrets(new Set([seed, DEST])), ["[REDACTED]", DEST]);
  const errOut = redactSecrets(new Error(`failed with ${seed}`));
  assert.ok(!JSON.stringify(errOut).includes(seed));
  assert.equal(redactSecrets(new Uint8Array([1, 2, 3])), "[REDACTED]");
  assert.equal(redactSecrets({ keyBytes: new Uint8Array([9]) }).keyBytes, "[REDACTED]");
  // Hostile objects: throwing getter and __proto__ keys must neither
  // throw nor pollute Object.prototype.
  const hostile = {};
  Object.defineProperty(hostile, "boom", { enumerable: true,
    get() { throw new Error("getter"); } });
  hostile.destination = DEST;
  const hostileOut = redactSecrets(hostile);
  assert.equal(hostileOut.destination, DEST);
  assert.equal(hostileOut.boom, "[UNREADABLE]");
  const protoOut = redactSecrets(JSON.parse('{"__proto__":{"polluted":1},"a":2}'));
  assert.equal({}.polluted, undefined);
  assert.equal(Object.prototype.hasOwnProperty.call(protoOut, "__proto__"), true);
  // Public data passes through untouched.
  assert.equal(redactSecrets(DEST), DEST);
  assert.equal(redactSecrets("Payment for invoice 42, thank you."),
    "Payment for invoice 42, thank you.");
  assert.equal(redactSecrets(null), null);
  assert.equal(redactSecrets(7), 7);
});

test("receipt digest tamper is detected; malformed receipts never throw", async () => {
  const body = { v: 1, network: "testnet", status: "GO", amount: "5" };
  const receipt = { ...body, digest: await sha256Hex(canonicalJson(body)) };
  assert.equal((await verifyReceipt(receipt)).valid, true);
  for (const t of [{ ...receipt, amount: "500" }, { ...receipt, status: "WILL_FAIL" },
    { ...receipt, network: "mainnet" }, { ...receipt, extra: 1 },
    { ...receipt, digest: "0".repeat(64) }, { ...receipt, digest: undefined },
    null, 42, "receipt", {}])
    assert.equal((await verifyReceipt(t)).valid, false, JSON.stringify(t));
  const circular = { digest: "0".repeat(64) }; circular.self = circular;
  assert.equal((await verifyReceipt(circular)).valid, false);
});

// ---------------------------------------------------------------------
test("csv formula injection: starters, whitespace smuggling, delimiters", () => {
  const formulas = ["=2+2", "+2+2", "-2+2", "@SUM(A1:A9)", "=cmd|' /C calc'!A0",
    " =2+2", "\t=2+2", "\r=2+2", "\n=2+2", "\u00a0=2+2", "\ufeff=2+2",
    "  @SUM(1+1)", "\t+cmd", " -2+2"];
  for (const f of formulas) {
    // The written cell, once unquoted by a spreadsheet/CSV reader,
    // must start with the protective apostrophe, never the starter.
    const written = parseCsvRows(csvRow([f]))[0][0];
    assert.ok(written.startsWith("'"), `${JSON.stringify(f)} -> ${JSON.stringify(written)}`);
  }
  // Every cell in a row is defended, with either delimiter.
  const row = parseCsvRows(csvRow(["ok", "=2+2", "also ok", "@SUM(1)"]))[0];
  assert.deepEqual(row, ["ok", "'=2+2", "also ok", "'@SUM(1)"]);
  const semi = csvRow(["ok", "=2+2;evil"], ";");
  assert.ok(semi.includes("'=2+2;evil") || semi.includes("\"'=2+2;evil\""), semi);
  // By-design trade-offs are pinned: phone/negative values gain the
  // apostrophe (spreadsheets hide it), ordinary text is untouched.
  assert.equal(csvEscape("+62-812-3456"), "'+62-812-3456");
  assert.equal(csvEscape("-5"), "'-5");
  assert.equal(csvEscape("invoice 42"), "invoice 42");
  assert.equal(csvEscape(DEST), DEST);
  assert.equal(csvEscape("a,b"), '"a,b"');
  assert.equal(csvEscape('say "hi"'), '"say ""hi"""');
  assert.equal(csvEscape(null), "");
  assert.equal(csvEscape(undefined), "");
  // A cell that merely contains a formula later is not a formula.
  assert.equal(csvEscape("total = 5"), "total = 5");
});

// ---------------------------------------------------------------------
test("webhook SSRF: URL spellings, DNS answers, redirects, payload secrets", async () => {
  const refused = [
    "http://hooks.example.com/cb",                       // not https
    "https://user:pass@hooks.example.com/cb",            // credentials
    "https://hooks.example.com/cb#fragment",             // fragment
    "https://hooks.example.com:8443/cb",                 // non-443 port
    "https://localhost/cb", "https://sub.localhost/cb",
    "https://hooks.local/cb", "https://hooks.internal/cb",
    "https://hooks.onion/cb", "https://hooks.example.com./cb",
    "https://127.0.0.1/cb", "https://0x7f.1/cb", "https://2130706433/cb",
    "https://0177.0.0.1/cb", "https://%31%32%37.0.0.1/cb",
    "https://10.0.0.5/cb", "https://172.16.0.5/cb", "https://192.168.1.5/cb",
    "https://169.254.169.254/latest/meta-data/",         // cloud metadata
    "https://100.64.0.5/cb",                             // CGNAT
    "https://[::1]/cb", "https://[fe80::1]/cb", "https://[fd00::1]/cb",
    "https://[::ffff:127.0.0.1]/cb",                     // v4-mapped loopback
    "https://[::ffff:0:7f00:1]/cb",                      // v4-translated loopback
    "https://[64:ff9b::a9fe:a9fe]/cb",                   // NAT64 metadata
    "https://0.0.0.0/cb", "https://224.0.0.1/cb",
    "not a url", "", "https:///cb",
  ];
  for (const url of refused)
    assert.equal(validateWebhookUrl(url).ok, false, url);
  assert.equal(validateWebhookUrl("https://hooks.example.com/cb").ok, true);
  assert.equal(validateWebhookUrl("https://8.8.8.8/cb").ok, true);
  assert.equal(validateWebhookUrl("https://hooks.example.com/cb",
    { allowedHosts: ["other.example.com"] }).ok, false);
  assert.equal(validateWebhookUrl("https://hooks.example.com/cb",
    { allowedHosts: ["hooks.example.com"] }).ok, true);

  const secret = "webhook-secret-at-least-16-bytes";
  const senderWith = ({ answers = ["93.184.216.34"], status = 200 } = {}) => {
    const calls = [];
    const sender = createWebhookSender({ secret,
      resolveHost: async () => answers,
      transport: async (req) => { calls.push(req); return { status, headers: {} }; },
      sleep: async () => {}, now: () => T0, random: () => 0 });
    return { sender, calls };
  };
  const event = { url: "https://hooks.example.com/cb", type: "gatecheck.done",
    data: { status: "GO" } };
  // Public DNS answer: delivered, pinned to the validated address,
  // signed, and the secret itself is nowhere in the request.
  {
    const { sender, calls } = senderWith();
    const res = await sender.send(event);
    assert.equal(res.delivered, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].pinnedAddress, "93.184.216.34");
    assert.ok(!JSON.stringify(calls[0].headers).includes(secret));
    assert.ok(!calls[0].body.includes(secret));
    assert.equal(verifyWebhookSignature(secret,
      calls[0].headers["x-gatecheck-timestamp"], calls[0].body,
      calls[0].headers["x-gatecheck-signature"],
      { nowSeconds: Math.floor(T0 / 1000) }), true);
  }
  // Private / mixed DNS answers: refused before any connection.
  for (const answers of [["127.0.0.1"], ["10.0.0.5"], ["169.254.169.254"],
    ["93.184.216.34", "192.168.1.1"], ["::1"], ["not-an-ip"], []]) {
    const { sender, calls } = senderWith({ answers });
    const res = await sender.send(event);
    assert.equal(res.delivered, false, JSON.stringify(answers));
    assert.equal(calls.length, 0, JSON.stringify(answers));
  }
  // Redirects are never followed (public -> private bounce).
  {
    const { sender, calls } = senderWith({ status: 302 });
    const res = await sender.send(event);
    assert.equal(res.code, "redirect_refused");
    assert.equal(calls.length, 1);
  }
  // Payload carrying the secret or a Stellar seed is refused unsent.
  for (const data of [{ leak: secret }, { leak: SDK.Keypair.random().secret() }]) {
    const { sender, calls } = senderWith();
    const res = await sender.send({ ...event, data });
    assert.equal(res.code, "payload_refused");
    assert.equal(calls.length, 0);
  }
  // SSRF URL through the sender: refused, transport untouched.
  {
    const { sender, calls } = senderWith();
    const res = await sender.send({ ...event, url: "https://169.254.169.254/" });
    assert.equal(res.delivered, false);
    assert.equal(calls.length, 0);
  }
  // Signature verification: tampered body/timestamp/secret, stale
  // replay, and non-finite tolerance all fail closed.
  const ts = Math.floor(T0 / 1000);
  const sig = signWebhookPayload(secret, ts, "body");
  assert.equal(verifyWebhookSignature(secret, ts, "body", sig, { nowSeconds: ts }), true);
  assert.equal(verifyWebhookSignature(secret, ts, "body2", sig, { nowSeconds: ts }), false);
  assert.equal(verifyWebhookSignature(secret, ts + 1, "body", sig, { nowSeconds: ts }), false);
  assert.equal(verifyWebhookSignature("other-secret-at-least-16-bytes", ts, "body", sig,
    { nowSeconds: ts }), false);
  assert.equal(verifyWebhookSignature(secret, ts, "body", sig,
    { nowSeconds: ts + 10_000 }), false);
  assert.equal(verifyWebhookSignature(secret, ts, "body", sig,
    { nowSeconds: ts, toleranceSeconds: NaN }), false);
  assert.equal(verifyWebhookSignature(secret, "x", "body", sig, { nowSeconds: ts }), false);
});
