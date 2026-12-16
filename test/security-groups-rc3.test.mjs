// Regression tests for the rc.3 security-group fixes:
// (1) federation SEP-2 anti-SSRF, (2) webhook deadline/IP/secret,
// (3) XDR summary + feeSource + BigInt, (4) redaction + DAG,
// (5) signer/fee/anomaly, (6) MCP caps/unknown/reserved/policy.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as SDK from "@stellar/stellar-sdk";
import { resolveFederationAddress, parseFederationAddress }
  from "../src/provider.js";
import { isPublicIp, validatePublicHttpsUrl } from "../src/ssrf.js";
import { createWebhookSender, signWebhookPayload,
  verifyWebhookSignature } from "../src/webhooks.js";
import { decodeXdrSummary, validateBuiltXdr, wrapFeeBump }
  from "../src/xdr.js";
import { validateUnsignedXdr, redactSecrets, validateToolArguments,
  createMcpPolicyGate, isPolicyGatedCall } from "../src/guardian.js";
import { sanitizeVerdictInput, scrubSecrets, KNOWN_ISSUERS }
  from "../src/core.js";
import { redactForLog } from "../src/observability.js";
import { assessSignerReadiness } from "../src/signer-readiness.js";
import { feeAdvice, MAX_SANE_FEE_PER_OP_STROOPS } from "../src/fee-advice.js";
import { scanBatchAnomalies } from "../src/anomaly.js";

const DEST = "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H";
const OTHER = "GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH";
const USDC = KNOWN_ISSUERS.USDC.issuer;
const PUBLIC_IP = "93.184.216.34";

// ---------- (1) federation SEP-2 ----------
function fedRes(status, body, extra = {}) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return { status, ok: status >= 200 && status < 300, url: extra.url,
    headers: { get: (h) => extra.headers?.[h.toLowerCase()] ?? null },
    body: extra.body ?? null,
    text: async () => text };
}
const tomlWith = (server) =>
  async (url) => url.includes("stellar.toml")
    ? fedRes(200, `FEDERATION_SERVER="${server}"\n`)
    : fedRes(200, { account_id: DEST });

test("fed: federation server URL passes the webhook SSRF validator", async () => {
  for (const server of [
    "https://127.0.0.1/federation",
    "https://169.254.169.254/latest/meta-data/",
    "https://service.internal/federation",
    "https://user:pass@example.com/federation",
    "https://example.com:8443/federation",
    "https://example.com/federation#frag",
    "https://[::ffff:7f00:1]/federation",
    "https://[::ffff:0:7f00:1]/federation",
  ]) {
    let calls = 0;
    await assert.rejects(
      () => resolveFederationAddress("alice*example.com", {
        fetchFn: async (url) => { calls++; return tomlWith(server)(url); } }),
      /refused/, server);
    assert.equal(calls, 1, `lookup must not be fetched for ${server}`);
  }
  assert.equal(parseFederationAddress("alice*service.internal"), null);
  assert.equal(parseFederationAddress("alice*foo.localhost"), null);
  assert.equal(parseFederationAddress("*example.com"), null); // no name
  assert.ok(parseFederationAddress("alice@example.com*example.com"));
});

test("fed: redirects are errors, never followed", async () => {
  await assert.rejects(
    () => resolveFederationAddress("alice*example.com", {
      fetchFn: async (url) => url.includes("stellar.toml")
        ? fedRes(302, "", { headers: { location: "https://127.0.0.1/" } })
        : fedRes(200, { account_id: DEST }) }),
    /redirect refused/);
  // Fetch implementation that followed anyway: final URL differs.
  await assert.rejects(
    () => resolveFederationAddress("alice*example.com", {
      fetchFn: async (url) => url.includes("stellar.toml")
        ? fedRes(200, 'FEDERATION_SERVER="https://example.com/federation"')
        : fedRes(200, { account_id: DEST },
            { url: "https://127.0.0.1/federation" }) }),
    /redirected/);
});

test("fed: body cap enforced while streaming + declared length", async () => {
  const bigStream = () => new ReadableStream({
    pull(controller) {
      controller.enqueue(new TextEncoder().encode("x".repeat(40000)));
    },
  });
  await assert.rejects(
    () => resolveFederationAddress("alice*example.com", {
      fetchFn: async () => fedRes(200, "", { body: bigStream() }) }),
    /exceeds 65536 bytes/);
  await assert.rejects(
    () => resolveFederationAddress("alice*example.com", {
      fetchFn: async () => fedRes(200, "small",
        { headers: { "content-length": "999999" } }) }),
    /declares 999999 bytes/);
});

