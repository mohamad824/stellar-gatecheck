import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluatePayment, KNOWN_ISSUERS } from "../src/core.js";
import { buildRepairPlan, repairReceipt } from "../src/repair.js";

const DEST = "GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH";
const SRC = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const ISSUER = KNOWN_ISSUERS.USDC.issuer;
const acct = (balances, extra = {}) => ({ id: DEST, balances,
  subentry_count: balances.filter((b) => b.asset_type !== "native").length,
  num_sponsoring: 0, num_sponsored: 0, data: {}, ...extra });
const nativeBal = { asset_type: "native", balance: "10.0000000" };
const issuerAcct = () => acct([nativeBal], { id: ISSUER,
  flags: { auth_required: false, auth_revocable: false,
    auth_immutable: false, auth_clawback_enabled: false } });
function verdict(input, ctx) {
  if (input.source && !("sourceAccount" in ctx))
    ctx = { ...ctx, sourceAccount: { id: input.source, account_id: input.source,
      balances: [{ asset_type: "native", balance: "100.0000000", selling_liabilities: "0.0000000" },
        { asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: ISSUER,
          balance: "1000.0000000", limit: "10000.0000000", buying_liabilities: "0.0000000",
          selling_liabilities: "0.0000000", is_authorized: true }],
      subentry_count: 1, num_sponsoring: 0, num_sponsored: 0, data: {} } };
  const r = evaluatePayment(input, { baseReserve: 0.5, network: "testnet",
    freshness: { state: "FRESH", ageSeconds: 0, maxAgeSeconds: 60 }, ...ctx });
  r.context = { account: ctx.account, sourceAccount: ctx.sourceAccount,
    baseReserve: 0.5, network: "testnet" };
  return r;
}
const noTrustPlan = (opts) => buildRepairPlan(
  verdict({ destination: DEST, amount: "25", assetCode: "USDC",
      assetIssuer: ISSUER, source: SRC },
    { account: acct([nativeBal]), issuerAccount: issuerAcct() }), opts);
const lineFullPlan = () => {
  const tl = { asset_type: "credit_alphanum4", asset_code: "USDC",
    asset_issuer: ISSUER, balance: "5.0000000", limit: "10.0000000",
    buying_liabilities: "0.0000000", is_authorized: true };
  return buildRepairPlan(
    verdict({ destination: DEST, amount: "7", assetCode: "USDC",
        assetIssuer: ISSUER, source: SRC },
      { account: acct([nativeBal, tl]), issuerAccount: issuerAcct() }));
};

test("op_no_trust: trustline+payment primary outranks claimable alternative", () => {
  const p = noTrustPlan();
  assert.equal(p.rankedOptions.length, 2);
  const [primary, alt] = p.rankedOptions;
  assert.equal(primary.kind, "primary");
  assert.equal(primary.rank, 1);
  assert.equal(primary.recommended, true);
  assert.deepEqual(primary.stepIds,
    p.steps.filter((s) => s.execution === "primary").map((s) => s.id));
  assert.equal(primary.stepCount, 2);
  assert.deepEqual(primary.signerRoles, ["recipient", "sender"]);
  assert.equal(primary.externalSigners, 1);
  assert.equal(primary.estimatedFeeStroops, 200);
  assert.equal(primary.reserveLockedXlm, 0.5);
  assert.equal(primary.riskScore, 10); // recipient dependency
  assert.equal(primary.score, 65);
  assert.ok(primary.reasons.some((r) => r.includes("recipient dependency")));
  assert.ok(primary.reasons.some((r) => r.startsWith("score = 100 - 12")));

  assert.equal(alt.kind, "alternative");
  assert.equal(alt.rank, 2);
  assert.equal(alt.recommended, false);
  // The claimable option replaces the payment delivery step and
  // bypasses the trustline step it exists to avoid waiting for.
  assert.deepEqual(alt.stepIds,
    [p.steps.find((s) => s.kind === "claimable_fallback").id]);
  assert.equal(alt.externalSigners, 0);
  assert.equal(alt.estimatedFeeStroops, 100);
  assert.equal(alt.reserveLockedXlm, 1);
  // warning 5 + claimable window/public 20 + exclusivity 5
  assert.equal(alt.riskScore, 30);
  assert.equal(alt.score, 59);
  assert.ok(alt.reasons.some((r) => r.includes("sender-only")));
  assert.ok(alt.reasons.some((r) => r.includes("claimable window/public")));
  assert.ok(primary.score > alt.score);

  assert.equal(p.recommendation.optionId, "primary");
  assert.equal(p.recommendation.title, primary.title);
  assert.match(p.recommendation.why, /score 65 \(risk 10\)/);
  assert.match(p.recommendation.why, /1 external signer role\(s\) \(recipient\)/);
  assert.match(p.recommendation.why, /0\.5000000 XLM reserve locked/);
  assert.match(p.recommendation.why, /scores 59 \(risk 30\)/);
  assert.match(p.recommendation.caution, /do not also sign an exclusive alternative/);
  assert.match(p.recommendation.caution, /Not GO until/);
});

