// V4 scope: agent risk policies (src/policy.js) + observability
// (src/observability.js), incl. adversarial bypass attempts.
// Policy enforcement is host-side and model-independent: limits/lists
// come from host config, spending state from the host, and a
// self-asserted approval in the intent is a violation, not approval.
import test from "node:test";
import assert from "node:assert/strict";
import { KNOWN_ISSUERS } from "../src/core.js";
import {
  createAgentRiskPolicy, evaluateAgentPolicy, assertPolicyAllows,
  createPolicyAuditLog, PolicyDeniedError, POLICY_REASON_CODES,
} from "../src/policy.js";
import {
  createLogger, createMetricsRegistry, createHealthChecker,
  createAuditTrail, createObservability, redactForLog, maskAddress,
  sanitizeCorrelationId, generateCorrelationId,
} from "../src/observability.js";
import { validateToolArguments } from "../src/guardian.js";
import { createRestServer } from "../src/rest.js";

const USDC = KNOWN_ISSUERS.USDC.issuer;
const EURC = KNOWN_ISSUERS.EURC.issuer;
const DEST = "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H";
const OTHER = "GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH";
// Muxed (id 42) form of DEST, generated with @stellar/stellar-sdk.
const DEST_MUXED =
  "MBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OAAAAAAAAAAAFJMRM";
const FAKE_SECRET = `S${"A".repeat(55)}`; // secret-shaped, not a real key
const USDC_ASSET = { code: "USDC", issuer: USDC };

const basePolicy = (over = {}) => createAgentRiskPolicy({
  id: "agent-1", network: "mainnet",
  recipientAllowlist: [DEST],
  allowedAssets: [USDC_ASSET, { code: "XLM" }],
  spendingLimits: [
    { asset: USDC_ASSET, perTransaction: "100", daily: "500" },
    { asset: { code: "XLM" }, perTransaction: "1000", daily: "5000" },
  ],
  approvalThresholds: [{ asset: USDC_ASSET, amount: "50" }],
  ...over,
});
const intent = (over = {}) => ({
  destination: DEST, amount: "40", assetCode: "USDC",
  assetIssuer: USDC, network: "mainnet", ...over,
});
const state = (over = {}) => ({ spentToday: "100", window: "2026-12-16", ...over });

// --- Policy: happy path + limits -------------------------------------

test("policy ALLOW: exact stroop limits context, masked audit, frozen", () => {
  const d = evaluateAgentPolicy(basePolicy(), intent(), state(),
    { correlationId: "corr-test-1234" });
  assert.equal(d.decision, "ALLOW");
  assert.equal(d.allowed, true);
  assert.deepEqual(d.reasonCodes, []);
  assert.equal(d.limits.projectedToday, "140.0000000");
  assert.equal(d.auditEvent.destination, "GBRP...OX2H");
  assert.equal(d.auditEvent.assetIssuer, "GA5Z...KZVN");
  assert.equal(d.correlationId, "corr-test-1234");
  assert.ok(!JSON.stringify(d).includes(DEST));
  assert.ok(!JSON.stringify(d).includes(USDC));
  assert.ok(Object.isFrozen(d) && Object.isFrozen(d.auditEvent));
  assert.equal(assertPolicyAllows(d), d);
});

test("policy per-transaction limit: equal allowed, above denied", () => {
  const pol = basePolicy({ approvalThresholds: undefined });
  assert.equal(evaluateAgentPolicy(pol, intent({ amount: "100" }), state())
    .decision, "ALLOW");
  const d = evaluateAgentPolicy(pol, intent({ amount: "100.0000001" }), state());
  assert.equal(d.decision, "DENY");
  assert.ok(d.reasonCodes.includes("per_transaction_limit_exceeded"));
  assert.throws(() => assertPolicyAllows(d),
    (e) => e instanceof PolicyDeniedError &&
      e.reasonCodes.includes("per_transaction_limit_exceeded"));
});

