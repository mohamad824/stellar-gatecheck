// v2.1.6 general fixes decided in docs/heldout6-plan.md (stage 1),
// implemented before held-out #6 was run:
// (1) duplicate reset narrowed to issuer mint/burn supply cycles —
//     ordinary round trip / partial return / third-party / failed
//     intervening rows do not reset duplicate identity;
// (2) exact-BigInt exponent amount parsing for USER input only —
//     provider-data parsing stays strict plain-decimal, policy and
//     spending-reservation host surfaces stay plain-only, SEP-7
//     keeps refusing exponent notation.
// Classes deliberately untouched: muxed+memo RISKY, subentry
// consistency RISKY, SEP-29 garbage RISKY, extreme fee estimate
// RISKY (covered by their existing tests).
import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluatePayment, flagDuplicatePayments,
  parseInputAmountStroops, canonicalInputAmount, toStroops,
  fmtStroops, KNOWN_ISSUERS } from "../src/core.js";
import { createAgentRiskPolicy, evaluateAgentPolicy }
  from "../src/policy.js";

const ISSUER = KNOWN_ISSUERS.USDC.issuer;
const DEST = "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H";
const SRC = "GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH";
const THIRD = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
const FLAGS = { auth_required: false, auth_revocable: false,
  auth_immutable: false, auth_clawback_enabled: false };
const native = (balance) => ({ asset_type: "native", balance,
  buying_liabilities: "0.0000000", selling_liabilities: "0.0000000" });
const tl = (over = {}) => ({ asset_type: "credit_alphanum4",
  asset_code: "USDC", asset_issuer: ISSUER, balance: "100.0000000",
  limit: "1000.0000000", buying_liabilities: "0.0000000",
  selling_liabilities: "0.0000000", is_authorized: true, ...over });
const acct = (id, balances) => ({ id, account_id: id, balances,
  subentry_count: 1, num_sponsoring: 0, num_sponsored: 0, data: {},
  flags: { ...FLAGS } });
const codes = (r) => r.findings.map((f) => f.code);

// ---------- (1) duplicate reset narrowing ----------
const row = (source, destination, amount = "10", status = "GO",
  asset = { assetCode: "USDC", assetIssuer: ISSUER }) => ({
  status, findings: [], checkedAt: "2026-12-17T00:00:00Z",
  input: { source, destination, amount, memo: "", ...asset } });
const dupFlagged = (rows) => {
  flagDuplicatePayments(rows);
  return rows.map((r) => codes(r).includes("duplicate_payment"));
};

test("v216 dup: ordinary round trip does not reset (N030.3 shape)", () => {
  const rows = [row(SRC, DEST), row(DEST, SRC), row(SRC, DEST)];
  assert.deepEqual(dupFlagged(rows), [false, false, true]);
  assert.equal(rows[2].status, "RISKY");
});

test("v216 dup: partial return / different amount does not reset", () => {
  assert.deepEqual(dupFlagged(
    [row(SRC, DEST, "10"), row(DEST, SRC, "4"), row(SRC, DEST, "10")]),
    [false, false, true]);
  assert.deepEqual(dupFlagged(
    [row(SRC, DEST, "10"), row(DEST, SRC, "25"), row(SRC, DEST, "10")]),
    [false, false, true]);
});

test("v216 dup: third-party intervening row does not reset", () => {
  assert.deepEqual(dupFlagged(
    [row(SRC, DEST), row(DEST, THIRD), row(SRC, DEST)]),
    [false, false, true]);
  assert.deepEqual(dupFlagged(
    [row(SRC, DEST), row(THIRD, SRC), row(SRC, DEST)]),
    [false, false, true]);
});

test("v216 dup: failed intervening opposite row does not reset", () => {
  assert.deepEqual(dupFlagged(
    [row(SRC, DEST), row(DEST, SRC, "10", "WILL_FAIL"), row(SRC, DEST)]),
    [false, false, true]);
  assert.deepEqual(dupFlagged(
    [row(SRC, DEST), row(DEST, SRC, "10", "ERROR"), row(SRC, DEST)]),
    [false, false, true]);
});

test("v216 dup: native round trip does not reset", () => {
  const xlm = { assetCode: "XLM", assetIssuer: "" };
  assert.deepEqual(dupFlagged(
    [row(SRC, DEST, "10", "GO", xlm), row(DEST, SRC, "10", "GO", xlm),
     row(SRC, DEST, "10", "GO", xlm)]),
    [false, false, true]);
});