test("fed: memo/address validation is strict", async () => {
  const lookup = (body) => resolveFederationAddress("alice*example.com", {
    fetchFn: async (url) => url.includes("stellar.toml")
      ? fedRes(200, 'FEDERATION_SERVER="https://example.com/federation"')
      : fedRes(200, body) });
  const ok = await lookup({ stellar_address: "alice*example.com",
    account_id: DEST, memo_type: "id", memo: "18446744073709551615" });
  assert.equal(ok.memoType, "id");
  for (const body of [
    { account_id: DEST, memo_type: "text" },                    // half pair
    { account_id: DEST, memo: "alice-1" },                      // half pair
    { account_id: DEST, memo_type: "text", memo: "x".repeat(29) },
    { account_id: DEST, memo_type: "id", memo: "18446744073709551616" },
    { account_id: DEST, memo_type: "id", memo: "-1" },
    { account_id: DEST, memo_type: "hash", memo: "not-a-hash" },
    { account_id: DEST, memo_type: "bogus", memo: "x" },
    { account_id: DEST, memo_type: "text", memo: 42 },
    { account_id: ` ${DEST} ` },
    { stellar_address: "bob*example.com", account_id: DEST },
  ]) await assert.rejects(() => lookup(body), /refusing to trust|invalid memo/,
    JSON.stringify(body));
});

test("fed: FEDERATION_SERVER only at TOML top level", async () => {
  const withToml = (toml) => resolveFederationAddress("alice*example.com", {
    fetchFn: async (url) => url.includes("stellar.toml")
      ? fedRes(200, toml) : fedRes(200, { account_id: DEST }) });
  const nested = await withToml(
    '[CURRENCIES]\nFEDERATION_SERVER="https://example.com/federation"\n');
  assert.equal(nested.found, false);
  assert.match(nested.reason, /no top-level FEDERATION_SERVER/);
  const inString = await withToml(
    'DESCRIPTION="""\nFEDERATION_SERVER="https://evil.example.com/x"\n"""\n');
  assert.equal(inString.found, false);
  await assert.rejects(() => withToml(
    'FEDERATION_SERVER="https://a.example.com/f"\n' +
    'FEDERATION_SERVER="https://b.example.com/f"\n'), /ambiguously/);
  const hit = await withToml(
    '# comment\nFEDERATION_SERVER = "https://example.com/federation" # ok\n[DOC]\n');
  assert.equal(hit.found, true);
});

test("fed: one total deadline covers toml + lookup", async () => {
  const slow = (ms, value) => new Promise((r) => setTimeout(() => r(value), ms));
  await assert.rejects(
    () => resolveFederationAddress("alice*example.com", {
      timeoutMs: 150,
      fetchFn: (url) => url.includes("stellar.toml")
        ? slow(100, fedRes(200,
            'FEDERATION_SERVER="https://example.com/federation"'))
        : slow(100, fedRes(200, { account_id: DEST })) }),
    /timeout/);
});

// ---------- (2) webhooks ----------
test("webhook: IPv6 translated + ORCHIDv2 refused", () => {
  for (const ip of ["::ffff:0:127.0.0.1", "::ffff:0:7f00:1",
      "::ffff:0:a9fe:a9fe", "2001:20::1", "2001:2f::1", "2001:10::1",
      "2001:30::1", "5f00::1", "fe80::1%eth0"])
    assert.equal(isPublicIp(ip), false, ip);
  assert.equal(isPublicIp("::ffff:0:5db8:d822"), true); // public embedded
  assert.equal(validatePublicHttpsUrl("https://[2001:20::1]/x").ok, false);
});