test("op_line_full: raise-limit primary outranks conditional split despite recipient signer", () => {
  const p = lineFullPlan();
  assert.equal(p.rankedOptions.length, 2);
  const [primary, alt] = p.rankedOptions;
  assert.equal(primary.kind, "primary");
  assert.equal(primary.recommended, true);
  assert.equal(primary.externalSigners, 1);
  assert.equal(primary.stepCount, 2);
  assert.equal(primary.estimatedFeeStroops, 200);
  assert.equal(primary.reserveLockedXlm, 0);
  assert.equal(primary.riskScore, 10);
  assert.equal(primary.score, 68);

  assert.equal(alt.kind, "alternative");
  assert.deepEqual(alt.stepIds,
    [p.steps.find((s) => s.kind === "split_payment").id]);
  assert.equal(alt.externalSigners, 0);
  assert.equal(alt.stepCount, 1);
  // Split fee counts tranches: 5 + 2 into remaining capacity 5.
  assert.equal(alt.estimatedFeeStroops, 200);
  // warning 5 + conditional tranches 40 + exclusivity 5: the
  // conditional penalty is what keeps sender-only split second.
  assert.equal(alt.riskScore, 50);
  assert.equal(alt.score, 44);
  assert.ok(alt.reasons.some((r) => r.includes("conditional split tranches")));
  assert.ok(alt.reasons.some((r) => r.includes("split counted per tranche")));

  assert.equal(p.recommendation.optionId, "primary");
  assert.match(p.recommendation.why, /score 68 \(risk 10\)/);
  assert.match(p.recommendation.caution, /recipient signer step\(s\) confirm/);
});

test("ranking is deterministic across rebuilds", () => {
  assert.deepEqual(noTrustPlan().rankedOptions, noTrustPlan().rankedOptions);
  assert.deepEqual(lineFullPlan().recommendation, lineFullPlan().recommendation);
});

test("unknown base reserve: reserveLockedXlm null and risk-penalised, never assumed", () => {
  const r = verdict({ destination: DEST, amount: "25", assetCode: "USDC",
      assetIssuer: ISSUER, source: SRC },
    { account: acct([nativeBal]), issuerAccount: issuerAcct() });
  r.context = { ...r.context, baseReserve: null };
  const p = buildRepairPlan(r);
  assert.equal(p.rankedOptions.length, 2);
  for (const o of p.rankedOptions) {
    assert.equal(o.reserveLockedXlm, null);
    assert.ok(o.reasons.some((x) => x.includes("reserve locked unknown")));
  }
});

test("GO: single no_repair option, recommended, zero cost", () => {
  const tl = { asset_type: "credit_alphanum4", asset_code: "USDC",
    asset_issuer: ISSUER, balance: "0.0000000", limit: "100.0000000",
    buying_liabilities: "0.0000000", is_authorized: true };
  const r = verdict({ destination: DEST, amount: "25", assetCode: "USDC",
      assetIssuer: ISSUER, source: SRC },
    { account: acct([nativeBal, tl]), issuerAccount: issuerAcct() });
  const p = buildRepairPlan(r);
  assert.equal(p.status, "GO");
  assert.equal(p.rankedOptions.length, 1);
  const [only] = p.rankedOptions;
  assert.equal(only.kind, "no_repair");
  assert.equal(only.id, "no-repair");
  assert.deepEqual(only.stepIds, []);
  assert.equal(only.stepCount, 0);
  assert.equal(only.externalSigners, 0);
  assert.equal(only.estimatedFeeStroops, 0);
  assert.equal(only.reserveLockedXlm, 0);
  assert.equal(only.riskScore, 0);
  assert.equal(only.score, 100);
  assert.equal(only.rank, 1);
  assert.equal(only.recommended, true);
  assert.equal(p.recommendation.optionId, "no-repair");
  assert.match(p.recommendation.caution, /Re-check before sending/);
});

test("blockers / no steps: no ranked options and no recommendation", () => {
  const r = verdict({ destination: "GINVALID", amount: "5",
    assetCode: "XLM", assetIssuer: "" }, { account: null });
  const p = buildRepairPlan(r);
  assert.equal(p.status, "WILL_FAIL_NO_REPAIR");
  assert.deepEqual(p.rankedOptions, []);
  assert.equal(p.recommendation, null);
});

test("receipt binds ranked summary + recommendation; absent on pre-ranking plans", async () => {
  const p = noTrustPlan();
  const receipt = await repairReceipt(p, "testnet");
  assert.match(receipt.digest, /^[0-9a-f]{64}$/);
  assert.equal(receipt.rankedOptions.length, 2);
  assert.deepEqual(receipt.rankedOptions.map((o) => [o.id, o.rank, o.score]),
    [["primary", 1, 65], [p.rankedOptions[1].id, 2, 59]]);
  assert.equal(receipt.rankedOptions[0].recommended, true);
  assert.equal(receipt.rankedOptions[0].reasons, undefined); // summary only
  assert.deepEqual(receipt.recommendation, p.recommendation);
  // Digest-bound: swapping the recommendation changes the digest.
  const swapped = await repairReceipt({ ...p,
    recommendation: { ...p.recommendation, optionId: p.rankedOptions[1].id } },
    "testnet");
  assert.notEqual(swapped.digest, receipt.digest);
  // A plan object without ranking fields keeps the old receipt shape.
  const { rankedOptions, recommendation, ...legacy } = p;
  const legacyReceipt = await repairReceipt(legacy, "testnet");
  assert.equal("rankedOptions" in legacyReceipt, false);
  assert.equal("recommendation" in legacyReceipt, false);
});
