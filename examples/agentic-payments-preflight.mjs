// Agentic-payments preflight example (x402-style payment requirements +
// MPP-style session cap), OFFLINE with fixture data.
//
//   node examples/agentic-payments-preflight.mjs
//
// This is a SELF-BUILT example written for this repo. It is NOT an
// official x402, MPP, or Stellar integration, it does not talk to any
// facilitator or network, and it never signs anything. It shows where
// Gatecheck fits in an agent payment flow: a build-only / preflight
// layer that checks the payment requirements BEFORE the host's wallet
// signs a Soroban authorization entry (x402) or opens/continues a
// payment session (MPP). Signing, settlement, and session channels stay
// with the host, its wallet, and its chosen facilitator.
//
// Checks demonstrated, all with existing Gatecheck APIs:
//   1. asset identity   - lookupKnownIssuer + policy allowedAssets
//                         (a look-alike USDC issuer is blocked)
//   2. recipient        - validateAddress + evaluatePayment verdict
//                         over a fixture ledger record (trustline etc.)
//   3. amount           - toStroops exact parsing + policy
//                         per-transaction limit
//   4. facilitator      - validateAddress + a HOST allowlist. Gatecheck
//                         has no facilitator registry; which facilitators
//                         are acceptable is a host decision, shown here
//                         as an explicit host check, not a Gatecheck
//                         verdict.
//   5. MPP session cap  - cumulative session spend vs a cap, evaluated
//                         with evaluateAgentPolicy. Gatecheck policy has
//                         no MPP session primitive; this example maps the
//                         session cap onto the policy daily limit and the
//                         host supplies cumulative spend as spentToday.
//                         The host owns the session window and state.
import assert from "node:assert/strict";
import {
  KNOWN_ISSUERS, evaluatePayment, lookupKnownIssuer, toStroops,
  validateAddress,
} from "../src/core.js";
import { createAgentRiskPolicy, evaluateAgentPolicy } from "../src/policy.js";

const USDC_ISSUER = KNOWN_ISSUERS.USDC.issuer;
// Fixture addresses (no funds move; nothing is signed or submitted).
const RECIPIENT = "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H";
const FACILITATOR = "GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH";
const LOOKALIKE_ISSUER = "GAVU7F5JQFKGWNJXAEML466TBS6J6APVWRWOVN5KWOTPBPMRFJF2NX5Y";

// Host configuration: the agent cannot loosen any of this.
const HOST_FACILITATOR_ALLOWLIST = new Set([FACILITATOR]);
const policy = createAgentRiskPolicy({
  id: "agentic-payments-example",
  network: "mainnet",
  recipientAllowlist: [RECIPIENT],
  allowedAssets: [{ code: "USDC", issuer: USDC_ISSUER }],
  spendingLimits: [{
    asset: { code: "USDC", issuer: USDC_ISSUER },
    perTransaction: "1", // 1 USDC max per x402 payment
    daily: "1",          // reused as the MPP session cap below
  }],
  requireSpendingWindow: true,
});

// Fixture ledger record for the recipient (offline stand-in for a
// Horizon/RPC read; in production use gatecheckOne with a provider so
// provenance and freshness are attached to the verdict).
const fixtureCtx = (issuer) => ({
  account: {
    id: RECIPIENT, subentry_count: 1, num_sponsoring: 0, num_sponsored: 0,
    data: {},
    balances: [{
      asset_type: "credit_alphanum4", asset_code: "USDC",
      asset_issuer: issuer, balance: "5.0000000", limit: "100.0000000",
      buying_liabilities: "0.0000000", is_authorized: true,
    }],
  },
  issuerAccount: {
    id: issuer, account_id: issuer,
    flags: { auth_required: false, auth_revocable: false,
      auth_immutable: false, auth_clawback_enabled: false },
  },
  baseReserve: 0.5, network: "mainnet",
  freshness: { state: "FRESH", ageSeconds: 0, maxAgeSeconds: 60 },
  checkedAt: new Date().toISOString(),
});