test("webhook: signature tolerance/now must be finite", () => {
  const secret = "whsec-test-secret-0123456789abcdef";
  const ts = 1_800_000_000, body = "{}";
  const sig = signWebhookPayload(secret, ts, body);
  assert.equal(verifyWebhookSignature(secret, ts, body, sig,
    { nowSeconds: ts, toleranceSeconds: 300 }), true);
  for (const opts of [{ nowSeconds: ts, toleranceSeconds: NaN },
      { nowSeconds: ts, toleranceSeconds: Infinity },
      { nowSeconds: NaN, toleranceSeconds: 300 },
      { nowSeconds: Infinity, toleranceSeconds: 300 },
      { nowSeconds: ts, toleranceSeconds: -1 },
      { nowSeconds: ts, toleranceSeconds: 999999 }])
    assert.equal(verifyWebhookSignature(secret, ts, body, sig, opts),
      false, JSON.stringify(opts));
});

function webhookHarness(over = {}) {
  const calls = [];
  const sender = createWebhookSender({
    secret: "whsec-test-secret-0123456789abcdef",
    resolveHost: async () => [PUBLIC_IP],
    transport: async (req) => { calls.push(req); return { status: 200, headers: {} }; },
    sleep: async () => {}, random: () => 1, ...over });
  return { sender, calls };
}

test("webhook: byte secret forms refused in payload, key copied", async () => {
  const secretBytes = Buffer.from("0123456789abcdef0123456789abcdef");
  const { sender, calls } = webhookHarness({ secret: secretBytes });
  for (const data of [{ k: secretBytes.toString("hex") },
      { k: secretBytes.toString("base64") },
      { k: secretBytes.toString("utf8") }]) {
    const res = await sender.send({ url: "https://hooks.example.com/x",
      type: "payment.checked", data });
    assert.equal(res.code, "payload_refused");
  }
  assert.equal(calls.length, 0);
  // Mutating the caller's buffer after construction changes nothing.
  secretBytes.fill(0);
  const res = await sender.send({ url: "https://hooks.example.com/x",
    type: "payment.checked", data: { verdict: "GO" } });
  assert.equal(res.delivered, true);
  const h = calls[0].headers;
  assert.equal(verifyWebhookSignature(
    Buffer.from("0123456789abcdef0123456789abcdef"),
    h["x-gatecheck-timestamp"], calls[0].body,
    h["x-gatecheck-signature"],
    { nowSeconds: Number(h["x-gatecheck-timestamp"]) }), true);
});

test("webhook: total deadline binds DNS, transport and sleep", async () => {
  const hang = () => new Promise(() => {});
  const dnsHang = webhookHarness({ resolveHost: hang, totalTimeoutMs: 120 });
  let t0 = Date.now();
  let res = await dnsHang.sender.send({ url: "https://hooks.example.com/x",
    type: "payment.checked", data: {} });
  assert.equal(res.code, "deadline_exceeded");
  assert.ok(Date.now() - t0 < 2000);
  const txHang = webhookHarness({ transport: hang,
    timeoutMs: 100, totalTimeoutMs: 150, maxAttempts: 5 });
  t0 = Date.now();
  res = await txHang.sender.send({ url: "https://hooks.example.com/x",
    type: "payment.checked", data: {} });
  assert.equal(res.code, "deadline_exceeded");
  assert.ok(Date.now() - t0 < 2000);
  const sleepHang = webhookHarness({
    transport: async () => ({ status: 503, headers: {} }),
    sleep: hang, totalTimeoutMs: 150, baseDelayMs: 10 });
  res = await sleepHang.sender.send({ url: "https://hooks.example.com/x",
    type: "payment.checked", data: {} });
  assert.equal(res.code, "deadline_exceeded");
  assert.equal(res.attempts, 1);
});

// ---------- (3) XDR summary / feeSource / BigInt ----------
function buildTx(ops, kp = SDK.Keypair.random()) {
  let b = new SDK.TransactionBuilder(new SDK.Account(kp.publicKey(), "1"),
    { fee: "100", networkPassphrase: SDK.Networks.TESTNET });
  for (const op of ops) b = b.addOperation(op);
  return { tx: b.setTimeout(300).build(), kp };
}

