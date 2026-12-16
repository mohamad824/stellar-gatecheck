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
import { freshnessPillState, renderWindow, RENDER_CAP, STALE_AFTER_SECONDS }
  from "../src/web-ux.js";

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
const handoffOpts = (store, p) => ({ network: "testnet",
  freshGatecheck: { status: "GO", paymentDigest: p?.paymentDigest, checkedAt: new Date().toISOString() },
  unsignedSteps: [{ step: "s1", kind: "payment", signer: DEST, unsignedXdr: null }],
  nonceStore: store });

test("v09 nonce store: replay refused after restart (new store instance, same file)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gatecheck-nonce-"));
  const path = join(dir, "nested", "nonces.jsonl");
  const p = await createProposal(result(), plan, "testnet");
  const a = approvalFor(p);
  const first = await signingHandoff(p, a, handoffOpts(createFileNonceStore(path), p));
  assert.equal(first.ok, true, JSON.stringify(first.errors));
  // Simulated restart: brand-new store object over the same file,
  // no in-memory seenDigests carried over.
  const restarted = createFileNonceStore(path);
  assert.equal((await verifyApproval(p, a, { nonceStore: restarted })).ok, false);
  const replay = await signingHandoff(p, a, handoffOpts(restarted, p));
  assert.equal(replay.ok, false);
  assert.match(replay.errors.join(" "), /replay/);
  // A different proposal is unaffected.
  const p2 = await createProposal(result(), plan, "testnet");
  assert.equal((await signingHandoff(p2, approvalFor(p2),
    handoffOpts(restarted, p2))).ok, true);
});

test("v09 nonce store: corrupt file and throwing host store fail closed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gatecheck-nonce-"));
  const path = join(dir, "nonces.jsonl");
  writeFileSync(path, "not json\n");
  assert.throws(() => createFileNonceStore(path), /corrupt/);
  const p = await createProposal(result(), plan, "testnet");
  const a = approvalFor(p);
  const throwing = { has() { throw new Error("db down"); },
    consume() { throw new Error("db down"); } };
  assert.equal((await verifyApproval(p, a, { nonceStore: throwing })).ok, false);
  const blocked = await signingHandoff(p, a, handoffOpts(throwing, p));
  assert.equal(blocked.ok, false);
  assert.match(blocked.errors.join(" "), /fail-closed/);
  // Malformed store shape is refused, never ignored.
  assert.equal((await verifyApproval(p, a, { nonceStore: {} })).ok, false);
  // Consume-time race: has() says free, consume() says already taken.
  const racy = { has: () => false, consume: () => false };
  const lost = await signingHandoff(p, a, handoffOpts(racy, p));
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
  assert.equal(validateToolArguments("gatecheck_batch",
    { payments: [{ destination: DEST, amount: "1", secretKey: "x" }] }).valid, false);
  assert.equal(validateToolArguments("gatecheck_signing_handoff",
    { proposal: { payment: { memo: seed } }, approval: {} }).valid, false);
  assert.equal(validateToolArguments("failure_risk",
    { extras: { nested: { mnemonic: "words" } } }).valid, false);
  // Reserved host-only parameters on any tool.
  for (const k of ["now", "clockSkewSeconds", "allowedOpSources",
      "networkPassphrase", "trustedVerifier", "seenDigests", "nonceStore",
      "consumeReplay", "freshGatecheck", "unsignedSteps"])
    assert.equal(validateToolArguments("validate_xdr",
      { xdr: "AAAA", [k]: 1 }).valid, false, k);
  // Truthy-string boolean must not enable XDR output.
  assert.equal(validateToolArguments("gatecheck_repair",
    { destination: DEST, amount: "1", includeXdr: "false" }).valid, false);
  assert.equal(validateToolArguments("gatecheck_repair",
    { destination: DEST, amount: "1", includeXdr: true }).valid, true);
  // Numeric bounds: NaN / out-of-range savings + claimable window.
  assert.equal(validateToolArguments("savings_simulation",
    { failureRate: 2 }).valid, false);
  assert.equal(validateToolArguments("savings_simulation",
    { paymentsPerMonth: Number.NaN }).valid, false);
  assert.equal(validateToolArguments("gatecheck_repair",
    { destination: DEST, amount: "1", claimableWindowDays: -1 }).valid, false);
  assert.equal(validateToolArguments("claimable_audit",
    { address: DEST, role: "admin" }).valid, false);
  // Legitimate shapes still pass (proposal/approval/receipt bodies).
  assert.equal(validateToolArguments("gatecheck_signing_handoff",
    { proposal: { proposalDigest: "ab".repeat(32), payment: { destination: DEST } },
      approval: { approvedBy: "Zul", hostAttestation: { method: "host_session" } } }).valid, true);
  assert.equal(validateToolArguments("verify_receipt",
    { receipt: { digest: "cd".repeat(32), codes: ["known_issuer"] } }).valid, true);
  // authorizeTool: non-object approval is not an approval record.
  assert.equal(authorizeTool("gatecheck_signing_handoff",
    { humanApproval: "yes" }).allowed, false);
  assert.equal(authorizeTool("gatecheck_signing_handoff",
    { humanApproval: { decision: "approved" } }).allowed, true);
  assert.ok(KNOWN_ISSUERS.USDC.issuer);
});


