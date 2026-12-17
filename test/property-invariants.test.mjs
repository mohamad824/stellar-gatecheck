// Property-based invariants for Stellar Gatecheck core + repair planner.
//
// Deterministic by default: mulberry32 with a fixed seed. A scheduled
// random mode can override the seed via GATECHECK_PROPERTY_SEED (any
// string; it is hashed, and printed in every failure message so a
// failing scheduled run reproduces exactly with the same env value).
//
// Domain note: generated ledger states are *possible* states
// (trustline balance + buying liabilities <= limit, selling
// liabilities <= balance). Impossible states are malformed provider
// data by design (RISKY + provider_data_malformed), so verdict
// monotonicity is stated over possible states only. Amounts, limits
// and balances themselves are otherwise unrestricted within int64.
//
// Violations are collected per invariant (not thrown on first hit) so
// one run reports the full case count and several counterexamples.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  evaluatePayment, parseInputAmountStroops, fmtStroops,
  canonicalJson, verdictReceipt, KNOWN_ISSUERS,
} from "../src/core.js";
import { buildRepairPlan } from "../src/repair.js";

const SEED_LABEL = process.env.GATECHECK_PROPERTY_SEED ?? "20261217";
function hashSeed(label) {
  let h = 0x811c9dc5;
  for (let i = 0; i < label.length; i++) {
    h ^= label.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}
const SEED = hashSeed(SEED_LABEL);
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
// Independent stream per invariant: adding cases to one invariant
// does not reshuffle the cases of the others.
const rngFor = (salt) => mulberry32((SEED ^ salt) >>> 0);
const randInt = (rng, lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));
const pick = (rng, arr) => arr[Math.floor(rng() * arr.length)];
// Stroop amounts across scales, 1 stroop .. ~10^12 stroops, often
// landing exactly on whole-unit boundaries.
function randAmount(rng) {
  const v = Math.max(1, Math.floor(10 ** (rng() * 12)));
  return rng() < 0.3 ? Math.max(1, Math.round(v / 1e7) * 1e7) : v;
}
const fmt = (stroops) => fmtStroops(BigInt(stroops));

function collector() {
  const violations = [];
  return {
    violations,
    check(cond, message) {
      if (!cond && violations.length < 8)
        violations.push(`seed=${SEED_LABEL} ${message}`);
      else if (!cond) violations.count = (violations.count || 8) + 1;
      return cond;
    },
    get total() { return violations.count || violations.length; },
    assertNone(t, label, cases) {
      t.diagnostic(`${label}: ${cases} cases, ${this.total} violations (seed=${SEED_LABEL})`);
      assert.equal(this.total, 0,
        `${label} violated in ${this.total}/${cases} cases:\n` +
        violations.join("\n"));
    },
  };
}

// --- Fixtures: same shape as test/core.test.mjs (GO baseline) ---
const ISSUER = KNOWN_ISSUERS.USDC.issuer;
const DEST = "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H";
const SRC = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const CHECKED_AT = "2026-12-15T00:00:00Z";
const issuerAccount = {
  id: ISSUER, account_id: ISSUER,
  flags: { auth_required: false, auth_revocable: false,
    auth_immutable: false, auth_clawback_enabled: false },
};
const tl = (balance, limit, extra = {}) => ({
  asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: ISSUER,
  balance: fmt(balance), limit: fmt(limit),
  buying_liabilities: "0.0000000", selling_liabilities: "0.0000000",
  is_authorized: true, ...extra,
});
const nativeBal = (balance, selling = 0) => ({
  asset_type: "native", balance: fmt(balance),
  selling_liabilities: fmt(selling), buying_liabilities: "0.0000000",
});
const acct = (id, balances, subentries) => ({
  id, account_id: id, balances, subentry_count: subentries,
  num_sponsoring: 0, num_sponsored: 0, data: {},
});
const destWithTl = (balance, limit, buying = 0) => acct(DEST,
  [nativeBal(100_000_000), tl(balance, limit,
    { buying_liabilities: fmt(buying) })], 1);
