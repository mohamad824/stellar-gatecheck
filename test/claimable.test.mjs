import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzePredicate, auditBalance, buildReclaimPlan, parsePredicate } from "../src/claimable.js";

const NOW = 1_800_000_000; // fixed ledger time
const bal = (claimants, extra = {}) => ({
  id: "00".repeat(32), asset: "TOK:GISSUER", amount: "10.0000000",
  sponsor: "GSPONSOR", claimants, flags: { clawback_enabled: false },
  last_modified_ledger: 1, last_modified_time: new Date((NOW - 1000) * 1000).toISOString(),
  ...extra,
});
const ctx = { now: NOW, baseReserveXlm: 0.5 };

test("false-stranded traps are never PROVABLY_DEAD", () => {
  // OR with unconditional: one dead branch does not strand the balance.
  let r = auditBalance(bal([{ destination: "GA", predicate: { or: [{ abs_before: String(NOW - 10) }, { unconditional: true }] } }]), ctx);
  assert.equal(r.class, "CLAIMABLE_NOW");
  // NOT of a future deadline: becomes claimable later (recovery pattern).
  r = auditBalance(bal([{ destination: "GA", predicate: { not: { abs_before: String(NOW + 100) } } }]), ctx);
  assert.equal(r.class, "AT_RISK");
  // rel_before with unknown anchor, deadline bound not yet passed: UNKNOWN/AT_RISK, never dead.
  r = auditBalance(bal([{ destination: "GA", predicate: { rel_before: "100000" } }]), ctx);
  assert.notEqual(r.class, "PROVABLY_DEAD");
  // clawback-enabled dead predicate: issuer can recover.
  r = auditBalance(bal([{ destination: "GA", predicate: { abs_before: String(NOW - 10) } }],
    { flags: { clawback_enabled: true } }), ctx);
  assert.equal(r.class, "RECOVERABLE_BY_ISSUER");
  // malformed / unknown predicate node: UNKNOWN.
  r = auditBalance(bal([{ destination: "GA", predicate: { before_ledger: "5" } }]), ctx);
  assert.equal(r.class, "UNKNOWN");
  r = auditBalance(bal([]), ctx);
  assert.equal(r.class, "UNKNOWN");
});

test("provably dead only when proven for every claimant and anchor", () => {
  let r = auditBalance(bal([{ destination: "GA", predicate: { abs_before: String(NOW - 1) } }]), ctx);
  assert.equal(r.class, "PROVABLY_DEAD");
  assert.equal(r.reserveLockedXlm, 0.5);
  // AND with a dead branch.
  r = auditBalance(bal([{ destination: "GA", predicate: { and: [{ abs_before: String(NOW - 1) }, { unconditional: true }] } }]), ctx);
  assert.equal(r.class, "PROVABLY_DEAD");
  // NOT unconditional.
  r = auditBalance(bal([{ destination: "GA", predicate: { not: { unconditional: true } } }]), ctx);
  assert.equal(r.class, "PROVABLY_DEAD");
  // rel_before: last_modified 1000s ago + 500s window => deadline bound passed, proven dead.
  r = auditBalance(bal([{ destination: "GA", predicate: { rel_before: "500" } }]), ctx);
  assert.equal(r.class, "PROVABLY_DEAD");
  // rel_before window not provably over (anchor could be last_modified): not dead.
  r = auditBalance(bal([{ destination: "GA", predicate: { rel_before: "2000" } }]), ctx);
  assert.notEqual(r.class, "PROVABLY_DEAD");
  // One dead claimant + one live claimant: not dead.
  r = auditBalance(bal([
    { destination: "GA", predicate: { abs_before: String(NOW - 1) } },
    { destination: "GB", predicate: { unconditional: true } },
  ]), ctx);
  assert.equal(r.class, "CLAIMABLE_NOW");
});

test("sponsor recovery and readiness blockers", () => {
  const r = auditBalance(bal([
    { destination: "GA", predicate: { abs_before: String(NOW - 1) } },
    { destination: "GSPONSOR", predicate: { not: { abs_before: String(NOW - 1) } } },
  ]), ctx);
  assert.equal(r.class, "RECOVERABLE_BY_SPONSOR");
  assert.equal(r.sponsorCanReclaimNow, true);
  const plan = buildReclaimPlan([r], "GSPONSOR");
  assert.equal(plan.eligibleCount, 1);
  assert.equal(buildReclaimPlan([r], "GA").eligibleCount, 0);

  // Claimable now but no trustline: CLAIMABLE_NOW with blocker, not stranded.
  const accounts = new Map([["GA", { balances: [{ asset_type: "native", balance: "5.0000000" }] }]]);
  const r2 = auditBalance(bal([{ destination: "GA", predicate: { unconditional: true } }]),
    { ...ctx, claimantAccounts: accounts });
  assert.equal(r2.class, "CLAIMABLE_NOW");
  assert.deepEqual(r2.claimants[0].blockers, ["op_no_trust"]);
});

