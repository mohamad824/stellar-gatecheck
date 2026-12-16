// Cross-call spending reservations (src/spending-reservations.js +
// guardian policy gate + MCP policy tools). Adversarial focus:
// splitting one payment across separate propose calls to bypass
// the daily limit, handoff without/with a mismatched/expired/
// replayed reservation, store failure fail-closed, and the model
// trying to loosen limits or release reservations via tool args.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, openSync, closeSync, fstatSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMcpPolicyGate, validateToolArguments, authorizeTool }
  from "../src/guardian.js";
import { createMemorySpendingReservationStore,
  createFileSpendingReservationStore } from "../src/spending-reservations.js";

const DEST = "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H";
const OTHER = "GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH";
const WINDOW = "2026-12-16";
const policy = {
  id: "reserve-test", network: "mainnet",
  recipientAllowlist: [DEST],
  allowedAssets: [{ code: "XLM" }],
  spendingLimits: [{ asset: { code: "XLM" },
    perTransaction: "100", daily: "150" }],
  approvalThresholds: [{ asset: { code: "XLM" }, amount: "120" }],
};
const makeGate = (over = {}) => createMcpPolicyGate({
  policy, spendingState: { spentToday: "0", window: WINDOW },
  reservationStore: createMemorySpendingReservationStore(), ...over });
const propose = (gate, amount) => gate.enforce("gatecheck_propose",
  { destination: DEST, amount });
const handoffArgs = (digest, amount = "100") => ({
  proposal: { network: "mainnet", proposalDigest: digest,
    payment: { destination: DEST, amount, assetCode: "XLM" } },
  approval: { decision: "approved" }, network: "mainnet" });

// ---------- store unit semantics ----------

test("reservation store: atomic cap check defeats splitting", () => {
  const store = createMemorySpendingReservationStore();
  const base = { policyId: "p", window: WINDOW, assetKey: "XLM",
    dailyLimit: "150", baseSpent: "0", destination: DEST,
    network: "mainnet",
    expiresAt: new Date(Date.now() + 60000).toISOString() };
  const first = store.tryReserve({ ...base, amount: "100" });
  assert.equal(first.ok, true);
  // Each fits per-transaction and alone under daily; together 200 > 150.
  const second = store.tryReserve({ ...base, amount: "100" });
  assert.equal(second.ok, false);
  assert.equal(second.reason, "daily_limit_exceeded");
  assert.equal(second.activeTotal, "100.0000000");
  assert.equal(store.tryReserve({ ...base, amount: "50" }).ok, true);
  assert.equal(store.tryReserve({ ...base, amount: "0.0000001" }).ok, false);
  // Base spend counts too; a different window/asset/policy is separate.
  assert.equal(store.tryReserve({ ...base, amount: "1",
    baseSpent: "150", window: "2026-12-17" }).ok, false);
  assert.equal(store.tryReserve({ ...base, amount: "100",
    window: "2026-12-17" }).ok, true);
  // Invalid inputs are refused, never reserved.
  for (const bad of [{ amount: "1e2" }, { amount: "-5" }, { amount: 5 },
      { assetKey: "USDC" }, { expiresAt: "2020-01-01T00:00:00Z" },
      { destination: "not-an-address" }])
    assert.equal(store.tryReserve({ ...base, amount: "1", ...bad }).ok,
      false, JSON.stringify(bad));
});

test("reservation store: commit counts, release/expire free, transitions guarded", () => {
  let now = Date.parse("2026-12-16T00:00:00Z");
  const store = createMemorySpendingReservationStore({ now: () => now });
  const base = { policyId: "p", window: WINDOW, assetKey: "XLM",
    dailyLimit: "150", baseSpent: "0", destination: DEST,
    expiresAt: new Date(now + 60000).toISOString() };
  const r1 = store.tryReserve({ ...base, amount: "100" }).reservation;
  assert.equal(store.bind(r1.id, "digest-1").ok, true);
  assert.equal(store.bind(r1.id, "digest-1").ok, true); // idempotent
  assert.equal(store.bind(r1.id, "digest-2").ok, false); // once only
  assert.equal(store.getByBinding("digest-1").id, r1.id);
  assert.equal(store.commit(r1.id).ok, true);
  assert.equal(store.commit(r1.id).alreadyCommitted, true);
  // Committed cannot be released by the plain path, and expiry of
  // the original TTL does not free committed spend.
  assert.equal(store.release(r1.id).ok, false);
  now += 3600_000;
  assert.equal(store.totals({ policyId: "p", window: WINDOW }).XLM.committed,
    "100.0000000");
  // Host rollback with proof of no material is the only way back.
  assert.equal(store.release(r1.id,
    { reason: "no_material", allowCommitted: true }).ok, true);
  assert.equal(store.totals({ policyId: "p", window: WINDOW }).XLM,
    undefined);

  const r2 = store.tryReserve({ ...base, amount: "100",
    expiresAt: new Date(now + 60000).toISOString() }).reservation;
  now += 61000; // past expiry: lazy sweep frees the budget
  assert.equal(store.get(r2.id).state, "expired");
  assert.equal(store.commit(r2.id).ok, false);
  assert.equal(store.tryReserve({ ...base, amount: "150",
    expiresAt: new Date(now + 60000).toISOString() }).ok, true);
});

