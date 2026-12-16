// Opt-in webhooks (src/webhooks.js) + server-side policy gate on MCP
// tools (src/guardian.js createMcpPolicyGate, wired in mcp.mjs via
// PREFLIGHT_POLICY_PATH). Adversarial focus: SSRF spellings, DNS
// rebinding/mixed answers, redirect-to-private, secret leakage,
// model attempts to loosen its own policy limits.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createWebhookSender, validateWebhookUrl, isPublicIp,
  signWebhookPayload, verifyWebhookSignature, webhookSenderFromEnv,
} from "../src/webhooks.js";
import {
  createMcpPolicyGate, validateToolArguments, POLICY_GATED_TOOLS,
} from "../src/guardian.js";
import { createPolicyAuditLog } from "../src/policy.js";
import { KNOWN_ISSUERS } from "../src/core.js";

const SECRET = "whsec-test-secret-0123456789abcdef";
const DEST = "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H";
const OTHER = "GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH";
const USDC = KNOWN_ISSUERS.USDC.issuer;
const PUBLIC_IP = "93.184.216.34";

// ---------- webhooks: IP classification ----------
test("webhooks: isPublicIp refuses private/loopback/metadata/reserved space", () => {
  for (const ip of ["127.0.0.1", "127.5.0.9", "10.0.0.1", "172.16.0.1",
    "172.31.255.255", "192.168.1.1", "169.254.169.254", "169.254.0.1",
    "0.0.0.0", "0.1.2.3", "100.64.0.1", "100.127.0.1", "192.0.0.1",
    "192.0.2.1", "198.51.100.1", "203.0.113.1", "198.18.0.1",
    "224.0.0.1", "240.0.0.1", "255.255.255.255", "not-an-ip", "",
    "::1", "::", "fe80::1", "fc00::1", "fd12:3456::1", "ff02::1",
    "2001:db8::1", "2001::1", "100::1",
    "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:a9fe:a9fe",
    "::127.0.0.1", "64:ff9b::a9fe:a9fe", "64:ff9b:1::1",
    "2002:7f00:1::1", "2002:a9fe:a9fe::1"])
    assert.equal(isPublicIp(ip), false, ip);
  for (const ip of [PUBLIC_IP, "8.8.8.8", "172.32.0.1", "100.128.0.1",
    "2606:4700:4700::1111", "::ffff:5db8:d822", "2002:5db8:d822::1"])
    assert.equal(isPublicIp(ip), true, ip);
});

test("webhooks: URL validation refuses SSRF spellings, http, creds, ports", () => {
  const bad = [
    "http://hooks.example.com/x",                 // not https
    "https://127.0.0.1/x", "https://0x7f.1/x",   // exotic IPv4 spellings
    "https://2130706433/x", "https://0177.0.0.1/x",
    "https://169.254.169.254/latest/meta-data/",  // cloud metadata
    "https://[::1]/x", "https://[::ffff:7f00:1]/x",
    "https://[fe80::1]/x", "https://10.0.0.5/x",
    "https://localhost/x", "https://foo.localhost/x",
    "https://service.internal/x", "https://printer.local/x",
    "https://intranet/x",                          // no public suffix
    "https://user:pass@hooks.example.com/x",       // embedded credentials
    "https://hooks.example.com:22/x",              // non-443 port
    "https://hooks.example.com:8443/x",
    "https://hooks.example.com/x#frag",
    "not a url", "",
  ];
  for (const url of bad)
    assert.equal(validateWebhookUrl(url).ok, false, url);
  assert.equal(validateWebhookUrl("https://hooks.example.com/x").ok, true);
  assert.equal(validateWebhookUrl(`https://${PUBLIC_IP}/x`).ok, true);
  // Host allowlists narrow further; allowedPorts is host config only.
  assert.equal(validateWebhookUrl("https://evil.example.com/x",
    { allowedHosts: ["hooks.example.com"] }).ok, false);
  assert.equal(validateWebhookUrl("https://hooks.example.com:8443/x",
    { allowedPorts: [443, 8443] }).ok, true);
});