const senderWithTl = (balance, selling = 0, native = 100_000_000) =>
  acct(SRC, [nativeBal(native, 0),
    tl(balance, balance + 100_000_000, { selling_liabilities: fmt(selling) })], 1);
const ctx = (account, sourceAccount, feeStroops = 100) => ({
  account, sourceAccount, issuerAccount, baseReserve: 0.5, feeStroops,
  network: "mainnet",
  freshness: { state: "FRESH", ageSeconds: 0, maxAgeSeconds: 60 },
  checkedAt: CHECKED_AT,
});
const payUsdc = (amount) => ({
  destination: DEST, amount: fmt(amount), assetCode: "USDC",
  assetIssuer: ISSUER, memo: "", source: SRC,
});
const payXlm = (amount) => ({
  destination: DEST, amount: fmt(amount), assetCode: "XLM",
  assetIssuer: "", memo: "", source: SRC,
});
const RANK = { GO: 2, RISKY: 1, WILL_FAIL: 0 };

// ------------------------------------------------------------------
// Invariant 1: never GO when spendable / trustline capacity < amount.
// Three sub-properties, each with insufficient cases (must not GO)
// and sufficient boundary controls (must GO, so the property cannot
// pass vacuously on an always-failing evaluator).
// ------------------------------------------------------------------
test("property: insufficient spendable/capacity is never GO", (t) => {
  const rng = rngFor(0x1a2b3c);
  const c = collector();
  let cases = 0, insufficient = 0, sufficient = 0;
  const PER_KIND = 700;

  for (let i = 0; i < PER_KIND; i++) {
    // Recipient trustline capacity: remaining = limit - balance - buying.
    const amount = randAmount(rng);
    const balance = randAmount(rng);
    const buying = rng() < 0.4 ? 0 : randAmount(rng);
    const enough = i % 14 >= 9; // ~36% sufficient controls
    const remaining = enough
      ? amount + pick(rng, [0, 0, 1, randAmount(rng)])
      : Math.max(0, amount - pick(rng, [1, 1, 2, randInt(rng, 1, amount)]));
    const limit = balance + buying + remaining;
    const r = evaluatePayment(payUsdc(amount),
      ctx(destWithTl(balance, limit, buying),
        senderWithTl(amount + randAmount(rng))));
    cases++;
    if (enough) {
      sufficient++;
      c.check(r.status === "GO",
        `recipient-capacity control #${i}: amount=${amount} remaining=${remaining} balance=${balance} buying=${buying} -> ${r.status}, expected GO`);
    } else {
      insufficient++;
      c.check(r.status !== "GO",
        `recipient-capacity #${i}: amount=${amount} remaining=${remaining} balance=${balance} buying=${buying} limit=${limit} -> GO`);
    }
  }

  for (let i = 0; i < PER_KIND; i++) {
    // Sender issued-asset spendable: balance - selling liabilities.
    const amount = randAmount(rng);
    const selling = rng() < 0.4 ? 0 : randAmount(rng);
    const enough = i % 14 >= 9;
    const spendable = enough
      ? amount + pick(rng, [0, 0, 1, randAmount(rng)])
      : Math.max(0, amount - pick(rng, [1, 1, 2, randInt(rng, 1, amount)]));
    const r = evaluatePayment(payUsdc(amount),
      ctx(destWithTl(0, amount + randAmount(rng)),
        senderWithTl(spendable + selling, selling)));
    cases++;
    if (enough) {
      sufficient++;
      c.check(r.status === "GO",
        `sender-spendable control #${i}: amount=${amount} spendable=${spendable} selling=${selling} -> ${r.status}, expected GO`);
    } else {
      insufficient++;
      c.check(r.status !== "GO",
        `sender-spendable #${i}: amount=${amount} spendable=${spendable} selling=${selling} -> GO`);
    }
  }

  for (let i = 0; i < PER_KIND; i++) {
    // Sender native spendable: balance - reserve(2 units x 0.5 XLM)
    // - selling liabilities. Sufficient controls also cover the fee.
    const amount = randAmount(rng);
    const selling = rng() < 0.4 ? 0 : randAmount(rng);
    const fee = pick(rng, [100, 100, 1000, 10000]);
    const enough = i % 14 >= 9;
    const spendable = enough
      ? amount + fee + pick(rng, [0, 0, 1, randAmount(rng)])
      : Math.max(0, amount - pick(rng, [1, 1, 2, randInt(rng, 1, amount)]));
    const sender = acct(SRC,
      [nativeBal(10_000_000 + selling + spendable, selling)], 0);
    const dest = acct(DEST, [nativeBal(100_000_000)], 0);
    const r = evaluatePayment(payXlm(amount), ctx(dest, sender, fee));
    cases++;
    if (enough) {
      sufficient++;
      c.check(r.status === "GO",
        `native-spendable control #${i}: amount=${amount} spendable=${spendable} fee=${fee} selling=${selling} -> ${r.status}, expected GO`);
    } else {
      insufficient++;
      c.check(r.status !== "GO",
        `native-spendable #${i}: amount=${amount} spendable=${spendable} fee=${fee} selling=${selling} -> GO`);
    }
  }

  t.diagnostic(`insufficient=${insufficient} sufficient-controls=${sufficient}`);
  c.assertNone(t, "invariant1 never-GO-when-insufficient", cases);
});

