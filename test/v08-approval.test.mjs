import { test } from "node:test";
import assert from "node:assert/strict";
import * as SDK from "@stellar/stellar-sdk";
import { createProposal, verifyApproval, signingHandoff } from "../src/approval.js";
import { validateUnsignedXdr, redactSecrets } from "../src/guardian.js";
import { canonicalJson, sha256Hex } from "../src/core.js";

const DEST = "GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH";
const result = (status = "GO") => ({ status, input: { destination: DEST, amount: "5", assetCode: "XLM", source: DEST },
  receipt: null, provenance: null });
const plan = { status: "GO", steps: [
  { id: "s1", kind: "payment", signerRole: "sender", signer: DEST, title: "Pay", idempotencyKey: "k1" },
  { id: "s2", kind: "change_trust", signerRole: "recipient", signer: DEST, title: "Trust", idempotencyKey: "k2" }] };
const att = (over = {}) => ({ method: "host_session", attestedBy: "Zul",
  attestedAt: new Date().toISOString(), ...over });
async function goodApproval(proposal, over = {}) {
  return { decision: "approved", approvedBy: "Zul", approvedAt: new Date().toISOString(),
    proposalDigest: proposal.proposalDigest, network: proposal.network,
    paymentDigest: proposal.paymentDigest, stepsDigest: proposal.stepsDigest, xdrDigest: proposal.xdrDigest,
    nonce: proposal.nonce, hostAttestation: att(), ...over };
}
const fresh = (status = "GO", ageMs = 0, p = null) => ({ status, paymentDigest: p?.paymentDigest, checkedAt: new Date(Date.now() - ageMs).toISOString() });
const unsigned = [{ step: "s1", kind: "payment" }, { step: "s2", kind: "change_trust" }];

test("v2 proposal binds payment/steps/network/nonce into digest", async () => {
  const p = await createProposal(result(), plan, "testnet");
  assert.equal(p.v, 2); assert.ok(p.nonce && p.paymentDigest && p.stepsDigest);
  const a = await goodApproval(p);
  assert.equal((await verifyApproval(p, a)).ok, true);
  // Tampering any bound field breaks the proposal digest.
  for (const t of [{ ...p, network: "mainnet" }, { ...p, nonce: "other" },
    { ...p, payment: { ...p.payment, amount: "500" } },
    { ...p, steps: p.steps.slice(1) }, { ...p, paymentDigest: "0".repeat(64) }])
    assert.equal((await verifyApproval(t, a)).ok, false);
  // Approval bound to different payment/steps/network/nonce is rejected.
  for (const over of [{ network: "mainnet" }, { paymentDigest: "0".repeat(64) },
    { stepsDigest: "0".repeat(64) }, { nonce: "replayed-nonce" },
    { network: undefined }, { paymentDigest: undefined }, { stepsDigest: undefined }])
    assert.equal((await verifyApproval(p, await goodApproval(p, over))).ok, false, JSON.stringify(over));
});

test("approvedBy label alone never suffices; attestation or trustedVerifier required", async () => {
  const p = await createProposal(result(), plan, "mainnet");
  const labelOnly = await goodApproval(p, { hostAttestation: undefined });
  const v = await verifyApproval(p, labelOnly);
  assert.equal(v.ok, false); assert.match(v.errors.join(" "), /hostAttestation required/);
  assert.match(v.hostIdentityBoundary, /label alone never suffices/);
  for (const bad of [{ method: "agent", attestedBy: "Zul", attestedAt: new Date().toISOString() },
    att({ attestedBy: "   " }), att({ attestedBy: "" }), att({ attestedAt: "not-a-date" }),
    att({ attestedAt: new Date(Date.now() + 3600e3).toISOString() }), "yes", 42])
    assert.equal((await verifyApproval(p, await goodApproval(p, { hostAttestation: bad }))).ok, false);
  // Host-supplied verifier is the alternative path, and is authoritative.
  assert.equal((await verifyApproval(p, labelOnly, { trustedVerifier: () => true })).ok, true);
  assert.equal((await verifyApproval(p, labelOnly, { trustedVerifier: async () => ({ ok: true }) })).ok, true);
  assert.equal((await verifyApproval(p, await goodApproval(p), { trustedVerifier: () => false })).ok, false);
  assert.equal((await verifyApproval(p, labelOnly, { trustedVerifier: () => { throw new Error("bad sig"); } })).ok, false);
  assert.equal((await verifyApproval(p, labelOnly, { trustedVerifier: "yes" })).ok, false);
});

