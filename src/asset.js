// Asset Intelligence: issuer identity verification kept SEPARATE from risk
// signals. Identity = registry match + on-chain facts. Risk = explainable
// signals with timestamps. Never merges the two into one opaque score.
import { KNOWN_ISSUERS, lookupKnownIssuer, validateAddress } from "./core.js";
import { asProvider } from "./provider.js";

export async function assetIntelligence(client, assetCode, assetIssuer, opts = {}) {
  const provider = asProvider(client);
  const checkedAt = new Date().toISOString();
  const code = String(assetCode || "").trim(), issuer = String(assetIssuer || "").trim();
  const registry = opts.registry || KNOWN_ISSUERS;
  const known = lookupKnownIssuer(registry, code);
  const native = code === "XLM" && !issuer;
  const identity = {
    assetCode: code, assetIssuer: issuer || null, native,
    registryMatch: known ? { name: known.name, knownIssuer: known.issuer, exactCase: known.exactCase,
      issuerMatches: known.issuer === issuer } : null,
    verdict: native ? "NATIVE_XLM"
      : known && known.issuer === issuer && known.exactCase ? "VERIFIED_KNOWN_ISSUER"
      : known ? "LOOKALIKE_OR_CASE_VARIANT"
      : "UNREGISTERED_ISSUER",
    note: "Identity verdict is about who issued it, not whether it is safe or valuable.",
  };
  const signals = [];
  let issuerAccount = null, assetStats = null;
  if (!native && validateAddress(issuer).kind === "account") {
    issuerAccount = await provider.getAccount(issuer).catch(() => undefined);
    if (issuerAccount === null) signals.push({ code: "issuer_not_found", severity: "high",
      explanation: "Issuer account does not exist on this network.", checkedAt });
    if (issuerAccount) {
      const f = issuerAccount.flags || {};
      if (f.auth_clawback_enabled) signals.push({ code: "clawback_enabled", severity: "medium",
        explanation: "Issuer can claw back clawback-enabled trustline balances.", checkedAt });
      if (f.auth_revocable) signals.push({ code: "freeze_capable", severity: "low",
        explanation: "Issuer can freeze holder trustlines (auth_revocable); standard for regulated stablecoins.", checkedAt });
      if (f.auth_required) signals.push({ code: "authorization_required", severity: "low",
        explanation: "Each holder trustline needs issuer authorization.", checkedAt });
      const homeDomain = issuerAccount.home_domain || null;
      identity.homeDomain = homeDomain;
      identity.issuerSequence = issuerAccount.sequence;
      identity.issuerSubentries = issuerAccount.subentry_count;
      if (!homeDomain) signals.push({ code: "no_home_domain", severity: "low",
        explanation: "Issuer sets no home_domain, so no stellar.toml metadata anchor.", checkedAt });
    }
    // Asset stats: holder dominance is how the registry was verified.
    const rec = await provider.getAssetStats(code, issuer).catch(() => null);
    if (rec) assetStats = { accountsAuthorized: rec.accounts?.authorized ?? null,
      accountsUnauthorized: rec.accounts?.unauthorized ?? null,
      balancesAuthorized: rec.balances?.authorized ?? null,
      claimableBalances: rec.claimable_balances_amount ?? null,
      liquidityPools: rec.liquidity_pools_amount ?? null,
      flags: rec.flags || null };
    // Same code, other issuers: look-alike surface size.
    const recs = await provider.listAssetsByCode(code, 200).catch(() => []);
    if (recs.length > 1) signals.push({ code: "code_collision_surface", severity: "medium",
      explanation: `${recs.length}${recs.length >= 200 ? "+" : ""} issuers use asset code ${code} on this network; code alone never identifies the asset.`,
      checkedAt });
    identity.issuersUsingCodeSampled = recs.length;
  }
  if (known && known.issuer !== issuer) signals.push({ code: "lookalike_issuer", severity: "high",
    explanation: `Known ${known.name} issuer is ${known.issuer}; this issuer differs.`, checkedAt });
  if (known && !known.exactCase) signals.push({ code: "case_variant_code", severity: "high",
    explanation: `Code casing differs from known ${known.code}; Stellar codes are case-sensitive.`, checkedAt });
  const ledger = await provider.getLatestLedger().catch(() => null);
  return { identity, assetStats, riskSignals: signals,
    provenance: { network: provider.network, provider: provider.kind, checkedAt,
      ledgerSequence: ledger?.sequence ?? null, ledgerClosedAt: ledger?.closedAt ?? null,
      source: `${provider.kind === "rpc" ? "Stellar RPC" : "Horizon"} ${provider.network} account + asset stats` },
    limitations: ["Registry covers 7 verified issuers; UNREGISTERED is not proof of fraud.",
      "Issuer activity/history beyond current account state needs an indexer; not claimed here.",
      "Risk signals are explainable facts, not a safety score or investment advice."] };
}