// ---------- webhooks: signing ----------
test("webhooks: HMAC signature verifies, tamper/stale/wrong-secret fail", () => {
  const body = JSON.stringify({ id: "1", type: "payment.checked" });
  const ts = 1_800_000_000;
  const sig = signWebhookPayload(SECRET, ts, body);
  assert.match(sig, /^v1=[0-9a-f]{64}$/);
  assert.equal(verifyWebhookSignature(SECRET, ts, body, sig,
    { nowSeconds: ts + 60 }), true);
  assert.equal(verifyWebhookSignature(SECRET, ts, body + " ", sig,
    { nowSeconds: ts }), false);                       // tampered body
  assert.equal(verifyWebhookSignature(SECRET, ts + 1, body, sig,
    { nowSeconds: ts }), false);                       // tampered timestamp
  assert.equal(verifyWebhookSignature("other-secret-0123456789ab", ts,
    body, sig, { nowSeconds: ts }), false);            // wrong secret
  assert.equal(verifyWebhookSignature(SECRET, ts, body, sig,
    { nowSeconds: ts + 301 }), false);                 // replay window
  assert.equal(verifyWebhookSignature(SECRET, "x", body, sig), false);
  assert.throws(() => signWebhookPayload("short", ts, body), TypeError);
});

// ---------- webhooks: delivery ----------
function harness(over = {}) {
  const calls = [], logs = [], sleeps = [];
  const sender = createWebhookSender({
    secret: SECRET,
    resolveHost: async () => [PUBLIC_IP],
    transport: async (req) => { calls.push(req); return { status: 200, headers: {} }; },
    sleep: async (ms) => { sleeps.push(ms); },
    random: () => 1,
    logger: (entry) => logs.push(entry),
    ...over,
  });
  return { sender, calls, logs, sleeps };
}

test("webhooks: signed delivery pins validated IP, stable event id", async () => {
  const { sender, calls, logs } = harness();
  const res = await sender.send({ url: "https://hooks.example.com/pay?token=shh",
    type: "payment.checked", data: { verdict: "GO" } });
  assert.equal(res.delivered, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].pinnedAddress, PUBLIC_IP);
  const h = calls[0].headers;
  assert.equal(h["x-preflight-event-type"], "payment.checked");
  assert.equal(h["x-preflight-event-id"], res.eventId);
  assert.equal(verifyWebhookSignature(SECRET,
    h["x-preflight-timestamp"], calls[0].body,
    h["x-preflight-signature"],
    { nowSeconds: Number(h["x-preflight-timestamp"]) }), true);
  const envelope = JSON.parse(calls[0].body);
  assert.equal(envelope.id, res.eventId);
  assert.deepEqual(envelope.data, { verdict: "GO" });
  // Logs carry no secret, path, query or body.
  const logText = JSON.stringify(logs);
  assert.ok(!logText.includes(SECRET) && !logText.includes("shh") &&
    !logText.includes("/pay") && !logText.includes("GO"));
});

test("webhooks: DNS answers to private/mixed space refuse before connect", async () => {
  for (const answers of [["127.0.0.1"], ["169.254.169.254"],
      [PUBLIC_IP, "10.0.0.1"], ["::ffff:7f00:1"], []]) {
    const { sender, calls } = harness({ resolveHost: async () => answers });
    const res = await sender.send({ url: "https://hooks.example.com/x",
      type: "payment.checked", data: {} });
    assert.equal(res.delivered, false, JSON.stringify(answers));
    assert.equal(calls.length, 0, "transport must never be called");
    assert.ok(["ssrf_refused", "dns_error"].includes(res.code));
  }
  const { sender, calls } = harness({
    resolveHost: async () => { throw new Error("ENOTFOUND"); } });
  const res = await sender.send({ url: "https://hooks.example.com/x",
    type: "payment.checked", data: {} });
  assert.equal(res.code, "dns_error");
  assert.equal(calls.length, 0);
});

