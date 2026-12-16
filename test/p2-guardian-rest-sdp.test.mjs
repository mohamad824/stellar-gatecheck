import { test } from "node:test";
import assert from "node:assert/strict";
import { validateToolArguments, createRateLimiter, guardianDiagnosis,
  authorizeTool, TOOL_POLICY } from "../src/guardian.js";
import { createRestServer, REST_SCHEMA } from "../src/rest.js";
import { runSdpWorkflow, parseSdpCsv } from "../src/sdp.js";

const DEST = "GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH";

test("P2 guardian: read-only default, argument validation, limits", () => {
  for (const [name, policy] of Object.entries(TOOL_POLICY))
    assert.ok(["read_only", "creates_proposal_requires_human_approval",
      "requires_human_approval_record"].includes(policy), name);
  assert.equal(authorizeTool("batch_optimize").policy, "read_only");
  assert.equal(authorizeTool("diagnose_payment").policy, "read_only");
  assert.equal(authorizeTool("preflight_signing_handoff", {}).allowed, false);
  assert.equal(validateToolArguments("preflight_check",
    { destination: DEST, amount: "1", network: "mainnet" }).valid, true);
  assert.equal(validateToolArguments("preflight_check",
    { destination: DEST, amount: "1", network: "https://evil.example" }).valid, false);
  assert.equal(validateToolArguments("preflight_batch",
    { payments: Array(501).fill({ destination: DEST, amount: "1" }) }).valid, false);
  assert.equal(validateToolArguments("preflight_batch",
    { payments: [{ destination: DEST }] }).valid, false);
  assert.equal(validateToolArguments("preflight_check",
    { destination: DEST, amount: "1", secretKey: "S..." }).valid, false);
  assert.equal(validateToolArguments("claimable_audit",
    { address: DEST, limit: 9999 }).valid, false);
  assert.equal(validateToolArguments("preflight_confirm",
    { txHash: "xyz" }).valid, false);
  assert.equal(validateToolArguments("nope_tool", {}).valid, false);
});

test("P2 guardian: rate limiter + diagnosis has no fund control", () => {
  let t = 1000000;
  const rl = createRateLimiter({ maxPerMinute: 2, now: () => t });
  assert.equal(rl.check("a").allowed, true);
  assert.equal(rl.check("a").allowed, true);
  assert.equal(rl.check("a").allowed, false);
  assert.equal(rl.check("b").allowed, true);
  t += 61000;
  assert.equal(rl.check("a").allowed, true);
  const d = guardianDiagnosis(
    { status: "WILL_FAIL", findings: [{ severity: "fail", code: "op_no_trust",
        message: "m", fix: "f" }], provenance: { ledgerSequence: 1 } },
    { status: "BLOCKED_ON_RECIPIENT", steps: [{ kind: "change_trust",
        signerRole: "recipient", title: "Open" }] }, { simulated: true });
  assert.match(d.fundControl, /none/);
  assert.match(d.nextStep, /Human reviews/);
});

async function withServer(opts, fn) {
  const srv = createRestServer(opts);
  await new Promise((r) => srv.listen(0, r));
  try { await fn(`http://127.0.0.1:${srv.address().port}`); }
  finally { srv.close(); }
}
const post = (base, path, body) => fetch(base + path, { method: "POST",
  headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

test("P2 REST: schema endpoint, validation, error codes, compat shapes", async () => {
  await withServer({}, async (base) => {
    const schemaRes = await fetch(base + "/v1/schema");
    assert.equal(schemaRes.headers.get("x-preflight-schema"), REST_SCHEMA);
    const schema = await schemaRes.json();
    assert.ok(schema.routes.some((r) => r.path === "/v1/batch-optimize"));
    const badJson = await fetch(base + "/v1/check", { method: "POST", body: "{nope" });
    assert.equal(badJson.status, 400);
    assert.equal((await badJson.json()).code, "invalid_json");
    const missing = await post(base, "/v1/check", { destination: DEST });
    assert.equal(missing.status, 400);
    const secret = await post(base, "/v1/check",
      { destination: DEST, amount: "1", secretKey: "S" });
    assert.equal(secret.status, 400);
    assert.equal((await secret.json()).code, "invalid_arguments");
    const classify = await post(base, "/v1/failure-classify", { code: "op_no_trust" });
    assert.equal((await classify.json()).responsibleParty, "recipient");
    const parsed = await post(base, "/v1/failure-classify",
      { extras: { result_codes: { transaction: "tx_failed", operations: ["op_line_full"] } } });
    assert.equal((await parsed.json()).classifications[0].code, "op_line_full");
    const nf = await fetch(base + "/nope");
    assert.equal(nf.status, 404);
    assert.ok((await nf.json()).routes.includes("/v1/check"));
  });
});

test("P2 REST: rate limit returns 429 with retry-after", async () => {
  await withServer({ maxPerMinute: 1 }, async (base) => {
    const first = await post(base, "/v1/failure-classify", { code: "op_no_trust" });
    assert.equal(first.status, 200);
    const second = await post(base, "/v1/failure-classify", { code: "op_no_trust" });
    assert.equal(second.status, 429);
    assert.ok(second.headers.get("retry-after"));
    assert.equal((await second.json()).code, "rate_limited");
  });
});

test("P2 SDP workflow: batch->analysis->repair->review->revalidation", async () => {
  const rows = parseSdpCsv(
    `id,amount,walletAddress\n1,10,${DEST}\n2,5,\n`);
  const goResult = (payment) => ({ status: "GO", findings: [],
    checkedAt: new Date().toISOString(),
    input: { destination: payment.destination, amount: payment.amount,
      assetCode: payment.assetCode || "XLM",
      assetIssuer: payment.assetIssuer || "", source: payment.source || "" },
    provenance: { ledgerSequence: 7, checkedAt: new Date().toISOString(),
      network: "mainnet" } });
  let calls = 0;
  const held = await runSdpWorkflow({ rows, asset: { assetCode: "XLM" },
    preflightFn: async (payments) => { calls++; return payments.map(goResult); },
    buildRepairFn: () => ({ plans: [], groupedBySigner: {} }) });
  assert.equal(held.finalDecision, "HOLD_AWAITING_REVIEW");
  assert.equal(held.revalidated, false);
  assert.equal(calls, 1);
  const approved = await runSdpWorkflow({ rows, asset: { assetCode: "XLM" },
    policyName: "balanced",
    preflightFn: async (payments) => payments.map(goResult),
    buildRepairFn: () => ({ plans: [], groupedBySigner: { recipient: [{}] } }),
    reviewFn: async (state) => { assert.equal(state.stage, "review");
      return { approved: true, reviewer: "operator-1" }; } });
  assert.equal(approved.revalidated, true);
  assert.equal(approved.stage, "decision");
  assert.equal(approved.finalDecision, "ALLOW_READY_WITH_WARNINGS");
  assert.match(approved.manifestCsv, /walletAddress/);
  assert.match(approved.endorsement, /not an official SDF plugin/);
});