// ------------------------------------------------------------------
// Invariant 2: verdict monotonicity. As the relevant balance/limit
// decreases through a chain crossing the payment threshold, the
// verdict rank (GO > RISKY > WILL_FAIL) never increases.
// ------------------------------------------------------------------
test("property: decreasing balance/limit never raises the verdict", (t) => {
  const rng = rngFor(0x2b3c4d);
  const c = collector();
  let cases = 0, chains = 0;
  const CHAINS_PER_KIND = 120;

  const runChain = (label, i, statuses, expectFirst, expectLast) => {
    chains++;
    cases += statuses.length;
    for (let k = 1; k < statuses.length; k++)
      c.check(RANK[statuses[k]] <= RANK[statuses[k - 1]],
        `${label} chain #${i}: verdict rose ${statuses[k - 1]} -> ${statuses[k]} at step ${k} of [${statuses.join(",")}] as balance decreased`);
    c.check(statuses[0] === expectFirst && statuses.at(-1) === expectLast,
      `${label} chain #${i}: expected ${expectFirst}..${expectLast}, got [${statuses.join(",")}] (chain must cross the threshold)`);
  };

  for (let i = 0; i < CHAINS_PER_KIND; i++) {
    // Sender issued balance descending (spendable levels).
    const amount = Math.max(2, randAmount(rng));
    const selling = rng() < 0.5 ? 0 : randAmount(rng);
    const extra = randInt(rng, 2, Math.max(2, amount));
    const levels = [...new Set([
      amount + extra, amount + Math.ceil(extra / 2), amount,
      amount - 1, Math.floor(amount / 2), 1, 0,
    ])].filter((v) => v >= 0).sort((a, b) => b - a);
    const statuses = levels.map((spendable) => evaluatePayment(
      payUsdc(amount),
      ctx(destWithTl(0, amount + 1_000_000),
        senderWithTl(spendable + selling, selling))).status);
    runChain("sender-balance", i, statuses, "GO", "WILL_FAIL");
  }

  for (let i = 0; i < CHAINS_PER_KIND; i++) {
    // Sender native balance descending through the fee tiers:
    // GO -> RISKY (covers min fee, not p90 estimate) -> WILL_FAIL.
    const amount = Math.max(2, randAmount(rng));
    const selling = rng() < 0.5 ? 0 : randAmount(rng);
    const fee = pick(rng, [1000, 10000, 100000]);
    const extra = randInt(rng, 2, Math.max(2, amount));
    const levels = [...new Set([
      amount + fee + extra, amount + fee, amount + fee - 1,
      amount + 100, amount + 99, amount, 0,
    ])].sort((a, b) => b - a);
    const dest = acct(DEST, [nativeBal(100_000_000)], 0);
    const statuses = levels.map((spendable) => evaluatePayment(
      payXlm(amount),
      ctx(dest, acct(SRC,
        [nativeBal(10_000_000 + selling + spendable, selling)], 0),
        fee)).status);
    runChain("native-balance", i, statuses, "GO", "WILL_FAIL");
    c.check(statuses.includes("RISKY"),
      `native-balance chain #${i}: expected a RISKY fee-headroom tier in [${statuses.join(",")}]`);
  }

  for (let i = 0; i < CHAINS_PER_KIND; i++) {
    // Recipient trustline limit descending (remaining capacity),
    // staying within possible states (limit >= balance + buying).
    const amount = Math.max(2, randAmount(rng));
    const balance = randAmount(rng);
    const buying = rng() < 0.5 ? 0 : randAmount(rng);
    const extra = randInt(rng, 2, Math.max(2, amount));
    const levels = [...new Set([
      amount + extra, amount, amount - 1, Math.floor(amount / 2), 0,
    ])].sort((a, b) => b - a);
    const statuses = levels.map((remaining) => evaluatePayment(
      payUsdc(amount),
      ctx(destWithTl(balance, balance + buying + remaining, buying),
        senderWithTl(amount + 1_000_000))).status);
    runChain("recipient-limit", i, statuses, "GO", "WILL_FAIL");
  }

  t.diagnostic(`chains=${chains}`);
  c.assertNone(t, "invariant2 verdict-monotonicity", cases);
});

