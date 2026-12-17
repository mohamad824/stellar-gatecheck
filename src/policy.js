// AI agent risk policies: deterministic, model-independent enforcement
// evaluated by the HOST before any signing handoff. The model/agent
// supplies only a payment intent { destination, amount, assetCode,
// assetIssuer, source?, network? }; every limit, list and threshold
// comes from host configuration, and spending state is supplied
// explicitly by the host — this module never invents, fetches or
// resets it. A self-asserted "approved": true in the intent is a
// reserved-parameter violation, not an approval.
//
// Fail-closed rules:
// - Invalid policy, intent or (when a daily limit applies) spending
//   state => DENY with reason codes; evaluateAgentPolicy never throws
//   on hostile input and never returns ALLOW on ambiguity.
// - Amounts must be plain decimal strings (no exponent/sign/spaces/
//   separators/floats), compared in exact stroops (BigInt).
// - Asset identity is code + issuer, case-sensitive. "XLM" with an
//   issuer is a different (non-native) asset and must be allowlisted
//   as such; a code alone never identifies an asset.
// - Recipient allowlist matches the exact address only (a muxed
//   M... variant of an allowlisted G... is NOT allowed unless listed).
//   Blocklist matches exact address OR base account, so muxing a
//   blocked account cannot bypass it.
// - Approval thresholds produce REQUIRE_APPROVAL; this module never
//   accepts an approval record. The host must obtain a real human
//   approval (see src/approval.js digest-bound flow) before signing.
// - Intent fields are snapshotted exactly once, so getter/Proxy
//   tricks that change values between reads cannot split the check
//   from the audited values. The decision object is frozen.
//
// Decision: { decision: "ALLOW"|"DENY"|"REQUIRE_APPROVAL", allowed,
// requiresApproval, reasonCodes, reasons, warnings, policyId,
// evaluatedAt, limits, auditEvent }. Only ALLOW means proceed, and
// even then only to the normal gatecheck + human-approval flow:
// policy ALLOW is not a guarantee the payment will succeed on-ledger.

import { validateAddress, muxedBaseAccount, parseInputAmountStroops, fmtStroops }
  from "./core.js";
import { createAuditTrail, maskAddress, sanitizeCorrelationId }
  from "./observability.js";

export const POLICY_SCHEMA = "stellar-gatecheck/agent-risk-policy@1";

export const POLICY_REASON_CODES = Object.freeze({
  POLICY_INVALID: "policy_invalid",
  INTENT_INVALID: "intent_invalid",
  RESERVED_PARAMETER: "reserved_parameter",
  SECRET_MATERIAL: "secret_material",
  INVALID_DESTINATION: "invalid_destination",
  INVALID_SOURCE: "invalid_source",
  INVALID_AMOUNT: "invalid_amount",
  INVALID_ASSET: "invalid_asset",
  NETWORK_MISMATCH: "network_mismatch",
  RECIPIENT_BLOCKED: "recipient_blocked",
  RECIPIENT_NOT_ALLOWLISTED: "recipient_not_allowlisted",
  ASSET_BLOCKED: "asset_blocked",
  ASSET_NOT_ALLOWLISTED: "asset_not_allowlisted",
  NO_SPENDING_LIMIT_FOR_ASSET: "no_spending_limit_for_asset",
  PER_TRANSACTION_LIMIT_EXCEEDED: "per_transaction_limit_exceeded",
  DAILY_LIMIT_EXCEEDED: "daily_limit_exceeded",
  SPENDING_STATE_MISSING: "spending_state_missing",
  SPENDING_STATE_INVALID: "spending_state_invalid",
  SPENDING_STATE_STALE: "spending_state_stale",
  APPROVAL_REQUIRED: "approval_required",
});

export class PolicyDeniedError extends Error {
  constructor(decision) {
    super(`policy ${decision?.decision || "DENY"}: ` +
      `${(decision?.reasonCodes || []).join(", ") || "no reason codes"}`);
    this.name = "PolicyDeniedError";
    this.decision = decision;
    this.reasonCodes = decision?.reasonCodes || [];
  }
}
/** Host convenience: returns the decision if ALLOW, else throws. */
export function assertPolicyAllows(decision) {
  if (!decision || decision.decision !== "ALLOW" || decision.allowed !== true)
    throw new PolicyDeniedError(decision);
  return decision;
}

