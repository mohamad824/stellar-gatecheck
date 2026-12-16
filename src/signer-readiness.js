// Signer threshold / multisig readiness for one Stellar account.
//
// Reads the account's signers + thresholds (Horizon account shape, as
// returned by HorizonProvider.getAccount) and answers: can this
// account authorize an operation of a given threshold category —
// structurally (does enough signer weight exist at all), and, when the
// operator says which signers are available, practically (does the
// available weight meet the threshold, and by how much does it fall
// short)?
//
// Fail-closed: missing or malformed signers/thresholds yield
// readiness "unknown", never "ready". In particular the RPC provider's
// normalized account does not currently carry signers/thresholds, so
// an RPC-sourced account honestly reports unknown here instead of
// assuming a single-signer account. This module reads public account
// state only; it never sees or asks for secret keys, and "available"
// means the operator asserts that signer can sign — possession of a
// key is not (and cannot be) verified from ledger data.
import { validateAddress } from "./core.js";

// Threshold category per operation type (Stellar protocol). Only
// operations whose category is certain are mapped; anything else must
// be passed as an explicit category or it reports unknown rather than
// guessing an authorization requirement.
export const OPERATION_THRESHOLDS = Object.freeze({
  bump_sequence: "low", bumpSequence: "low",
  manage_data: "low", manageData: "low",
  payment: "medium",
  path_payment_strict_send: "medium", pathPaymentStrictSend: "medium",
  path_payment_strict_receive: "medium", pathPaymentStrictReceive: "medium",
  create_account: "medium", createAccount: "medium",
  change_trust: "medium", changeTrust: "medium",
  allow_trust: "medium", allowTrust: "medium",
  manage_buy_offer: "medium", manageBuyOffer: "medium",
  manage_sell_offer: "medium", manageSellOffer: "medium",
  create_passive_sell_offer: "medium", createPassiveSellOffer: "medium",
  claim_claimable_balance: "medium", claimClaimableBalance: "medium",
  liquidity_pool_deposit: "medium", liquidityPoolDeposit: "medium",
  liquidity_pool_withdraw: "medium", liquidityPoolWithdraw: "medium",
  set_options: "high", setOptions: "high",
  account_merge: "high", accountMerge: "high",
});

const CATEGORIES = ["low", "medium", "high"];
const MAX_SUBSET_SIGNERS = 16; // 2^16 subset enumeration bound
export const MAX_SIGNERS_PER_ACCOUNT = 20; // protocol signer cap

// StrKey validation per signer type (SEP-23 version bytes). A signer
// entry whose key is garbage, or whose declared type does not match
// the key form, must not contribute weight: counting it could report
// "ready" for an account that can never collect that signature.
//   ed25519_public_key     G... 56 chars, version 0x30
//   preauth_tx             T... 56 chars, version 0x98
//   sha256_hash            X... 56 chars, version 0xb8
//   ed25519_signed_payload P... variable, version 0x78
const SIGNER_KEY_FORMS = {
  ed25519_public_key: { prefix: "G", version: 0x30, length: 56 },
  preauth_tx: { prefix: "T", version: 0x98, length: 56 },
  sha256_hash: { prefix: "X", version: 0xb8, length: 56 },
  ed25519_signed_payload: { prefix: "P", version: 0x78, length: null },
};
const B32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function strKeyValid(key, form) {
  if (typeof key !== "string" || key !== key.trim() ||
      !key.startsWith(form.prefix)) return false;
  if (form.length !== null && key.length !== form.length) return false;
  if (form.length === null && (key.length < 56 || key.length > 200))
    return false;
  let bits = 0, value = 0;
  const out = [];
  for (const ch of key) {
    const idx = B32_ALPHABET.indexOf(ch);
    if (idx < 0) return false;
    value = (value << 5) | idx; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 0xff); bits -= 8; }
  }
  if (out.length < 35 || out[0] !== form.version) return false;
  let crc = 0;
  for (const b of out.slice(0, -2)) {
    crc ^= b << 8;
    for (let i = 0; i < 8; i++)
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc === (out[out.length - 2] | (out[out.length - 1] << 8));
}
function signerKeyType(key) {
  for (const [type, form] of Object.entries(SIGNER_KEY_FORMS))
    if (strKeyValid(key, form)) return type;
  return null;
}