// ------------------------------------------------------------------
// Invariant 3: amount parse/format roundtrip inside int64 stroops;
// anything outside int64 (or malformed) is rejected.
// ------------------------------------------------------------------
test("property: amount parse/format roundtrip within int64", (t) => {
  const rng = rngFor(0x3c4d5e);
  const c = collector();
  const MAX = 9223372036854775807n;
  let cases = 0;
  const rand32 = () => Math.floor(rng() * 4294967296);

  const edges = [0n, 1n, 9n, 10n, 9999999n, 10000000n, 10000001n,
    MAX, MAX - 1n, MAX - 9999999n, MAX / 2n];
  for (let i = 0; i < 1500; i++) {
    let v;
    const mode = i % 5;
    if (i < edges.length) v = edges[i];
    else if (mode === 0) v = (BigInt(rand32() >>> 1) << 32n) | BigInt(rand32());
    else if (mode === 1) v = BigInt(randInt(rng, 0, 20_000_000));
    else if (mode === 2) v = BigInt(randAmount(rng));
    else if (mode === 3) v = MAX - BigInt(randInt(rng, 0, 1_000_000_000));
    else v = BigInt(randInt(rng, 0, 1_000_000)) * 10000000n +
      BigInt(randInt(rng, 0, 9999999));
    const s = fmtStroops(v);
    const parsed = parseInputAmountStroops(s);
    cases++;
    c.check(parsed === v,
      `roundtrip #${i}: fmtStroops(${v})="${s}" reparsed as ${parsed}`);
    if (parsed !== null)
      c.check(fmtStroops(parsed) === s,
        `roundtrip #${i}: fmtStroops(parse("${s}"))="${fmtStroops(parsed)}" not idempotent`);
  }

  // Accepted human spellings canonicalize to the same stroops.
  for (let i = 0; i < 500; i++) {
    const whole = randInt(rng, 0, 1_000_000_000);
    const fracDigits = randInt(rng, 0, 7);
    const frac = fracDigits === 0 ? ""
      : String(randInt(rng, 0, 10 ** fracDigits - 1)).padStart(fracDigits, "0");
    const expected = BigInt(whole) * 10000000n +
      BigInt((frac || "0").padEnd(7, "0"));
    const spellings = [
      frac ? `${whole}.${frac}` : `${whole}`,
      frac ? `+${whole}.${frac}` : `+${whole}.`,
      frac ? `000${whole}.${frac}` : `${whole}.`,
      whole === 0 && frac ? `.${frac}` : `${whole}.${frac || "0"}`,
    ];
    const s = pick(rng, spellings);
    const parsed = parseInputAmountStroops(s);
    cases++;
    c.check(parsed === expected,
      `spelling #${i}: parse("${s}")=${parsed}, expected ${expected}`);
    if (parsed !== null)
      c.check(parseInputAmountStroops(fmtStroops(parsed)) === expected,
        `spelling #${i}: fmt(parse("${s}")) does not reparse to ${expected}`);
  }

  // Outside int64 / malformed: rejected, never wrapped or clamped.
  for (let i = 0; i < 400; i++) {
    const mode = i % 5;
    let s;
    if (mode === 0) s = fmtStroops(MAX + 1n + BigInt(randInt(rng, 0, 1_000_000_000)));
    else if (mode === 1) s = String(MAX + 1n + BigInt(rand32()) * 10000000n);
    else if (mode === 2) s = pick(rng, ["-1", "-0.0000001", "1e-8", "1e100", "1,000", "1.00000001", "", "abc", "1.2.3", "+-5", " 1 0"]);
    else if (mode === 3) s = "9".repeat(randInt(rng, 20, 45));
    else s = fmtStroops(MAX + BigInt(randAmount(rng)) + 1n);
    cases++;
    c.check(parseInputAmountStroops(s) === null,
      `outside-int64 #${i}: parse("${s}")=${parseInputAmountStroops(s)}, expected null`);
  }
  c.check(parseInputAmountStroops(MAX + 1n) === null,
    "outside-int64: bigint MAX+1 accepted");
  cases++;

  c.assertNone(t, "invariant3 amount-roundtrip", cases);
});