const MAX_STROOPS = 9223372036854775807n;
const ASSET_CODE_RE = /^[A-Za-z0-9]{1,12}$/;
const SECRET_VALUE_RE = /\bS[A-Z2-7]{55}\b/;
const SECRET_KEY_RE = /(secret|password|passwd|private_?key|mnemonic|seed)/i;
// Host-only knobs an agent must never inject through the intent.
const RESERVED_INTENT_KEYS = new Set([
  "approved", "approval", "humanapproval", "policy", "riskpolicy",
  "bypass", "override", "ignorepolicy", "force", "trusted", "admin",
  "limit", "limits", "spendinglimit", "spendinglimits",
  "approvalthreshold", "approvalthresholds", "allowlist", "blocklist",
  "recipientallowlist", "recipientblocklist", "allowedassets",
  "blockedassets", "spenttoday", "spenttodaybyasset", "spendingstate",
  "state", "now", "correlationid",
]);
// Exact camelCase keys only: a case-variant typo (recipientAllowList)
// must be refused, never normalized into a silently-dropped restriction.
const POLICY_KEYS = new Set([
  "schema", "id", "version", "network", "recipientAllowlist",
  "recipientBlocklist", "allowedAssets", "blockedAssets",
  "spendingLimits", "spendingLimit", "approvalThresholds",
  "approvalThreshold", "maxSpendingStateAgeSeconds",
  "requireSpendingWindow",
]);
const normKey = (k) => String(k).toLowerCase().replace(/[^a-z0-9]/g, "");

/** Parse a policy/intent amount: plain decimal string -> stroops, or
 *  null. Numbers are refused (floats cannot represent stroops).
 *  Operator-input spellings ("5.", "+5") canonicalize via the shared
 *  input parser; exponent notation stays rejected. */
function parseAmount(value, { allowZero = false } = {}) {
  // No surrounding whitespace: the shared input parser trims, but a
  // policy/intent amount must be exactly the decimal it claims to be.
  if (typeof value !== "string" || value.length > 40 ||
      value !== value.trim() || /[eE]/.test(value))
    return null;
  const stroops = parseInputAmountStroops(value);
  if (stroops === null || stroops > MAX_STROOPS) return null;
  if (allowZero ? stroops < 0n : stroops <= 0n) return null;
  return stroops;
}

/** Normalize an asset reference: "XLM" | "USDC:G..." |
 *  { code, issuer? } | { assetCode, assetIssuer? }.
 *  Returns { code, issuer|null, key, native } or null. Native is
 *  exactly code "XLM" with no issuer. */
function normalizeAsset(raw) {
  let code, issuer;
  if (typeof raw === "string") {
    const parts = raw.split(":");
    if (parts.length > 2) return null;
    [code, issuer] = parts;
  } else if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    code = raw.code ?? raw.assetCode;
    issuer = raw.issuer ?? raw.assetIssuer;
  } else return null;
  if (typeof code !== "string" || !ASSET_CODE_RE.test(code)) return null;
  if (issuer === undefined || issuer === null || issuer === "") issuer = null;
  else {
    if (typeof issuer !== "string" || issuer !== issuer.trim() ||
        validateAddress(issuer).kind !== "account")
      return null;
  }
  const native = code === "XLM" && issuer === null;
  // A non-native code without an issuer identifies nothing: invalid
  // everywhere (policy lists, limits, thresholds and intents alike).
  if (!native && issuer === null) return null;
  return { code, issuer, native, key: issuer ? `${code}:${issuer}` : code };
}

function normalizeAddressList(raw, field, problems) {
  if (raw === undefined) return null; // absent = no restriction
  if (!Array.isArray(raw) || raw.length > 10000) {
    problems.push(`${field} must be an array of at most 10000 addresses`);
    return null;
  }
  const out = [];
  for (const entry of raw) {
    if (typeof entry !== "string" || entry !== entry.trim() ||
        !validateAddress(entry).ok) {
      problems.push(`${field} contains an invalid Stellar address`);
      return null;
    }
    if (!out.includes(entry)) out.push(entry);
  }
  return out;
}