test("v09 web UX: freshness pill goes stale after 60s, render is capped", () => {
  const t0 = Date.parse("2026-12-16T00:00:00Z");
  const iso = new Date(t0).toISOString();
  assert.equal(STALE_AFTER_SECONDS, 60);
  assert.deepEqual(freshnessPillState(iso, t0 + 59_000),
    { stale: false, ageSeconds: 59 });
  assert.deepEqual(freshnessPillState(iso, t0 + 61_000),
    { stale: true, ageSeconds: 61 });
  assert.deepEqual(freshnessPillState("garbage", t0),
    { stale: false, ageSeconds: null });
  assert.deepEqual(renderWindow(500),
    { shown: RENDER_CAP, hidden: 500 - RENDER_CAP, hasMore: true,
      nextLimit: RENDER_CAP * 2 });
  assert.deepEqual(renderWindow(3),
    { shown: 3, hidden: 0, hasMore: false, nextLimit: 3 + RENDER_CAP });
  // Wiring: app ages pills in place and caps verdict rendering;
  // mobile hero is compact so the checker sits closer to the hero.
  const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
  assert.match(app, /data-checked-at/);
  assert.match(app, /setInterval/);
  assert.match(app, /renderWindow\(results\.length/);
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  assert.match(css, /\.pill\.fresh-stale/);
  assert.match(css, /@media \(max-width:640px\)\{\s*\n\s*\.hero\{padding:26px 0 14px\}/);
});

test("v09 version consistency: all surfaces at current version, framing + adoption docs", async () => {
  const { VERSION } = await import("../src/version.js");
  assert.equal(VERSION, "2.1.2");
  const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
  assert.equal(JSON.parse(read("package.json")).version, VERSION);
  const lock = JSON.parse(read("package-lock.json"));
  assert.equal(lock.version, VERSION);
  assert.equal(lock.packages[""].version, VERSION);
  assert.match(read("CHANGELOG.md"), /## 0\.9\.0 /);
  assert.match(read("CHANGELOG.md"), /tag `v0\.8\.1`/);
  // Version history lives in CHANGELOG.md; README stays a 30-second
  // problem/demo/how-to front page without per-version sections.
  assert.doesNotMatch(read("README.md"), /^## v0\./m);
  assert.match(read("README.md"), /CHANGELOG\.md/);
  assert.match(read("README.md"),
    /Security Infrastructure for AI-Powered Stellar Payments/);
  assert.match(read("evidence.html"), /Package version 2\.1\.2/);
  for (const doc of ["docs/error-codes.md", "docs/version-compatibility.md",
      "docs/migration-guide.md", "docs/npm-publishing.md",
      "docs/security-audit.md"])
    assert.match(read(doc), /0\.9\.0/, doc);
  assert.match(read("docs/npm-publishing.md"),
    /Published v2\.1\.0.*2026-12-16/s);
  assert.match(read("mcp.mjs"), /GATECHECK_NONCE_STORE_PATH/);
  const { REST_DEFAULT_VERSION } = await import("../src/rest.js");
  assert.equal(REST_DEFAULT_VERSION, VERSION);
});