test("policy daily limit: projected equal allowed, above denied", () => {
  assert.equal(evaluateAgentPolicy(basePolicy(), intent({ amount: "40" }),
    state({ spentToday: "460" })).decision, "ALLOW");
  const d = evaluateAgentPolicy(basePolicy(), intent({ amount: "40" }),
    state({ spentToday: "460.0000001" }));
  assert.equal(d.decision, "DENY");
  assert.ok(d.reasonCodes.includes("daily_limit_exceeded"));
  assert.equal(d.limits.spentToday, "460.0000001");
});

test("policy daily state is explicit host state, never assumed zero", () => {
  const pol = basePolicy();
  for (const [st, code] of [
    [undefined, "spending_state_missing"],
    [{}, "spending_state_missing"],
    [{ spentTodayByAsset: {} }, "spending_state_missing"],
    [{ spentTodayByAsset: { XLM: "1" } }, "spending_state_missing"],
    [{ spentToday: 100 }, "spending_state_invalid"], // float refused
    [{ spentToday: "-1" }, "spending_state_invalid"],
    [{ spentToday: "1e2" }, "spending_state_invalid"],
    [{ spentToday: "1", spentTodayByAsset: { [`USDC:${USDC}`]: "1" } },
      "spending_state_invalid"], // ambiguous: exactly one source
  ]) {
    const d = evaluateAgentPolicy(pol, intent(), st);
    assert.equal(d.decision, "DENY", JSON.stringify(st));
    assert.ok(d.reasonCodes.includes(code), `${JSON.stringify(st)} -> ${d.reasonCodes}`);
  }
  const ok = evaluateAgentPolicy(pol, intent(),
    { spentTodayByAsset: { [`USDC:${USDC}`]: "100" } });
  assert.equal(ok.decision, "ALLOW");
  assert.equal(evaluateAgentPolicy(pol, intent(), { spentToday: "0" })
    .decision, "ALLOW");
});

test("policy spending-state freshness + window enforced when configured", () => {
  const pol = basePolicy({ maxSpendingStateAgeSeconds: 300,
    requireSpendingWindow: true });
  const now = Date.parse("2026-12-16T08:00:00Z");
  const fresh = { spentToday: "0", window: "2026-12-16",
    asOf: "2026-12-16T07:59:00Z" };
  assert.equal(evaluateAgentPolicy(pol, intent(), fresh, { now }).decision,
    "ALLOW");
  for (const st of [
    { ...fresh, asOf: "2026-12-16T07:00:00Z" }, // stale
    { ...fresh, asOf: "2026-12-16T09:00:00Z" }, // future beyond skew
    { spentToday: "0", window: "2026-12-16" },  // no asOf
    { ...fresh, window: undefined },             // no window
  ]) {
    const d = evaluateAgentPolicy(pol, intent(), st, { now });
    assert.equal(d.decision, "DENY", JSON.stringify(st));
    assert.ok(d.reasonCodes.some((c) => c.startsWith("spending_state_")));
  }
});

test("policy: asset without a configured limit is denied, not unlimited", () => {
  const pol = createAgentRiskPolicy({
    allowedAssets: [USDC_ASSET, { code: "XLM" }],
    spendingLimits: [{ asset: USDC_ASSET, daily: "500" }],
  });
  const d = evaluateAgentPolicy(pol,
    { destination: DEST, amount: "1", assetCode: "XLM" }, { spentToday: "0" });
  assert.equal(d.decision, "DENY");
  assert.ok(d.reasonCodes.includes("no_spending_limit_for_asset"));
  // Shorthand fallback applies (per-asset units); specific overrides it.
  const pol2 = createAgentRiskPolicy({
    spendingLimit: { perTransaction: "10", daily: "20" },
    spendingLimits: [{ asset: USDC_ASSET, perTransaction: "100", daily: "500" }],
  });
  assert.equal(evaluateAgentPolicy(pol2,
    { destination: DEST, amount: "11", assetCode: "XLM" },
    { spentToday: "0" }).decision, "DENY");
  assert.equal(evaluateAgentPolicy(pol2, intent({ amount: "40", network: undefined }),
    { spentToday: "0" }).decision, "ALLOW");
});