test("webhooks: redirects are never followed (no bounce to private)", async () => {
  const { sender, calls } = harness({
    transport: async (req) => { calls.push(req);
      return { status: 302, headers: { location: "https://169.254.169.254/" } }; } });
  const res = await sender.send({ url: "https://hooks.example.com/x",
    type: "payment.checked", data: {} });
  assert.equal(res.code, "redirect_refused");
  assert.equal(res.attempts, 1);
  assert.equal(calls.length, 1);
});

test("webhooks: bounded retry on 5xx/network, none on 4xx, caps enforced", async () => {
  let n = 0;
  const flaky = harness({ maxAttempts: 99, baseDelayMs: 100,
    transport: async (req) => { flaky.calls.push(req);
      return { status: ++n < 3 ? 503 : 200, headers: {} }; } });
  const res = await flaky.sender.send({ url: "https://hooks.example.com/x",
    type: "payment.checked", data: {} });
  assert.equal(res.delivered, true);
  assert.equal(res.attempts, 3);
  assert.equal(flaky.sleeps.length, 2);
  // Same event id + body across retries (receiver dedupe), fresh signature.
  assert.equal(new Set(flaky.calls.map(
    (c) => c.headers["x-preflight-event-id"])).size, 1);
  assert.equal(new Set(flaky.calls.map((c) => c.body)).size, 1);

  const always500 = harness({ maxAttempts: 99,
    transport: async () => ({ status: 500, headers: {} }) });
  const capped = await always500.sender.send(
    { url: "https://hooks.example.com/x", type: "payment.checked", data: {} });
  assert.equal(capped.attempts, 5); // hard cap, config cannot exceed it
  assert.equal(capped.code, "http_error");

  const bad400 = harness({ transport: async () => ({ status: 400, headers: {} }) });
  const res400 = await bad400.sender.send(
    { url: "https://hooks.example.com/x", type: "payment.checked", data: {} });
  assert.equal(res400.attempts, 1);
  assert.equal(bad400.sleeps.length, 0);

  const net = harness({ maxAttempts: 2,
    transport: async () => { throw new Error(`boom ${SECRET}`); } });
  const resNet = await net.sender.send(
    { url: "https://hooks.example.com/x", type: "payment.checked", data: {} });
  assert.equal(resNet.code, "network_error");
  assert.equal(resNet.attempts, 2);
  assert.ok(!JSON.stringify(net.logs).includes(SECRET),
    "secret in transport error must be scrubbed from logs");
});

test("webhooks: Retry-After honoured within cap", async () => {
  let n = 0;
  const h = harness({ baseDelayMs: 10,
    transport: async () => ++n === 1
      ? { status: 429, headers: { "retry-after": "2" } }
      : { status: 200, headers: {} } });
  const res = await h.sender.send({ url: "https://hooks.example.com/x",
    type: "payment.checked", data: {} });
  assert.equal(res.delivered, true);
  assert.deepEqual(h.sleeps, [2000]);
});

test("webhooks: payload carrying secret/seed or oversize is refused unsent", async () => {
  const { sender, calls } = harness({ maxPayloadBytes: 512 });
  for (const data of [{ note: SECRET },
      { seed: "S" + "A".repeat(55) },
      { blob: "x".repeat(2000) }]) {
    const res = await sender.send({ url: "https://hooks.example.com/x",
      type: "payment.checked", data });
    assert.equal(res.code, "payload_refused");
  }
  const badType = await sender.send({ url: "https://hooks.example.com/x",
    type: "bad type!", data: {} });
  assert.equal(badType.code, "payload_refused");
  assert.equal(calls.length, 0);
});