test("reservation store: file persistence, 0600, corrupt fails closed", () => {
  const dir = mkdtempSync(join(tmpdir(), "gatecheck-reserve-"));
  const path = join(dir, "reservations.json");
  const base = { policyId: "p", window: WINDOW, assetKey: "XLM",
    dailyLimit: "150", baseSpent: "0", destination: DEST,
    expiresAt: new Date(Date.now() + 60000).toISOString() };
  const a = createFileSpendingReservationStore(path);
  const r = a.tryReserve({ ...base, amount: "100" }).reservation;
  a.bind(r.id, "digest-file");
  // Inspect via an open fd, not check-then-use on the path (CodeQL
  // js/file-system-race): the fd pins the inode we assert on.
  // The store persists via tmp+rename, so each inspection opens a
  // fresh fd and asserts on that fd (no check-then-use on the path).
  const fd = openSync(path, "r");
  try { assert.equal(fstatSync(fd).mode & 0o777, 0o600); }
  finally { closeSync(fd); }
  // A new instance (restart) sees the reservation and its binding.
  const b = createFileSpendingReservationStore(path);
  assert.equal(b.getByBinding("digest-file").id, r.id);
  assert.equal(b.tryReserve({ ...base, amount: "100" }).ok, false);
  assert.equal(b.commit(r.id).ok, true);
  // Committed state is asserted through the store API of a fresh
  // instance (restart), not by reading the file back by path.
  const c = createFileSpendingReservationStore(path);
  assert.equal(c.getByBinding("digest-file").state, "committed");
});

test("reservation store: corrupt file fails closed", () => {
  const dir = mkdtempSync(join(tmpdir(), "gatecheck-reserve-"));
  const path = join(dir, "reservations.json");
  writeFileSync(path, "{corrupt");
  assert.throws(() => createFileSpendingReservationStore(path),
    /corrupt.*refusing to reset/);
  const dir2 = mkdtempSync(join(tmpdir(), "gatecheck-reserve-"));
  const path2 = join(dir2, "reservations.json");
  writeFileSync(path2, JSON.stringify({ schema: "x", records: [] }));
  assert.throws(() => createFileSpendingReservationStore(path2), /corrupt/);
});

// ---------- gate integration ----------

test("gate: two propose calls splitting over daily limit are denied", async () => {
  const gate = makeGate();
  const first = await propose(gate, "100");
  assert.equal(first.allowed, true);
  assert.equal(first.reservation.state, "reserved");
  assert.equal(first.reservation.amount, "100.0000000");
  // Second call alone fits (100 <= daily 150) but 100 reserved + 100
  // projected exceeds it: the cross-call bypass is closed.
  const second = await propose(gate, "100");
  assert.equal(second.allowed, false);
  assert.ok(second.reasonCodes.includes("daily_limit_exceeded"));
  assert.equal(second.reservation, null);
  // Read-only checks see the reduced headroom too; exactly the
  // remaining 50 still fits, and checks themselves reserve nothing.
  assert.equal((await gate.enforce("gatecheck_check",
    { destination: DEST, amount: "50" })).allowed, true);
  assert.equal((await gate.enforce("gatecheck_check",
    { destination: DEST, amount: "51" })).allowed, false);
  const status = await gate.policyStatus();
  assert.equal(status.assets[0].reserved, "100.0000000");
  assert.equal(status.assets[0].remainingToday, "50.0000000");
  // Batch accumulation stacks on top of active reservations.
  const batch = await gate.enforce("gatecheck_batch", { payments: [
    { destination: DEST, amount: "30" },
    { destination: DEST, amount: "30" }] });
  assert.equal(batch.allowed, false);
  assert.ok(batch.reasonCodes.includes("daily_limit_exceeded"));
  // Host release frees the budget for a fresh propose.
  await gate.releaseReservation(first.reservation.id, "host_cancel");
  assert.equal((await propose(gate, "100")).allowed, true);
});

