// Audit 8-arah v0.8.0/0.8.1 fixes: npm name collision docs, validate_xdr
// option whitelist, CSV formula injection, SDP paymentID/policy/payable
// holds, provider wrong-account/partial-flags never GO, approval TTL/age/
// attestation, docs alignment (16 MCP tools), UX touch/font sizes.
// All offline.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import * as SDK from "@stellar/stellar-sdk";
import { evaluatePayment, canonicalJson, sha256Hex, KNOWN_ISSUERS } from "../src/core.js";
import { validateUnsignedXdr } from "../src/guardian.js";
import { createRestServer } from "../src/rest.js";
import { repairManifestCsv } from "../src/repair.js";
import { batchOptimizerCsv } from "../src/batch-optimizer.js";
import { parseSdpCsv, sdpRowsToPayments, sdpGate, sdpMiddlewareDecision } from "../src/sdp.js";
import { createProposal, verifyApproval, signingHandoff } from "../src/approval.js";

const DEST = "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H";
const SRC = "GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH";
const USDC = KNOWN_ISSUERS.USDC.issuer;
const FLAGS = { auth_required: false, auth_revocable: false,
  auth_immutable: false, auth_clawback_enabled: false };
const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
const GO = { status: "GO", findings: [], checkedAt: new Date().toISOString(),
  input: { destination: DEST, amount: "10", assetCode: "XLM", assetIssuer: "", source: "" },
  provenance: { ledgerSequence: 1, checkedAt: new Date().toISOString(), network: "mainnet" } };

test("audit8-1: npm published v2.1.7 (2026-12-17), stated consistently", () => {
  for (const f of ["README.md", "examples/README.md",
    "examples/typescript/gatecheck.ts", "examples/ci-cd/gatecheck-gate.example.yml"]) {
    const s = read(f);
    assert.match(s, /stellar-gatecheck@2\.1\.7|published on npm/i, f);
    // v2.1.7 is published; no surface may state it not-yet-published.
    assert.doesNotMatch(s, /2\.1\.7[^.]*not (yet )?published to npm/i, f);
    assert.doesNotMatch(s, /npm still serves/i, f);
  }
  assert.match(read("README.md"), /npm install stellar-gatecheck/);
  assert.match(read("README.md"), /stellar-gatecheck@2\.1\.7/);
  assert.match(read("README.md"), /published 2026-12-17/);
});

function expiredXdr(secondsAgo) {
  const kp = SDK.Keypair.random();
  const maxTime = Math.floor(Date.now() / 1000) - secondsAgo;
  const tx = new SDK.TransactionBuilder(new SDK.Account(kp.publicKey(), "0"),
    { fee: "100", networkPassphrase: SDK.Networks.TESTNET,
      timebounds: { minTime: 0, maxTime } })
    .addOperation(SDK.Operation.payment({ destination: DEST, asset: SDK.Asset.native(), amount: "1" }))
    .build();
  return { xdr: tx.toXDR(), source: kp.publicKey(), maxTime };
}

test("audit8-2: guardian caps clockSkewSeconds at 300", () => {
  const old = expiredXdr(400);
  const v = validateUnsignedXdr(old.xdr, SDK, "testnet",
    { expectedSource: old.source, clockSkewSeconds: 100000 });
  assert.equal(v.valid, false);
  assert.match(v.problems.join(" "), /expired/);
  const recent = expiredXdr(200);
  assert.equal(validateUnsignedXdr(recent.xdr, SDK, "testnet",
    { expectedSource: recent.source, clockSkewSeconds: 100000 }).valid, true);
});

test("audit8-2: REST validate-xdr refuses caller now/skew/allowedOpSources (v0.9 reserved params)", async () => {
  const { xdr, source, maxTime } = expiredXdr(3600);
  const srv = createRestServer();
  await new Promise((r) => srv.listen(0, r));
  try {
    const res = await fetch(`http://127.0.0.1:${srv.address().port}/v1/validate-xdr`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ xdr, network: "testnet", expectedSource: source,
        now: (maxTime - 60) * 1000, clockSkewSeconds: 100000,
        allowedOpSources: [SRC] }) });
    const body = await res.json();
    // v0.9: reserved host-only params are refused outright (stronger
    // than the previous ignore-and-validate behaviour).
    assert.equal(res.status, 400);
    assert.equal(body.code, "invalid_arguments");
    assert.match(body.error, /host-only parameter/);
    // Without them, the expired XDR is still reported expired.
    const res2 = await fetch(`http://127.0.0.1:${srv.address().port}/v1/validate-xdr`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ xdr, network: "testnet", expectedSource: source }) });
    const body2 = await res2.json();
    assert.equal(body2.valid, false);
    assert.match(body2.problems.join(" "), /expired/);
  } finally { srv.close(); }
});