test("webhooks: config is strict and opt-in via env only when complete", async () => {
  assert.throws(() => createWebhookSender({ secret: "short" }), TypeError);
  assert.throws(() => createWebhookSender({ secret: SECRET, url: "x" }),
    TypeError); // unknown key: endpoint is per-event host choice
  assert.throws(() => createWebhookSender(
    { secret: SECRET, allowedHosts: [] }), TypeError);
  assert.equal(webhookSenderFromEnv({}), null);
  assert.throws(() => webhookSenderFromEnv(
    { PREFLIGHT_WEBHOOK_URL: "https://hooks.example.com/x" }), TypeError);
  assert.throws(() => webhookSenderFromEnv(
    { PREFLIGHT_WEBHOOK_URL: "https://127.0.0.1/x",
      PREFLIGHT_WEBHOOK_SECRET: SECRET }), TypeError);
  const cfg = webhookSenderFromEnv(
    { PREFLIGHT_WEBHOOK_URL: "https://hooks.example.com/x",
      PREFLIGHT_WEBHOOK_SECRET: SECRET },
    { resolveHost: async () => [PUBLIC_IP],
      transport: async () => ({ status: 200, headers: {} }) });
  assert.equal(cfg.host, "hooks.example.com");
  const res = await cfg.sender.send({ url: cfg.url,
    type: "payment.checked", data: {} });
  assert.equal(res.delivered, true);
  // Env-configured sender is allowlisted to its host.
  const other = await cfg.sender.send({ url: "https://other.example.com/x",
    type: "payment.checked", data: {} });
  assert.equal(other.code, "ssrf_refused");
});

// ---------- policy gate on MCP tools ----------
const gatePolicy = {
  id: "gate-test", network: "mainnet",
  recipientAllowlist: [DEST],
  allowedAssets: [{ code: "XLM" }, { code: "USDC", issuer: USDC }],
  spendingLimits: [
    { asset: { code: "XLM" }, perTransaction: "100", daily: "150" },
    { asset: { code: "USDC", issuer: USDC }, perTransaction: "50", daily: "80" },
  ],
  approvalThresholds: [{ asset: { code: "XLM" }, amount: "50" }],
};
const makeGate = (over = {}) => createMcpPolicyGate({
  policy: gatePolicy, spendingState: { spentToday: "0" }, ...over });

test("policy gate: allowlist/limit/threshold enforced on single tools", async () => {
  const gate = makeGate();
  const ok = await gate.enforce("preflight_check",
    { destination: DEST, amount: "10" });
  assert.equal(ok.allowed, true);
  assert.equal(ok.decision.decision, "ALLOW");

  const notListed = await gate.enforce("preflight_check",
    { destination: OTHER, amount: "10" });
  assert.equal(notListed.allowed, false);
  assert.ok(notListed.reasonCodes.includes("recipient_not_allowlisted"));

  const overTx = await gate.enforce("preflight_propose",
    { destination: DEST, amount: "101" });
  assert.equal(overTx.allowed, false);
  assert.ok(overTx.reasonCodes.includes("per_transaction_limit_exceeded"));

  const wrongAsset = await gate.enforce("preflight_check",
    { destination: DEST, amount: "10", assetCode: "USDC", assetIssuer: OTHER });
  assert.equal(wrongAsset.allowed, false);
  assert.ok(wrongAsset.reasonCodes.includes("asset_not_allowlisted"));

  const testnet = await gate.enforce("preflight_check",
    { destination: DEST, amount: "10", network: "testnet" });
  assert.equal(testnet.allowed, false);
  assert.ok(testnet.reasonCodes.includes("network_mismatch"));
});

test("policy gate: REQUIRE_APPROVAL semantics per tool", async () => {
  const gate = makeGate();
  const check = await gate.enforce("preflight_check",
    { destination: DEST, amount: "60" });
  assert.equal(check.allowed, true);            // read-only, flagged
  assert.equal(check.requiresApproval, true);

  const propose = await gate.enforce("preflight_propose",
    { destination: DEST, amount: "60" });
  assert.equal(propose.allowed, true);          // proposal is for the human
  assert.equal(propose.requiresApproval, true);

  const repairXdr = await gate.enforce("preflight_repair",
    { destination: DEST, amount: "60", includeXdr: true });
  assert.equal(repairXdr.allowed, false);       // no direct signing material
  assert.match(repairXdr.message, /REQUIRE_APPROVAL/);

  const repairNoXdr = await gate.enforce("preflight_repair",
    { destination: DEST, amount: "60" });
  assert.equal(repairNoXdr.allowed, true);

  const handoff = await gate.enforce("preflight_signing_handoff", {
    proposal: { network: "mainnet",
      payment: { destination: DEST, amount: "60", assetCode: "XLM" } },
    approval: { decision: "approved" }, network: "mainnet" });
  assert.equal(handoff.allowed, true); // approval record verified downstream
  assert.equal(handoff.requiresApproval, true);

  const handoffDenied = await gate.enforce("preflight_signing_handoff", {
    proposal: { network: "mainnet",
      payment: { destination: OTHER, amount: "10", assetCode: "XLM" } },
    approval: { decision: "approved" }, network: "mainnet" });
  assert.equal(handoffDenied.allowed, false);

  const handoffNetMismatch = await gate.enforce("preflight_signing_handoff", {
    proposal: { network: "testnet",
      payment: { destination: DEST, amount: "10", assetCode: "XLM" } },
    approval: { decision: "approved" }, network: "mainnet" });
  assert.equal(handoffNetMismatch.allowed, false);
  assert.ok(handoffNetMismatch.reasonCodes.includes("network_mismatch"));
});