// ------------------------------------------------------------------
// Invariant 4: receipt determinism + canonicalJson key-order freedom.
// ------------------------------------------------------------------
function shuffleKeys(rng, value) {
  if (Array.isArray(value)) return value.map((v) => shuffleKeys(rng, v));
  if (value && typeof value === "object") {
    const keys = Object.keys(value);
    for (let i = keys.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [keys[i], keys[j]] = [keys[j], keys[i]];
    }
    return Object.fromEntries(keys.map((k) => [k, shuffleKeys(rng, value[k])]));
  }
  return value;
}
function randJson(rng, depth) {
  const roll = rng();
  if (depth <= 0 || roll < 0.35)
    return pick(rng, [null, true, false, 0, 1, -7, 3.25,
      randInt(rng, -1_000_000, 1_000_000), "", "x", "USDC", DEST]);
  if (roll < 0.6)
    return Array.from({ length: randInt(rng, 0, 4) },
      () => randJson(rng, depth - 1));
  const pool = ["amount", "destination", "status", "codes", "network",
    "checkedAt", "assetCode", "memo", "source", "ledgerSequence"];
  const keys = [...pool].sort(() => rng() - 0.5)
    .slice(0, randInt(rng, 1, 6));
  return Object.fromEntries(keys.map((k) => [k, randJson(rng, depth - 1)]));
}