test("audit8-2/7: MCP validate_xdr whitelist + tools/list is 19", () => {
  const { xdr, source, maxTime } = expiredXdr(3600);
  const input = [
    JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call",
      params: { name: "validate_xdr", arguments: { xdr, network: "testnet",
        expectedSource: source, now: (maxTime - 60) * 1000,
        clockSkewSeconds: 100000, allowedOpSources: [SRC] } } }),
  ].join("\n") + "\n";
  const out = execFileSync("node", ["mcp.mjs"],
    { cwd: new URL("..", import.meta.url), input, encoding: "utf8", timeout: 30000 });
  const [list, call] = out.trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(list.result.tools.length, 19);
  // v0.9: reserved params refused at the guardian, not just ignored.
  assert.match(call.error.message, /host-only parameter/);
});

test("audit8-3: repair/optimizer CSV neutralizes formula cells", () => {
  const manifest = repairManifestCsv({ plans: [
    { status: "=cmd", steps: [], blockers: ["@SUM(1+1)"] },
    { status: "GO", steps: [{ kind: "+cmd", signerRole: "-cmd", signer: DEST,
      reserveLockedXlm: "0", idempotencyKey: "=key", title: "@title" }], blockers: [] }] });
  for (const cell of ["'=cmd", "'@SUM(1+1)", "'+cmd", "'-cmd", "'=key", "'@title"])
    assert.ok(manifest.includes(cell), `${cell} in ${manifest}`);
  const csv = batchOptimizerCsv({ rows: [{ row: 1, status: "GO",
    input: { destination: "=cmd", amount: "5", assetCode: "@USDC", assetIssuer: USDC, source: SRC },
    provenance: {}, batchSimulation: {} }] });
  assert.ok(csv.includes("'=cmd") && csv.includes("'@USDC"), csv);
});

const sdpEntries = (csv) => sdpRowsToPayments(parseSdpCsv(csv), { assetCode: "XLM" });

test("audit8-4: SDP duplicate/missing paymentID HOLD (strict+balanced)", () => {
  const dupCsv = "id,amount,paymentID,walletAddress\n" +
    `1,10,p1,${DEST}\n2,10,p1,${DEST}\n3,10,p3,${DEST}\n`;
  const entries = sdpEntries(dupCsv);
  const gate = sdpGate(entries, [GO, GO, GO]);
  assert.deepEqual(gate.rows.map((r) => r.gate),
    ["HOLD_DUPLICATE_PAYMENT_ID", "HOLD_DUPLICATE_PAYMENT_ID", "READY"]);
  assert.equal(gate.decision, "HOLD_DO_NOT_APPROVE_YET");
  for (const policy of ["strict", "balanced"]) {
    const d = sdpMiddlewareDecision(gate, policy);
    assert.equal(d.action, "HOLD_DO_NOT_CALL_READY", policy);
    assert.equal(d.reason, "HOLD_DUPLICATE_PAYMENT_ID", policy);
    assert.deepEqual(d.duplicatePaymentIds, ["p1"]);
  }
  // rc.2: duplicate paymentID hard-blocks even warn_only (double-pay risk).
  const warn = sdpMiddlewareDecision(gate, "warn_only");
  assert.equal(warn.action, "HOLD_DO_NOT_CALL_READY");
  assert.equal(warn.reason, "HOLD_DUPLICATE_PAYMENT_ID");

  const missing = sdpGate(sdpEntries(
    `id,amount,paymentID,walletAddress\n1,10,,${DEST}\n2,10,p2,${DEST}\n`), [GO, GO]);
  assert.equal(missing.rows[0].gate, "HOLD_MISSING_PAYMENT_ID");
  assert.equal(sdpMiddlewareDecision(missing, "balanced").reason, "HOLD_MISSING_PAYMENT_ID");
  // No paymentID column at all: subset columns stay allowed.
  const noCol = sdpGate(sdpEntries(`id,amount,walletAddress\n1,10,${DEST}\n`), [GO]);
  assert.equal(noCol.decision, "APPROVE_TO_SEND");
});

test("audit8-4: SDP zero payable rows HOLD under balanced/warn_only", () => {
  const gate = sdpGate(sdpEntries(
    "id,amount,paymentID,walletAddress\n1,10,p1,\n2,10,p2,\n"), [null, null]);
  assert.equal(gate.summary.NEEDS_REGISTRATION, 2);
  for (const policy of ["balanced", "warn_only", "strict"]) {
    const d = sdpMiddlewareDecision(gate, policy);
    assert.equal(d.action, "HOLD_DO_NOT_CALL_READY", policy);
    assert.equal(d.reason, "HOLD_NO_PAYABLE_ROWS", policy);
    assert.equal(d.payable, 0);
  }
});