test("policy gate: batch accumulation defeats split-payment daily bypass", async () => {
  const gate = makeGate();
  const row = { destination: DEST, amount: "60" };
  const res = await gate.enforce("preflight_batch",
    { payments: [row, row, row] }); // each <= perTx 100, sum 180 > daily 150
  assert.equal(res.allowed, false);
  assert.ok(res.reasonCodes.includes("daily_limit_exceeded"));
  assert.equal(res.decisions[2].limits.spentToday, "120.0000000");

  const okBatch = await gate.enforce("preflight_batch_repair",
    { payments: [{ destination: DEST, amount: "40" },
                 { destination: DEST, amount: "40" }] });
  assert.equal(okBatch.allowed, true);

  const empty = await gate.enforce("preflight_batch", { payments: [] });
  assert.equal(empty.allowed, false);
});

test("policy gate: model cannot loosen policy via tool arguments", async () => {
  const gate = makeGate();
  // Reserved knobs are refused by the argument validator, top-level,
  // nested in batch rows, and nested in proposal.payment.
  for (const args of [
    { destination: DEST, amount: "10", spendingLimit: { perTransaction: "9999" } },
    { destination: DEST, amount: "10", policy: { recipientAllowlist: [OTHER] } },
    { destination: DEST, amount: "10", spentToday: "0", approved: true },
    { destination: DEST, amount: "10", webhookUrl: "https://169.254.169.254/" },
    { payments: [{ destination: DEST, amount: "10", recipientAllowlist: [OTHER] }] },
    { proposal: { payment: { destination: DEST, amount: "10", bypass: true } },
      approval: {} },
  ]) {
    const tool = args.payments ? "preflight_batch"
      : args.proposal ? "preflight_signing_handoff" : "preflight_check";
    assert.equal(validateToolArguments(tool, args).valid, false,
      JSON.stringify(args));
  }
  // Even if a caller bypassed validation, the gate builds its intent
  // from a whitelist: injected fields never reach policy evaluation.
  const sneaky = await gate.enforce("preflight_check",
    { destination: OTHER, amount: "10", approved: true,
      recipientAllowlist: [OTHER], spendingLimit: { perTransaction: "9999" } });
  assert.equal(sneaky.allowed, false);
});

test("policy gate: missing/broken host state and audit fail closed", async () => {
  const noState = createMcpPolicyGate({ policy: gatePolicy });
  const res = await noState.enforce("preflight_check",
    { destination: DEST, amount: "10" });
  assert.equal(res.allowed, false);
  assert.ok(res.reasonCodes.includes("spending_state_missing"));

  const broken = makeGate({ spendingState: undefined,
    spendingStateProvider: () => { throw new Error("db down"); } });
  const res2 = await broken.enforce("preflight_check",
    { destination: DEST, amount: "10" });
  assert.equal(res2.allowed, false);

  const auditLog = createPolicyAuditLog();
  const audited = makeGate({ auditLog });
  await audited.enforce("preflight_check", { destination: DEST, amount: "10" });
  assert.equal(auditLog.list().length, 1);
  assert.equal(auditLog.list()[0].decision, "ALLOW");

  const brokenAudit = makeGate({
    auditLog: { record: () => { throw new Error("disk full"); } } });
  const res3 = await brokenAudit.enforce("preflight_check",
    { destination: DEST, amount: "10" });
  assert.equal(res3.allowed, false);
  assert.ok(res3.reasonCodes.includes("policy_audit_unavailable"));

  assert.throws(() => createMcpPolicyGate({ policy: { id: "x", bogus: 1 } }),
    TypeError);
  assert.throws(() => makeGate({ spendingStateProvider: () => ({}) }),
    TypeError); // both state forms
});