test("v216 dup: mint-burn-mint supply cycle stays clean", () => {
  const rows = [row(ISSUER, DEST), row(DEST, ISSUER), row(ISSUER, DEST)];
  assert.deepEqual(dupFlagged(rows), [false, false, false]);
  assert.deepEqual(rows.map((r) => r.status), ["GO", "GO", "GO"]);
});

test("v216 dup: burn-mint-burn supply cycle stays clean", () => {
  assert.deepEqual(dupFlagged(
    [row(DEST, ISSUER), row(ISSUER, DEST), row(DEST, ISSUER)]),
    [false, false, false]);
});

test("v216 dup: issuer cycle of a different asset does not reset", () => {
  const other = { assetCode: "EURT", assetIssuer: THIRD };
  assert.deepEqual(dupFlagged(
    [row(SRC, DEST), row(DEST, SRC, "10", "GO", other), row(SRC, DEST)]),
    [false, false, true]);
});

test("v216 dup: plain repeat and retry-after-failure unchanged", () => {
  assert.deepEqual(dupFlagged([row(SRC, DEST), row(SRC, DEST)]),
    [false, true]);
  assert.deepEqual(dupFlagged(
    [row(SRC, DEST, "10", "WILL_FAIL"), row(SRC, DEST)]),
    [false, false]);
});

test("v216 dup: exponent spelling duplicates plain spelling", () => {
  assert.deepEqual(dupFlagged(
    [row(SRC, DEST, "1e1"), row(SRC, DEST, "10")]), [false, true]);
  assert.deepEqual(dupFlagged(
    [row(SRC, DEST, "10.0000000"), row(SRC, DEST, "1.0E+1")]),
    [false, true]);
});

// ---------- (2) exponent amount parser ----------
test("v216 exp: exact values and canonical plain form", () => {
  const cases = [
    ["1e2", 1000000000n, "100"], ["1E-7", 1n, "0.0000001"],
    ["3.21e2", 3210000000n, "321"], ["2.5e1", 250000000n, "25"],
    ["1e0", 10000000n, "1"], ["+1e1", 100000000n, "10"],
    ["1e+2", 1000000000n, "100"], [".5e1", 50000000n, "5"],
    ["5.e1", 500000000n, "50"], ["0e5", 0n, "0"],
    ["0.0000001e0", 1n, "0.0000001"],
    ["1.00000001e1", 100000001n, "10.0000001"],
    ["9223372036854775807e-7", 9223372036854775807n,
      "922337203685.4775807"],
    ["9.223372036854775807e11", 9223372036854775807n,
      "922337203685.4775807"],
    [" 1e1 ", 100000000n, "10"],
  ];
  for (const [input, stroops, canonical] of cases) {
    assert.equal(parseInputAmountStroops(input), stroops, input);
    assert.equal(canonicalInputAmount(input), canonical, input);
  }
});

test("v216 exp: sub-stroop / over-int64 / negative / malformed rejected", () => {
  for (const bad of ["1e-8", "1.5e-7", "0.1e-7", "1e100", "1e12",
      "9223372036854775808e-7", "-1e2", "-0e0", "1e", "e2", "1e+",
      "1e2.5", "1ee2", "1e2e3", "1.2.3e4", "1,0e2", "0x1e2",
      "1 e2", "1e 2", "+-1e2", "Infinity", "NaN"])
    assert.equal(parseInputAmountStroops(bad), null, bad);
});

test("v216 exp: work caps reject by inspection (anti-DoS)", () => {
  // |exponent| > 40, exponent digit count > 4, mantissa digits
  // > 32, total length > 40: all rejected before any BigInt power.
  for (const bad of ["1e41", "1e-41", "1e1000000", "1e-1000000",
      "1e9999", "1e00041", "9".repeat(33) + "e-30",
      "1" + "0".repeat(39) + "e0", "0." + "0".repeat(38) + "1e40"])
    assert.equal(parseInputAmountStroops(bad), null, bad);
  // Boundary: |exponent| = 40 with a compensating mantissa is exact.
  assert.equal(parseInputAmountStroops("1e-40"), null); // sub-stroop
  assert.equal(parseInputAmountStroops("10000000000000000000000000000000e-40"),
    null); // 32-digit mantissa cap is 32; this is 32 digits, value 1e-10
  assert.equal(
    parseInputAmountStroops("100000000000000000000000000000000e-40"),
    null); // 33 mantissa digits: capped
});

test("v216 exp: provider parser stays strict plain-decimal", () => {
  for (const bad of ["1e2", "1E-7", "+5", "5."])
    assert.equal(toStroops(bad), null, bad);
  assert.equal(toStroops("5.0000000"), 50000000n);
});