test("gate: concurrent proposes cannot both take the same headroom", async () => {
  const gate = makeGate();
  const [a, b] = await Promise.all([propose(gate, "100"),
    propose(gate, "100")]);
  assert.equal([a, b].filter((r) => r.allowed).length, 1);
  assert.equal([a, b].filter((r) => !r.allowed &&
    r.reasonCodes.includes("daily_limit_exceeded")).length, 1);
});

test("gate: handoff commits bound reservation, own amount not double-counted", async () => {
  const gate = makeGate();
  const p = await propose(gate, "100");
  await gate.bindReservation(p.reservation.id, "digest-a",
    new Date(Date.now() + 600000).toISOString());
  // 100 reserved + 100 at handoff would double-count to 200 > 150;
  // the bound reservation is the same spend, so handoff is allowed
  // and commits.
  const h = await gate.enforce("gatecheck_signing_handoff",
    handoffArgs("digest-a"));
  assert.equal(h.allowed, true, h.message);
  assert.equal(h.reservation.state, "committed");
  assert.equal(h.reservation.action, "committed");
  // Committed spend keeps counting: only 50 of headroom remains.
  assert.equal((await propose(gate, "51")).allowed, false);
  assert.equal((await propose(gate, "50")).allowed, true);
  const status = await gate.policyStatus();
  assert.equal(status.assets[0].committed, "100.0000000");
  // Replay of the same handoff is denied.
  const replay = await gate.enforce("gatecheck_signing_handoff",
    handoffArgs("digest-a"));
  assert.equal(replay.allowed, false);
  assert.ok(replay.reasonCodes.includes("reservation_already_committed"));
});

test("gate: handoff without/mismatched/expired reservation fails closed", async () => {
  const gate = makeGate();
  const noReserve = await gate.enforce("gatecheck_signing_handoff",
    handoffArgs("never-proposed"));
  assert.equal(noReserve.allowed, false);
  assert.ok(noReserve.reasonCodes.includes("reservation_missing"));

  const p = await propose(gate, "60");
  await gate.bindReservation(p.reservation.id, "digest-b");
  const mismatch = await gate.enforce("gatecheck_signing_handoff",
    handoffArgs("digest-b", "61"));
  assert.equal(mismatch.allowed, false);
  assert.ok(mismatch.reasonCodes.includes("reservation_mismatch"));
  // The reservation survives the refused handoff for a correct retry.
  assert.equal((await gate.enforce("gatecheck_signing_handoff",
    handoffArgs("digest-b", "60"))).allowed, true);

  // Expiry: reservation TTL lapses before handoff.
  let now = Date.parse("2026-12-16T00:00:00Z");
  const clock = () => now;
  const gate2 = makeGate({
    now: clock, reservationTtlSeconds: 60,
    reservationStore: createMemorySpendingReservationStore({ now: clock }) });
  const p2 = await propose(gate2, "60");
  await gate2.bindReservation(p2.reservation.id, "digest-c");
  now += 61000;
  const expired = await gate2.enforce("gatecheck_signing_handoff",
    handoffArgs("digest-c", "60"));
  assert.equal(expired.allowed, false);
  assert.ok(expired.reasonCodes.includes("reservation_expired"));
  // ...and the freed budget can be re-proposed.
  assert.equal((await propose(gate2, "100")).allowed, true);
});

test("gate: direct repair XDR reserves+commits; approval threshold still refuses first", async () => {
  const gate = makeGate();
  const repair = await gate.enforce("gatecheck_repair",
    { destination: DEST, amount: "100", includeXdr: true });
  assert.equal(repair.allowed, true, repair.message);
  assert.equal(repair.reservation.state, "committed");
  // Signing material already produced counts: next propose is capped.
  assert.equal((await propose(gate, "51")).allowed, false);
  // REQUIRE_APPROVAL repair XDR is refused before any reservation.
  const gate2 = makeGate({ policy: { ...policy,
    approvalThresholds: [{ asset: { code: "XLM" }, amount: "50" }] } });
  const refused = await gate2.enforce("gatecheck_repair",
    { destination: DEST, amount: "60", includeXdr: true });
  assert.equal(refused.allowed, false);
  assert.equal(refused.reservation, null);
  assert.equal((await gate2.policyStatus()).assets[0].reserved,
    "0.0000000");
  // ...but propose at/above threshold still reserves (the proposal
  // is what the human approves; budget is held meanwhile).
  const held = await propose(gate2, "60");
  assert.equal(held.allowed, true);
  assert.equal(held.requiresApproval, true);
  assert.equal(held.reservation.state, "reserved");
});