test("policy gate: non-payment tools ungated, failure_risk gated with payment", async () => {
  const gate = makeGate();
  for (const tool of ["savings_simulation", "asset_verify",
      "claimable_audit", "validate_xdr", "verify_receipt",
      "preflight_confirm"])
    assert.equal((await gate.enforce(tool, {})).gated, false, tool);
  assert.equal((await gate.enforce("failure_risk",
    { code: "op_no_trust" })).gated, false);
  const withPayment = await gate.enforce("failure_risk",
    { code: "op_no_trust", destination: OTHER, amount: "10" });
  assert.equal(withPayment.gated, true);
  assert.equal(withPayment.allowed, false);
  assert.deepEqual(Object.keys(POLICY_GATED_TOOLS).sort(), [
    "batch_intelligence", "batch_optimize", "claimable_audit",
    "diagnose_payment",
    "failure_risk", "preflight_batch", "preflight_batch_repair",
    "preflight_check", "preflight_propose", "preflight_repair",
    "preflight_signing_handoff"]);
});

// ---------- MCP wiring (subprocess, offline: denied before ledger) ----------
function runMcp(env, lines) {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, ["mcp.mjs"],
      { cwd: new URL("..", import.meta.url).pathname,
        env: { ...process.env, ...env } });
    let out = "", err = "";
    proc.stdout.on("data", (d) => { out += d; });
    proc.stderr.on("data", (d) => { err += d; });
    proc.on("error", reject);
    proc.on("close", () => resolve({ out, err }));
    proc.stdin.end(lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    setTimeout(() => proc.kill("SIGKILL"), 15000).unref();
  });
}
const call = (id, name, args) => ({ jsonrpc: "2.0", id, method: "tools/call",
  params: { name, arguments: args } });

test("mcp: PREFLIGHT_POLICY_PATH enforces server-side, fail-closed on bad file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "preflight-policy-"));
  const path = join(dir, "policy.json");
  writeFileSync(path, JSON.stringify(
    { policy: gatePolicy, spendingState: { spentToday: "0" } }));
  const { out, err } = await runMcp({ PREFLIGHT_POLICY_PATH: path }, [
    call(1, "preflight_check", { destination: OTHER, amount: "10" }),
    call(2, "preflight_check", { destination: DEST, amount: "10",
      spendingLimit: { perTransaction: "99999" } }),
    call(3, "savings_simulation", { paymentsPerMonth: 10 }),
  ]);
  const replies = out.trim().split("\n").map((l) => JSON.parse(l));
  const byId = Object.fromEntries(replies.map((r) => [r.id, r]));
  assert.match(byId[1].error.message, /policy DENY.*recipient_not_allowlisted/);
  assert.match(byId[2].error.message, /host-only parameter/);
  assert.ok(byId[3].result, "ungated tool still works");
  assert.match(err, /agent risk policy enforced/);
  assert.ok(!err.includes(OTHER), "stderr audit masks destination");

  const bad = await runMcp(
    { PREFLIGHT_POLICY_PATH: join(dir, "missing.json") }, [
      call(1, "preflight_check", { destination: DEST, amount: "10" }),
      call(2, "savings_simulation", { paymentsPerMonth: 10 }),
    ]);
  const badReplies = bad.out.trim().split("\n").map((l) => JSON.parse(l));
  const badById = Object.fromEntries(badReplies.map((r) => [r.id, r]));
  assert.match(badById[1].error.message, /fail-closed/);
  assert.ok(badById[2].result, "non-payment tools survive bad policy file");
});