function parseWeight(raw) {
  const n = typeof raw === "string" && /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : raw;
  return Number.isSafeInteger(n) && n >= 0 && n <= 255 ? n : null;
}

function parseThresholds(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const pick = (...values) => {
    const present = values.filter((v) => v !== undefined && v !== null)
      .map(parseWeight);
    if (!present.length || present.some((v) => v === null) ||
        new Set(present).size > 1) return null; // conflicting aliases
    return present[0];
  };
  const low = pick(raw.low_threshold, raw.low);
  const medium = pick(raw.med_threshold, raw.medium, raw.med);
  const high = pick(raw.high_threshold, raw.high);
  if (low === null || medium === null || high === null) return null;
  return { low, medium, high };
}

// Smallest signer subsets whose weight meets the threshold. Returns
// null when there are too many signers to enumerate honestly.
function minimalSignerSets(signers, threshold) {
  const weighted = signers.filter((s) => s.weight > 0);
  if (threshold <= 0) return { sets: [[]], totalMinimalSets: 1, truncated: false };
  if (weighted.length > MAX_SUBSET_SIGNERS) return null;
  let bestSize = Infinity;
  const found = [];
  for (let mask = 1; mask < (1 << weighted.length); mask++) {
    let weight = 0, size = 0;
    for (let i = 0; i < weighted.length; i++)
      if (mask & (1 << i)) { weight += weighted[i].weight; size++; }
    if (weight < threshold || size > bestSize) continue;
    if (size < bestSize) { bestSize = size; found.length = 0; }
    found.push({ signers: weighted.filter((_, i) => mask & (1 << i)).map((s) => s.key),
      totalWeight: weight });
  }
  found.sort((a, b) => a.totalWeight - b.totalWeight);
  return { sets: found.slice(0, 10), totalMinimalSets: found.length,
    truncated: found.length > 10 };
}