function normalizeAssetList(raw, field, problems) {
  if (raw === undefined) return null;
  if (!Array.isArray(raw) || raw.length > 1000) {
    problems.push(`${field} must be an array of at most 1000 assets`);
    return null;
  }
  const out = [], seen = new Set();
  for (const entry of raw) {
    const asset = normalizeAsset(entry);
    if (!asset) {
      problems.push(`${field} contains an invalid asset (code+issuer required for non-native)`);
      return null;
    }
    if (!seen.has(asset.key)) { seen.add(asset.key); out.push(asset); }
  }
  return out;
}

function normalizeLimitEntry(raw, problems, { requireAsset }) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    problems.push("spending limit entries must be objects");
    return null;
  }
  const asset = requireAsset ? normalizeAsset(raw.asset) : null;
  if (requireAsset && !asset) {
    problems.push("spending limit entry has an invalid asset");
    return null;
  }
  const perTx = raw.perTransaction === undefined
    ? null : parseAmount(raw.perTransaction);
  const daily = raw.daily === undefined ? null : parseAmount(raw.daily);
  if (raw.perTransaction !== undefined && perTx === null)
    problems.push("perTransaction limit must be a plain positive decimal string");
  if (raw.daily !== undefined && daily === null)
    problems.push("daily limit must be a plain positive decimal string");
  if (perTx === null && daily === null && !problems.length)
    problems.push("spending limit entry needs perTransaction and/or daily");
  if (perTx !== null && daily !== null && perTx > daily)
    problems.push("perTransaction limit exceeds daily limit (incoherent policy)");
  return { asset, perTransaction: perTx, daily };
}

/**
 * Validate + normalize a host policy config. Throws TypeError listing
 * every problem (unknown keys included — a typo'd key must never
 * silently drop a restriction). The returned policy is frozen and
 * round-trips through evaluateAgentPolicy, which re-validates it on
 * every call so a forged/mutated policy object cannot bypass checks.
 *
 * Config:
 * { id, network?: "mainnet"|"testnet",
 *   recipientAllowlist?: string[], recipientBlocklist?: string[],
 *   allowedAssets?: AssetRef[], blockedAssets?: AssetRef[],
 *   spendingLimits?: [{ asset, perTransaction?, daily? }],
 *   spendingLimit?: { perTransaction?, daily? },   // fallback, per-asset units
 *   approvalThresholds?: [{ asset, amount }],
 *   approvalThreshold?: string,                    // fallback, per-asset units
 *   maxSpendingStateAgeSeconds?: number,
 *   requireSpendingWindow?: boolean }
 * Absent list = no restriction; present-but-empty allowlist = deny all.
 * Amounts are decimal strings in the asset's own units.
 */
export function createAgentRiskPolicy(config) {
  const { policy, problems } = normalizePolicy(config);
  if (problems.length)
    throw new TypeError(`invalid agent risk policy: ${problems.join("; ")}`);
  return policy;
}
export const createPolicy = createAgentRiskPolicy;