test("gate: store failure and audit failure fail closed with rollback", async () => {
  const broken = { kind: "broken",
    tryReserve: () => { throw new Error("db down"); },
    bind: () => { throw new Error("db down"); },
    get: () => { throw new Error("db down"); },
    getByBinding: () => { throw new Error("db down"); },
    commit: () => { throw new Error("db down"); },
    release: () => { throw new Error("db down"); },
    totals: () => { throw new Error("db down"); } };
  const gate = makeGate({ reservationStore: broken });
  const res = await propose(gate, "10");
  assert.equal(res.allowed, false);
  assert.ok(res.reasonCodes.includes("reservation_store_unavailable"));
  const status = await gate.policyStatus();
  assert.equal(status.available, false);
  assert.equal(status.reason, "reservation_store_unavailable");

  // Audit failure after reserving rolls the reservation back.
  const store = createMemorySpendingReservationStore();
  const gate2 = makeGate({ reservationStore: store,
    auditLog: { record: () => { throw new Error("disk full"); } } });
  const res2 = await propose(gate2, "100");
  assert.equal(res2.allowed, false);
  assert.ok(res2.reasonCodes.includes("policy_audit_unavailable"));
  assert.equal(store.totals({ policyId: policy.id, window: WINDOW }).XLM,
    undefined);
  // Invalid store config is a startup error, not a silent bypass.
  assert.throws(() => makeGate({ reservationStore: {} }), TypeError);
  assert.throws(() => makeGate({ reservationTtlSeconds: 10 }), TypeError);
});

test("gate: no daily limit -> no reservation needed; no store -> legacy behaviour", async () => {
  const noDaily = makeGate({ policy: { ...policy,
    spendingLimits: [{ asset: { code: "XLM" }, perTransaction: "100" }] } });
  const p = await propose(noDaily, "100");
  assert.equal(p.allowed, true);
  assert.equal(p.reservation, null);
  assert.equal((await noDaily.enforce("gatecheck_signing_handoff",
    handoffArgs("anything"))).allowed, true);
  // Without a store the gate behaves as before (host state only).
  const legacy = createMcpPolicyGate({ policy,
    spendingState: { spentToday: "0", window: WINDOW } });
  assert.equal((await propose(legacy, "100")).allowed, true);
  assert.equal((await propose(legacy, "100")).allowed, true);
  const status = await legacy.policyStatus();
  assert.equal(status.reservations.enabled, false);
});

// ---------- policy tools (read-only surface) ----------

test("policy tools: status aggregates only, preview holds no budget", async () => {
  const gate = makeGate();
  await propose(gate, "100");
  const status = await gate.policyStatus();
  assert.equal(status.configured, true);
  assert.equal(status.policyId, "reserve-test");
  assert.equal(status.window, WINDOW);
  assert.equal(status.assets[0].dailyLimit, "150.0000000");
  assert.equal(status.assets[0].remainingToday, "50.0000000");
  const serialized = JSON.stringify(status);
  assert.ok(!serialized.includes(DEST), "no destinations in status");
  assert.ok(!serialized.includes("recipientAllowlist"));
  assert.ok(!serialized.includes("reservationId"));

  const preview = await gate.policyReservePreview(
    { destination: DEST, amount: "50" });
  assert.equal(preview.reservationCreated, false);
  assert.equal(preview.wouldReserve, true);
  assert.equal(preview.remainingAfterToday, "0.0000000");
  // Preview held nothing: the same 50 can still be proposed, and a
  // preview over the remaining headroom reports the denial.
  assert.equal((await propose(gate, "50")).allowed, true);
  const over = await gate.policyReservePreview(
    { destination: DEST, amount: "1" });
  assert.equal(over.wouldReserve, false);
  assert.ok(over.reasonCodes.includes("daily_limit_exceeded"));
  const notListed = await gate.policyReservePreview(
    { destination: OTHER, amount: "1" });
  assert.equal(notListed.wouldReserve, false);
  assert.ok(notListed.reasonCodes.includes("recipient_not_allowlisted"));
});