// account: Horizon-shaped account record ({id|account_id, signers:
// [{key, weight, type}], thresholds:{low_threshold, med_threshold,
// high_threshold}}).
// opts: { operation="payment" | category, availableSigners=[G...],
//         now }
export function assessSignerReadiness(account, opts = {}) {
  const operation = opts.operation ?? opts.category ?? "payment";
  const category = CATEGORIES.includes(operation) ? operation
    : OPERATION_THRESHOLDS[operation] ?? null;
  const base = {
    kind: "signer_readiness",
    operation, category,
    generatedAt: (opts.now ? new Date(opts.now) : new Date()).toISOString(),
    limitations: LIMITATIONS,
  };
  const unknown = (problems) => ({ ...base, readiness: "unknown",
    accountId: typeof account?.id === "string" ? account.id
      : typeof account?.account_id === "string" ? account.account_id : null,
    problems, warnings: [] });

  if (!account || typeof account !== "object" || Array.isArray(account))
    return unknown(["account record is missing (not found or unreadable); signer readiness cannot be assessed"]);
  // Both identity fields, when present, must agree exactly: one
  // matching field must not mask a conflicting other (the signers
  // might belong to the other account).
  if (account.id !== undefined && account.account_id !== undefined &&
      account.id !== account.account_id)
    return unknown([`account id and account_id disagree (${JSON.stringify(account.id)} vs ${JSON.stringify(account.account_id)}); refusing to guess whose signers these are`]);
  const accountId = account.id ?? account.account_id ?? null;
  if (typeof accountId !== "string" || accountId !== accountId.trim() ||
      validateAddress(accountId).kind !== "account")
    return unknown([`account id ${JSON.stringify(accountId)} is not a valid G address`]);
  if (category === null)
    return unknown([`operation "${operation}" has no mapped threshold category; pass category low|medium|high explicitly instead of guessing its authorization requirement`]);

  const problems = [];
  const thresholds = parseThresholds(account.thresholds);
  if (!thresholds) problems.push("account thresholds are missing or malformed (expected low/med/high integers 0..255); refusing to assume single-signer defaults");
  if (!Array.isArray(account.signers) || !account.signers.length)
    problems.push("account signers are missing or empty in the supplied record (the RPC provider does not carry signers/thresholds; use a Horizon-sourced account)");
  else if (account.signers.length > MAX_SIGNERS_PER_ACCOUNT)
    problems.push(`account record lists ${account.signers.length} signers, over the protocol cap of ${MAX_SIGNERS_PER_ACCOUNT}; the record is malformed`);
  if (problems.length) return unknown(problems);

  const signers = [];
  const seenKeys = new Set();
  for (const raw of account.signers) {
    const key = raw?.key;
    const weight = parseWeight(raw?.weight);
    if (!raw || typeof raw !== "object" || Array.isArray(raw) ||
        typeof key !== "string" || !key || weight === null)
      return unknown([`signer entry is malformed (key/weight): ${JSON.stringify(raw)?.slice(0, 120)}`]);
    const keyType = signerKeyType(key);
    if (!keyType)
      return unknown([`signer key ${JSON.stringify(key)} is not a valid StrKey for any signer type (G/T/X/P with checksum); its weight cannot be trusted`]);
    if (raw.type !== undefined && raw.type !== keyType)
      return unknown([`signer ${key} declares type ${JSON.stringify(raw.type)} but the key form is ${keyType}; refusing to count its weight`]);
    if (seenKeys.has(key)) return unknown([`duplicate signer key ${key} in account record`]);
    seenKeys.add(key);
    signers.push({ key, weight, type: keyType,
      isMaster: key === accountId && keyType === "ed25519_public_key" });
  }
  if (!signers.some((x) => x.isMaster))
    return unknown(["account record has no master-key signer entry (Horizon always lists it, even at weight 0); the record is incomplete"]);

  const threshold = thresholds[category];
  const totalWeight = signers.reduce((s, x) => s + x.weight, 0);
  const master = signers.find((s) => s.isMaster) || null;
  const masterWeight = master ? master.weight : 0;
  const singleSignerSufficient = signers.some((s) => s.weight >= threshold && threshold > 0)
    || threshold === 0;
  const structurallyPossible = totalWeight >= threshold;
  const multisigRequired = structurallyPossible && !singleSignerSufficient;

  const warnings = [];
  if (threshold === 0)
    warnings.push(`${category} threshold is 0: this category is effectively unauthenticated by weight; review whether that was intended`);
  if (!master || masterWeight === 0)
    warnings.push("master key weight is 0: the account's own key cannot sign; only the listed co-signers can authorize");
  if (masterWeight === 0 && totalWeight < thresholds.high)
    warnings.push("total signer weight is below the high threshold and the master weight is 0: signer/threshold changes (set_options) can never be authorized again — the account configuration is frozen");
  if (signers.some((s) => s.weight === 0 && !s.isMaster))
    warnings.push("one or more co-signers have weight 0 and contribute nothing until re-weighted");
  const nonEd25519 = signers.filter((s) => !s.isMaster && s.type !== "ed25519_public_key");
  if (nonEd25519.length)
    warnings.push(`${nonEd25519.length} signer(s) are not ed25519 public keys (${[...new Set(nonEd25519.map((s) => s.type))].join(", ")}): their weight counts structurally, but availability cannot be asserted by G address`);

  // Practical readiness only when the operator names available signers.
  let available = null;
  if (opts.availableSigners !== undefined &&
      (!Array.isArray(opts.availableSigners) ||
       opts.availableSigners.length > MAX_SIGNERS_PER_ACCOUNT ||
       opts.availableSigners.some((k) => typeof k !== "string")))
    return unknown([`availableSigners must be an array of at most ${MAX_SIGNERS_PER_ACCOUNT} signer key strings`]);
  if (Array.isArray(opts.availableSigners)) {
    const byKey = new Map(signers.map((s) => [s.key, s]));
    const counted = new Set();
    let availableWeight = 0;
    const unknownAvailable = [];
    for (const key of opts.availableSigners) {
      if (counted.has(key)) continue;
      counted.add(key);
      const signer = byKey.get(key);
      if (!signer) { unknownAvailable.push(key); continue; }
      availableWeight += signer.weight;
    }
    if (unknownAvailable.length)
      warnings.push(`availableSigners not on this account were ignored: ${unknownAvailable.join(", ")}`);
    available = {
      signers: [...counted].filter((k) => byKey.has(k)),
      availableWeight,
      shortfall: Math.max(0, threshold - availableWeight),
      meetsThreshold: availableWeight >= threshold,
      note: "availability is operator-asserted; key possession is not verified from ledger data",
    };
  }

  const readiness = !structurallyPossible ? "structurally_impossible"
    : available ? (available.meetsThreshold ? "ready" : "insufficient_available_weight")
    : "structurally_sufficient";

  const minimal = minimalSignerSets(signers, threshold);
  return { ...base, readiness, accountId,
    thresholds, threshold, masterWeight, totalWeight,
    signers, signerCount: signers.length,
    singleSignerSufficient, multisigRequired, structurallyPossible,
    available,
    minimalSignerSets: minimal ? minimal.sets : null,
    minimalSignerSetsNote: minimal
      ? (minimal.truncated ? `showing 10 of ${minimal.totalMinimalSets} smallest sufficient signer sets` : "smallest sufficient signer sets by signer count, then total weight")
      : `not enumerated: more than ${MAX_SUBSET_SIGNERS} weighted signers`,
    problems: [], warnings };
}