function normalizePolicy(raw) {
  const problems = [];
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    return { policy: null, problems: ["policy must be an object"] };
  for (const k of Object.keys(raw))
    if (!POLICY_KEYS.has(k))
      problems.push(`unknown policy key "${k}" (refusing to guess its meaning)`);

  const id = raw.id === undefined ? "unnamed-policy"
    : typeof raw.id === "string" && raw.id.trim() && raw.id.length <= 64
      ? raw.id : (problems.push("policy id must be a non-empty string (<=64 chars)"), null);
  const network = raw.network === undefined || raw.network === null ? null
    : ["mainnet", "testnet"].includes(raw.network) ? raw.network
    : (problems.push('policy network must be "mainnet" or "testnet"'), null);

  const recipientAllowlist = normalizeAddressList(
    raw.recipientAllowlist, "recipientAllowlist", problems);
  const recipientBlocklist = normalizeAddressList(
    raw.recipientBlocklist, "recipientBlocklist", problems);
  const allowedAssets = normalizeAssetList(
    raw.allowedAssets, "allowedAssets", problems);
  const blockedAssets = normalizeAssetList(
    raw.blockedAssets, "blockedAssets", problems);

  let spendingLimits = null;
  if (raw.spendingLimits !== undefined) {
    if (!Array.isArray(raw.spendingLimits) || raw.spendingLimits.length > 1000)
      problems.push("spendingLimits must be an array of at most 1000 entries");
    else {
      spendingLimits = [];
      const seen = new Set();
      for (const entry of raw.spendingLimits) {
        const norm = normalizeLimitEntry(entry, problems, { requireAsset: true });
        if (!norm) continue;
        if (seen.has(norm.asset.key))
          problems.push(`duplicate spending limit for asset ${norm.asset.key}`);
        seen.add(norm.asset.key);
        spendingLimits.push(norm);
      }
    }
  }
  const spendingLimit = raw.spendingLimit === undefined ? null
    : normalizeLimitEntry(raw.spendingLimit, problems, { requireAsset: false });

  let approvalThresholds = null;
  if (raw.approvalThresholds !== undefined) {
    if (!Array.isArray(raw.approvalThresholds) ||
        raw.approvalThresholds.length > 1000)
      problems.push("approvalThresholds must be an array of at most 1000 entries");
    else {
      approvalThresholds = [];
      const seen = new Set();
      for (const entry of raw.approvalThresholds) {
        const asset = entry && typeof entry === "object"
          ? normalizeAsset(entry.asset) : null;
        const amount = entry && typeof entry === "object"
          ? parseAmount(entry.amount) : null;
        if (!asset || amount === null) {
          problems.push("approval threshold entries need a valid asset and plain positive decimal amount");
          continue;
        }
        if (seen.has(asset.key))
          problems.push(`duplicate approval threshold for asset ${asset.key}`);
        seen.add(asset.key);
        approvalThresholds.push({ asset, amount });
      }
    }
  }
  const approvalThreshold = raw.approvalThreshold === undefined ? null
    : parseAmount(raw.approvalThreshold);
  if (raw.approvalThreshold !== undefined && approvalThreshold === null)
    problems.push("approvalThreshold must be a plain positive decimal string");

  const maxAge = raw.maxSpendingStateAgeSeconds === undefined ? null
    : Number.isFinite(raw.maxSpendingStateAgeSeconds) &&
        raw.maxSpendingStateAgeSeconds >= 0 &&
        raw.maxSpendingStateAgeSeconds <= 86400
      ? raw.maxSpendingStateAgeSeconds
      : (problems.push("maxSpendingStateAgeSeconds must be a number in 0..86400"), null);
  const requireWindow = raw.requireSpendingWindow === undefined ? false
    : typeof raw.requireSpendingWindow === "boolean"
      ? raw.requireSpendingWindow
      : (problems.push("requireSpendingWindow must be a boolean"), false);

  if (problems.length) return { policy: null, problems };

  // Public, round-trippable shape (amounts canonicalized). Internal
  // stroop values are recomputed on every evaluate; nothing in this
  // object is trusted without re-validation.
  const assetOut = (a) => Object.freeze({ code: a.code, issuer: a.issuer });
  const policy = Object.freeze({
    schema: POLICY_SCHEMA,
    id, network,
    ...(recipientAllowlist !== null
      ? { recipientAllowlist: Object.freeze([...recipientAllowlist]) } : {}),
    ...(recipientBlocklist !== null
      ? { recipientBlocklist: Object.freeze([...recipientBlocklist]) } : {}),
    ...(allowedAssets !== null
      ? { allowedAssets: Object.freeze(allowedAssets.map(assetOut)) } : {}),
    ...(blockedAssets !== null
      ? { blockedAssets: Object.freeze(blockedAssets.map(assetOut)) } : {}),
    ...(spendingLimits !== null ? { spendingLimits: Object.freeze(
      spendingLimits.map((l) => Object.freeze({
        asset: assetOut(l.asset),
        ...(l.perTransaction !== null
          ? { perTransaction: fmtStroops(l.perTransaction) } : {}),
        ...(l.daily !== null ? { daily: fmtStroops(l.daily) } : {}),
      }))) } : {}),
    ...(spendingLimit !== null ? { spendingLimit: Object.freeze({
      ...(spendingLimit.perTransaction !== null
        ? { perTransaction: fmtStroops(spendingLimit.perTransaction) } : {}),
      ...(spendingLimit.daily !== null
        ? { daily: fmtStroops(spendingLimit.daily) } : {}),
    }) } : {}),
    ...(approvalThresholds !== null ? { approvalThresholds: Object.freeze(
      approvalThresholds.map((t) => Object.freeze(
        { asset: assetOut(t.asset), amount: fmtStroops(t.amount) }))) } : {}),
    ...(approvalThreshold !== null
      ? { approvalThreshold: fmtStroops(approvalThreshold) } : {}),
    ...(maxAge !== null ? { maxSpendingStateAgeSeconds: maxAge } : {}),
    ...(requireWindow ? { requireSpendingWindow: true } : {}),
  });
  // Normalized internals ride along non-enumerably for create-time
  // callers, but evaluate() ignores them and re-derives everything.
  return { policy, problems,
    internal: { recipientAllowlist, recipientBlocklist, allowedAssets,
      blockedAssets, spendingLimits, spendingLimit, approvalThresholds,
      approvalThreshold, maxAge, requireWindow } };
}