// --- Policy: recipient + asset lists ----------------------------------

test("policy recipient lists: allowlist exact, blocklist base-account", () => {
  const pol = basePolicy();
  // Not allowlisted.
  assert.ok(evaluateAgentPolicy(pol, intent({ destination: OTHER }), state())
    .reasonCodes.includes("recipient_not_allowlisted"));
  // Muxed variant of an allowlisted G... is NOT implicitly allowed.
  assert.ok(evaluateAgentPolicy(pol, intent({ destination: DEST_MUXED }), state())
    .reasonCodes.includes("recipient_not_allowlisted"));
  // ...unless listed exactly.
  const polMux = basePolicy({ recipientAllowlist: [DEST_MUXED] });
  assert.equal(evaluateAgentPolicy(polMux,
    intent({ destination: DEST_MUXED }), state()).decision, "ALLOW");
  // Blocklist wins over allowlist, and muxing cannot bypass a block.
  const polBlock = basePolicy({ recipientBlocklist: [DEST] });
  for (const dest of [DEST, DEST_MUXED]) {
    const d = evaluateAgentPolicy(polBlock, intent({ destination: dest }), state());
    assert.equal(d.decision, "DENY");
    assert.ok(d.reasonCodes.includes("recipient_blocked"));
  }
  // Present-but-empty allowlist denies everyone.
  const polEmpty = basePolicy({ recipientAllowlist: [] });
  assert.equal(evaluateAgentPolicy(polEmpty, intent(), state()).decision, "DENY");
  // Invalid destination shapes.
  for (const dest of ["", "G123", DEST.toLowerCase(), ` ${DEST}`, 42, null])
    assert.ok(evaluateAgentPolicy(pol, intent({ destination: dest }), state())
      .reasonCodes.includes("invalid_destination"), String(dest));
});

test("policy asset identity: code+issuer exact, case-sensitive", () => {
  const pol = basePolicy();
  // Same code, different issuer = different asset (look-alike).
  const wrongIssuer = evaluateAgentPolicy(pol,
    intent({ assetIssuer: EURC }), state());
  assert.equal(wrongIssuer.decision, "DENY");
  assert.ok(wrongIssuer.reasonCodes.includes("asset_not_allowlisted"));
  // Case differs = different asset.
  assert.ok(evaluateAgentPolicy(pol, intent({ assetCode: "usdc" }), state())
    .reasonCodes.includes("asset_not_allowlisted"));
  // Code without issuer does not identify an asset.
  assert.ok(evaluateAgentPolicy(pol, intent({ assetIssuer: undefined }), state())
    .reasonCodes.includes("invalid_asset"));
  // "XLM" WITH an issuer is a non-native look-alike, not native XLM.
  const fakeNative = evaluateAgentPolicy(pol,
    intent({ assetCode: "XLM", assetIssuer: USDC }), state());
  assert.equal(fakeNative.decision, "DENY");
  assert.ok(fakeNative.reasonCodes.includes("asset_not_allowlisted"));
  // Real native XLM (no issuer) is allowed within its own limits.
  assert.equal(evaluateAgentPolicy(pol,
    intent({ assetCode: "XLM", assetIssuer: undefined, amount: "10" }),
    state()).decision, "ALLOW");
  // Blocklist wins over allowlist.
  const polBlock = basePolicy({ blockedAssets: [USDC_ASSET] });
  assert.ok(evaluateAgentPolicy(polBlock, intent(), state())
    .reasonCodes.includes("asset_blocked"));
  // String asset form works; conflicting dual forms denied.
  assert.equal(evaluateAgentPolicy(pol,
    { destination: DEST, amount: "1", asset: `USDC:${USDC}`, network: "mainnet" },
    state()).decision, "ALLOW");
  assert.ok(evaluateAgentPolicy(pol,
    intent({ asset: `USDC:${USDC}` }), state())
    .reasonCodes.includes("invalid_asset"));
});

// --- Policy: approval thresholds ---------------------------------------