test("approvedBy blank/control and approvedAt timing attacks rejected", async () => {
  const p = await createProposal(result(), plan, "mainnet");
  for (const approvedBy of ["", "   ", "\t\n", "Zul\u0000", 42, null])
    assert.equal((await verifyApproval(p, await goodApproval(p, { approvedBy }))).ok, false, String(approvedBy));
  const future = new Date(Date.now() + 6 * 60e3).toISOString();
  const slightFuture = new Date(Date.now() + 60e3).toISOString();
  assert.equal((await verifyApproval(p, await goodApproval(p, { approvedAt: future }))).ok, false);
  assert.equal((await verifyApproval(p, await goodApproval(p, { approvedAt: slightFuture }))).ok, true);
  const beforeCreation = new Date(Date.parse(p.createdAt) - 1000).toISOString();
  assert.equal((await verifyApproval(p, await goodApproval(p, { approvedAt: beforeCreation }))).ok, false);
  const afterExpiry = new Date(Date.parse(p.expiresAt) + 1000).toISOString();
  assert.equal((await verifyApproval(p, await goodApproval(p, { approvedAt: afterExpiry }))).ok, false);
  assert.equal((await verifyApproval(p, await goodApproval(p, { decision: "rejected" }))).ok, false);
});

test("legacy v1 proposal accepted only with attestation+nonce; bindings checked if present", async () => {
  const body = { v: 1, kind: "preflight_proposal", network: "mainnet",
    createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 900e3).toISOString(),
    status: "PENDING_HUMAN_APPROVAL", payment: result().input, verdictStatus: "GO",
    verdictReceipt: null, provenance: null, planStatus: "GO", steps: [] };
  const p = { ...body, proposalDigest: await sha256Hex(canonicalJson(body)) };
  const a = { decision: "approved", approvedBy: "Zul", approvedAt: new Date().toISOString(),
    proposalDigest: p.proposalDigest, nonce: "legacy-nonce-1", hostAttestation: att() };
  assert.equal((await verifyApproval(p, a)).ok, true);
  assert.equal((await verifyApproval(p, { ...a, hostAttestation: undefined })).ok, false);
  assert.equal((await verifyApproval(p, { ...a, nonce: undefined })).ok, false);
  assert.equal((await verifyApproval(p, { ...a, network: "testnet" })).ok, false);
  assert.equal((await verifyApproval(p, { ...a, paymentDigest: "0".repeat(64) })).ok, false);
});

test("anti-replay: seenDigests checked in verify, consumed by handoff", async () => {
  const p = await createProposal(result(), plan, "mainnet");
  const a = await goodApproval(p);
  const seen = new Set();
  const opts = { network: "mainnet", freshPreflight: fresh("GO", 0, p), unsignedSteps: unsigned, seenDigests: seen };
  assert.equal((await signingHandoff(p, a, opts)).ok, true);
  assert.ok(seen.has(p.proposalDigest));
  const replay = await signingHandoff(p, a, { ...opts, freshPreflight: fresh("GO", 0, p) });
  assert.equal(replay.ok, false); assert.match(replay.errors.join(" "), /replay/);
  assert.equal((await verifyApproval(p, a, { seenDigests: seen })).ok, false);
  // Pre-check mode does not consume.
  const p2 = await createProposal(result(), plan, "mainnet");
  const seen2 = new Set();
  const o2 = { network: "mainnet", freshPreflight: fresh("GO", 0, p2), unsignedSteps: unsigned,
    seenDigests: seen2, consumeReplay: false };
  assert.equal((await signingHandoff(p2, await goodApproval(p2), o2)).ok, true);
  assert.equal(seen2.size, 0);
});