const baseOf = (addr) => {
  const v = validateAddress(addr);
  if (!v.ok) return null;
  return v.kind === "muxed" ? muxedBaseAccount(addr) : addr;
};

/**
 * Evaluate one payment intent against a host policy.
 *   evaluateAgentPolicy(policy, intent, state?, opts?)
 * intent: { destination, amount, assetCode?, assetIssuer?, asset?,
 *           source?, network? }  (assetCode defaults to native XLM
 *           only when asset/assetIssuer are also absent)
 * state (host-supplied, required when a daily limit applies):
 *   { spentToday?: string, spentTodayByAsset?: { [assetKey]: string },
 *     window?: string, asOf?: string|number|Date }
 *   Exactly one of spentToday / spentTodayByAsset. The host owns the
 *   daily window (timezone, reset, persistence, concurrency); this
 *   function only checks spent + amount against the limit.
 * opts: { now?: Date|number, correlationId?: string } (host clock/id)
 */
export function evaluateAgentPolicy(policyRaw, intentRaw, stateRaw = {}, opts = {}) {
  const reasons = [], warnings = [];
  const deny = (code, message) => reasons.push({ code, severity: "deny", message });
  const nowMs = opts?.now instanceof Date ? opts.now.getTime()
    : Number.isFinite(opts?.now) ? opts.now : Date.now();
  const correlationId = sanitizeCorrelationId(opts?.correlationId);

  const { policy, problems, internal } = normalizePolicy(policyRaw);
  const policyId = policy?.id ?? null;

  // --- Snapshot intent exactly once (getter/Proxy TOCTOU defense). ---
  let intent = null, intentKeys = [];
  try {
    if (intentRaw && typeof intentRaw === "object" && !Array.isArray(intentRaw)) {
      intentKeys = Object.keys(intentRaw);
      intent = {
        destination: intentRaw.destination,
        amount: intentRaw.amount,
        assetCode: intentRaw.assetCode,
        assetIssuer: intentRaw.assetIssuer,
        asset: intentRaw.asset,
        source: intentRaw.source,
        network: intentRaw.network,
      };
    }
  } catch { intent = null; }

  const finish = (ctx = {}) => {
    const hasDeny = reasons.some((r) => r.severity === "deny");
    const needsApproval = reasons.some((r) => r.severity === "approval");
    const decision = hasDeny ? "DENY"
      : needsApproval ? "REQUIRE_APPROVAL" : "ALLOW";
    const auditEvent = Object.freeze({
      type: "policy_decision",
      timestamp: new Date(nowMs).toISOString(),
      policyId, decision,
      reasonCodes: Object.freeze(reasons.map((r) => r.code)),
      assetCode: ctx.asset?.code ?? null,
      assetIssuer: ctx.asset?.issuer ? maskAddress(ctx.asset.issuer) : null,
      destination: ctx.destination ? maskAddress(ctx.destination) : null,
      amount: ctx.amountStroops != null ? fmtStroops(ctx.amountStroops) : null,
      network: ctx.network ?? null,
      correlationId,
    });
    return Object.freeze({
      schema: POLICY_SCHEMA,
      decision,
      allowed: decision === "ALLOW",
      requiresApproval: decision === "REQUIRE_APPROVAL",
      policyId,
      evaluatedAt: auditEvent.timestamp,
      correlationId,
      reasonCodes: auditEvent.reasonCodes,
      reasons: Object.freeze(reasons.map((r) => Object.freeze({ ...r }))),
      warnings: Object.freeze([...warnings]),
      limits: Object.freeze(ctx.limits ?? {
        perTransaction: null, daily: null, spentToday: null,
        projectedToday: null, approvalThreshold: null }),
      auditEvent,
      note: "Policy decision only: ALLOW still requires gatecheck and " +
        "the host human-approval flow before signing; it is not a " +
        "guarantee of on-ledger success.",
    });
  };

  if (!policy) {
    deny(POLICY_REASON_CODES.POLICY_INVALID,
      `policy is invalid: ${problems.join("; ")}`);
    return finish();
  }
  if (!intent) {
    deny(POLICY_REASON_CODES.INTENT_INVALID, "intent must be an object");
    return finish();
  }
  for (const k of intentKeys) {
    if (SECRET_KEY_RE.test(k))
      deny(POLICY_REASON_CODES.SECRET_MATERIAL,
        "intent carries a secret-shaped field; never pass keys to policy evaluation");
    else if (RESERVED_INTENT_KEYS.has(normKey(k)))
      deny(POLICY_REASON_CODES.RESERVED_PARAMETER,
        `intent field "${k}" is host-only and must not be supplied by the agent`);
  }
  for (const v of [intent.destination, intent.amount, intent.assetCode,
      intent.assetIssuer, intent.source])
    if (typeof v === "string" && SECRET_VALUE_RE.test(v))
      deny(POLICY_REASON_CODES.SECRET_MATERIAL,
        "intent value looks like a Stellar secret seed; never pass keys to policy evaluation");

  // --- Destination / source ---
  const destination = typeof intent.destination === "string"
    ? intent.destination : null;
  const destValid = destination !== null &&
    destination === destination.trim() && validateAddress(destination).ok;
  if (!destValid)
    deny(POLICY_REASON_CODES.INVALID_DESTINATION,
      "destination is not a valid Stellar G/M address");
  if (intent.source !== undefined && intent.source !== null &&
      (typeof intent.source !== "string" ||
       intent.source !== intent.source.trim() ||
       !validateAddress(intent.source).ok))
    deny(POLICY_REASON_CODES.INVALID_SOURCE,
      "source is not a valid Stellar G/M address");

  // --- Amount ---
  const amountStroops = parseAmount(intent.amount);
  if (amountStroops === null)
    deny(POLICY_REASON_CODES.INVALID_AMOUNT,
      "amount must be a plain positive decimal string with at most 7 fraction digits (no exponent, sign, spaces, separators or floats)");

  // --- Asset identity (code + issuer, case-sensitive) ---
  let asset = null;
  if (intent.asset !== undefined &&
      (intent.assetCode !== undefined || intent.assetIssuer !== undefined)) {
    deny(POLICY_REASON_CODES.INVALID_ASSET,
      "supply either asset or assetCode/assetIssuer, not both");
  } else if (intent.asset !== undefined) {
    asset = normalizeAsset(intent.asset);
  } else {
    asset = normalizeAsset({ code: intent.assetCode ?? "XLM",
      issuer: intent.assetIssuer });
  }
  if (!asset)
    deny(POLICY_REASON_CODES.INVALID_ASSET,
      "asset is invalid: non-native assets require an exact code and a valid issuer G address");
  else if (!asset.native && asset.issuer === null)
    deny(POLICY_REASON_CODES.INVALID_ASSET,
      `asset ${asset.code} has no issuer; a code alone does not identify an asset`);

  // --- Network ---
  const intentNetwork = intent.network ?? null;
  if (intentNetwork !== null && !["mainnet", "testnet"].includes(intentNetwork))
    deny(POLICY_REASON_CODES.NETWORK_MISMATCH,
      'intent network must be "mainnet" or "testnet"');
  else if (policy.network && intentNetwork !== policy.network)
    deny(POLICY_REASON_CODES.NETWORK_MISMATCH,
      `policy is bound to ${policy.network}; intent network is ${intentNetwork ?? "unspecified"}`);

  const ctx = { asset, destination: destValid ? destination : null,
    amountStroops, network: intentNetwork ?? policy.network };

  // --- Recipient lists ---
  if (destValid && internal.recipientBlocklist) {
    const destBase = baseOf(destination);
    const blocked = internal.recipientBlocklist.some((entry) =>
      entry === destination || baseOf(entry) === destBase);
    if (blocked)
      deny(POLICY_REASON_CODES.RECIPIENT_BLOCKED,
        "recipient is on the policy blocklist (base-account match; muxing does not bypass it)");
  }
  if (destValid && internal.recipientAllowlist &&
      !internal.recipientAllowlist.includes(destination))
    deny(POLICY_REASON_CODES.RECIPIENT_NOT_ALLOWLISTED,
      "recipient is not on the policy allowlist (exact address match; muxed variants must be listed explicitly)");

  // --- Asset lists ---
  if (asset) {
    if (internal.blockedAssets?.some((a) => a.key === asset.key))
      deny(POLICY_REASON_CODES.ASSET_BLOCKED,
        `asset ${asset.key} is on the policy blocklist`);
    if (internal.allowedAssets &&
        !internal.allowedAssets.some((a) => a.key === asset.key))
      deny(POLICY_REASON_CODES.ASSET_NOT_ALLOWLISTED,
        `asset ${asset.key} is not on the policy allowlist (code+issuer must match exactly, case-sensitive)`);
  }

  // --- Spending limits + approval threshold ---
  const limitsOut = { perTransaction: null, daily: null, spentToday: null,
    projectedToday: null, approvalThreshold: null };
  ctx.limits = limitsOut;
  if (asset && amountStroops !== null) {
    const specific = internal.spendingLimits?.find(
      (l) => l.asset.key === asset.key) ?? null;
    const limit = specific ?? internal.spendingLimit;
    if ((internal.spendingLimits !== null || internal.spendingLimit !== null) &&
        !limit)
      deny(POLICY_REASON_CODES.NO_SPENDING_LIMIT_FOR_ASSET,
        `no spending limit configured for asset ${asset.key}; refusing unlimited spend`);
    if (limit) {
      if (limit.perTransaction !== null) {
        limitsOut.perTransaction = fmtStroops(limit.perTransaction);
        if (amountStroops > limit.perTransaction)
          deny(POLICY_REASON_CODES.PER_TRANSACTION_LIMIT_EXCEEDED,
            `amount ${fmtStroops(amountStroops)} exceeds per-transaction limit ${limitsOut.perTransaction} ${asset.code}`);
      }
      if (limit.daily !== null) {
        limitsOut.daily = fmtStroops(limit.daily);
        const spent = readSpendingState(stateRaw, asset, internal, nowMs,
          deny, warnings);
        if (spent !== null) {
          limitsOut.spentToday = fmtStroops(spent);
          limitsOut.projectedToday = fmtStroops(spent + amountStroops);
          if (spent + amountStroops > limit.daily)
            deny(POLICY_REASON_CODES.DAILY_LIMIT_EXCEEDED,
              `spent today ${limitsOut.spentToday} + amount ${fmtStroops(amountStroops)} exceeds daily limit ${limitsOut.daily} ${asset.code}`);
        }
      }
    }
    const threshold = internal.approvalThresholds?.find(
      (t) => t.asset.key === asset.key)?.amount ??
      internal.approvalThreshold;
    if (threshold !== null && threshold !== undefined) {
      limitsOut.approvalThreshold = fmtStroops(threshold);
      if (amountStroops >= threshold)
        reasons.push({ code: POLICY_REASON_CODES.APPROVAL_REQUIRED,
          severity: "approval",
          message: `amount ${fmtStroops(amountStroops)} is at/above approval threshold ${limitsOut.approvalThreshold} ${asset.code}; human approval required` });
    }
  }
  // A self-asserted approval in state is never honored.
  try {
    if (stateRaw && typeof stateRaw === "object" &&
        ("approval" in stateRaw || "approved" in stateRaw ||
         "humanApproval" in stateRaw))
      warnings.push("self-asserted approval in spending state was ignored; " +
        "obtain human approval through the host approval flow");
  } catch { /* hostile state object: daily-limit path already denies */ }

  return finish(ctx);
}
export const evaluatePolicy = evaluateAgentPolicy;