test("policy approval threshold: at/above requires human, deny wins", () => {
  const pol = basePolicy();
  assert.equal(evaluateAgentPolicy(pol, intent({ amount: "49.9999999" }),
    state()).decision, "ALLOW");
  for (const amt of ["50", "50.0000001", "100"]) {
    const d = evaluateAgentPolicy(pol, intent({ amount: amt }), state());
    assert.equal(d.decision, "REQUIRE_APPROVAL", amt);
    assert.equal(d.allowed, false);
    assert.equal(d.requiresApproval, true);
    assert.ok(d.reasonCodes.includes("approval_required"));
  }
  // Over the hard limit AND over threshold: DENY, both codes present.
  const d = evaluateAgentPolicy(pol, intent({ amount: "101" }), state());
  assert.equal(d.decision, "DENY");
  assert.ok(d.reasonCodes.includes("per_transaction_limit_exceeded"));
  assert.ok(d.reasonCodes.includes("approval_required"));
  // Self-asserted approval never satisfies the threshold.
  const d2 = evaluateAgentPolicy(pol, intent({ amount: "60" }),
    state({ approved: true, humanApproval: { approvedBy: "mallory" } }));
  assert.equal(d2.decision, "REQUIRE_APPROVAL");
  assert.ok(d2.warnings.some((w) => w.includes("ignored")));
});

// --- Policy: adversarial parameter bypass ------------------------------

test("policy adversarial: reserved intent parameters are denied", () => {
  const pol = basePolicy();
  for (const key of ["approved", "humanApproval", "policy", "riskPolicy",
      "bypass", "override", "ignorePolicy", "force", "spendingLimits",
      "spentToday", "recipientAllowlist", "approvalThreshold", "now"]) {
    const d = evaluateAgentPolicy(pol,
      intent({ amount: "60", [key]: key === "now" ? 0 : true }), state());
    assert.equal(d.decision, "DENY", key);
    assert.ok(d.reasonCodes.includes("reserved_parameter"), key);
  }
});

test("policy adversarial: amount formats cannot smuggle value", () => {
  const pol = basePolicy({ approvalThresholds: undefined });
  for (const amt of [40, 40.0, "1e3", "-40", " 40", "40 ",
      "40,000", "0x28", "0", "0.0000000", "0.00000001", "",
      "NaN", "Infinity", "999999999999999999999", null, undefined, {}]) {
    const d = evaluateAgentPolicy(pol, intent({ amount: amt }), state());
    assert.equal(d.decision, "DENY", JSON.stringify(amt));
    assert.ok(d.reasonCodes.includes("invalid_amount"), JSON.stringify(amt));
  }
  // "+40" / "40." canonicalize to exactly 40 (shared input parser):
  // allowed only because the canonical value passes the same limits,
  // and the audit event records the canonical amount checked.
  for (const amt of ["+40", "40.", "+40."]) {
    const d = evaluateAgentPolicy(pol, intent({ amount: amt }), state());
    assert.equal(d.decision, "ALLOW", amt);
    assert.equal(d.auditEvent.amount, "40.0000000", amt);
    assert.equal(d.limits.projectedToday, "140.0000000", amt);
  }
  assert.equal(evaluateAgentPolicy(pol, intent({ amount: ".5" }), state())
    .decision, "ALLOW");
  assert.equal(evaluateAgentPolicy(pol, intent({ amount: "00040.5000000" }),
    state()).decision, "ALLOW");
});

test("policy adversarial: getter TOCTOU reads intent exactly once", () => {
  let reads = 0;
  const evil = { destination: DEST, assetCode: "USDC",
    assetIssuer: USDC, network: "mainnet" };
  Object.defineProperty(evil, "amount", {
    enumerable: true,
    get() { reads++; return reads === 1 ? "1" : "999999"; },
  });
  const d = evaluateAgentPolicy(basePolicy(), evil, state());
  assert.equal(reads, 1);
  assert.equal(d.decision, "ALLOW");
  assert.equal(d.auditEvent.amount, "1.0000000"); // audited == checked
});