test("xdr: summary exposes dangerous operation fields", () => {
  const asset = new SDK.Asset("USDC", USDC);
  const { tx } = buildTx([
    SDK.Operation.changeTrust({ asset, limit: "123.4560000" }),
    SDK.Operation.setTrustLineFlags({ trustor: DEST, asset,
      flags: { authorized: true, clawbackEnabled: true } }),
    SDK.Operation.createClaimableBalance({ asset, amount: "5",
      claimants: [new SDK.Claimant(DEST,
        SDK.Claimant.predicateBeforeRelativeTime("3600"))] }),
    SDK.Operation.pathPaymentStrictReceive({
      sendAsset: SDK.Asset.native(), sendMax: "10", destination: DEST,
      destAsset: asset, destAmount: "9", path: [asset] }),
    SDK.Operation.beginSponsoringFutureReserves({ sponsoredId: DEST }),
  ]);
  const summary = decodeXdrSummary(tx.toXDR(), SDK, "testnet");
  const [trust, flags, claimable, path, sponsor] = summary.operations;
  assert.equal(trust.limit, "123.4560000");
  assert.equal(trust.asset.code, "USDC");
  assert.equal(flags.trustor, DEST);
  assert.equal(flags.flags.clawbackEnabled, true);
  assert.equal(claimable.claimants[0].destination, DEST);
  assert.equal(claimable.claimants[0].predicate.relBefore, "3600");
  assert.equal(path.sendMax, "10.0000000");
  assert.equal(path.destAmount, "9.0000000");
  assert.equal(path.sendAsset.code, "XLM");
  assert.equal(sponsor.sponsoredId, DEST);
  const validated = validateUnsignedXdr(tx.toXDR(), SDK, "testnet");
  assert.equal(validated.summary.operations[0].limit, "123.4560000");
});

test("xdr: fee-bump feeSource is the fee payer everywhere", () => {
  const kp = SDK.Keypair.random();
  const { tx: inner } = buildTx([SDK.Operation.payment({
    destination: DEST, asset: SDK.Asset.native(), amount: "1" })], kp);
  inner.sign(kp);
  const sponsor = SDK.Keypair.random();
  const wrapped = wrapFeeBump(inner.toXDR(), sponsor.publicKey(),
    SDK, "testnet", "200");
  const summary = decodeXdrSummary(wrapped, SDK, "testnet");
  assert.equal(summary.feeBump, true);
  assert.equal(summary.feeSource, sponsor.publicKey());
  assert.equal(summary.source, sponsor.publicKey());
  assert.equal(summary.innerSource, kp.publicKey());
  const validated = validateUnsignedXdr(wrapped, SDK, "testnet",
    { expectedSource: sponsor.publicKey() });
  assert.equal(validated.summary.feeSource, sponsor.publicKey());
  assert.ok(!validated.problems.some((p) => /source .* != expected/.test(p)));
  const built = validateBuiltXdr(wrapped, SDK, SDK.Networks.TESTNET,
    { source: kp.publicKey(), feeSource: sponsor.publicKey() });
  assert.equal(built.feeSource, sponsor.publicKey());
  assert.throws(() => validateBuiltXdr(wrapped, SDK,
    SDK.Networks.TESTNET, { feeSource: DEST }), /feeSource/);
});

test("xdr: validateBuiltXdr amount comparison is exact BigInt", () => {
  const { tx } = buildTx([SDK.Operation.payment({
    destination: DEST, asset: SDK.Asset.native(),
    amount: "900719925.4740993" })]);
  const expect = (amount) => validateBuiltXdr(tx.toXDR(), SDK,
    SDK.Networks.TESTNET,
    { payment: { destination: DEST, amount, assetCode: "XLM" } });
  assert.ok(expect("900719925.4740993"));
  // Differs by 1 stroop below float precision: Number() conflated these.
  assert.throws(() => expect("900719925.4740992"), /payment amount/);
  const { tx: two } = buildTx([
    SDK.Operation.payment({ destination: DEST,
      asset: SDK.Asset.native(), amount: "1" }),
    SDK.Operation.payment({ destination: OTHER,
      asset: SDK.Asset.native(), amount: "2" })]);
  assert.throws(() => validateBuiltXdr(two.toXDR(), SDK,
    SDK.Networks.TESTNET,
    { payment: { destination: DEST, amount: "1", assetCode: "XLM" } }),
    /exactly one/);
});