const LIMITATIONS = [
  "Assesses one account's threshold for one operation category. Operations with a different source account, and the transaction fee payer, need their own readiness check.",
  "Signer availability is operator-asserted; this module reads public ledger state only and never verifies key possession or sees secret keys.",
  "Readiness describes the account state as read; signers/thresholds can change before submission — re-read immediately before signing.",
  "A ready verdict is about authorization weight only. It says nothing about balances, trustlines, sequence, or fee (the pre-flight verdict covers those).",
];

// Provider convenience: read the account through the provider layer
// (never a hand-built Horizon path) and assess it. Not-found and
// provider failure both report readiness "unknown" with the reason.
export async function signerReadinessFromProvider(provider, accountId, opts = {}) {
  if (!provider || typeof provider.getAccount !== "function")
    throw new TypeError("signerReadinessFromProvider: provider must expose getAccount(id)");
  if (validateAddress(String(accountId || "")).kind !== "account")
    throw new RangeError(`accountId must be a valid G address, got ${JSON.stringify(accountId)}`);
  let account;
  try {
    account = await provider.getAccount(accountId, opts.providerOpts || {});
  } catch (e) {
    return { ...assessSignerReadiness(null, opts),
      accountId, problems: [`account could not be read from the provider (${e.code || e.name || "error"}: ${e.message || e}); readiness is unknown, not ready`] };
  }
  if (!account)
    return { ...assessSignerReadiness(null, opts), accountId,
      problems: [`account ${accountId} was not found on the ledger; signer readiness cannot be assessed`] };
  const result = assessSignerReadiness(account, opts);
  return { ...result,
    readAtLedger: account.cached_at_ledger ?? null,
    source: typeof provider.describeSource === "function" ? provider.describeSource() : null };
}