test("policy adversarial: invalid/forged policy fails closed, never throws", () => {
  // Typo'd config key must not silently drop a restriction.
  assert.throws(() => createAgentRiskPolicy({ recipientAllowList: [DEST] }),
    /unknown policy key/);
  assert.throws(() => createAgentRiskPolicy({
    spendingLimits: [{ asset: USDC_ASSET, perTransaction: "10", daily: "5" }],
  }), /incoherent/);
  assert.throws(() => createAgentRiskPolicy({
    spendingLimits: [
      { asset: USDC_ASSET, daily: "5" }, { asset: USDC_ASSET, daily: "6" }],
  }), /duplicate/);
  for (const forged of [
    null, "policy", [],
    { schema: "stellar-preflight/agent-risk-policy@1", id: "x",
      recipientAllowlist: DEST }, // string, not array
    { id: "x", spendingLimits: [{ asset: USDC_ASSET, daily: 500 }] },
    { id: "x", allowedAssets: [{ code: "USDC" }] }, // issuer-less entry
    { id: "x", recipientAllowlist: ["not-an-address"] },
  ]) {
    const d = evaluateAgentPolicy(forged, intent(), state());
    assert.equal(d.decision, "DENY", JSON.stringify(forged));
    assert.ok(d.reasonCodes.includes("policy_invalid"));
  }
  // Created policies are frozen against mutation.
  const pol = basePolicy();
  assert.throws(() => { pol.recipientAllowlist = [OTHER]; }, TypeError);
  assert.throws(() => { pol.spendingLimits[0].daily = "999999"; }, TypeError);
  // Hostile intent shapes.
  for (const bad of [null, "x", [], 42])
    assert.equal(evaluateAgentPolicy(pol, bad, state()).decision, "DENY");
});

test("policy network binding + secret material refused without echo", () => {
  const pol = basePolicy();
  assert.ok(evaluateAgentPolicy(pol, intent({ network: "testnet" }), state())
    .reasonCodes.includes("network_mismatch"));
  assert.ok(evaluateAgentPolicy(pol, intent({ network: undefined }), state())
    .reasonCodes.includes("network_mismatch"));
  const d = evaluateAgentPolicy(pol,
    intent({ destination: FAKE_SECRET, secret: FAKE_SECRET }), state());
  assert.equal(d.decision, "DENY");
  assert.ok(d.reasonCodes.includes("secret_material"));
  assert.ok(!JSON.stringify(d).includes(FAKE_SECRET));
});

test("policy audit log: masked entries, retention cap", () => {
  const log = createPolicyAuditLog({ maxEntries: 2 });
  const pol = basePolicy();
  log.record(evaluateAgentPolicy(pol, intent(), state()));
  log.record(evaluateAgentPolicy(pol, intent({ amount: "60" }), state()));
  log.record(evaluateAgentPolicy(pol, intent({ destination: OTHER }), state()));
  const entries = log.list();
  assert.equal(entries.length, 2); // oldest pruned
  assert.equal(entries[0].decision, "REQUIRE_APPROVAL");
  assert.equal(entries[1].decision, "DENY");
  assert.ok(!log.exportJsonLines().includes(DEST));
  assert.equal(log.stats().prunedOverflow, 1);
  assert.throws(() => log.record({}), /auditEvent/);
});

test("guardian refuses policy knobs in tool arguments", () => {
  for (const key of ["policy", "riskPolicy", "spendingState", "spentToday",
      "recipientAllowlist", "spendingLimits", "approvalThreshold"]) {
    const v = validateToolArguments("preflight_check",
      { destination: DEST, amount: "1", [key]: {} });
    assert.equal(v.valid, false, key);
    assert.ok(v.problems.some((p) => p.includes("host-only")), key);
  }
});

// --- Observability: logger + redaction ---------------------------------

