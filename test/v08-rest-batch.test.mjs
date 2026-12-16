import { VERSION } from "../src/version.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRestServer, REST_SCHEMA, REST_DEFAULT_HOST,
  REST_DEFAULT_VERSION } from "../src/rest.js";
import { simulateBatch, optimizeBatch, batchOptimizerCsv,
  batchManifest } from "../src/batch-optimizer.js";
import { PROVIDER_CAPABILITIES, RpcProvider } from "../src/provider.js";
import { KNOWN_ISSUERS } from "../src/core.js";

const SRC = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const DEST = "GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH";
const ISSUER = KNOWN_ISSUERS.USDC.issuer;
const OTHER = KNOWN_ISSUERS.EURC.issuer;

// ---------- REST provider injection (P3) ----------
function mockProvider(kind = "horizon", network = "mainnet", extra = {}) {
  const tl = (balance, limit) => ({ asset_type: "credit_alphanum4",
    asset_code: "USDC", asset_issuer: ISSUER, balance, limit,
    buying_liabilities: "0.0000000", selling_liabilities: "0.0000000", is_authorized: true });
  const native = (balance) => ({ asset_type: "native", balance,
    buying_liabilities: "0.0000000", selling_liabilities: "0.0000000" });
  const accounts = {
    [DEST]: { id: DEST, sequence: "1", subentry_count: 1, num_sponsoring: 0,
      num_sponsored: 0, flags: { auth_required: false, auth_revocable: false, auth_immutable: false, auth_clawback_enabled: false }, data: {}, home_domain: "example.com",
      balances: [native("10.0000000"), tl("0.0000000", "12.0000000")] },
    [SRC]: { id: SRC, sequence: "1", subentry_count: 1, num_sponsoring: 0,
      num_sponsored: 0, flags: { auth_required: false, auth_revocable: false, auth_immutable: false, auth_clawback_enabled: false }, data: {},
      balances: [native("100.0000000"), tl("100.0000000", "1000.0000000")] },
    [ISSUER]: { id: ISSUER, sequence: "1", subentry_count: 0,
      flags: { auth_required: false, auth_revocable: false, auth_immutable: false, auth_clawback_enabled: false }, data: {}, home_domain: "circle.com", balances: [native("100.0000000")] },
  };
  const p = { kind, network, base: `mock://${kind}/${network}`,
    capabilities: PROVIDER_CAPABILITIES[kind], calls: [],
    async getAccount(id) { p.calls.push(["getAccount", id]);
      return accounts[id] ? structuredClone(accounts[id]) : null; },
    async getLatestLedger() { return { sequence: 123,
      closedAt: new Date().toISOString(), baseReserveInStroops: 5000000 }; },
    async getBaseReserveStroops() { return 5000000; },
    async getFeeEstimate() { return { modeStroops: 100, p90Stroops: 200,
      modeXlm: "0.0000100", p90Xlm: "0.0000200", source: `mock ${kind} fee` }; },
    async getAssetStats() { p.calls.push(["getAssetStats"]);
      return { accounts: { authorized: 10, unauthorized: 1 },
        balances: { authorized: "1000" }, flags: {} }; },
    async listAssetsByCode() { p.calls.push(["listAssetsByCode"]); return [{}]; },
    describeSource: () => `mock ${kind} ${network}`, ...extra };
  return p;
}
async function withServer(opts, fn) {
  const srv = createRestServer(opts);
  await new Promise((r) => srv.listen(0, r));
  try { await fn(`http://127.0.0.1:${srv.address().port}`, srv); }
  finally { srv.close(); }
}
const post = async (base, path, body) => {
  const res = await fetch(base + path, { method: "POST",
    headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, headers: res.headers, json: await res.json() };
};
const CHECK = { destination: DEST, amount: "5", assetCode: "USDC",
  assetIssuer: ISSUER, source: SRC };

test("v08 REST: defaults loopback bind, version = src/version.js, rest@1 schema + providers", async () => {
  assert.equal(REST_DEFAULT_HOST, "127.0.0.1");
  assert.equal(REST_DEFAULT_VERSION, VERSION);
  await withServer({ provider: mockProvider() }, async (base, srv) => {
    assert.equal(srv.address().address, "127.0.0.1"); // listen(port, cb) still loopback
    const health = await (await fetch(base + "/health")).json();
    assert.equal(health.version, VERSION); assert.equal(health.schema, REST_SCHEMA);
    const schemaRes = await fetch(base + "/v1/schema");
    assert.equal(schemaRes.headers.get("x-gatecheck-schema"), REST_SCHEMA);
    const schema = await schemaRes.json();
    assert.equal(schema.schema, "stellar-gatecheck/rest@1");
    assert.deepEqual(schema.routes.map((r) => r.path),
      ["/health", "/v1/schema", "/v1/check", "/v1/repair", "/v1/batch",
       "/v1/batch-optimize", "/v1/asset", "/v1/failure-classify",
       "/v1/validate-xdr", "/v1/verify-receipt"]);
    assert.deepEqual(schema.providers.supported, ["horizon", "rpc"]);
    assert.equal(schema.providers.capabilityUnavailable.status, 501);
    assert.equal(schema.providers.capabilities.rpc.assetStats, false);
    assert.equal(schema.bind.host, "127.0.0.1");
  });
  await withServer({ host: "127.0.0.1", version: "9.9.9" }, async (base) => {
    assert.equal((await (await fetch(base + "/health")).json()).version, "9.9.9");
  });
});

test("v08 REST: opts.provider injected; body provider selection honoured/refused", async () => {
  const rpc = mockProvider("rpc");
  await withServer({ provider: rpc }, async (base) => {
    const ok = await post(base, "/v1/check", { ...CHECK, provider: "rpc" });
    assert.equal(ok.status, 200); assert.equal(ok.json.status, "GO");
    assert.equal(ok.json.provenance.provider, "rpc"); // success shape unchanged
    const wrong = await post(base, "/v1/check", { ...CHECK, provider: "horizon" });
    assert.equal(wrong.status, 501);
    assert.equal(wrong.json.code, "capability_unavailable");
    assert.equal(wrong.json.provider, "horizon");
    assert.equal(wrong.json.schema, REST_SCHEMA);
    const bad = await post(base, "/v1/check", { ...CHECK, provider: "soroban" });
    assert.equal(bad.status, 400); assert.equal(bad.json.code, "invalid_provider");
    // Non-ledger route does not need (or fail on) the provider.
    const cls = await post(base, "/v1/failure-classify",
      { code: "op_no_trust", provider: "rpc" });
    assert.equal(cls.status, 200);
  });
});

test("v08 REST: asset holder stats on RPC -> 501 capability_unavailable, no partial data", async () => {
  const rpc = mockProvider("rpc");
  await withServer({ provider: rpc }, async (base) => {
    const r = await post(base, "/v1/asset",
      { assetCode: "USDC", assetIssuer: ISSUER, provider: "rpc" });
    assert.equal(r.status, 501);
    assert.equal(r.json.code, "capability_unavailable");
    assert.deepEqual(r.json.capabilities, ["assetStats", "assetIssuersByCode"]);
    assert.equal(r.json.route, "/v1/asset");
    assert.equal("identity" in r.json, false);
    assert.equal(rpc.calls.some((c) => c[0] === "getAssetStats"), false);
    // Native XLM identity needs no holder stats: still served on RPC.
    const native = await post(base, "/v1/asset", { assetCode: "XLM", provider: "rpc" });
    assert.equal(native.status, 200);
    assert.equal(native.json.identity.verdict, "NATIVE_XLM");
  });
  await withServer({ provider: mockProvider("horizon") }, async (base) => {
    const r = await post(base, "/v1/asset",
      { assetCode: "USDC", assetIssuer: ISSUER, provider: "horizon" });
    assert.equal(r.status, 200);
    assert.equal(r.json.assetStats.accountsAuthorized, 10);
    assert.equal(r.json.provenance.provider, "horizon");
  });
});

test("v08 REST: providerFactory(network, requestedKind) per request", async () => {
  const calls = [];
  await withServer({ providerFactory: async (network, kind) => {
    calls.push([network, kind]); return mockProvider(kind || "horizon", network);
  } }, async (base) => {
    const r = await post(base, "/v1/check",
      { ...CHECK, network: "testnet", provider: "rpc" });
    assert.equal(r.status, 200);
    assert.equal(r.json.provenance.provider, "rpc");
    assert.equal(r.json.provenance.network, "testnet");
    const asset = await post(base, "/v1/asset",
      { assetCode: "USDC", assetIssuer: ISSUER, provider: "rpc" });
    assert.equal(asset.status, 501); // factory rpc still lacks asset stats
    assert.deepEqual(calls, [["testnet", "rpc"], ["mainnet", "rpc"]]);
  });
  // Factory returning the wrong kind is refused, never silently served.
  await withServer({ providerFactory: (network) => mockProvider("horizon", network) },
    async (base) => {
      const r = await post(base, "/v1/check", { ...CHECK, provider: "rpc" });
      assert.equal(r.status, 501); assert.equal(r.json.code, "capability_unavailable");
    });
  // Factory returning nothing is explicit too.
  await withServer({ providerFactory: () => null }, async (base) => {
    const r = await post(base, "/v1/check", CHECK);
    assert.equal(r.status, 501); assert.equal(r.json.code, "capability_unavailable");
  });
});

test("v08 REST: network mismatch, legacy client, unconfigured RpcProvider, custom provider", async () => {
  await withServer({ provider: mockProvider("horizon", "mainnet") }, async (base) => {
    const r = await post(base, "/v1/check", { ...CHECK, network: "testnet" });
    assert.equal(r.status, 400); assert.equal(r.json.code, "provider_network_mismatch");
  });
  const legacy = mockProvider("horizon"); delete legacy.kind; delete legacy.capabilities;
  await withServer({ client: legacy }, async (base) => {
    assert.equal((await post(base, "/v1/check", CHECK)).status, 200);
    const rpc = await post(base, "/v1/check", { ...CHECK, provider: "rpc" });
    assert.equal(rpc.status, 501); // legacy client is not an RPC provider
  });
  await withServer({ provider: new RpcProvider("mainnet") }, async (base) => {
    const r = await post(base, "/v1/check", { ...CHECK, provider: "rpc" });
    assert.equal(r.status, 501); assert.equal(r.json.code, "capability_unavailable");
    assert.match(r.json.error, /no injected/);
  });
  const bare = mockProvider("horizon"); delete bare.capabilities;
  delete bare.getAssetStats; delete bare.listAssetsByCode;
  await withServer({ provider: bare }, async (base) => {
    const r = await post(base, "/v1/asset", { assetCode: "USDC", assetIssuer: ISSUER });
    assert.equal(r.status, 501);
    assert.deepEqual(r.json.capabilities, ["assetStats", "assetIssuersByCode"]);
  });
});

test("v08 REST: batch-optimize carries sequential simulation", async () => {
  await withServer({ provider: mockProvider() }, async (base) => {
    const payments = ["a", "b", "c"].map((memo) => ({ ...CHECK, memo }));
    const r = await post(base, "/v1/batch-optimize", { payments });
    assert.equal(r.status, 200);
    assert.equal(r.json.schema, "stellar-gatecheck/batch-optimizer@1");
    assert.deepEqual(r.json.simulation.rows.map((x) => x.outcome),
      ["expected_success", "expected_success", "will_fail"]); // trustline cap 12
    assert.match(r.json.simulation.ordering.statement, /does not change aggregate/);
  });
});

// ---------- Batch sequential simulation (P4) ----------
function simRow(amount, o = {}) {
  const native = o.native || false;
  const srcBal = o.srcBal ?? "100", destBal = o.destBal ?? "0";
  const destLimit = o.destLimit ?? "1000", srcNative = o.srcNative ?? "100";
  const tl = (balance, limit) => ({ asset_code: "USDC", asset_issuer: ISSUER,
    balance, limit, buying_liabilities: "0.0000000", selling_liabilities: "0.0000000",
    is_authorized: true });
  const nat = (balance) => ({ asset_type: "native", balance,
    buying_liabilities: "0.0000000", selling_liabilities: "0.0000000" });
  const r = { status: o.status || "GO",
    input: { source: o.source === undefined ? SRC : o.source,
      destination: o.destination || DEST, amount,
      assetCode: native ? "XLM" : "USDC", assetIssuer: native ? "" : ISSUER,
      memo: o.memo || "", ...(o.idempotencyKey ? { idempotencyKey: o.idempotencyKey } : {}) },
    findings: o.findings || [],
    feeEstimate: { modeStroops: o.feeMode ?? 100, p90Stroops: o.feeP90 ?? 100 },
    context: { baseReserveStroops: o.baseReserveStroops === undefined ? 5000000 : o.baseReserveStroops,
      feeStroops: 100,
      account: { subentry_count: 0, balances: native ? [nat("10")] : [nat("10"), tl(destBal, destLimit)] },
      sourceAccount: { subentry_count: 0,
        balances: o.noNativeBalance ? [tl(srcBal, "1000")]
          : native ? [nat(srcNative)] : [nat(srcNative), tl(srcBal, "1000")] } } };
  if (o.noFee) { delete r.feeEstimate; delete r.context.feeStroops; }
  if (o.noContext) delete r.context;
  return r;
}
const outcomes = (sim) => sim.rows.map((r) => r.outcome);

test("v08 sim: shared sender balance exhausted mid-batch -> later will_fail", () => {
  const sim = simulateBatch([simRow("5", { srcBal: "12" }),
    simRow("5", { srcBal: "12" }), simRow("5", { srcBal: "12" })]);
  assert.deepEqual(outcomes(sim), ["expected_success", "expected_success", "will_fail"]);
  assert.ok(sim.rows[2].codes.includes("aggregate_op_underfunded"));
  assert.equal(sim.rows[1].poolsAfter.sender.spendableMin, "2.0000000");
  assert.equal(sim.rows[2].consumes.applied, false);
  assert.equal(sim.summary.firstWillFailRow, 3);
  assert.equal(sim.pools.find((p) => p.account === SRC && p.assetCode === "USDC")
    .exhaustedAtRow, 3);
});

test("v08 sim: shared recipient trustline capacity filled mid-batch", () => {
  const sim = simulateBatch([1, 2, 3].map(() => simRow("5", { destLimit: "12" })));
  assert.deepEqual(outcomes(sim), ["expected_success", "expected_success", "will_fail"]);
  assert.ok(sim.rows[2].codes.includes("aggregate_op_line_full"));
  assert.equal(sim.rows[1].poolsAfter.recipient.headroomMin, "2.0000000");
});

test("v08 sim: uncertain row poisons shared pools for dependent rows", () => {
  const sim = simulateBatch([simRow("5", { srcBal: "12" }),
    simRow("5", { srcBal: "12", status: "RISKY" }), simRow("5", { srcBal: "12" })]);
  assert.deepEqual(outcomes(sim), ["expected_success", "uncertain", "uncertain"]);
  assert.ok(sim.rows[1].codes.includes("original_risky"));
  assert.ok(sim.rows[2].codes.includes("sender_capacity_uncertain"));
  assert.equal(sim.rows[1].consumes.applied, "unknown");
  assert.equal(sim.rows[1].poolsAfter.sender.spendableMin, "2.0000000");
  assert.equal(sim.rows[1].poolsAfter.sender.spendableMax, "7.0000000");
});

test("v08 sim: fee unknown -> uncertain, total null, fee payer bound widened", () => {
  const sim = simulateBatch([simRow("5", { noFee: true }), simRow("5")]);
  assert.deepEqual(outcomes(sim), ["uncertain", "uncertain"]);
  assert.ok(sim.rows[0].codes.includes("fee_unknown"));
  assert.equal(sim.feeModel.totalModeFeeStroops, null);
  assert.deepEqual(sim.feeModel.feeUnknownRows, [1]);
  assert.equal(sim.feeModel.knownRowsModeFeeStroops, "100");
  // Caller-supplied fee data (not an invented default) resolves it.
  const withFee = simulateBatch([simRow("5", { noFee: true })], [],
    { feeStroopsPerRow: 100 });
  assert.deepEqual(outcomes(withFee), ["expected_success"]);
  assert.equal(withFee.feeModel.totalModeFeeStroops, "100");
});

test("v08 sim: native fee/reserve model from result data only", () => {
  // spendable = 10.0000150 - 1.0 reserve = 9.0000150; amount 9 + mode
  // fee 0.0000100 fits, amount + p90 0.0000200 does not -> uncertain.
  const tight = simulateBatch([simRow("9", { native: true,
    srcNative: "10.0000150", feeMode: 100, feeP90: 200 })]);
  assert.deepEqual(outcomes(tight), ["uncertain"]);
  assert.ok(tight.rows[0].codes.includes("fee_headroom_uncertain"));
  const ok = simulateBatch([simRow("9", { native: true, srcNative: "11" })]);
  assert.deepEqual(outcomes(ok), ["expected_success"]);
  assert.equal(ok.rows[0].poolsAfter.sender.spendableMin, "0.9999900");
  assert.equal(ok.rows[0].consumes.feeStroops, "100");
  const noReserve = simulateBatch([simRow("1", { native: true,
    baseReserveStroops: null })]);
  assert.deepEqual(outcomes(noReserve), ["uncertain"]);
  assert.ok(noReserve.rows[0].codes.includes("reserve_unknown"));
  assert.deepEqual(noReserve.reserveModel.reserveUnknownRows, [1]);
  // Non-native row whose fee-payer native balance was never read.
  const noNative = simulateBatch([simRow("5", { noNativeBalance: true })]);
  assert.deepEqual(outcomes(noNative), ["uncertain"]);
  assert.ok(noNative.rows[0].codes.includes("fee_headroom_uncertain"));
});

test("v08 sim: duplicates warn, idempotency key repeats/conflicts uncertain", () => {
  const dup = simulateBatch([simRow("5"), simRow("5.0")]);
  assert.deepEqual(outcomes(dup), ["expected_success", "expected_success"]);
  assert.ok(dup.rows[0].codes.includes("duplicate_payment"));
  assert.equal(dup.duplicates.length, 1);
  const idem = simulateBatch([simRow("5", { idempotencyKey: "k-1", memo: "a", srcBal: "12" }),
    simRow("5", { idempotencyKey: "k-1", memo: "a", srcBal: "12" }),
    simRow("5", { memo: "b", srcBal: "12" })]);
  assert.deepEqual(outcomes(idem), ["expected_success", "uncertain", "uncertain"]);
  assert.ok(idem.rows[1].codes.includes("duplicate_idempotency_key"));
  assert.deepEqual(idem.idempotency.duplicateKeys, [{ key: "k-1", rows: [1, 2] }]);
  const conflict = simulateBatch([simRow("5", { idempotencyKey: "k-2" }),
    simRow("6", { idempotencyKey: "k-2" })]);
  assert.equal(conflict.rows[1].outcome, "uncertain");
  assert.ok(conflict.rows[1].codes.includes("idempotency_key_conflict"));
});

test("v08 sim: ordering changes which row fails, never aggregate capacity", () => {
  const rows = [simRow("10", { srcBal: "12", memo: "a" }),
    simRow("5", { srcBal: "12", memo: "b" }), simRow("5", { srcBal: "12", memo: "c" })];
  assert.deepEqual(outcomes(simulateBatch(rows)),
    ["expected_success", "will_fail", "will_fail"]);
  const reordered = simulateBatch(rows, [], { order: [2, 3, 1] });
  assert.deepEqual(outcomes(reordered), ["will_fail", "expected_success", "expected_success"]);
  assert.deepEqual(reordered.executionOrder, [2, 3, 1]);
  assert.match(reordered.ordering.statement, /does not change aggregate capacity/);
  assert.throws(() => simulateBatch(rows, [], { order: [1, 1, 2] }), TypeError);
  assert.throws(() => simulateBatch(rows, [], { order: [1, 2] }), TypeError);
});

test("v08 sim: circular credit, self-transfer, issuer source", () => {
  // B starts with 0 USDC; row 1 credits B, so row 2 (B -> A) is funded.
  const circular = simulateBatch([
    simRow("5", { srcBal: "5", destBal: "0", destLimit: "100" }),
    simRow("5", { source: DEST, destination: SRC, srcBal: "0",
      destBal: "5", destLimit: "100" })]);
  assert.deepEqual(outcomes(circular), ["expected_success", "expected_success"]);
  const self = simulateBatch([simRow("5", { destination: SRC, srcBal: "5", destBal: "5" })]);
  assert.deepEqual(outcomes(self), ["expected_success"]);
  assert.ok(self.rows[0].codes.includes("self_transfer"));
  assert.equal(self.rows[0].poolsAfter.sender.spendableMin, "5.0000000");
  const issuer = simulateBatch([simRow("500", { source: ISSUER,
    noNativeBalance: false, srcBal: "0", destLimit: "1000" })]);
  assert.deepEqual(outcomes(issuer), ["expected_success"]); // issuing, not capped
});

test("v08 sim: conflicting snapshots widen bounds; unknown context uncertain", () => {
  const conflict = simulateBatch([simRow("5", { srcBal: "100", memo: "a" }),
    simRow("5", { srcBal: "6", memo: "b" })]);
  assert.deepEqual(outcomes(conflict), ["expected_success", "uncertain"]);
  assert.ok(conflict.rows[1].codes.includes("snapshot_conflict"));
  assert.ok(conflict.rows[1].codes.includes("sender_capacity_uncertain"));
  const unknown = simulateBatch([simRow("5", { source: "", noContext: true })]);
  assert.deepEqual(outcomes(unknown), ["uncertain"]);
  assert.ok(unknown.rows[0].codes.includes("source_unknown"));
  assert.ok(unknown.rows[0].codes.includes("recipient_capacity_uncertain"));
  const error = simulateBatch([simRow("5", { status: "ERROR" })]);
  assert.deepEqual(outcomes(error), ["uncertain"]);
  assert.ok(error.rows[0].codes.includes("original_error"));
});

test("v08 sim: will_fail consumes nothing; invalid/huge amounts will_fail", () => {
  const sim = simulateBatch([
    simRow("10", { srcBal: "12", status: "WILL_FAIL",
      findings: [{ severity: "fail", code: "op_no_trust" }] }),
    simRow("10", { srcBal: "12", memo: "b" })]);
  assert.deepEqual(outcomes(sim), ["will_fail", "expected_success"]);
  assert.equal(sim.rows[0].consumes.feeStroops, "0");
  for (const amount of ["0", "5.00000001", "-5", "1e3"])
    assert.equal(simulateBatch([simRow(amount)]).rows[0].outcome, "will_fail", amount);
  const huge = simulateBatch([simRow("999999999", { srcBal: "100" })]);
  assert.equal(huge.rows[0].outcome, "will_fail");
  assert.ok(huge.rows[0].codes.includes("aggregate_op_underfunded"));
});

test("v08 sim: repair reserve locks deduped, unknown stays null, opt-in charging", () => {
  const plans = [
    { steps: [{ kind: "change_trust", signer: DEST, signerRole: "recipient",
        reserveLockedXlm: "0.5000000", idempotencyKey: "k1" },
      { kind: "create_account", signer: SRC, signerRole: "sender",
        reserveLockedXlm: null, idempotencyKey: "k2" }] },
    { steps: [{ kind: "change_trust", signer: DEST, signerRole: "recipient",
        reserveLockedXlm: "0.5000000", idempotencyKey: "k1" }] }];
  const sim = simulateBatch([simRow("5"), simRow("5", { memo: "b" })], plans);
  assert.equal(sim.reserveModel.repairSteps.length, 2); // k1 deduped
  assert.equal(sim.reserveModel.totalReserveLockedXlm, null);
  assert.equal(sim.reserveModel.stepsWithUnknownReserve, 1);
  assert.equal(sim.reserveModel.appliedToSimulation, false);
  const applied = simulateBatch([simRow("5")], plans,
    { applyRepairReserveLocks: true });
  assert.equal(applied.reserveModel.appliedToSimulation, true);
  assert.ok(applied.simulationUncertainty.some((x) => /unreadable/.test(x)));
  // Known lock charged to the signer can itself exhaust native spendable.
  const lock = [{ steps: [{ kind: "change_trust", signer: SRC,
    signerRole: "sender", reserveLockedXlm: "9.5000000", idempotencyKey: "k9" }] }];
  const nativeRow = [simRow("1", { native: true, srcNative: "11" })];
  assert.deepEqual(outcomes(simulateBatch(nativeRow, lock)), ["expected_success"]);
  assert.deepEqual(outcomes(simulateBatch(nativeRow, lock,
    { applyRepairReserveLocks: true })), ["will_fail"]);
});

test("v08 optimizer: simulation integrated into report, manifest, CSV", () => {
  const rows = [simRow("5", { destLimit: "12" }), simRow("5", { destLimit: "12" }),
    simRow("5", { destLimit: "12" })];
  rows.forEach((r) => { r.provenance = { ledgerSequence: 42,
    checkedAt: "2026-12-16T00:00:00Z" }; });
  const opt = optimizeBatch(rows, rows.map(() => ({ steps: [] })));
  assert.equal(opt.schema, "stellar-gatecheck/batch-optimizer@1");
  assert.deepEqual(opt.rows.map((r) => r.batchSimulation.outcome),
    ["expected_success", "expected_success", "will_fail"]);
  assert.equal(opt.simulation.summary.will_fail, 1);
  assert.match(opt.limitations.join(" "), /does not change aggregate capacity/);
  const manifest = batchManifest(opt);
  assert.equal(manifest.simulation.summary.rows, 3);
  assert.equal(manifest.rows[2].batchSimulationOutcome, "will_fail");
  const csv = batchOptimizerCsv(opt);
  assert.match(csv.split("\n")[0], /batch_simulation_outcome,batch_simulation_codes$/);
  assert.match(csv, /,will_fail,/); // csvEscape quotes only when needed
  assert.equal(OTHER.length, 56); // fixture sanity
});