test("audit8-4: CLI --policy without value fails closed; --policy=strict accepted", () => {
  const dir = mkdtempSync(join(tmpdir(), "sdp-policy-"));
  const file = join(dir, "empty.csv");
  writeFileSync(file, "id,amount,walletAddress\n");
  const run = (args) => spawnSync("node", ["cli.mjs", "sdp-gate", file, ...args],
    { cwd: new URL("..", import.meta.url), encoding: "utf8", timeout: 30000 });
  const bare = run(["--policy"]);
  assert.equal(bare.status, 2);
  assert.match(bare.stderr, /--policy requires a value/);
  const emptyEq = run(["--policy="]);
  assert.equal(emptyEq.status, 2);
  assert.match(emptyEq.stderr, /unknown --policy/);
  // strict accepted (both forms): failure is the empty batch, not policy.
  for (const args of [["--policy=strict"], ["--policy", "strict"]]) {
    const r = run(args);
    assert.equal(r.status, 2, args.join(" "));
    assert.match(r.stderr, /empty disbursement CSV/, args.join(" "));
  }
});

test("audit8-5: wrong account id / partial issuer flags never GO", () => {
  const tl = { asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: USDC,
    balance: "5.0000000", limit: "100.0000000", buying_liabilities: "0.0000000",
    selling_liabilities: "0.0000000", is_authorized: true, is_clawback_enabled: false };
  const native = { asset_type: "native", balance: "100.0000000",
    buying_liabilities: "0.0000000", selling_liabilities: "0.0000000" };
  const acct = (id, balances, extra = {}) => ({ id, balances, subentry_count: 1,
    num_sponsoring: 0, num_sponsored: 0, data: {}, flags: { ...FLAGS }, ...extra });
  const pay = { destination: DEST, amount: "5", assetCode: "USDC", assetIssuer: USDC, source: SRC };
  const ctx = (over = {}) => ({ account: acct(DEST, [native, tl]),
    issuerAccount: acct(USDC, [native]), sourceAccount: acct(SRC, [native, tl]),
    baseReserve: 0.5, feeStroops: 100, network: "mainnet", freshness: { state: "FRESH", ageSeconds: 0, maxAgeSeconds: 60 },
    checkedAt: "2026-12-16T00:00:00Z", ...over });
  assert.equal(evaluatePayment(pay, ctx()).status, "GO");
  const malformed = (r) => r.status === "RISKY" &&
    r.findings.some((f) => f.code === "provider_data_malformed");
  assert.ok(malformed(evaluatePayment(pay, ctx({ account: acct(SRC, [native, tl]) }))), "dest id");
  assert.ok(malformed(evaluatePayment(pay, ctx({ issuerAccount: acct(DEST, [native]) }))), "issuer id");
  assert.ok(malformed(evaluatePayment(pay, ctx({ sourceAccount: acct(DEST, [native, tl]) }))), "source id");
  const noId = acct(DEST, [native, tl]); delete noId.id;
  assert.ok(malformed(evaluatePayment(pay, ctx({ account: noId }))), "missing dest id");
  assert.ok(malformed(evaluatePayment(pay,
    ctx({ issuerAccount: acct(USDC, [native], { flags: {} }) }))), "empty flags");
  const partial = { ...FLAGS }; delete partial.auth_clawback_enabled;
  assert.ok(malformed(evaluatePayment(pay,
    ctx({ issuerAccount: acct(USDC, [native], { flags: partial }) }))), "partial flags");
  assert.ok(malformed(evaluatePayment(pay,
    ctx({ issuerAccount: acct(USDC, [native], { flags: undefined }) }))), "missing flags");
});