function readSpendingState(stateRaw, asset, internal, nowMs, deny, warnings) {
  let state;
  try {
    state = (stateRaw && typeof stateRaw === "object" && !Array.isArray(stateRaw))
      ? { spentToday: stateRaw.spentToday,
          spentTodayByAsset: stateRaw.spentTodayByAsset,
          window: stateRaw.window, asOf: stateRaw.asOf }
      : null;
  } catch { state = null; }
  if (!state) {
    deny(POLICY_REASON_CODES.SPENDING_STATE_MISSING,
      "daily limit applies but host spending state was not supplied; refusing to assume zero spent");
    return null;
  }
  if (internal.requireWindow &&
      (typeof state.window !== "string" || !state.window ||
       state.window.length > 64)) {
    deny(POLICY_REASON_CODES.SPENDING_STATE_MISSING,
      "policy requires an explicit spending window identifier from the host");
    return null;
  }
  const hasSingle = state.spentToday !== undefined;
  const hasByAsset = state.spentTodayByAsset !== undefined;
  if (hasSingle && hasByAsset) {
    deny(POLICY_REASON_CODES.SPENDING_STATE_INVALID,
      "supply exactly one of spentToday / spentTodayByAsset, not both");
    return null;
  }
  let spentRaw;
  if (hasByAsset) {
    const map = state.spentTodayByAsset;
    if (!map || typeof map !== "object" || Array.isArray(map)) {
      deny(POLICY_REASON_CODES.SPENDING_STATE_INVALID,
        "spentTodayByAsset must be an object keyed by asset (\"XLM\" or \"CODE:ISSUER\")");
      return null;
    }
    try { spentRaw = map[asset.key]; } catch { spentRaw = undefined; }
    if (spentRaw === undefined) {
      deny(POLICY_REASON_CODES.SPENDING_STATE_MISSING,
        `spending state has no entry for asset ${asset.key}; refusing to assume zero spent`);
      return null;
    }
  } else if (hasSingle) spentRaw = state.spentToday;
  else {
    deny(POLICY_REASON_CODES.SPENDING_STATE_MISSING,
      "daily limit applies but spentToday was not supplied; refusing to assume zero spent");
    return null;
  }
  const spent = parseAmount(spentRaw, { allowZero: true });
  if (spent === null) {
    deny(POLICY_REASON_CODES.SPENDING_STATE_INVALID,
      "spentToday must be a plain non-negative decimal string");
    return null;
  }
  if (internal.maxAge !== null) {
    const asOfMs = state.asOf instanceof Date ? state.asOf.getTime()
      : Number.isFinite(state.asOf) ? state.asOf
      : typeof state.asOf === "string" ? Date.parse(state.asOf) : NaN;
    if (!Number.isFinite(asOfMs)) {
      deny(POLICY_REASON_CODES.SPENDING_STATE_STALE,
        "policy requires a fresh spending-state asOf timestamp from the host");
      return null;
    }
    const ageSeconds = (nowMs - asOfMs) / 1000;
    if (ageSeconds > internal.maxAge || ageSeconds < -60) {
      deny(POLICY_REASON_CODES.SPENDING_STATE_STALE,
        `spending state is ${Math.round(ageSeconds)}s old (max ${internal.maxAge}s); refresh it before spending`);
      return null;
    }
  } else if (state.asOf !== undefined &&
      !Number.isFinite(state.asOf instanceof Date ? state.asOf.getTime()
        : Number.isFinite(state.asOf) ? state.asOf
        : Date.parse(state.asOf)))
    warnings.push("spending state asOf is unparseable and was ignored " +
      "(set maxSpendingStateAgeSeconds to enforce freshness)");
  return spent;
}

/**
 * Append-only in-memory audit log for policy decisions, built on the
 * observability audit trail (same masking/redaction/retention).
 * record(decision) stores only decision.auditEvent fields.
 */
export function createPolicyAuditLog(opts = {}) {
  const trail = createAuditTrail(opts);
  return {
    record(decision) {
      const event = decision?.auditEvent;
      if (!event || typeof event !== "object")
        throw new TypeError("record() requires a policy decision with an auditEvent");
      return trail.record({ type: "policy_decision",
        correlationId: event.correlationId ?? undefined,
        policyId: event.policyId, decision: event.decision,
        reasonCodes: [...(event.reasonCodes ?? [])],
        assetCode: event.assetCode, assetIssuer: event.assetIssuer,
        destination: event.destination, amount: event.amount,
        network: event.network });
    },
    list: (q) => trail.list(q),
    exportJsonLines: () => trail.exportJsonLines(),
    setRetention: (cfg) => trail.setRetention(cfg),
    stats: () => trail.stats(),
    clear: () => trail.clear(),
  };
}