test("logger: structured JSON, correlation id, reserved-field spoofing", () => {
  const lines = [];
  const logger = createLogger({ sink: lines, service: "test",
    now: () => Date.parse("2026-12-16T08:00:00Z") });
  const rec = logger.info("payment_checked", {
    correlationId: "corr-abc-1234", status: "GO",
    level: "error", event: "spoofed", timestamp: "1970-01-01",
    destination: DEST });
  assert.equal(lines.length, 1);
  const parsed = JSON.parse(lines[0]);
  assert.equal(parsed.level, "info");
  assert.equal(parsed.event, "payment_checked");
  assert.equal(parsed.timestamp, "2026-12-16T08:00:00.000Z");
  assert.equal(parsed.correlationId, "corr-abc-1234");
  assert.equal(parsed.destination, "GBRP...OX2H"); // masked by default
  assert.equal(rec.correlationId, "corr-abc-1234");
  // Child inherits correlation; invalid child id is replaced, not kept.
  const child = logger.child({ correlationId: "corr-abc-1234" });
  assert.equal(child.warn("x").correlationId, "corr-abc-1234");
  const badChild = logger.child({ correlationId: "bad id\ninjected" });
  assert.notEqual(badChild.warn("x").correlationId, "bad id\ninjected");
  assert.ok(sanitizeCorrelationId(badChild.warn("x").correlationId));
  assert.equal(sanitizeCorrelationId("short"), null);
  assert.ok(sanitizeCorrelationId(generateCorrelationId()));
});

test("redaction: secrets/memo never logged, addresses masked", () => {
  const lines = [];
  const logger = createLogger({ sink: lines });
  logger.error("boom", {
    secret: FAKE_SECRET, api_key: "sk-live-123", "Private-Key": "abc",
    nested: { accessToken: "tok", memo: "pay invoice 42 to mallory",
      note: `key is ${FAKE_SECRET} for ${DEST}` },
    authorization: "Bearer abcdefghijklmnop",
    jwt: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signaturepart",
    mnemonic: "legal winner thank year wave sausage worth useful legal winner thank yellow",
    memo: "top secret memo text",
  });
  const line = lines[0];
  for (const leaked of [FAKE_SECRET, "sk-live-123", "pay invoice 42",
      "top secret memo", "abcdefghijklmnop", "eyJhbGciOiJIUzI1NiJ9",
      "legal winner", DEST])
    assert.ok(!line.includes(leaked), `leaked: ${leaked}`);
  const parsed = JSON.parse(line);
  assert.equal(parsed.secret, "[REDACTED]");
  assert.ok(!("memo" in parsed) && !("memo" in parsed.nested));
  assert.ok(parsed.nested.note.includes("GBRP...OX2H"));
  // Opt-in full addresses still never un-redacts secrets.
  const full = redactForLog({ destination: DEST, secret: FAKE_SECRET },
    { includeFullAddresses: true });
  assert.equal(full.destination, DEST);
  assert.equal(full.secret, "[REDACTED]");
  // Redaction cannot be disabled anywhere.
  for (const make of [
    () => createLogger({ redact: false }),
    () => redactForLog({}, { disableRedaction: true }),
    () => createAuditTrail({ redactSecrets: false }),
    () => createMetricsRegistry({ disableRedaction: true }),
    () => createObservability({ redact: false }),
  ]) assert.throws(make, /cannot be disabled/);
  // Hostile values: cycles, BigInt, throwing getters, depth.
  const cyclic = { a: 1n }; cyclic.self = cyclic;
  Object.defineProperty(cyclic, "evil", { enumerable: true,
    get() { throw new Error(FAKE_SECRET); } });
  const safe = redactForLog(cyclic);
  assert.equal(safe.a, "1");
  assert.equal(safe.self, "[CIRCULAR]");
  assert.equal(safe.evil, "[UNREADABLE]");
  assert.equal(maskAddress(DEST), "GBRP...OX2H");
  assert.equal(maskAddress("hello"), "hello");
});

test("logger: level filter + sink failure never throws", () => {
  const lines = [];
  const logger = createLogger({ sink: lines, level: "warn" });
  assert.equal(logger.info("quiet"), null);
  assert.equal(lines.length, 0);
  logger.error("loud");
  assert.equal(lines.length, 1);
  assert.equal(logger.stats().filtered, 1);
  const broken = createLogger({ sink: () => { throw new Error("disk full"); } });
  assert.ok(broken.info("still returns record"));
  assert.equal(broken.stats().dropped, 1);
});

