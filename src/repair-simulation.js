// Advanced repair intelligence: simulate a plan against verdict context,
// validate generated XDR before presenting, recheck after proposed repairs.
import { evaluatePayment, fmtStroops, parseInputAmountStroops } from "./core.js";
// Synthetic post-repair balances must use canonical provider decimal
// spelling (exactly 7 fraction digits) or the strict provider-format
// validation correctly reads the simulation itself as malformed.
const canonicalDecimal = (v) => {
  const stroops = parseInputAmountStroops(v);
  return stroops === null ? v : fmtStroops(stroops);
};
import { validateUnsignedXdr } from "./guardian.js";
import { responsibleParty, repairability } from "./intelligence.js";

export function explainPlan(result, plan) {
  return { status: plan.status, repairability: repairability(result, plan),
    rootCauses: result.findings.filter((f) => f.severity !== "info")
      .map((f) => ({ code: f.code, responsible: responsibleParty(f.code), explanation: f.message, fix: f.fix })),
    steps: plan.steps.map((s, i) => ({ order: i + 1, kind: s.kind, signerRole: s.signerRole,
      signer: s.signer, feePayer: s.feePayer, reserveLockedXlm: s.reserveLockedXlm,
      prerequisites: s.prerequisites, warning: s.warning })) };
}
// Apply the state changes a plan promises (trustline opened/raised,
// authorization granted, account created) to a cloned context and re-run
// the verdict. This is a local simulation, labelled as such: the real
// recheck is gatecheckOne after steps confirm on-chain.
export function simulateRepair(result, plan) {
  if (!result.context) return { simulated: false, reason: "no verdict context; re-run with includeContext" };
  const ctx = structuredClone({ ...result.context, account: result.context.account,
    issuerAccount: result.context.issuerAccount, sourceAccount: result.context.sourceAccount });
  const input = { ...result.input };
  for (const s of plan.steps) {
    const p = s.params || {};
    if ((s.kind === "change_trust" || s.kind === "raise_limit") && ctx.account) {
      const tl = ctx.account.balances.find((b) => b.asset_code === p.assetCode && b.asset_issuer === p.assetIssuer);
      if (tl) { tl.limit = canonicalDecimal(p.limit); tl.is_authorized = true; }
      else { ctx.account.balances.push({ asset_type: "credit_alphanum4", asset_code: p.assetCode,
        asset_issuer: p.assetIssuer, balance: "0.0000000", limit: canonicalDecimal(p.limit), is_authorized: true,
        buying_liabilities: "0.0000000", selling_liabilities: "0.0000000", is_clawback_enabled: false });
        if (Number.isSafeInteger(ctx.account.subentry_count))
          ctx.account.subentry_count += 1; }
    }
    if (s.kind === "issuer_authorize" && ctx.account)
      for (const b of ctx.account.balances) if (b.asset_code === p.assetCode) b.is_authorized = true;
    if (s.kind === "create_account" && !ctx.account)
      ctx.account = { id: p.destination || input.destination,
        balances: [{ asset_type: "native", balance: canonicalDecimal(p.startingBalance) }],
        subentry_count: 0, num_sponsoring: 0, num_sponsored: 0, data: {}, flags: { auth_required: false, auth_revocable: false, auth_immutable: false, auth_clawback_enabled: false } };
    if (s.kind === "sponsored_create_trustline" && !ctx.account)
      ctx.account = { id: p.destination || input.destination,
        balances: [{ asset_type: "native", balance: "0.0000000", buying_liabilities: "0.0000000", selling_liabilities: "0.0000000" },
        { asset_type: "credit_alphanum4", asset_code: p.assetCode, asset_issuer: p.assetIssuer,
          balance: "0.0000000", limit: canonicalDecimal(p.limit), is_authorized: true, buying_liabilities: "0.0000000",
          selling_liabilities: "0.0000000", is_clawback_enabled: false }],
        subentry_count: 1, num_sponsoring: 0, num_sponsored: 2, data: {}, flags: { auth_required: false, auth_revocable: false, auth_immutable: false, auth_clawback_enabled: false } };
    if (s.kind === "memo_correction") { input.memo = p.memo || input.memo; if (p.destination) input.destination = p.destination; }
    if (s.kind === "replace_issuer") { input.assetCode = p.assetCode; input.assetIssuer = p.assetIssuer; }
  }
  const after = evaluatePayment(input, { ...ctx, network: ctx.network || "mainnet",
    freshness: ctx.freshness || { state: "FRESH", ageSeconds: 0, maxAgeSeconds: 60, reason: "local simulation of promised repair effects" } });
  return { simulated: true, beforeStatus: result.status, afterStatus: after.status,
    afterCodes: after.findings.map((f) => f.code),
    note: "Local state simulation of promised repair effects; not on-chain proof. Re-check after steps confirm." };
}
export function validatePlanXdr(plan, SDK, network) {
  return plan.steps.map((s) => ({ step: s.id, kind: s.kind,
    validation: s.unsignedXdr ? validateUnsignedXdr(s.unsignedXdr, SDK, network, { expectedSource: s.signer, allowedOpSources: [s.signer, s.params?.destination].filter(Boolean) })
      : { valid: null, reason: "no XDR built for this step (instruction or not requested)" } }));
}