test("policy tools: model cannot loosen limits or touch reservations via args", () => {
  assert.equal(authorizeTool("policy_status").policy, "read_only");
  assert.equal(authorizeTool("policy_reserve_preview").policy, "read_only");
  assert.equal(validateToolArguments("policy_status", {}).valid, true);
  for (const [tool, args] of [
    ["policy_status", { spendingLimit: { daily: "99999" } }],
    ["policy_status", { reservationId: "x" }],
    ["policy_reserve_preview", { destination: DEST, amount: "1",
      spentToday: "0", approved: true }],
    ["policy_reserve_preview", { destination: DEST, amount: "1",
      reservationStore: {} }],
    ["gatecheck_propose", { destination: DEST, amount: "1",
      reservation: { id: "x", state: "released" } }],
    ["gatecheck_signing_handoff", { proposal: { payment:
      { destination: DEST, amount: "1", reservationId: "x" } },
      approval: {} }],
  ]) assert.equal(validateToolArguments(tool, args).valid, false,
    `${tool} ${JSON.stringify(args)}`);
  // There is no model-facing release/commit/set-policy tool.
  for (const tool of ["policy_release", "policy_commit", "policy_set",
      "reservation_release"])
    assert.equal(authorizeTool(tool).allowed, false, tool);
});

// ---------- MCP wiring (subprocess, offline) ----------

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
const call = (id, name, args) => ({ jsonrpc: "2.0", id,
  method: "tools/call", params: { name, arguments: args } });
const parseTool = (reply) => JSON.parse(reply.result.content[0].text);

test("mcp: policy tools + persistent reservation store wiring", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gatecheck-mcp-reserve-"));
  const policyPath = join(dir, "policy.json");
  const reservePath = join(dir, "reservations.json");
  writeFileSync(policyPath, JSON.stringify({ policy,
    spendingState: { spentToday: "0", window: WINDOW } }));
  const env = { GATECHECK_POLICY_PATH: policyPath,
    GATECHECK_SPENDING_RESERVATION_PATH: reservePath };
  const { out, err } = await runMcp(env, [
    { jsonrpc: "2.0", id: 0, method: "tools/list" },
    call(1, "policy_status", {}),
    call(2, "policy_reserve_preview", { destination: DEST, amount: "100" }),
    call(3, "policy_status", { spendingLimit: { daily: "99999" } }),
    call(4, "gatecheck_check", { destination: DEST, amount: "100",
      reservationId: "forged" }),
    call(5, "policy_release", {}),
  ]);
  const replies = out.trim().split("\n").map((l) => JSON.parse(l));
  const byId = Object.fromEntries(replies.map((r) => [r.id, r]));
  assert.equal(byId[0].result.tools.length, 19);
  assert.ok(byId[0].result.tools.some((t) => t.name === "policy_status"));
  assert.ok(byId[0].result.tools.some(
    (t) => t.name === "policy_reserve_preview"));
  const status = parseTool(byId[1]);
  assert.equal(status.configured, true);
  assert.equal(status.reservations.enabled, true);
  assert.equal(status.reservations.store, "file");
  assert.equal(status.assets[0].remainingToday, "150.0000000");
  const preview = parseTool(byId[2]);
  assert.equal(preview.wouldReserve, true);
  assert.equal(preview.reservationCreated, false);
  assert.match(byId[3].error.message, /host-only parameter/);
  assert.match(byId[4].error.message, /host-only parameter/);
  assert.match(byId[5].error.message, /unknown tool/);
  assert.match(err, /spending reservations persistent/);

  // Corrupt reservation file: gated tools fail closed, status
  // reports unavailable, non-payment tools keep working.
  writeFileSync(reservePath, "{corrupt");
  const bad = await runMcp(env, [
    call(1, "gatecheck_check", { destination: DEST, amount: "10" }),
    call(2, "policy_status", {}),
    call(3, "savings_simulation", { paymentsPerMonth: 10 }),
  ]);
  const badById = Object.fromEntries(bad.out.trim().split("\n")
    .map((l) => JSON.parse(l)).map((r) => [r.id, r]));
  assert.match(badById[1].error.message, /reservation_store_unavailable/);
  assert.equal(parseTool(badById[2]).available, false);
  assert.ok(badById[3].result, "ungated tool still works");

  // No policy configured: policy tools report configured:false.
  const none = await runMcp({}, [call(1, "policy_status", {}),
    call(2, "policy_reserve_preview", { destination: DEST, amount: "1" })]);
  const noneById = Object.fromEntries(none.out.trim().split("\n")
    .map((l) => JSON.parse(l)).map((r) => [r.id, r]));
  assert.equal(parseTool(noneById[1]).configured, false);
  assert.equal(parseTool(noneById[2]).configured, false);
});