test("property: receipt + canonicalJson determinism", async (t) => {
  const rng = rngFor(0x4d5e6f);
  const c = collector();
  let cases = 0;

  for (let i = 0; i < 500; i++) {
    const value = randJson(rng, 4);
    const shuffled = shuffleKeys(rng, value);
    cases++;
    c.check(canonicalJson(value) === canonicalJson(shuffled),
      `canonicalJson #${i}: key order changed output for ${JSON.stringify(value)}`);
    c.check(canonicalJson(JSON.parse(canonicalJson(value))) ===
      canonicalJson(value),
      `canonicalJson #${i}: not stable under JSON roundtrip`);
  }

  for (let i = 0; i < 300; i++) {
    const amount = randAmount(rng);
    const destBalance = randAmount(rng);
    const destLimit = destBalance + randAmount(rng);
    const result = evaluatePayment(payUsdc(amount),
      ctx(destWithTl(destBalance, destLimit),
        senderWithTl(amount + randAmount(rng))));
    const [r1, r2] = await Promise.all([
      verdictReceipt(result, "mainnet"),
      verdictReceipt(result, "mainnet"),
    ]);
    const r3 = await verdictReceipt(shuffleKeys(rng, result), "mainnet");
    cases++;
    c.check(/^[0-9a-f]{64}$/.test(r1.digest),
      `receipt #${i}: digest not sha256 hex: ${r1.digest}`);
    c.check(JSON.stringify(r1) === JSON.stringify(r2),
      `receipt #${i}: same input produced different receipts`);
    c.check(r1.digest === r3.digest,
      `receipt #${i}: key order changed digest ${r1.digest} -> ${r3.digest}`);
    // Sensitivity control: a 1-stroop amount change must move the digest.
    const mutated = { ...result, input: { ...result.input, amount: fmt(amount + 1) } };
    const r4 = await verdictReceipt(mutated, "mainnet");
    c.check(r4.digest !== r1.digest,
      `receipt #${i}: amount+1 stroop kept digest ${r1.digest}`);
  }

  c.assertNone(t, "invariant4 receipt-determinism", cases);
});