// ---------- (4) redaction + DAG ----------
test("redact: expanded shapes across guardian/core/observability", () => {
  const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signaturepart";
  const out = redactSecrets({
    authorization: "Bearer abcdefghijklmnop",
    cookie: "session=abc", passphrase: "hunter2hunter2",
    note: `jwt ${jwt} url https://user:p4ssw0rd@hooks.example.com/x?api_key=shhh1234 password=hunter2`,
    provider: "ghp_1234567890abcdefghij1234567890",
    plain: DEST,
  });
  const text = JSON.stringify(out);
  for (const leaked of ["abcdefghijklmnop", "p4ssw0rd", "shhh1234",
      "hunter2", "ghp_1234", jwt])
    assert.ok(!text.includes(leaked), leaked);
  assert.equal(out.plain, DEST);
  assert.ok(!scrubSecrets("https://u:p@h.example.com/?token=abc12345")
    .includes("abc12345"));
  const logged = redactForLog({ memoId: "12345", memo_text: "hi",
    bytes: new Uint8Array([1, 2, 3]), destination: DEST });
  assert.equal("memoId" in logged, false);
  assert.equal("memo_text" in logged, false);
  assert.equal(logged.bytes, "[REDACTED]");
  assert.match(logged.destination, /^GBRP\.\.\.OX2H$/);
});

test("redact: shared references (DAG) clone, cycles labelled, budget caps", () => {
  const shared = { destination: DEST, amount: "5" };
  const dag = { a: shared, b: shared };
  const out = redactSecrets(dag);
  assert.deepEqual(out.a, shared);
  assert.deepEqual(out.b, shared);
  const cyclic = { name: "x" }; cyclic.self = cyclic;
  assert.equal(redactSecrets(cyclic).self, "[CIRCULAR]");
  // Doubling DAG: expansion stops at the node budget, never hangs.
  let deep = { v: 1 };
  for (let i = 0; i < 30; i++) deep = { a: deep, b: deep };
  assert.ok(JSON.stringify(redactSecrets(deep)).includes("[TRUNCATED:budget]"));
  assert.ok(JSON.stringify(redactForLog(deep)).includes("[TRUNCATED"));
  // Core: shared object reached again under a sensitive key is
  // scanned there too (its secret value scrubbed from siblings).
  const inner = { note: "the password is hunter2secret" };
  const cleaned = sanitizeVerdictInput({
    destination: DEST, amount: "5", first: inner,
    credentials: inner, echo: "hunter2secret" });
  assert.ok(!cleaned.first.note.includes("hunter2secret"));
  assert.equal(cleaned.echo, "[REDACTED]");
  assert.equal("credentials" in cleaned, false);
  const sharedInput = { destination: DEST, amount: "5", x: shared, y: shared };
  const cleanedDag = sanitizeVerdictInput(sharedInput);
  assert.deepEqual(cleanedDag.x, shared);
  assert.deepEqual(cleanedDag.y, shared);
});

// ---------- (5) signer / fee / anomaly ----------
const MASTER = DEST, CO1 = OTHER;
const CO2 = "GBNZILSTVQZ4R7IKQDGHYGY2QXL5QOFJYQMXPKWRRM5PAV7Y4M67AQUA";
const signerAcct = (signers, thresholds =
  { low_threshold: 1, med_threshold: 2, high_threshold: 2 }) =>
  ({ id: MASTER, account_id: MASTER, signers, thresholds });
const edSigner = (key, weight) =>
  ({ key, weight, type: "ed25519_public_key" });

test("signer: StrKey/type/cap20/id validation fail-closed", () => {
  const bad = (acct, opts) =>
    assert.equal(assessSignerReadiness(acct, opts).readiness, "unknown");
  bad(signerAcct([edSigner(MASTER, 1), edSigner("GARBAGEKEY", 5)]));
  bad(signerAcct([edSigner(MASTER, 1),
    { key: CO1, weight: 5, type: "preauth_tx" }])); // type/key mismatch
  bad(signerAcct([edSigner(MASTER, 1),
    { key: ` ${CO1}`, weight: 5, type: "ed25519_public_key" }]));
  bad(signerAcct(Array.from({ length: 21 }, (_, i) =>
    edSigner(i === 0 ? MASTER : CO1, 1))));
  bad({ id: MASTER, account_id: OTHER,
    signers: [edSigner(MASTER, 2)],
    thresholds: { low_threshold: 1, med_threshold: 1, high_threshold: 1 } });
  bad(signerAcct([edSigner(CO1, 5)])); // no master entry
  bad(signerAcct([edSigner(MASTER, 2)]), { availableSigners: MASTER });
  // Preauth signer with a valid T... key counts structurally.
  const preauth = SDK.StrKey.encodePreAuthTx(Buffer.alloc(32, 7));
  const out = assessSignerReadiness(signerAcct([
    edSigner(MASTER, 1), { key: preauth, weight: 1, type: "preauth_tx" }]));
  assert.equal(out.readiness, "structurally_sufficient");
  assert.equal(out.signers[1].type, "preauth_tx");
  assert.ok(out.warnings.some((w) => /not ed25519/.test(w)));
});