// --- Fuzz: exact interval evaluator vs brute-force time grid ---
// Seeded RNG for reproducibility.
function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
function randomPredicate(rand, depth = 0) {
  const leaf = () => {
    const k = rand();
    if (k < 0.25) return { unconditional: true };
    if (k < 0.65) return { abs_before: String(NOW + Math.floor((rand() - 0.5) * 200000)) };
    return { rel_before: String(Math.floor(rand() * 200000)) };
  };
  if (depth > 3 || rand() < 0.45) return leaf();
  const k = rand();
  if (k < 0.35) return { not: randomPredicate(rand, depth + 1) };
  const kids = [randomPredicate(rand, depth + 1), randomPredicate(rand, depth + 1)];
  return k < 0.675 ? { and: kids } : { or: kids };
}
// Independent brute-force semantics, written directly from CAP-0023.
function brute(node, t, anchor) {
  const k = Object.keys(node)[0];
  if (k === "unconditional") return true;
  if (k === "abs_before") return t < Number(node.abs_before);
  if (k === "rel_before") return t < anchor + Number(node.rel_before);
  if (k === "and") return node.and.every((c) => brute(c, t, anchor));
  if (k === "or") return node.or.some((c) => brute(c, t, anchor));
  if (k === "not") return !brute(node.not, t, anchor);
  throw new Error(k);
}

test("fuzz: evaluator matches brute force; dead labels are never false", () => {
  const rand = rng(20261216);
  let dead = 0, unknown = 0;
  for (let i = 0; i < 3000; i++) {
    const pred = randomPredicate(rand);
    assert.ok(parsePredicate(pred), "generated predicate parses");
    // Known anchor: exact agreement with brute force over a dense grid
    // spanning every threshold, plus the far future.
    const anchor = NOW - Math.floor(rand() * 100000);
    const a = analyzePredicate(pred, { now: NOW, createdAt: anchor });
    const grid = [NOW, NOW + 1, NOW + 50000, NOW + 100000, NOW + 200000, NOW + 10 ** 9];
    for (let t = NOW - 100000; t <= NOW + 200000; t += 9973) grid.push(Math.max(t, NOW));
    const bruteNow = brute(pred, NOW, anchor);
    const bruteEver = grid.some((t) => brute(pred, t, anchor));
    assert.equal(a.trueNow, bruteNow, `trueNow mismatch ${JSON.stringify(pred)}`);
    if (a.everTrue === false) assert.equal(bruteEver, false, `false dead ${JSON.stringify(pred)}`);
    if (bruteEver) assert.equal(a.everTrue, true, `missed live ${JSON.stringify(pred)}`);
    // Unknown anchor (only anchorMax known): a proven-dead verdict must hold
    // for EVERY anchor in [0, anchorMax]; sample anchors densely.
    const anchorMax = NOW - Math.floor(rand() * 5000);
    const u = analyzePredicate(pred, { now: NOW, anchorMax });
    if (u.everTrue === false) {
      dead++;
      for (let s = 0; s <= 20; s++) {
        const cand = Math.floor((anchorMax / 20) * s);
        for (const t of grid) assert.equal(brute(pred, t, cand), false,
          `false stranded: pred=${JSON.stringify(pred)} anchor=${cand} t=${t}`);
      }
    }
    if (u.everTrue === "unknown") unknown++;
    if (u.trueNow === true) {
      for (let s = 0; s <= 20; s++) {
        const cand = Math.floor((anchorMax / 20) * s);
        assert.equal(brute(pred, NOW, cand), true, `false claimable-now ${JSON.stringify(pred)} anchor=${cand}`);
      }
    }
  }
  assert.ok(dead > 50, `fuzz exercised dead path (${dead})`);
  assert.ok(unknown > 50, `fuzz exercised unknown path (${unknown})`);
});

test("Horizon predicate format: ISO + epoch companion, mismatch rejected", () => {
  const past = { abs_before: "2020-12-02T03:40:12Z", abs_before_epoch: "1606880412" };
  const r = auditBalance(bal([{ destination: "GA", predicate: past }]), ctx);
  assert.equal(r.class, "PROVABLY_DEAD");
  const bad = { abs_before: "2999-01-01T00:00:00Z", abs_before_epoch: "1606880412" };
  assert.equal(auditBalance(bal([{ destination: "GA", predicate: bad }]), ctx).class, "UNKNOWN");
});