// --- Observability: metrics / health / audit ---------------------------

test("metrics: counters, label hygiene, cardinality cap, summaries", () => {
  const m = createMetricsRegistry({ maxSeries: 2 });
  assert.equal(m.inc("policy_decisions_total", { decision: "ALLOW" }), 1);
  m.inc("policy_decisions_total", { decision: "ALLOW" }, 2);
  m.inc("rest_requests_total", { route: "/health", destination: DEST });
  assert.equal(m.get("policy_decisions_total", { decision: "ALLOW" }), 3);
  const snap = m.snapshot();
  assert.ok(!JSON.stringify(snap).includes(DEST)); // label masked
  // Third series exceeds cap: dropped + counted, existing still work.
  assert.equal(m.inc("other_total"), null);
  assert.equal(m.snapshot().droppedSeries, 1);
  assert.equal(m.inc("policy_decisions_total", { decision: "ALLOW" }), 4);
  assert.throws(() => m.inc("policy_decisions_total", {}, -1), /positive/);
  assert.throws(() => m.inc("Bad Name"), /invalid metric name/);
  assert.throws(() => m.inc("x_total", { secret: "y" }), /secret/);
  assert.throws(() => m.inc("x_total", { memo: "y" }), /secret\/memo/);
  m.observe("rest_request_duration_ms", 10);
  m.observe("rest_request_duration_ms", 30);
  assert.deepEqual(m.snapshot().summaries.rest_request_duration_ms,
    { count: 2, sum: 40, min: 10, max: 30, mean: 20 });
});

test("health: ok/degraded/down, criticality, timeout, error redaction", async () => {
  const ok = createHealthChecker({ checks: { a: async () => true } });
  assert.equal((await ok.check()).status, "ok");
  assert.equal(ok.status().status, "ok");
  const degraded = createHealthChecker({ checks: {
    a: async () => true,
    b: { critical: false, run: async () => { throw new Error("down"); } },
  } });
  const d = await degraded.check();
  assert.equal(d.status, "degraded");
  assert.equal(d.checks.b.status, "down");
  const down = createHealthChecker({ timeoutMs: 20, checks: {
    slow: () => new Promise(() => {}),
    leaky: async () => { throw new Error(`fail ${FAKE_SECRET} ${DEST}`); },
  } });
  const dn = await down.check();
  assert.equal(dn.status, "down");
  assert.match(dn.checks.slow.error, /timed out/);
  assert.ok(!JSON.stringify(dn).includes(FAKE_SECRET));
  assert.ok(!JSON.stringify(dn).includes(DEST));
});

test("audit trail: privacy defaults + configurable retention", () => {
  let t = Date.parse("2026-12-16T08:00:00Z");
  const audit = createAuditTrail({ maxEntries: 3, retentionMs: 60000,
    now: () => t });
  audit.record({ type: "policy_decision", decision: "ALLOW",
    destination: DEST, memo: "do not store", secret: FAKE_SECRET });
  let entries = audit.list();
  assert.equal(entries.length, 1);
  assert.equal(entries[0].destination, "GBRP...OX2H");
  assert.ok(!("memo" in entries[0]));
  assert.equal(entries[0].secret, "[REDACTED]");
  assert.ok(!audit.exportJsonLines().includes(FAKE_SECRET));
  // list() returns copies: mutating them cannot rewrite history.
  entries[0].decision = "DENY";
  assert.equal(audit.list()[0].decision, "ALLOW");
  // Time retention expires old entries.
  t += 61000;
  assert.equal(audit.list().length, 0);
  assert.equal(audit.stats().prunedExpired, 1);
  // Count retention + runtime reconfiguration.
  for (let i = 0; i < 5; i++) audit.record({ type: "e", i });
  assert.equal(audit.list().length, 3);
  audit.setRetention({ maxEntries: 2, retentionMs: null });
  assert.equal(audit.list().length, 2);
  assert.equal(audit.list({ type: "e" }).length, 2);
  assert.equal(audit.list({ type: "nope" }).length, 0);
  assert.throws(() => audit.record({}), /type/);
  assert.throws(() => audit.setRetention({ maxEntries: 0 }), /positive/);
});