test("fee: sanity cap on operator cap and fee data", () => {
  const stats = (mode, p90, extra = {}) => ({
    fee_charged: { mode: String(mode), p90: String(p90), ...extra },
    ledger_capacity_usage: "0.10" });
  assert.throws(() => feeAdvice(stats(100, 100),
    { maxFeePerOpStroops: MAX_SANE_FEE_PER_OP_STROOPS + 1 }), RangeError);
  assert.equal(feeAdvice(stats(100, MAX_SANE_FEE_PER_OP_STROOPS + 1)).status,
    "unavailable");
  const out = feeAdvice(stats(100, 1000,
    { p99: String(MAX_SANE_FEE_PER_OP_STROOPS + 1) }),
    { urgency: "priority" });
  assert.equal(out.status, "ok");
  assert.ok(out.tiers.priority.feePerOpStroops <=
    MAX_SANE_FEE_PER_OP_STROOPS);
});

test("anomaly: muxed aggregation, trim, known-list, untrusted echo", () => {
  const muxed = (id) => new SDK.MuxedAccount(
    new SDK.Account(DEST, "1"), String(id)).accountId();
  const row = (destination, amount = "10", memo = "") => ({
    status: "GO", findings: [],
    input: { destination, amount, assetCode: "XLM", assetIssuer: "", memo } });
  // Three muxed ids at one pooled account = concentration on the base.
  const conc = scanBatchAnomalies(
    [row(muxed(1)), row(muxed(2)), row(muxed(3)), row(OTHER)]);
  const signal = conc.signals.find((s) => s.code === "destination_concentration");
  assert.ok(signal);
  assert.equal(signal.observed.destination, DEST);
  assert.equal(signal.observed.destinationKind, "muxed");
  // Whitespace-trimmed duplicates; different muxed ids are not duplicates.
  const dup = scanBatchAnomalies([
    row(` ${DEST} `, "10", " rent "), row(DEST, "10", "rent"),
    row(muxed(1)), row(muxed(2))]);
  assert.ok(dup.signals.some((s) => s.code === "duplicate_rows" &&
    s.rows.length === 2));
  // Known list matches by base account for muxed rows.
  const known = scanBatchAnomalies(
    [row(muxed(1)), row(muxed(2)), row(muxed(3)), row(muxed(4))],
    { knownDestinations: [DEST] });
  assert.ok(!known.signals.some((s) => s.code === "unknown_destination_share"));
  // Secret-shaped destination is never echoed back.
  const secret = "S" + "A".repeat(55);
  const leak = scanBatchAnomalies(
    [row(secret), row(secret), row(secret), row(OTHER)]);
  assert.ok(!JSON.stringify(leak).includes(secret));
  assert.throws(() => scanBatchAnomalies([row(DEST)],
    { thresholds: { bogus: 1 } }), RangeError);
  assert.throws(() => scanBatchAnomalies([row(DEST)],
    { thresholds: { willFailShare: 1.5 } }), RangeError);
});

