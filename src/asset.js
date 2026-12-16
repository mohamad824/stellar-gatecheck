// Asset Intelligence: issuer identity verification kept SEPARATE from risk
// signals. Identity = registry match + on-chain facts. Risk = explainable
// signals with timestamps. Never merges the two into one opaque score.
import { KNOWN_ISSUERS, lookupKnownIssuer, validateAddress } from "./core.js";
import { asProvider, isContractAddress, deriveSacContractId,
  resolveNetworkPassphrase } from "./provider.js";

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
      : isContractAddress(issuer) ? "CONTRACT_ASSET_UNVERIFIED"
      : known && known.issuer === issuer && known.exactCase ? "VERIFIED_KNOWN_ISSUER"
      : known ? "LOOKALIKE_OR_CASE_VARIANT"
      : "UNREGISTERED_ISSUER",
    note: "Identity verdict is about who issued it, not whether it is safe or valuable.",
  };
  // SAC / SEP-41 identity: derived only when the caller injects the
  // SDK; otherwise explicitly unverified, never guessed. Derivation
  // does not verify on-chain deployment or SEP-41 behaviour.
  if (native || validateAddress(issuer).kind === "account") {
    if (opts.sdk) {
      try { identity.sac = deriveSacContractId(opts.sdk,
        { code, issuer }, resolveNetworkPassphrase(provider.network, opts)); }
      catch (e) { identity.sac = { contractId: null, verified: false,
        reason: String(e.message || e) }; }
    } else identity.sac = { contractId: null, verified: false,
      reason: "no SDK injected (opts.sdk); SAC contract id not derived and SEP-41 behaviour unverified" };
  }
  const signals = [];
  if (isContractAddress(issuer)) signals.push({ code: "contract_issuer_not_classic_asset",
    severity: "high",
    explanation: "Issuer is a Soroban contract (C...) address: this is a SEP-41/SAC-style asset, not a classic trustline asset; classic readiness checks do not verify it.",
    checkedAt });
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
    // Truncation is explicit: a capped sample says so instead of
    // posing as the full issuer surface (truncated:null = unknown).
    const issuersTruncated = Array.isArray(recs) ? (recs.truncated ?? null) : null;
    if (recs.length > 1) signals.push({ code: "code_collision_surface", severity: "medium",
      explanation: `${recs.length}${issuersTruncated ? "+" : ""} issuers use asset code ${code} on this network${issuersTruncated ? " (sample truncated at 200; more issuers exist)" : issuersTruncated === null ? " (sample completeness unknown)" : ""}; code alone never identifies the asset.`,
      checkedAt });
    identity.issuersUsingCodeSampled = recs.length;
    identity.issuersUsingCodeTruncated = issuersTruncated;
  }
  if (known && known.issuer !== issuer) signals.push({ code: "lookalike_issuer", severity: "high",
    explanation: `Known ${known.name} issuer is ${known.issuer}; this issuer differs.`, checkedAt });
  if (known && !known.exactCase) signals.push({ code: "case_variant_code", severity: "high",
    explanation: `Code casing differs from known ${known.code}; Stellar codes are case-sensitive.`, checkedAt });
  const ledger = await provider.getLatestLedger().catch(() => null);
  const registryClassification = classifyAssetRegistry({ assetCode: code, assetIssuer: issuer,
    registry: opts.registry,
    observed: issuerAccount || assetStats ? { source: `${provider.kind} ${provider.network}`,
      timestamp: checkedAt, method: "issuer account + asset stats read from ledger provider",
      confidence: "medium",
      evidence: [issuerAccount ? "issuer account exists on-chain" : "issuer account not found",
        assetStats ? `authorized holders ${assetStats.accountsAuthorized}` : "no asset stats"] } : null });
  return { identity, registry: registryClassification, assetStats, riskSignals: signals,
    provenance: { network: provider.network, provider: provider.kind, checkedAt,
      ledgerSequence: ledger?.sequence ?? null, ledgerClosedAt: ledger?.closedAt ?? null,
      source: `${provider.kind === "rpc" ? "Stellar RPC" : "Horizon"} ${provider.network} account + asset stats` },
    limitations: [`Registry covers ${Object.keys(registry).length} verified issuers; UNREGISTERED is not proof of fraud.`,
      "Issuer activity/history beyond current account state needs an indexer; not claimed here.",
      "Risk signals are explainable facts, not a safety score or investment advice."] };
}