test("v216 exp: verdict canonicalizes exponent amount; receipt input plain", () => {
  const dest = acct(DEST, [native("10.0000000"), tl()]);
  const src = acct(SRC, [native("10.0000000"), tl()]);
  const ctx = { account: dest, sourceAccount: src,
    issuerAccount: acct(ISSUER, [native("100.0000000")]),
    baseReserve: 0.5, baseReserveStroops: 5000000, feeStroops: 100,
    network: "mainnet",
    freshness: { state: "FRESH", ageSeconds: 0, maxAgeSeconds: 60 },
    checkedAt: "2026-12-17T00:00:00Z" };
  const r = evaluatePayment({ destination: DEST, amount: "2.5e1",
    assetCode: "USDC", assetIssuer: ISSUER, memo: "", source: SRC }, ctx);
  assert.equal(r.status, "GO");
  assert.equal(r.input.amount, "25");
  // Provider balance in exponent form is malformed data, not trust.
  const badDest = acct(DEST, [native("10.0000000"),
    tl({ balance: "1e2" })]);
  const bad = evaluatePayment({ destination: DEST, amount: "25",
    assetCode: "USDC", assetIssuer: ISSUER, memo: "", source: SRC },
    { ...ctx, account: badDest });
  assert.equal(bad.status, "RISKY");
  assert.ok(codes(bad).includes("provider_data_malformed"));
});

test("v216 exp: policy host surface stays plain-only", () => {
  const policy = createAgentRiskPolicy({ id: "a", network: "mainnet",
    recipientAllowlist: [DEST],
    allowedAssets: [{ code: "USDC", issuer: ISSUER }],
    spendingLimits: [{ asset: { code: "USDC", issuer: ISSUER },
      perTransaction: "100", daily: "500" }] });
  const decision = evaluateAgentPolicy(policy,
    { destination: DEST, amount: "1e1", assetCode: "USDC",
      assetIssuer: ISSUER, network: "mainnet" },
    { spentToday: "0", window: "2026-12-17" });
  assert.equal(decision.allowed, false);
});

// Property: exponent spelling of a plain amount parses to exactly
// the plain parser's stroops, for deterministic pseudo-random
// mantissas/exponents (equivalence with the plain-decimal parser).
test("v216 exp property: exponent form equals plain form", () => {
  let seed = 0x216;
  const rand = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff);
  let checked = 0;
  for (let i = 0; i < 2000; i++) {
    // Random stroop value within int64 (<= 19 digits).
    const digits = 1 + (rand() % 19);
    let stroops = 0n;
    for (let d = 0; d < digits; d++)
      stroops = stroops * 10n + BigInt(rand() % 10);
    if (stroops > 9223372036854775807n) continue;
    const plain = fmtStroops(stroops); // "W.FFFFFFF"
    assert.equal(parseInputAmountStroops(plain), stroops);
    // Exponent spelling: mantissa = stroops digits, exponent -7,
    // with a random decimal-point placement compensated exactly.
    const mantissaDigits = String(stroops);
    const point = rand() % (mantissaDigits.length + 1);
    const mantissa = point === 0 ? `0.${mantissaDigits}`
      : point === mantissaDigits.length ? mantissaDigits
      : `${mantissaDigits.slice(0, point)}.${mantissaDigits.slice(point)}`;
    const fracDigits = point === 0 ? mantissaDigits.length
      : mantissaDigits.length - point;
    // value = mantissa * 10^exp must equal stroops / 10^7, and
    // mantissa = stroops / 10^fracDigits, so exp = fracDigits - 7.
    const exp = fracDigits - 7;
    const spelled = `${mantissa}e${exp}`;
    if (spelled.length > 40) continue;
    assert.equal(parseInputAmountStroops(spelled), stroops, spelled);
    assert.equal(canonicalInputAmount(spelled),
      canonicalInputAmount(plain), spelled);
    checked++;
  }
  assert.ok(checked > 1500, `checked=${checked}`);
});

test("v216 exp property: shifted spellings of one value agree", () => {
  // 123.4567 in many exact exponent spellings.
  const expected = parseInputAmountStroops("123.4567");
  for (const s of ["1234567e-4", "123.4567e0", "12.34567e1",
      "1.234567e2", "0.1234567e3", "12345670000000e-11",
      "1234567.0000000e-4"])
    assert.equal(parseInputAmountStroops(s), expected, s);
});