// ---------- (6) MCP caps / unknown / reserved / policy ----------
test("mcp args: unknown keys refused at every structured level", () => {
  const bad = (tool, args) =>
    assert.equal(validateToolArguments(tool, args).valid, false,
      `${tool} ${JSON.stringify(args)}`);
  bad("gatecheck_check", { destination: DEST, amount: "1", surprise: 1 });
  bad("gatecheck_batch", { payments: [
    { destination: DEST, amount: "1", surprise: 1 }] });
  bad("gatecheck_batch", { payments: [
    { destination: DEST, amount: "1", memo: "x".repeat(300) }] });
  bad("gatecheck_signing_handoff", {
    proposal: { payment: { destination: DEST, surprise: 1 } },
    approval: {} });
  bad("gatecheck_signing_handoff", {
    proposal: { steps: [{ id: "s1", surprise: 1 }] }, approval: {} });
  bad("gatecheck_signing_handoff", {
    proposal: {}, approval: { approvedBy: "Zul", surprise: 1 } });
  bad("claimable_audit", { address: DEST, limit: 1.5 });
  // Reserved keys refused recursively, incl. receipt/extras nesting.
  bad("verify_receipt", { receipt: { digest: "ab", nested: { policy: {} } } });
  bad("failure_risk", { extras: { result_codes: { bypass: true } } });
  bad("gatecheck_check", { destination: DEST, amount: "1",
    memo: "x".repeat(300) });
  assert.equal(validateToolArguments("gatecheck_check",
    { destination: DEST, amount: "1" }).valid, true);
  assert.equal(validateToolArguments("verify_receipt",
    { receipt: { digest: "cd".repeat(32), codes: ["known_issuer"] } }).valid,
    true);
});

const gatePolicy = {
  id: "gate-test", network: "mainnet", recipientAllowlist: [DEST],
  allowedAssets: [{ code: "XLM" }],
  spendingLimits: [{ asset: { code: "XLM" },
    perTransaction: "100", daily: "150" }],
};

test("policy: claimable includeXdr gated, audit alone ungated", async () => {
  const gate = createMcpPolicyGate({ policy: gatePolicy,
    spendingState: { spentToday: "0" } });
  assert.equal(isPolicyGatedCall("claimable_audit", { address: DEST }), false);
  assert.equal(isPolicyGatedCall("claimable_audit",
    { address: DEST, includeXdr: true }), true);
  const audit = await gate.enforce("claimable_audit", { address: DEST });
  assert.equal(audit.gated, false);
  const xdr = await gate.enforce("claimable_audit",
    { address: DEST, includeXdr: true });
  assert.equal(xdr.gated, true);
  assert.equal(xdr.allowed, false);
  assert.ok(xdr.reasonCodes.includes("claimable_xdr_requires_approval"));
});

test("policy: provider re-read per gated call, fail-closed", async () => {
  let snapshot = { policy: gatePolicy, spendingState: { spentToday: "0" } };
  let broken = false;
  const gate = createMcpPolicyGate({ policyProvider: () => {
    if (broken) throw new Error("policy file deleted");
    return snapshot;
  } });
  const ok = await gate.enforce("gatecheck_check",
    { destination: DEST, amount: "10" });
  assert.equal(ok.allowed, true);
  // Tightened policy takes effect on the next call, no restart.
  snapshot = { policy: { ...gatePolicy, recipientAllowlist: [OTHER] },
    spendingState: { spentToday: "0" } };
  const tightened = await gate.enforce("gatecheck_check",
    { destination: DEST, amount: "10" });
  assert.equal(tightened.allowed, false);
  // Broken re-read denies gated, ungated tools still pass.
  broken = true;
  const denied = await gate.enforce("gatecheck_check",
    { destination: DEST, amount: "10" });
  assert.equal(denied.allowed, false);
  assert.ok(denied.reasonCodes.includes("policy_unavailable"));
  const ungated = await gate.enforce("savings_simulation", {});
  assert.equal(ungated.gated, false);
  assert.equal(ungated.allowed, true);
});

test("mcp server: oversize line refused, later requests still served",
  async () => {
    const child = spawn(process.execPath, ["mcp.mjs"], {
      cwd: new URL("..", import.meta.url).pathname,
      env: { ...process.env, GATECHECK_MCP_MAX_LINE_BYTES: "65536" },
      stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stdin.write("x".repeat(70000) + "\n");
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 7,
      method: "tools/list" }) + "\n");
    child.stdin.end();
    await new Promise((resolve, reject) => {
      child.on("exit", resolve);
      child.on("error", reject);
      setTimeout(() => { child.kill(); reject(new Error("mcp timeout")); },
        15000);
    });
    const lines = out.trim().split("\n").map((l) => JSON.parse(l));
    assert.ok(lines.some((l) => l.error?.code === -32600 &&
      /exceeds 65536 bytes/.test(l.error.message)));
    assert.ok(lines.some((l) => l.id === 7 &&
      l.result.tools.length === 19));
  });
