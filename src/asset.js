// Asset Intelligence: issuer identity verification kept SEPARATE from risk
// signals. Identity = registry match + on-chain facts. Risk = explainable
// signals with timestamps. Never merges the two into one opaque score.
import { KNOWN_ISSUERS, lookupKnownIssuer, validateAddress } from "./core.js";

export async function assetIntelligence(client, assetCode, assetIssuer, opts = {}) {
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
    issuerAccount = await client.account(issuer).catch(() => undefined);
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
    const d = await client.get(`/assets?asset_code=${encodeURIComponent(code)}&asset_issuer=${encodeURIComponent(issuer)}`).catch(() => null);
    const rec = d?._embedded?.records?.[0];
    if (rec) assetStats = { accountsAuthorized: rec.accounts?.authorized ?? null,
      accountsUnauthorized: rec.accounts?.unauthorized ?? null,
      balancesAuthorized: rec.balances?.authorized ?? null,
      claimableBalances: rec.claimable_balances_amount ?? null,
      liquidityPools: rec.liquidity_pools_amount ?? null,
      flags: rec.flags || null };
    // Same code, other issuers: look-alike surface size.
    const all = await client.get(`/assets?asset_code=${encodeURIComponent(code)}&limit=200`).catch(() => null);
    const recs = all?._embedded?.records || [];
    if (recs.length > 1) signals.push({ code: "code_collision_surface", severity: "medium",
      explanation: `${recs.length}${recs.length >= 200 ? "+" : ""} issuers use asset code ${code} on this network; code alone never identifies the asset.`,
      checkedAt });
    identity.issuersUsingCodeSampled = recs.length;
  }
  if (known && known.issuer !== issuer) signals.push({ code: "lookalike_issuer", severity: "high",
    explanation: `Known ${known.name} issuer is ${known.issuer}; this issuer differs.`, checkedAt });
  if (known && !known.exactCase) signals.push({ code: "case_variant_code", severity: "high",
    explanation: `Code casing differs from known ${known.code}; Stellar codes are case-sensitive.`, checkedAt });
  const ledger = await client.latestLedger().catch(() => null);
  return { identity, assetStats, riskSignals: signals,
    provenance: { network: client.network, checkedAt,
      ledgerSequence: ledger?.sequence ?? null, ledgerClosedAt: ledger?.closedAt ?? null,
      source: `Horizon ${client.network} /accounts + /assets` },
    limitations: ["Registry covers 7 verified issuers; UNREGISTERED is not proof of fraud.",
      "Issuer activity/history beyond current account state needs an indexer; not claimed here.",
      "Risk signals are explainable facts, not a safety score or investment advice."] };
}