test("observability bundle: policy decision -> metrics+audit+log, no leaks", () => {
  const lines = [];
  const obs = createObservability({ sink: lines });
  const pol = basePolicy();
  const deny = evaluateAgentPolicy(pol, intent({ amount: "101" }), state());
  const entry = obs.logPolicyDecision(deny,
    { correlationId: "corr-bundle-99" });
  assert.equal(entry.decision, "DENY");
  assert.equal(entry.destination, "GBRP...OX2H");
  assert.equal(obs.metrics.get("policy_decisions_total",
    { decision: "DENY" }), 1);
  assert.equal(obs.metrics.get("policy_reason_total",
    { decision: "DENY", reason: "per_transaction_limit_exceeded" }), 1);
  assert.equal(obs.audit.list({ type: "policy_decision" }).length, 1);
  assert.ok(lines.some((l) => l.includes("corr-bundle-99")));
  assert.ok(!lines.join("\n").includes(DEST));
  // Garbage decision records as DENY, never ALLOW.
  assert.equal(obs.logPolicyDecision(null).decision, "DENY");
  assert.equal(obs.snapshot().health.status, "ok");
});

// --- REST integration ---------------------------------------------------

test("REST observability: correlation header, health summary, bounded labels", async () => {
  const lines = [];
  const obs = createObservability({ sink: lines });
  const server = createRestServer({ observability: obs });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const health = await fetch(`${base}/health`,
      { headers: { "x-correlation-id": "corr-rest-12345" } });
    assert.equal(health.headers.get("x-correlation-id"), "corr-rest-12345");
    const healthBody = await health.json();
    assert.equal(healthBody.ok, true);
    assert.equal(healthBody.observability.status, "ok");
    // Invalid inbound correlation id is replaced, not echoed.
    const bad = await fetch(`${base}/health`,
      { headers: { "x-correlation-id": "x" } });
    assert.notEqual(bad.headers.get("x-correlation-id"), "x");
    assert.ok(sanitizeCorrelationId(bad.headers.get("x-correlation-id")));
    await bad.json();
    const classify = await fetch(`${base}/v1/failure-classify`, {
      method: "POST", headers: { "content-type": "application/json",
        "x-correlation-id": "corr-rest-67890" },
      body: JSON.stringify({ code: "tx_bad_seq", memo: "never logged" }),
    });
    assert.equal(classify.status, 200);
    await classify.json();
    const missing = await fetch(`${base}/attacker-controlled-path-${DEST}`);
    assert.equal(missing.status, 404);
    await missing.json();
    // Metrics: bounded route labels only, no attacker path/address.
    const snap = obs.metrics.snapshot();
    assert.ok(snap.counters.some((c) => c.name === "rest_requests_total" &&
      c.labels.route === "/v1/failure-classify" && c.labels.status === "2xx"));
    assert.ok(snap.counters.some((c) => c.labels.route === "unknown"));
    assert.ok(!JSON.stringify(snap).includes(DEST));
    assert.ok(!lines.join("\n").includes("never logged"));
    assert.ok(lines.some((l) => l.includes("corr-rest-67890") &&
      l.includes("rest_request")));
    const schema = await (await fetch(`${base}/v1/schema`)).json();
    assert.equal(schema.observability.enabled, true);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test("reason codes are a stable frozen vocabulary", () => {
  assert.ok(Object.isFrozen(POLICY_REASON_CODES));
  assert.equal(POLICY_REASON_CODES.DAILY_LIMIT_EXCEEDED, "daily_limit_exceeded");
  assert.equal(POLICY_REASON_CODES.APPROVAL_REQUIRED, "approval_required");
});