// --- P1: registry classification with provenance per claim ---
// VERIFIED = exact registry match (code casing + issuer). OBSERVED =
// seen on-chain / in a supplied observation but not registry-verified.
// UNKNOWN = no registry entry and no observation. None of these is a
// safety label: a verified issuer can still freeze/claw back, and an
// unknown asset is not thereby fraudulent.
export function classifyAssetRegistry({ assetCode, assetIssuer, registry, observed } = {}) {
  const code = String(assetCode || "").trim(), issuer = String(assetIssuer || "").trim();
  const known = lookupKnownIssuer(registry || KNOWN_ISSUERS, code);
  const native = code === "XLM" && !issuer;
  const evidence = [];
  let status, confidence, method;
  if (native) { status = "VERIFIED"; confidence = "protocol"; method = "native asset semantics (XLM has no issuer)";
    evidence.push("assetCode XLM with empty issuer"); }
  else if (known && known.issuer === issuer && known.exactCase) {
    status = "VERIFIED"; confidence = "high"; method = "exact match against verified known-issuer registry";
    evidence.push(`registry entry ${known.name}: ${known.code}:${known.issuer}`); }
  else if (known) { status = "OBSERVED"; confidence = "high";
    method = "code collides with a verified registry code but issuer/casing differs";
    evidence.push(`known ${known.name} issuer ${known.issuer}`, `presented issuer ${issuer || "(none)"}`,
      known.exactCase ? "code casing exact" : `code casing differs from ${known.code}`); }
  else if (observed) { status = "OBSERVED"; confidence = observed.confidence || "medium";
    method = observed.method || "on-chain observation supplied by caller";
    evidence.push(...(observed.evidence || ["issuer/asset observed on-chain"])); }
  else { status = "UNKNOWN"; confidence = "none";
    method = "no registry entry and no observation supplied";
    evidence.push("registry lookup returned no entry"); }
  return { status, assetCode: code, assetIssuer: issuer || null,
    source: native ? "Stellar protocol" : known ? `stellar-preflight known-issuer registry (verified vs Horizon mainnet /assets${known.verifiedAt ? `, ${known.verifiedAt}` : ""})`
      : observed?.source || "none",
    timestamp: observed?.timestamp || new Date().toISOString(),
    method, confidence, evidence,
    safetyLabel: null,
    note: "Registry status identifies the issuer claim only. It is never a 'safe' label and not investment advice." };
}
// Look-alike similarity between two asset codes: case-only, homoglyph-ish
// substitutions (0/O, 1/l/I, rn/m), edit distance 1. Explainable, not a score.
export function lookAlikeSimilarity(a, b) {
  const x = String(a || ""), y = String(b || "");
  const reasons = [];
  if (x === y) reasons.push("identical code (issuer still decides identity)");
  else if (x.toLowerCase() === y.toLowerCase()) reasons.push("differs only by case; Stellar codes are case-sensitive");
  const norm = (s) => s.toLowerCase().replace(/0/g, "o").replace(/[1l]/g, "i").replace(/rn/g, "m");
  if (x !== y && norm(x) === norm(y)) reasons.push("homoglyph-normalized codes collide (0/O, 1/l/I, rn/m)");
  if (Math.abs(x.length - y.length) <= 1 && x !== y) {
    let d = 0; const m = Math.max(x.length, y.length);
    for (let i = 0; i < m; i++) if (x[i] !== y[i]) d++;
    if (d === 1) reasons.push("single-character difference");
  }
  return { a: x, b: y, lookAlike: reasons.length > 0, reasons };
}