test("signingHandoff requires matching network, fresh non-worse preflight, matching steps", async () => {
  const p = await createProposal(result("RISKY"), plan, "testnet");
  const a = await goodApproval(p);
  const base = { network: "testnet", freshPreflight: fresh("RISKY", 0, p), unsignedSteps: unsigned };
  assert.equal((await signingHandoff(p, a, base)).ok, true);
  assert.equal((await signingHandoff(p, a, { ...base, freshPreflight: fresh("GO", 0, p) })).ok, true); // improved ok
  for (const over of [{ network: undefined }, { network: "mainnet" },
    { freshPreflight: undefined }, { freshPreflight: fresh("WILL_FAIL", 0, p) },
    { freshPreflight: fresh("RISKY", 121e3, p) }, { freshPreflight: fresh("RISKY", -3600e3, p) },
    { freshPreflight: { status: "MAYBE", checkedAt: new Date().toISOString() } },
    { unsignedSteps: [] }, { unsignedSteps: [unsigned[1], unsigned[0]] },
    { unsignedSteps: [{ step: "s1", kind: "payment" }, { step: "s2", kind: "payment" }] },
    { unsignedSteps: [...unsigned, { step: "s3", kind: "payment" }] },
    { unsignedSteps: [{ id: "s1", kind: "payment", signer: DEST },
      { id: "s2", kind: "change_trust", signer: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN" }] }]) {
    const h = await signingHandoff(p, a, { ...base, ...over });
    assert.equal(h.ok, false, JSON.stringify(over));
    assert.equal(h.status, "BLOCKED_NO_VALID_APPROVAL");
  }
  const h = await signingHandoff(p, a, base);
  assert.match(h.hostIdentityBoundary, /host-asserted/);
  assert.equal(h.network, "testnet"); assert.equal(h.nonce, p.nonce);
});

// --- XDR validator ---
const kp = SDK.Keypair.random(), other = SDK.Keypair.random();
function buildTx({ source = kp, opSource, passphrase = SDK.Networks.TESTNET, timebounds, timeout = 300 } = {}) {
  let b = new SDK.TransactionBuilder(new SDK.Account(source.publicKey(), "1"),
    { fee: SDK.BASE_FEE, networkPassphrase: passphrase })
    .addOperation(SDK.Operation.payment({ destination: DEST, asset: SDK.Asset.native(),
      amount: "1", ...(opSource ? { source: opSource.publicKey() } : {}) }));
  b = timebounds ? b.setTimebounds(timebounds[0], timebounds[1]) : b.setTimeout(timeout);
  return b.build();
}
test("validateUnsignedXdr: signed, timebounds, network, op-source, fee-bump inner", () => {
  const good = buildTx();
  assert.equal(validateUnsignedXdr(good.toXDR(), SDK, "testnet", { expectedSource: kp.publicKey() }).valid, true);
  const signed = buildTx(); signed.sign(kp);
  const vSigned = validateUnsignedXdr(signed.toXDR(), SDK, "testnet");
  assert.equal(vSigned.valid, false); assert.match(vSigned.problems.join(" "), /already signed/);
  const now = Math.floor(Date.now() / 1000);
  const expired = buildTx({ timebounds: [now - 7200, now - 3600] });
  assert.match(validateUnsignedXdr(expired.toXDR(), SDK, "testnet").problems.join(" "), /expired/);
  const notYet = buildTx({ timebounds: [now + 3600, now + 7200] });
  assert.match(validateUnsignedXdr(notYet.toXDR(), SDK, "testnet").problems.join(" "), /not yet valid/);
  // Caller-declared network/passphrase mismatch (envelope encodes neither).
  assert.equal(validateUnsignedXdr(good.toXDR(), SDK, "testnet", { network: "mainnet" }).valid, false);
  assert.equal(validateUnsignedXdr(good.toXDR(), SDK, "testnet",
    { networkPassphrase: SDK.Networks.PUBLIC }).valid, false);
  assert.equal(validateUnsignedXdr(good.toXDR(), SDK, "testnet",
    { network: "testnet", networkPassphrase: SDK.Networks.TESTNET }).valid, true);
  assert.equal(validateUnsignedXdr(good.toXDR(), SDK, "https://example.invalid").valid, false);
  // Operation source differing from tx source.
  const opSrc = buildTx({ opSource: other });
  assert.equal(validateUnsignedXdr(opSrc.toXDR(), SDK, "testnet").valid, false);
  assert.equal(validateUnsignedXdr(opSrc.toXDR(), SDK, "testnet",
    { expectedSource: kp.publicKey() }).valid, false);
  assert.equal(validateUnsignedXdr(opSrc.toXDR(), SDK, "testnet",
    { allowedOpSources: [other.publicKey()] }).valid, true);
  const viaExpected = validateUnsignedXdr(opSrc.toXDR(), SDK, "testnet",
    { expectedSource: other.publicKey() });
  assert.equal(viaExpected.valid, true); assert.ok(viaExpected.warnings.length > 0);
  // Fee-bump with signed inner rejected even though outer is unsigned.
  const inner = buildTx(); inner.sign(kp);
  const fb = SDK.TransactionBuilder.buildFeeBumpTransaction(other.publicKey(), SDK.BASE_FEE, inner, SDK.Networks.TESTNET);
  const vFb = validateUnsignedXdr(fb.toXDR(), SDK, "testnet");
  assert.equal(vFb.valid, false); assert.match(vFb.problems.join(" "), /fee-bump inner.*already signed/);
  fb.sign(other);
  assert.equal(validateUnsignedXdr(fb.toXDR(), SDK, "testnet").valid, false);
  // Hostile inputs never throw.
  for (const bad of [null, 42, "", "!!!", "A".repeat(300000)])
    assert.equal(validateUnsignedXdr(bad, SDK, "testnet").valid, false);
  assert.equal(validateUnsignedXdr(good.toXDR(), null, "testnet").valid, false);
});

test("redactSecrets: fields, Stellar seeds in strings, mnemonics; public data intact", () => {
  const secret = kp.secret();
  assert.equal(secret.length, 56);
  const mnemonic = "legal winner thank year wave sausage worth useful legal winner thank yellow";
  const input = { destination: DEST, amount: "5", secret, password: "hunter2",
    privateKey: "abc", private_key: "def", mnemonic, nested: [{ seedPhrase: mnemonic },
      { note: `leaked ${secret} in text` }, { apiKey: "k", access_token: "t" }],
    plain: "Payment for invoice 42, thank you.", words: "hello world" };
  const out = redactSecrets(input);
  const flat = JSON.stringify(out);
  assert.ok(!flat.includes(secret) && !flat.includes("hunter2") && !flat.includes(mnemonic));
  assert.equal(out.destination, DEST); assert.equal(out.amount, "5");
  assert.equal(out.plain, input.plain); assert.equal(out.secret, "[REDACTED]");
  assert.equal(out.nested[1].note, "leaked [REDACTED] in text");
  assert.equal(input.secret, secret); // input not mutated
  assert.equal(redactSecrets(mnemonic), "[REDACTED]");
  assert.equal(redactSecrets(`key=${secret}`), "key=[REDACTED]");
  assert.equal(redactSecrets(DEST), DEST);
  const cyclic = { a: 1 }; cyclic.self = cyclic;
  assert.equal(redactSecrets(cyclic).self, "[CIRCULAR]");
  assert.equal(redactSecrets(null), null); assert.equal(redactSecrets(7), 7);
});
