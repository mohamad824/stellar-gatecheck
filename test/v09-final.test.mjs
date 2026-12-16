// v0.9.0 final phase: persistent anti-replay nonce store (restart
// survival, fail-closed), guardian bypass audit fixes, web UX helpers,
// version consistency. All offline.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createProposal, verifyApproval, signingHandoff } from "../src/approval.js";
import { createFileNonceStore, createMemoryNonceStore } from "../src/nonce-store.js";
import { validateToolArguments, authorizeTool } from "../src/guardian.js";
import { KNOWN_ISSUERS } from "../src/core.js";

const DEST = "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H";
const result = () => ({ status: "GO",
  input: { destination: DEST, amount: "5", assetCode: "XLM", source: DEST },
  receipt: null, provenance: null });
const plan = { status: "GO", steps: [
  { id: "s1", kind: "payment", signerRole: "sender", signer: DEST,
    title: "Pay", idempotencyKey: "k1" }] };
const approvalFor = (p) => ({ decision: "approved", approvedBy: "Zul",
  approvedAt: new Date().toISOString(), proposalDigest: p.proposalDigest,
  network: p.network, paymentDigest: p.paymentDigest,
  stepsDigest: p.stepsDigest, xdrDigest: p.xdrDigest, nonce: p.nonce,
  hostAttestation: { method: "host_session", attestedBy: "Zul",
    attestedAt: new Date().toISOString() } });
const handoffOpts = (store) => ({ network: "testnet",
  freshPreflight: { status: "GO", checkedAt: new Date().toISOString() },
  unsignedSteps: [{ step: "s1", kind: "payment", signer: DEST, unsignedXdr: null }],
  nonceStore: store });

test("v09 nonce store: replay refused after restart (new store instance, same file)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "preflight-nonce-"));
  const path = join(dir, "nested", "nonces.jsonl");
  const p = await createProposal(result(), plan, "testnet");
  const a = approvalFor(p);
  const first = await signingHandoff(p, a, handoffOpts(createFileNonceStore(path)));
  assert.equal(first.ok, true, JSON.stringify(first.errors));
  // Simulated restart: brand-new store object over the same file,
  // no in-memory seenDigests carried over.
  const restarted = createFileNonceStore(path);
  assert.equal((await verifyApproval(p, a, { nonceStore: restarted })).ok, false);
  const replay = await signingHandoff(p, a, handoffOpts(restarted));
  assert.equal(replay.ok, false);
  assert.match(replay.errors.join(" "), /replay/);
  // A different proposal is unaffected.
  const p2 = await createProposal(result(), plan, "testnet");
  assert.equal((await signingHandoff(p2, approvalFor(p2),
    handoffOpts(restarted))).ok, true);
});

test("v09 nonce store: corrupt file and throwing host store fail closed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "preflight-nonce-"));
  const path = join(dir, "nonces.jsonl");
  writeFileSync(path, "not json\n");
  assert.throws(() => createFileNonceStore(path), /corrupt/);
  const p = await createProposal(result(), plan, "testnet");
  const a = approvalFor(p);
  const throwing = { has() { throw new Error("db down"); },
    consume() { throw new Error("db down"); } };
  assert.equal((await verifyApproval(p, a, { nonceStore: throwing })).ok, false);
  const blocked = await signingHandoff(p, a, handoffOpts(throwing));
  assert.equal(blocked.ok, false);
  assert.match(blocked.errors.join(" "), /fail-closed/);
  // Malformed store shape is refused, never ignored.
  assert.equal((await verifyApproval(p, a, { nonceStore: {} })).ok, false);
  // Consume-time race: has() says free, consume() says already taken.
  const racy = { has: () => false, consume: () => false };
  const lost = await signingHandoff(p, a, handoffOpts(racy));
  assert.equal(lost.ok, false);
  assert.match(lost.errors.join(" "), /replay/);
  // Memory store honours the same interface.
  const mem = createMemoryNonceStore();
  assert.equal(mem.consume("k"), true);
  assert.equal(mem.consume("k"), false);
  assert.equal(mem.has("k"), true);
});

test("v09 guardian: nested secrets, reserved params, typed flags refused", () => {
  const seed = "S" + "A".repeat(55);
  // Secret key nested in a batch row / proposal / extras.
  assert.equal(validateToolArguments("preflight_batch",
    { payments: [{ destination: DEST, amount: "1", secretKey: "x" }] }).valid, false);
  assert.equal(validateToolArguments("preflight_signing_handoff",
    { proposal: { payment: { memo: seed } }, approval: {} }).valid, false);
  assert.equal(validateToolArguments("failure_risk",
    { extras: { nested: { mnemonic: "words" } } }).valid, false);
  // Reserved host-only parameters on any tool.
  for (const k of ["now", "clockSkewSeconds", "allowedOpSources",
      "networkPassphrase", "trustedVerifier", "seenDigests", "nonceStore",
      "consumeReplay", "freshPreflight", "unsignedSteps"])
    assert.equal(validateToolArguments("validate_xdr",
      { xdr: "AAAA", [k]: 1 }).valid, false, k);
  // Truthy-string boolean must not enable XDR output.
  assert.equal(validateToolArguments("preflight_repair",
    { destination: DEST, amount: "1", includeXdr: "false" }).valid, false);
  assert.equal(validateToolArguments("preflight_repair",
    { destination: DEST, amount: "1", includeXdr: true }).valid, true);
  // Numeric bounds: NaN / out-of-range savings + claimable window.
  assert.equal(validateToolArguments("savings_simulation",
    { failureRate: 2 }).valid, false);
  assert.equal(validateToolArguments("savings_simulation",
    { paymentsPerMonth: Number.NaN }).valid, false);
  assert.equal(validateToolArguments("preflight_repair",
    { destination: DEST, amount: "1", claimableWindowDays: -1 }).valid, false);
  assert.equal(validateToolArguments("claimable_audit",
    { address: DEST, role: "admin" }).valid, false);
  // Legitimate shapes still pass (proposal/approval/receipt bodies).
  assert.equal(validateToolArguments("preflight_signing_handoff",
    { proposal: { proposalDigest: "ab".repeat(32), payment: { destination: DEST } },
      approval: { approvedBy: "Zul", hostAttestation: { method: "host_session" } } }).valid, true);
  assert.equal(validateToolArguments("verify_receipt",
    { receipt: { digest: "cd".repeat(32), codes: ["known_issuer"] } }).valid, true);
  // authorizeTool: non-object approval is not an approval record.
  assert.equal(authorizeTool("preflight_signing_handoff",
    { humanApproval: "yes" }).allowed, false);
  assert.equal(authorizeTool("preflight_signing_handoff",
    { humanApproval: { decision: "approved" } }).allowed, true);
  assert.ok(KNOWN_ISSUERS.USDC.issuer);
});