test("audit8-6: proposal TTL capped 30m, forged long TTL refused", async () => {
  const result = { status: "GO", input: { destination: DEST, amount: "5",
    assetCode: "XLM", source: SRC }, receipt: null, provenance: null };
  const plan = { status: "GO", steps: [] };
  const base = new Date("2026-12-16T00:00:00Z");
  const p = await createProposal(result, plan, "mainnet",
    { now: base, ttlSeconds: 999999 });
  assert.equal(Date.parse(p.expiresAt) - Date.parse(p.createdAt), 30 * 60 * 1000);
  const { proposalDigest, ...body } = p;
  body.expiresAt = new Date(base.getTime() + 2 * 3600 * 1000).toISOString();
  const forged = { ...body, proposalDigest: await sha256Hex(canonicalJson(body)) };
  const approval = { decision: "approved", approvedBy: "Zul",
    approvedAt: base.toISOString(), proposalDigest: forged.proposalDigest,
    network: "mainnet", paymentDigest: forged.paymentDigest,
    stepsDigest: forged.stepsDigest, xdrDigest: forged.xdrDigest, nonce: forged.nonce,
    hostAttestation: { method: "host_session", attestedBy: "Zul", attestedAt: base.toISOString() } };
  const v = await verifyApproval(forged, approval, { now: base });
  assert.equal(v.ok, false);
  assert.match(v.errors.join(" "), /TTL exceeds 30 minutes/);
});

test("audit8-6: approval age >5m at handoff refused; attestation mismatch/signature errors", async () => {
  const result = { status: "GO", input: { destination: DEST, amount: "5",
    assetCode: "XLM", source: SRC }, receipt: null, provenance: null };
  const base = new Date();
  const p = await createProposal(result, { status: "GO", steps: [] }, "mainnet", { now: base });
  const approvalFor = (over = {}) => ({ decision: "approved", approvedBy: "Zul",
    approvedAt: base.toISOString(), proposalDigest: p.proposalDigest,
    network: "mainnet", paymentDigest: p.paymentDigest, stepsDigest: p.stepsDigest,
    xdrDigest: p.xdrDigest, nonce: p.nonce,
    hostAttestation: { method: "host_session", attestedBy: "Zul",
      attestedAt: base.toISOString() }, ...over });
  const handoffAt = (mins) => signingHandoff(p, approvalFor(), {
    network: "mainnet", unsignedSteps: [],
    now: new Date(base.getTime() + mins * 60000),
    freshGatecheck: { status: "GO", paymentDigest: p.paymentDigest,
      checkedAt: new Date(base.getTime() + mins * 60000).toISOString() } });
  assert.equal((await handoffAt(4)).ok, true);
  const stale = await handoffAt(6);
  assert.equal(stale.ok, false);
  assert.match(stale.errors.join(" "), /approval is stale/);

  const mismatch = await verifyApproval(p, approvalFor({
    hostAttestation: { method: "host_session", attestedBy: "Mallory",
      attestedAt: base.toISOString() } }), { now: base });
  assert.equal(mismatch.ok, false);
  assert.match(mismatch.errors.join(" "), /attestedBy does not match approvedBy/);

  const noSig = await verifyApproval(p, approvalFor({
    hostAttestation: { method: "host_signature", attestedBy: "Zul",
      attestedAt: base.toISOString() } }), { now: base });
  assert.equal(noSig.ok, false);
  assert.match(noSig.errors.join(" "), /must carry a non-blank signature/);
  const withSig = await verifyApproval(p, approvalFor({
    hostAttestation: { method: "host_signature", attestedBy: "Zul",
      attestedAt: base.toISOString(), signature: "c2ln" } }), { now: base });
  assert.equal(withSig.ok, true);
  assert.match(withSig.warnings.join(" "), /not verified here/);
});

test("audit8-6/7: docs claims aligned (self-approval, 19 tools, demo exit, evidence)", () => {
  for (const f of ["docs/agent-payment-guardian.md", "docs/mcp.md",
    "docs/security-reliability.md", "src/guardian.js"])
    assert.doesNotMatch(read(f), /agents cannot self-approve/, f);
  for (const f of ["README.md", "docs/integration-guide.md",
    "docs/agent-payment-guardian.md", "docs/competitive-gap-analysis.md", "AGENTS.md"]) {
    const s = read(f);
    assert.ok(s.includes("batch_optimize") && s.includes("diagnose_payment"), f);
    assert.doesNotMatch(s, /\b14 tools\b/, f);
  }
  assert.match(read("README.md"), /exits 1 by design/);
  const ev = read("evidence.html");
  for (const needle of ["benchmark-v2", "RpcProvider", "/provider", "19 tools",
    "stellar-gatecheck@2.1.7"])
    assert.ok(ev.includes(needle), needle);
});

test("audit8-8: input font 16px, copy/btn-sm touch target 44px", () => {
  const css = read("styles.css");
  assert.match(css, /input,select,textarea\{[^}]*font-size:16px/);
  assert.match(css, /textarea\{[^}]*font-size:16px/);
  assert.match(css, /\.btn-sm\{[^}]*min-height:44px/);
  assert.match(css, /\.copy-val\{[^}]*min-height:44px/);
});