// Simplified, self-built fixture shaped like x402 payment requirements.
// Field names are illustrative, not a claim about any wire format.
function preflightX402(requirements, { spentToday = "0" } = {}) {
  const checks = [];
  const { asset, payTo, amount, facilitator } = requirements;

  const known = lookupKnownIssuer(KNOWN_ISSUERS, asset.code);
  checks.push({ check: "asset_known_issuer",
    ok: Boolean(known?.exactCase && known.issuer === asset.issuer),
    detail: known ? `${asset.code} registry issuer match: ${known.issuer === asset.issuer}` : `${asset.code} not in registry` });

  checks.push({ check: "recipient_address",
    ok: validateAddress(payTo).ok, detail: `payTo kind: ${validateAddress(payTo).kind}` });

  checks.push({ check: "amount_parse",
    ok: toStroops(amount) !== null && toStroops(amount) > 0n,
    detail: `amount ${amount} = ${toStroops(amount)} stroops` });

  checks.push({ check: "facilitator_host_allowlist",
    ok: validateAddress(facilitator).ok && HOST_FACILITATOR_ALLOWLIST.has(facilitator),
    detail: "host allowlist (Gatecheck has no facilitator registry)" });

  const verdict = evaluatePayment(
    { destination: payTo, amount, assetCode: asset.code,
      assetIssuer: asset.issuer, memo: "" },
    fixtureCtx(asset.issuer));
  checks.push({ check: "gatecheck_verdict", ok: verdict.status === "GO",
    detail: `${verdict.status} (${verdict.findings.map((f) => f.code).join(", ")})` });

  const decision = evaluateAgentPolicy(policy,
    { destination: payTo, amount, assetCode: asset.code,
      assetIssuer: asset.issuer, network: "mainnet" },
    { spentToday, window: "example-session", asOf: new Date() });
  checks.push({ check: "policy_gate", ok: decision.decision === "ALLOW",
    detail: `${decision.decision} (${decision.reasonCodes.join(", ") || "within limits"})` });

  const pass = checks.every((c) => c.ok);
  return {
    // PASS only means the host may proceed to its own signing step.
    // Gatecheck does not sign the authorization entry.
    decision: pass ? "PREFLIGHT_PASS_HOST_MAY_SIGN" : "BLOCK_DO_NOT_SIGN",
    checks,
  };
}

const goodRequirements = {
  scheme: "exact", network: "stellar-mainnet-fixture",
  asset: { code: "USDC", issuer: USDC_ISSUER },
  payTo: RECIPIENT, amount: "0.25", facilitator: FACILITATOR,
  maxTimeoutSeconds: 60,
};

const scenarios = [
  ["x402 good requirements", preflightX402(goodRequirements),
    "PREFLIGHT_PASS_HOST_MAY_SIGN"],
  ["x402 look-alike USDC issuer", preflightX402({ ...goodRequirements,
    asset: { code: "USDC", issuer: LOOKALIKE_ISSUER } }), "BLOCK_DO_NOT_SIGN"],
  ["x402 facilitator not allowlisted", preflightX402({ ...goodRequirements,
    facilitator: RECIPIENT }), "BLOCK_DO_NOT_SIGN"],
  ["x402 amount above per-transaction cap", preflightX402(
    { ...goodRequirements, amount: "2" }), "BLOCK_DO_NOT_SIGN"],
];

for (const [name, result, expected] of scenarios) {
  console.log(`\n${name}: ${result.decision}`);
  for (const c of result.checks)
    console.log(`  ${c.ok ? "ok  " : "FAIL"} ${c.check}: ${c.detail}`);
  assert.equal(result.decision, expected, name);
}

// MPP-style session cap: three 0.4 USDC charges against a 1 USDC
// session cap. The first two fit cumulatively (0.4, 0.8); the third
// would reach 1.2 and is denied before any session voucher is signed.
console.log("\nMPP session cap (cap 1 USDC, charges 0.4 x3):");
let cumulative = "0";
const sessionDecisions = [];
for (let i = 1; i <= 3; i++) {
  const decision = evaluateAgentPolicy(policy,
    { destination: RECIPIENT, amount: "0.4", assetCode: "USDC",
      assetIssuer: USDC_ISSUER, network: "mainnet" },
    { spentToday: cumulative, window: "example-session", asOf: new Date() });
  console.log(`  charge ${i}: cumulative before=${cumulative} ` +
    `decision=${decision.decision} (${decision.reasonCodes.join(", ") || "within cap"})`);
  sessionDecisions.push(decision.decision);
  if (decision.decision === "ALLOW")
    cumulative = String(Number(cumulative) + 0.4);
}
assert.deepEqual(sessionDecisions, ["ALLOW", "ALLOW", "DENY"]);

console.log("\nAll example assertions passed. No network, no signing, " +
  "no settlement: preflight only.");