// ------------------------------------------------------------------
// Invariant 5: repair never changes the payment amount or recipient.
// Every delivery step (payment / claimable / split tranches / memo
// correction / fee-bump inner payment) must carry the original
// amount (tranches must sum to it) and the original destination;
// plan.input must echo the verdict input untouched.
// ------------------------------------------------------------------
test("property: repair steps preserve amount and destination", (t) => {
  const rng = rngFor(0x5e6f70);
  const c = collector();
  let cases = 0;

  const checkPlan = (label, i, amount, input, result, plan, remaining = null, inputBefore = null) => {
    cases++;
    c.check(plan.input.destination === input.destination &&
      parseInputAmountStroops(plan.input.amount) === BigInt(amount),
      `${label} #${i}: plan.input changed payment: ${JSON.stringify(plan.input)} vs amount=${amount} dest=${input.destination}`);
    // result.input is the verdict's canonicalized copy of the input
    // (amount spelling may differ); the invariant is that planning
    // does not mutate it further.
    if (inputBefore !== null)
      c.check(JSON.stringify(result.input) === inputBefore,
        `${label} #${i}: buildRepairPlan mutated result.input`);
    let deliverySteps = 0;
    let createStartingBalance = null;
    let hasAmountStep = false;
    for (const step of plan.steps) {
      const p = step.params || {};
      if (step.kind === "create_account") {
        // For amount >= 1 XLM the create itself is the delivery
        // (startingBalance == amount, no separate payment step).
        deliverySteps++;
        createStartingBalance = p.startingBalance;
      }
      if (p.amount !== undefined) {
        deliverySteps++;
        hasAmountStep = true;
        c.check(parseInputAmountStroops(p.amount) === BigInt(amount),
          `${label} #${i}: step ${step.kind} amount=${p.amount}, expected ${fmt(amount)}`);
      }
      for (const key of ["destination", "innerDestination"])
        if (p[key] !== undefined)
          c.check(p[key] === input.destination,
            `${label} #${i}: step ${step.kind} ${key}=${p[key]}, expected ${input.destination}`);
      if (Array.isArray(p.tranches)) {
        deliverySteps++;
        const sum = p.tranches.reduce(
          (acc, x) => acc + (parseInputAmountStroops(x) ?? -1n), 0n);
        c.check(sum === BigInt(amount),
          `${label} #${i}: split tranches sum to ${sum} stroops in ${p.tranches.length} tranches, expected amount=${amount} (remaining capacity=${remaining})`);
        if (remaining !== null)
          c.check(p.tranches.every((x) =>
            parseInputAmountStroops(x) > 0n &&
            parseInputAmountStroops(x) <= BigInt(remaining)),
            `${label} #${i}: tranche outside (0, remaining=${remaining}]: ${p.tranches.slice(0, 3)}...`);
      }
    }
    if (createStartingBalance !== null && !hasAmountStep)
      c.check(parseInputAmountStroops(createStartingBalance) ===
        BigInt(amount),
        `${label} #${i}: create_account startingBalance=${createStartingBalance} is the sole delivery but != amount ${fmt(amount)}`);
    c.check(deliverySteps >= 1,
      `${label} #${i}: plan has no delivery step (status=${plan.status}, steps=${plan.steps.map((s) => s.kind).join(",")})`);
  };

  const withContext = (result, account) => {
    result.context = { account, baseReserve: 0.5, network: "mainnet" };
    return result;
  };

  // Trustline full -> raise_limit + split alternative + payment.
  // First case is the minimal split boundary: amount 101 stroops,
  // remaining capacity 1 stroop.
  for (let i = 0; i < 300; i++) {
    let amount, balance, buying, remaining;
    if (i === 0) { amount = 101; balance = 0; buying = 0; remaining = 1; }
    else {
      amount = Math.max(2, randAmount(rng));
      balance = randAmount(rng);
      buying = rng() < 0.5 ? 0 : randAmount(rng);
      remaining = randInt(rng, 0, amount - 1);
    }
    const limit = balance + buying + remaining;
    const input = payUsdc(amount);
    const account = destWithTl(balance, limit, buying);
    const result = withContext(evaluatePayment(input,
      ctx(account, senderWithTl(amount + randAmount(rng)))), account);
    c.check(result.status === "WILL_FAIL",
      `line-full #${i}: setup verdict ${result.status}, expected WILL_FAIL (amount=${amount} remaining=${remaining})`);
    const inputBefore = JSON.stringify(result.input);
    const plan = buildRepairPlan(result);
    const raise = plan.steps.find((s) => s.kind === "raise_limit");
    if (raise)
      c.check(parseInputAmountStroops(raise.params.exactLimit) ===
        BigInt(balance + buying + amount),
        `line-full #${i}: raise_limit exactLimit=${raise.params.exactLimit}, expected ${fmt(balance + buying + amount)}`);
    checkPlan("line-full", i, amount, input, result, plan, remaining, inputBefore);
  }

  // No trustline -> change_trust + payment / claimable alternative.
  for (let i = 0; i < 200; i++) {
    const amount = randAmount(rng);
    const input = payUsdc(amount);
    const account = acct(DEST, [nativeBal(100_000_000)], 0);
    const result = withContext(evaluatePayment(input,
      ctx(account, senderWithTl(amount + randAmount(rng)))), account);
    const inputBefore = JSON.stringify(result.input);
    const plan = buildRepairPlan(result,
      rng() < 0.5 ? { preferClaimable: true } : {});
    checkPlan("no-trust", i, amount, input, result, plan, null, inputBefore);
  }

  // Destination does not exist (issued asset) -> sponsored setup or
  // claimable, then payment of the original amount to the original
  // destination.
  for (let i = 0; i < 100; i++) {
    const amount = randAmount(rng);
    const input = payUsdc(amount);
    const result = withContext(evaluatePayment(input,
      ctx(null, senderWithTl(amount + randAmount(rng)))), null);
    const inputBefore = JSON.stringify(result.input);
    const plan = buildRepairPlan(result,
      rng() < 0.5 ? { preferClaimable: true } : {});
    checkPlan("no-destination", i, amount, input, result, plan, null, inputBefore);
  }

  // Destination does not exist (native) -> create_account to the
  // original destination; the payment step (when present) keeps the
  // original amount. startingBalance is account funding, checked
  // only for destination, not as the payment amount.
  for (let i = 0; i < 50; i++) {
    const amount = randAmount(rng);
    const input = payXlm(amount);
    const sender = acct(SRC, [nativeBal(amount + 1_000_000_000)], 0);
    const result = withContext(
      evaluatePayment(input, ctx(null, sender)), null);
    const inputBefore = JSON.stringify(result.input);
    const plan = buildRepairPlan(result);
    checkPlan("no-destination-native", i, amount, input, result, plan, null, inputBefore);
  }

  c.assertNone(t, "invariant5 repair-preserves-payment", cases);
});
