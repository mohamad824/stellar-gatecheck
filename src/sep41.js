// Minimal SEP-41 / Stellar Asset Contract (SAC) verification via
// Stellar RPC. Isolated, opt-in module: nothing in core/asset/CLI/
// MCP/REST calls this yet (coordinator integration is a separate
// step), and importing it changes no existing verdict.
//
// What "minimal" proves, at one fresh ledger, read-only:
//   1. the RPC endpoint really serves the expected network
//      (getNetwork passphrase match) and a fresh latest ledger;
//   2. a contract-instance ledger entry exists for the contract id,
//      its TTL has not expired, and its executable type is known
//      (for a SAC expectation: the protocol `stellar_asset`
//      executable, not arbitrary Wasm);
//   3. unsigned simulateTransaction calls for the SEP-41 read-only
//      metadata surface — decimals(), name(), symbol() and
//      balance(Address) — succeed with no auth entries required and
//      return values of the exact SEP-41 types (u32 / String /
//      String / i128 >= 0);
//   4. for a classic-asset SAC, the metadata matches the asset:
//      decimals 7, symbol = asset code, name = "CODE:ISSUER"
//      (native XLM SAC: decimals 7, name/symbol "native" — both
//      observed live on mainnet/testnet, see
//      docs/sep41-sac-verification.md).
//
// What it does NOT prove: transfer/transfer_from/approve/allowance/
// burn/mint/admin behaviour, that a balance can actually move
// (authorization, freeze/clawback, trustline limits and fees still
// apply), that a generic Wasm token is honest or non-upgradeable,
// or that any asset is safe, legitimate, or valuable. No status
// here is a safety label: safetyLabel is always null.
//
// Fail-closed, same contract as src/issuer-verification.js: this
// function never throws for hostile/upstream input and never signs
// or submits anything. Every gap in evidence — no SDK, no source
// account for simulation, wrong/stale network data, RPC failure,
// simulation error, unexpected auth, malformed return — is a
// returned UNKNOWN. Only definitive on-chain facts produce the
// other negative statuses: NOT_DEPLOYED (instance entry absent in
// a successful RPC response) and INTERFACE_MISMATCH (executable or
// metadata definitively disagrees with the expectation).
//
// The SDK is injected (opts.sdk, @stellar/stellar-sdk) so this
// module stays dependency-free like src/provider.js. The RPC server
// is opts.rpcServer or built from opts.network ("mainnet" |
// "testnet") / opts.rpcUrl (custom https, SSRF-validated, explicit
// opts.networkPassphrase required — a custom endpoint is never
// silently assumed to be mainnet).
import { RPC_NETWORKS, NETWORK_PASSPHRASES, deriveSacContractId,
  isAccountAddress, isContractAddress, isMuxedContractAddress,
  decodeMuxedContractAddress, parseLedgerSequence,
  assessFreshness } from "./provider.js";
import { validatePublicHttpsUrl } from "./ssrf.js";

export const SEP41_VERIFICATION_STATUSES = Object.freeze([
  "INTERFACE_VERIFIED_MINIMAL", "INTERFACE_MISMATCH",
  "NOT_DEPLOYED", "UNKNOWN",
]);
export const SEP41_MINIMAL_METHODS = Object.freeze(
  ["decimals", "name", "symbol", "balance"]);

const NOTE = "Minimal SEP-41/SAC verification covers contract-instance existence/executable type and simulated decimals/name/symbol/balance only. It does not test transfer or admin behaviour and is not a safety, legitimacy, solvency, or value label.";
const LIMITATIONS = Object.freeze([
  "transfer/transfer_from/approve/allowance/burn/mint and admin/clawback/freeze behaviour were not simulated or verified.",
  "A simulated balance is a read-only return value at the checked ledger; it does not prove the balance can move (authorization, freeze/clawback, limits, fees, and later ledger state still apply).",
  "A generic Wasm SEP-41 contract can return arbitrary metadata and may be upgradeable; metadata agreement is not proof of honest reserves or behaviour.",
  "For a SAC, the stellar_asset executable proves the protocol contract for the derived asset id; the classic issuer can still freeze/claw back where its flags allow.",
  "State can change after the checked ledger; re-verify immediately before relying on this result.",
]);
const ASSET_CODE_RE = /^[A-Za-z0-9]{1,12}$/;
// Simulation source accounts are never defaulted to a third party:
// the caller supplies an existing G... account (only its sequence
// is used to build the unsigned simulation envelope; nothing is
// signed or submitted, and no fee is charged for simulation).
const MAX_NAME_SYMBOL_CHARS = 256;
const MAX_DECIMALS = 255;

/**
 * An UNKNOWN result in the same shape verifySep41Sac returns, for
 * callers that cannot or do not request verification. Fail-closed
 * by construction (mirrors unverifiedIssuerIdentity).
 */
export function unverifiedSep41({ contractId = null, assetCode = null,
    assetIssuer = null, reason = "not_requested",
    explanation = "SEP-41/SAC verification was not requested; contract deployment and interface behaviour are unverified.",
    checkedAt = null } = {}) {
  const at = checkedAt || new Date().toISOString();
  return { status: "UNKNOWN", reason, explanation,
    verifiedMinimal: false, confidence: "none", safetyLabel: null,
    contractId, assetCode, assetIssuer, expectedKind: null,
    observedKind: null, instance: null, metadata: null, checks: [],
    note: NOTE, limitations: [...LIMITATIONS], timestamp: at,
    provenance: { source: "no Stellar RPC read performed",
      method: "RPC getNetwork + getLatestLedger + contract-instance getLedgerEntries + unsigned simulateTransaction decimals/name/symbol/balance",
      network: null, rpcUrl: null, networkPassphrase: null,
      protocolVersion: null, checkedAt: at, ledgerSequence: null,
      ledgerClosedAt: null, freshness: null } };
}

// --- XDR shape handling -------------------------------------------------
// @stellar/stellar-sdk 17 returns plain-field XDR objects
// ({type:"contractData", contractData:{...}}); older SDKs return
// switch()/accessor objects. Both are parsed; anything else is
// malformed evidence (UNKNOWN), never guessed.
function xdrType(v) {
  if (!v || typeof v !== "object") return null;
  if (typeof v.type === "string") return v.type;
  try {
    const sw = typeof v.switch === "function" ? v.switch() : null;
    return sw && typeof sw.name === "string" ? sw.name : null;
  } catch { return null; }
}
function xdrField(v, name) {
  if (!v || typeof v !== "object") return undefined;
  if (v[name] !== undefined && typeof v[name] !== "function") return v[name];
  try {
    return typeof v[name] === "function" ? v[name]() : undefined;
  } catch { return undefined; }
}
function bytesOf(v) {
  if (v instanceof Uint8Array) return v;
  if (v && v.value instanceof Uint8Array) return v.value;
  if (Array.isArray(v) && v.every((b) => Number.isInteger(b) && b >= 0 && b <= 255))
    return Uint8Array.from(v);
  return null;
}
const hexOf = (bytes) => [...bytes]
  .map((b) => b.toString(16).padStart(2, "0")).join("");

/**
 * Parse a contract-instance ledger entry value (the `val` of a
 * getLedgerEntries entry, or a base64 LedgerEntryData string when
 * the SDK can decode it). Returns {ok:true, executableType:
 * "stellar_asset"|"wasm", wasmHash, contractId} or {ok:false,
 * reason}. Exported for regression tests and coordinator reuse.
 */
export function parseSep41ContractInstance(val, sdk, expectedContractId = null) {
  let root = val;
  if (typeof root === "string") {
    try {
      root = sdk?.xdr?.LedgerEntryData?.fromXDR?.(root, "base64") ?? null;
    } catch { root = null; }
    if (!root) return { ok: false, reason: "instance_undecodable" };
  }
  if (!root || typeof root !== "object")
    return { ok: false, reason: "instance_malformed" };
  if (xdrType(root) !== "contractData")
    return { ok: false, reason: "instance_malformed" };
  const entry = xdrField(root, "contractData");
  if (!entry || typeof entry !== "object")
    return { ok: false, reason: "instance_malformed" };
  // The entry must be for the contract we asked about: an RPC that
  // answers with a different contract's instance proves nothing.
  const contract = xdrField(entry, "contract");
  const contractIdBytes = bytesOf(xdrField(contract, "contractId"));
  let contractId = null;
  if (contractIdBytes && contractIdBytes.length === 32) {
    try {
      contractId = sdk?.StrKey?.encodeContract?.(contractIdBytes) ?? null;
    } catch { contractId = null; }
    if (!contractId && expectedContractId) {
      try {
        const want = sdk?.StrKey?.decodeContract?.(expectedContractId);
        if (want && want.length === 32 &&
            want.every((b, i) => b === contractIdBytes[i]))
          contractId = expectedContractId;
      } catch { /* stays null: malformed below */ }
    }
  }
  if (!contractId || !isContractAddress(contractId))
    return { ok: false, reason: "instance_contract_unreadable" };
  if (expectedContractId && contractId !== expectedContractId)
    return { ok: false, reason: "instance_contract_mismatch", contractId };
  const keyType = xdrType(xdrField(entry, "key"));
  if (keyType !== "scvLedgerKeyContractInstance")
    return { ok: false, reason: "instance_malformed", contractId };
  const scVal = xdrField(entry, "val");
  if (xdrType(scVal) !== "scvContractInstance")
    return { ok: false, reason: "instance_malformed", contractId };
  const instance = xdrField(scVal, "instance");
  const executable = xdrField(instance, "executable");
  const execType = xdrType(executable);
  if (execType === "contractExecutableStellarAsset")
    return { ok: true, executableType: "stellar_asset",
      wasmHash: null, contractId };
  if (execType === "contractExecutableWasm") {
    const hashBytes = bytesOf(xdrField(executable, "wasmHash")) ??
      bytesOf(xdrField(executable, "hash"));
    if (!hashBytes || hashBytes.length !== 32)
      return { ok: false, reason: "instance_wasm_hash_unreadable", contractId };
    return { ok: true, executableType: "wasm",
      wasmHash: hexOf(hashBytes), contractId };
  }
  return { ok: false, reason: "instance_executable_unknown", contractId };
}

/**
 * Verify a SEP-41 token contract / SAC minimally via Stellar RPC.
 * Never throws for upstream/hostile input; never signs or submits.
 *
 * @param {object} input One of:
 *   {contractId} — generic SEP-41 contract (expectedKind "sep41"),
 *   {contractId, expectedKind:"sac"} — must be a SAC (metadata
 *     pattern checked, asset binding only if asset also given),
 *   {assetCode, assetIssuer} / {code, issuer} — classic asset; the
 *     SAC id is derived via the injected SDK and fully checked
 *     (native XLM: assetCode "XLM", no issuer). contractId may be
 *     supplied alongside the asset and must equal the derived id.
 * @param {object} opts {sdk (required), rpcServer | network
 *   ("mainnet"|"testnet", default "mainnet") | rpcUrl +
 *   networkPassphrase, sourceAccount (G..., required unless
 *   sourceAccountObject given), sourceAccountObject (SDK Account),
 *   balanceFor (G.../C..., default sourceAccount), expectedDecimals,
 *   expectedName, expectedSymbol, timeoutMs, maxLedgerAgeSeconds,
 *   now (clock fn returning ms)}.
 */
export async function verifySep41Sac(input = {}, opts = {}) {
  const now = typeof opts.now === "function" ? opts.now : Date.now;
  const checkedAtMs = now();
  const checkedAt = new Date(checkedAtMs).toISOString();
  const checks = [];
  const check = (name, status, detail, ledgerSequence = null) =>
    checks.push({ name, status, detail, ledgerSequence });

  const assetCodeRaw = input.assetCode ?? input.code ?? null;
  const assetIssuerRaw = input.assetIssuer ?? input.issuer ?? null;
  const assetCode = assetCodeRaw == null ? null
    : String(assetCodeRaw).trim() || null;
  const assetIssuer = assetIssuerRaw == null ? null
    : String(assetIssuerRaw).trim() || null;
  const native = assetCode === "XLM" && !assetIssuer;
  const hasAsset = assetCode !== null;
  let contractId = input.contractId == null ? null
    : String(input.contractId).trim() || null;
  const expectedKind = hasAsset ? "sac"
    : input.expectedKind === "sac" ? "sac"
    : input.expectedKind == null || input.expectedKind === "sep41"
      ? "sep41" : null;

  const base = () => ({ verifiedMinimal: false, safetyLabel: null,
    contractId, assetCode, assetIssuer, expectedKind,
    observedKind: null, instance: null, metadata: null,
    checks, note: NOTE, limitations: [...LIMITATIONS],
    timestamp: checkedAt });
  const provenance = { source: "Stellar RPC (not yet contacted)",
    method: "RPC getNetwork + getLatestLedger + contract-instance getLedgerEntries + unsigned simulateTransaction decimals/name/symbol/balance",
    network: null, rpcUrl: null, networkPassphrase: null,
    protocolVersion: null, checkedAt, ledgerSequence: null,
    ledgerClosedAt: null, freshness: null };
  const finish = (status, reason, explanation, confidence, extra = {}) =>
    ({ ...base(), status, reason, explanation, confidence,
      ...extra, provenance });
  const unknown = (reason, explanation, extra) =>
    finish("UNKNOWN", reason, explanation, "none", extra);
  const mismatch = (reason, explanation, extra) =>
    finish("INTERFACE_MISMATCH", reason, explanation, "medium", extra);

  try {
    if (expectedKind === null)
      return unknown("invalid_expected_kind",
        `expectedKind must be "sac" or "sep41", not ${JSON.stringify(input.expectedKind)}.`);
    if (hasAsset && !ASSET_CODE_RE.test(assetCode))
      return unknown("invalid_asset_code",
        "Asset code is empty or not a valid classic asset code (1-12 alphanumeric).");
    if (hasAsset && !native && !isAccountAddress(assetIssuer))
      return unknown("invalid_asset_issuer",
        "Classic asset issuer is not a valid G... account address (native XLM needs no issuer).");
    if (contractId !== null && !isContractAddress(contractId)) {
      const muxed = decodeMuxedContractAddress(contractId);
      return unknown("invalid_contract_id", muxed
        ? `contractId "${contractId}" is a muxed contract (W...) address for contract ${muxed.contractId} with muxed id ${muxed.muxedId}; the token contract itself must be the C... address — pass the W... address as balanceFor/from/to/spender instead, preserving its muxed id.`
        : "contractId is not a valid C... contract address (StrKey checksum/version check failed).");
    }
    if (!hasAsset && contractId === null)
      return unknown("missing_contract_or_asset",
        "Supply contractId, or assetCode (+ assetIssuer for a classic asset) to derive its SAC.");

    const sdk = opts.sdk || null;
    if (!sdk || typeof sdk.Asset !== "function" ||
        typeof sdk.Contract !== "function" ||
        typeof sdk.TransactionBuilder !== "function" ||
        typeof sdk.Address?.fromString !== "function" ||
        typeof sdk.nativeToScVal !== "function" ||
        typeof sdk.scValToNative !== "function" || !sdk.xdr)
      return unknown("sdk_required",
        "SEP-41/SAC verification requires an injected @stellar/stellar-sdk (opts.sdk); this module stays dependency-free and will not hand-roll XDR.");

    // Network / endpoint resolution. A custom RPC URL is host
    // configuration but still SSRF-validated, and its passphrase
    // must be explicit (never silently mainnet).
    let network = opts.network ?? "mainnet";
    let rpcUrl = opts.rpcUrl ?? null;
    let passphrase = opts.networkPassphrase ?? null;
    if (rpcUrl !== null) {
      if (typeof rpcUrl !== "string" || !rpcUrl.trim())
        return unknown("invalid_rpc_url", "rpcUrl must be a non-empty https URL string.");
      rpcUrl = rpcUrl.trim().replace(/\/$/, "");
      const ssrf = validatePublicHttpsUrl(rpcUrl, { label: "rpc url" });
      if (!ssrf.ok)
        return unknown("rpc_url_refused",
          `Refusing custom RPC URL: ${ssrf.problems.join("; ")}.`);
      if (!passphrase)
        return unknown("network_passphrase_required",
          "A custom rpcUrl requires an explicit networkPassphrase; refusing to assume mainnet.");
      if (opts.network == null) network = "custom";
    } else if (RPC_NETWORKS[network]) {
      rpcUrl = RPC_NETWORKS[network];
      passphrase = passphrase || NETWORK_PASSPHRASES[network];
    } else if (!opts.rpcServer) {
      return unknown("invalid_network",
        `network must be "mainnet" or "testnet" (or supply rpcUrl + networkPassphrase), not ${JSON.stringify(network)}.`);
    } else if (!passphrase && NETWORK_PASSPHRASES[network]) {
      passphrase = NETWORK_PASSPHRASES[network];
    } else if (!passphrase) {
      return unknown("network_passphrase_required",
        "An injected rpcServer on a custom network requires an explicit networkPassphrase.");
    }
    provenance.network = network;
    provenance.rpcUrl = opts.rpcServer && !opts.rpcUrl
      ? "injected rpcServer" : rpcUrl;
    provenance.networkPassphrase = passphrase;
    provenance.source = `Stellar RPC ${network} (${provenance.rpcUrl})`;

    // SAC derivation / contract-id binding (local, deterministic).
    if (hasAsset) {
      let derived;
      try {
        derived = deriveSacContractId(sdk,
          { code: assetCode, issuer: assetIssuer || "" }, passphrase);
      } catch (e) {
        return unknown("sac_derivation_failed",
          `SAC contract id could not be derived for ${assetCode}:${assetIssuer || "native"}: ${String(e?.message || e).slice(0, 200)}`);
      }
      check("sac_contract_id_derivation", "pass",
        `Derived SAC ${derived.contractId} for ${assetCode}:${assetIssuer || "native"} via SDK Asset.contractId.`);
      if (contractId !== null && contractId !== derived.contractId)
        return mismatch("contract_id_mismatch",
          `Supplied contractId ${contractId} is not the SAC for ${assetCode}:${assetIssuer || "native"} on this network (derived ${derived.contractId}).`);
      contractId = derived.contractId;
    }

    // Simulation source + balance subject.
    let sourceAccount = opts.sourceAccount == null ? null
      : String(opts.sourceAccount).trim() || null;
    const sourceObject = opts.sourceAccountObject || null;
    if (!sourceAccount && sourceObject) {
      try {
        sourceAccount = typeof sourceObject.accountId === "function"
          ? sourceObject.accountId() : sourceObject.accountId ?? null;
      } catch { sourceAccount = null; }
    }
    if (!sourceAccount || !isAccountAddress(sourceAccount))
      return unknown("source_account_required",
        "A valid existing G... sourceAccount (or sourceAccountObject) is required to build unsigned simulation envelopes; no default third-party account is used and nothing is signed or submitted.");
    const balanceFor = opts.balanceFor == null ? sourceAccount
      : String(opts.balanceFor).trim();
    // W... muxed-contract subjects are first-class SEP-41
    // addresses (CAP-84): balance(W) reads the muxed sub-account
    // balance at the pooled contract, id preserved verbatim.
    if (!isAccountAddress(balanceFor) && !isContractAddress(balanceFor) &&
        !isMuxedContractAddress(balanceFor))
      return unknown("invalid_balance_address",
        "balanceFor must be a valid G... account, C... contract, or W... muxed-contract address.");

    const server = opts.rpcServer ||
      (sdk.rpc?.Server ? new sdk.rpc.Server(rpcUrl) : null);
    if (!server || typeof server.getNetwork !== "function" ||
        typeof server.getLatestLedger !== "function" ||
        typeof server.getLedgerEntries !== "function" ||
        typeof server.simulateTransaction !== "function" ||
        (!sourceObject && typeof server.getAccount !== "function"))
      return unknown("rpc_capability_unavailable",
        "RPC server does not expose getNetwork/getLatestLedger/getLedgerEntries/getAccount/simulateTransaction; interface behaviour is unverified.");

    // Total deadline for ~8 sequential RPC calls. Live SAC checks
    // measured 2.5-3.9 s unloaded and >10 s under parallel load
    // (2026-12-16), so the default is 20 s, not a single-read 10 s.
    const timeoutRaw = Number(opts.timeoutMs ?? 20000);
    const timeoutMs = Number.isFinite(timeoutRaw)
      ? Math.min(60000, Math.max(100, Math.floor(timeoutRaw))) : 20000;
    const deadlineAt = now() + timeoutMs;
    const call = async (label, fn) => {
      const remaining = deadlineAt - now();
      if (remaining <= 0)
        throw Object.assign(new Error(`${label} timed out (total ${timeoutMs} ms deadline)`),
          { sep41Timeout: true });
      let timer;
      try {
        return await Promise.race([
          Promise.resolve().then(fn),
          new Promise((_, rej) => {
            timer = setTimeout(() => rej(Object.assign(
              new Error(`${label} timed out (total ${timeoutMs} ms deadline)`),
              { sep41Timeout: true })), remaining);
          })]);
      } finally { clearTimeout(timer); }
    };
    const rpcFailure = (label, e) => unknown(
      e?.sep41Timeout ? "timeout" : "rpc_unavailable",
      `${label} failed (${String(e?.message || e).slice(0, 200)}); SEP-41/SAC behaviour is unverified, not mismatched.`);

    // 1. Network identity: evidence from another network proves
    // nothing here (UNKNOWN, following issuer-verification).
    let net;
    try { net = await call("RPC getNetwork", () => server.getNetwork()); }
    catch (e) { return rpcFailure("RPC getNetwork", e); }
    if (!net || typeof net.passphrase !== "string" || !net.passphrase)
      return unknown("network_unreadable",
        "RPC getNetwork returned no passphrase; the endpoint's network cannot be proven.");
    provenance.protocolVersion =
      Number.isSafeInteger(net.protocolVersion) ? net.protocolVersion : null;
    if (net.passphrase !== passphrase)
      return unknown("network_mismatch",
        "RPC endpoint serves a different network passphrase than expected; its evidence proves nothing for this network.");
    check("network_passphrase", "pass",
      `RPC passphrase matches the expected network${provenance.protocolVersion ? ` (protocol ${provenance.protocolVersion})` : ""}.`);

    // 2. Freshness: stale/unreadable ledger = UNKNOWN.
    let latest;
    try {
      latest = await call("RPC getLatestLedger",
        () => server.getLatestLedger());
    } catch (e) { return rpcFailure("RPC getLatestLedger", e); }
    const sequence = parseLedgerSequence(latest?.sequence);
    const closeSecs = latest?.closeTime ?? latest?.close_time ?? null;
    const closeNum = typeof closeSecs === "string" && /^\d+$/.test(closeSecs)
      ? Number(closeSecs)
      : Number.isSafeInteger(closeSecs) ? closeSecs : null;
    const closedAt = closeNum !== null && closeNum > 0
      ? new Date(closeNum * 1000).toISOString() : null;
    const freshness = assessFreshness(
      sequence !== null && closedAt ? { sequence, closedAt } : null,
      checkedAt, { maxAgeSeconds: opts.maxLedgerAgeSeconds ?? 60 });
    provenance.ledgerSequence = sequence;
    provenance.ledgerClosedAt = closedAt;
    provenance.freshness = freshness;
    if (freshness.state !== "FRESH")
      return unknown(freshness.state === "STALE"
          ? "stale_ledger" : "ledger_unreadable",
        `Latest ledger freshness is ${freshness.state}: ${freshness.reason}; refusing to verify against stale/unreadable state.`);
    check("ledger_freshness", "pass",
      `Latest ledger ${sequence} closed ${closedAt} (${freshness.ageSeconds}s before check).`,
      sequence);
    const ledgerConsistent = (v) => {
      const n = parseLedgerSequence(v);
      return n !== null && n >= sequence - 10 && n <= sequence + 1000
        ? n : null;
    };

    // 3. Contract instance existence + executable type.
    let entriesRes;
    try {
      const key = sdk.xdr.LedgerKey.contractData(
        new sdk.xdr.LedgerKeyContractData({
          contract: sdk.Address.fromString(contractId).toScAddress(),
          key: sdk.xdr.ScVal.scvLedgerKeyContractInstance(),
          durability: sdk.xdr.ContractDataDurability.persistent,
        }));
      entriesRes = await call("RPC getLedgerEntries",
        () => server.getLedgerEntries(key));
    } catch (e) { return rpcFailure("RPC getLedgerEntries", e); }
    const entriesLedger = ledgerConsistent(entriesRes?.latestLedger);
    if (!entriesRes || !Array.isArray(entriesRes.entries) ||
        entriesLedger === null)
      return unknown("instance_response_malformed",
        "RPC getLedgerEntries returned no entries array or an inconsistent latestLedger; deployment is unverified.");
    if (entriesRes.entries.length === 0) {
      check("contract_instance", "fail",
        `No contract-instance entry for ${contractId} at ledger ${entriesLedger}.`,
        entriesLedger);
      return finish("NOT_DEPLOYED", "contract_instance_absent",
        `No contract-instance ledger entry exists for ${contractId} on ${network} at ledger ${entriesLedger}; the contract is not deployed (or is archived) there.`,
        "medium");
    }
    if (entriesRes.entries.length !== 1)
      return unknown("instance_response_malformed",
        `RPC returned ${entriesRes.entries.length} entries for one instance key; refusing to pick one.`);
    const entry = entriesRes.entries[0];
    const liveUntil = parseLedgerSequence(entry?.liveUntilLedgerSeq);
    const lastModified = parseLedgerSequence(entry?.lastModifiedLedgerSeq);
    const parsed = parseSep41ContractInstance(entry?.val, sdk, contractId);
    if (!parsed.ok)
      return unknown(parsed.reason,
        `Contract-instance entry for ${contractId} could not be parsed/proven (${parsed.reason}); deployment shape is unverified.`);
    const instance = { executableType: parsed.executableType,
      wasmHash: parsed.wasmHash, liveUntilLedgerSeq: liveUntil,
      lastModifiedLedgerSeq: lastModified,
      readAtLedger: entriesLedger };
    if (liveUntil === null)
      return unknown("instance_ttl_unreadable",
        "Contract-instance entry carries no readable liveUntilLedgerSeq; archival state is unverified.",
        { instance });
    if (liveUntil <= entriesLedger)
      return unknown("instance_ttl_expired",
        `Contract-instance TTL expired at ledger ${liveUntil} (read at ${entriesLedger}); the contract may be archived and is not verified as live.`,
        { instance });
    check("contract_instance", "pass",
      `Instance entry present, executable ${parsed.executableType}, live until ledger ${liveUntil}.`,
      entriesLedger);
    const observedKind = parsed.executableType === "stellar_asset"
      ? "stellar_asset_contract" : "wasm_contract";
    if (expectedKind === "sac" && parsed.executableType !== "stellar_asset") {
      check("sac_executable", "fail",
        `Expected the protocol stellar_asset executable, observed ${parsed.executableType}.`,
        entriesLedger);
      return mismatch("sac_executable_mismatch",
        `${contractId} is a ${parsed.executableType} contract, not a Stellar Asset Contract; it does not implement the classic-asset SAC for this expectation.`,
        { instance, observedKind });
    }
    if (expectedKind === "sac")
      check("sac_executable", "pass",
        "Executable is the protocol stellar_asset (SAC) type.", entriesLedger);

    // 4. Read-only SEP-41 simulations (unsigned, never submitted).
    let account = sourceObject;
    if (!account) {
      try {
        account = await call("RPC getAccount",
          () => server.getAccount(sourceAccount));
      } catch (e) { return rpcFailure("RPC getAccount (simulation source)", e); }
      if (!account || typeof account !== "object")
        return unknown("source_account_unreadable",
          "Simulation source account could not be read; interface calls were not simulated.",
          { instance, observedKind });
    }
    const expected = {
      decimals: opts.expectedDecimals ??
        (expectedKind === "sac" ? 7 : null),
      name: opts.expectedName ??
        (hasAsset ? (native ? "native" : `${assetCode}:${assetIssuer}`) : null),
      symbol: opts.expectedSymbol ??
        (hasAsset ? (native ? "native" : assetCode) : null),
    };
    if (expected.decimals !== null &&
        (!Number.isInteger(expected.decimals) ||
         expected.decimals < 0 || expected.decimals > MAX_DECIMALS))
      return unknown("invalid_expected_decimals",
        "expectedDecimals must be an integer in 0..255.",
        { instance, observedKind });

    const calls = [
      { method: "decimals", args: [], scType: "scvU32" },
      { method: "name", args: [], scType: "scvString" },
      { method: "symbol", args: [], scType: "scvString" },
      { method: "balance", scType: "scvI128",
        args: [sdk.nativeToScVal(sdk.Address.fromString(balanceFor),
          { type: "address" })] },
    ];
    const metadata = { decimals: null, name: null, symbol: null,
      balance: null };
    for (const { method, args, scType } of calls) {
      let sim;
      try {
        const tx = new sdk.TransactionBuilder(account, {
          fee: sdk.BASE_FEE || "100", networkPassphrase: passphrase,
        }).addOperation(new sdk.Contract(contractId).call(method, ...args))
          .setTimeout(30).build();
        sim = await call(`RPC simulateTransaction ${method}()`,
          () => server.simulateTransaction(tx));
      } catch (e) { return rpcFailure(`RPC simulateTransaction ${method}()`, e); }
      const simLedger = ledgerConsistent(sim?.latestLedger);
      if (!sim || typeof sim !== "object" || simLedger === null)
        return unknown("simulation_response_malformed",
          `simulateTransaction ${method}() returned no consistent latestLedger; the call is unverified.`,
          { instance, observedKind, metadata });
      if (sim.error) {
        check(`simulate_${method}`, "unknown",
          `Simulation error: ${String(sim.error).slice(0, 200)}`, simLedger);
        return unknown("simulation_failed",
          `Simulating ${method}() failed (${String(sim.error).slice(0, 200)}); this may mean a missing method, archived state, or resource limits, so the interface is UNKNOWN, not mismatched.`,
          { instance, observedKind, metadata });
      }
      const auth = sim.result?.auth;
      if (auth != null && (!Array.isArray(auth) || auth.length > 0))
        return unknown("simulation_auth_unexpected",
          `Simulating read-only ${method}() required authorization entries; refusing to sign anything and treating the interface as unverified.`,
          { instance, observedKind, metadata });
      const retval = sim.result?.retval;
      if (retval == null)
        return unknown("simulation_no_return_value",
          `Simulating ${method}() returned no value; the interface is unverified.`,
          { instance, observedKind, metadata });
      const retType = xdrType(retval);
      if (retType !== null && retType !== scType) {
        check(`simulate_${method}`, "fail",
          `Returned ${retType}, SEP-41 requires ${scType}.`, simLedger);
        return mismatch("return_type_mismatch",
          `${method}() returned ${retType}; SEP-41 requires ${scType} for this method.`,
          { instance, observedKind, metadata });
      }
      let value;
      try { value = sdk.scValToNative(retval); }
      catch {
        return unknown("return_value_undecodable",
          `${method}() return value could not be decoded; the interface is unverified.`,
          { instance, observedKind, metadata });
      }
      if (method === "decimals") {
        if (!Number.isInteger(value) || value < 0 || value > MAX_DECIMALS)
          return unknown("decimals_out_of_range",
            `decimals() returned ${JSON.stringify(String(value))}, outside the sane 0..255 range; refusing to trust the metadata.`,
            { instance, observedKind, metadata });
        metadata.decimals = value;
        if (expected.decimals !== null && value !== expected.decimals) {
          check("simulate_decimals", "fail",
            `decimals()=${value}, expected ${expected.decimals}.`, simLedger);
          return mismatch("decimals_mismatch",
            `decimals() returned ${value}, expected ${expected.decimals} for this ${expectedKind === "sac" ? "SAC" : "token"} expectation.`,
            { instance, observedKind, metadata });
        }
      } else if (method === "name" || method === "symbol") {
        if (typeof value !== "string" || !value.trim() ||
            value.length > MAX_NAME_SYMBOL_CHARS ||
            /[\u0000-\u001f\u007f]/.test(value))
          return unknown(`${method}_malformed`,
            `${method}() returned an empty, overlong, or control-character string; metadata is unverified.`,
            { instance, observedKind, metadata });
        metadata[method] = value;
        const want = expected[method];
        if (want !== null && value !== want) {
          check(`simulate_${method}`, "fail",
            `${method}()=${JSON.stringify(value)}, expected ${JSON.stringify(want)}.`,
            simLedger);
          return mismatch(`${method}_mismatch`,
            `${method}() returned ${JSON.stringify(value)}, expected ${JSON.stringify(want)} for ${assetCode}:${assetIssuer || "native"}.`,
            { instance, observedKind, metadata });
        }
        // SAC without a supplied asset: the name must still follow
        // the SAC pattern ("native" or "CODE:ISSUER" with a valid
        // issuer) and symbol must agree with it.
        if (expectedKind === "sac" && !hasAsset && method === "name" &&
            value !== "native") {
          const sep = value.lastIndexOf(":");
          const code = sep > 0 ? value.slice(0, sep) : "";
          const issuer = sep > 0 ? value.slice(sep + 1) : "";
          if (!ASSET_CODE_RE.test(code) || !isAccountAddress(issuer))
            return mismatch("sac_name_pattern_mismatch",
              `SAC name() returned ${JSON.stringify(value)}, which is neither "native" nor "CODE:ISSUER" with a valid issuer.`,
              { instance, observedKind, metadata });
          expected.symbol = expected.symbol ?? code;
        }
        if (expectedKind === "sac" && !hasAsset && method === "symbol" &&
            metadata.name === "native" && value !== "native")
          return mismatch("symbol_mismatch",
            `SAC symbol() returned ${JSON.stringify(value)} while name() is "native".`,
            { instance, observedKind, metadata });
        if (expectedKind === "sac" && !hasAsset && method === "symbol" &&
            expected.symbol !== null && value !== expected.symbol)
          return mismatch("symbol_mismatch",
            `SAC symbol() returned ${JSON.stringify(value)}, inconsistent with name() ${JSON.stringify(metadata.name)}.`,
            { instance, observedKind, metadata });
      } else if (method === "balance") {
        const amount = typeof value === "bigint" ? value
          : Number.isSafeInteger(value) ? BigInt(value) : null;
        if (amount === null)
          return unknown("balance_malformed",
            "balance() did not return an integer i128 value; the interface is unverified.",
            { instance, observedKind, metadata });
        if (amount < 0n) {
          check("simulate_balance", "fail",
            `balance(${balanceFor})=${amount} is negative.`, simLedger);
          return mismatch("balance_negative",
            `balance() returned a negative i128 (${amount}); SEP-41 balances are non-negative.`,
            { instance, observedKind, metadata });
        }
        metadata.balance = { address: balanceFor,
          amountRaw: amount.toString(), decimals: metadata.decimals };
      }
      check(`simulate_${method}`, "pass",
        method === "balance"
          ? `balance(${balanceFor})=${metadata.balance.amountRaw} raw units, no auth required.`
          : `${method}()=${JSON.stringify(metadata[method])}, no auth required.`,
        simLedger);
    }

    return finish("INTERFACE_VERIFIED_MINIMAL", "minimal_interface_match",
      expectedKind === "sac"
        ? `${contractId} is a deployed SAC (stellar_asset executable) whose simulated decimals/name/symbol/balance match ${hasAsset ? `${assetCode}:${assetIssuer || "native"}` : "the SAC metadata pattern"} at ledger ${sequence}. Minimal interface verification only; this is not a safety label.`
        : `${contractId} is a deployed ${observedKind} whose simulated SEP-41 decimals/name/symbol/balance calls succeeded at ledger ${sequence}. Minimal interface verification only; this is not a safety label.`,
      expectedKind === "sac" ? "high" : "medium",
      { verifiedMinimal: true, instance, observedKind, metadata });
  } catch (e) {
    // Last-resort fail-closed: no hostile input or SDK surprise may
    // escape as a throw or, worse, a verified claim.
    return unknown("verification_failed",
      `SEP-41/SAC verification failed unexpectedly (${String(e?.message || e).slice(0, 200)}); interface behaviour is unverified.`);
  }
}

// ---------------------------------------------------------------------
// Transfer / allowance / admin simulation (extension of the minimal
// verification above). Still read-only: unsigned simulateTransaction
// calls only, never signs, never submits, safetyLabel always null.
//
// What a TRANSFER_SIMULATED result proves, at the checked ledger:
//   * the minimal interface verified (instance/metadata/balance);
//   * balance(from), balance(to) and (with a spender)
//     allowance(from, spender) returned non-negative i128 values;
//   * an unsigned simulation of transfer(from, to, amountRaw)
//     succeeded in the host, with the authorization entries it
//     requires recorded (auth is EXPECTED here, unlike the read-only
//     metadata surface: simulation assumes auth, it does not grant it);
//   * the other probed calls (transfer_from / approve / burn /
//     burn_from, and the SAC admin surface admin / authorized / mint /
//     clawback / set_authorized / set_admin when an admin() answer
//     exists) each have their own recorded simulation outcome.
//
// What it does NOT prove: that a real signed transaction will succeed
// (signatures, fees, sequence, footprint/TTL, state changes after the
// checked ledger, and classic trustline/freeze state at submission
// still apply), or that the asset is safe/legitimate/valuable. A
// TRANSFER_SIMULATION_FAILED result means the host rejected that exact
// simulated call at that ledger (insufficient balance/allowance,
// frozen/unauthorized trustline, missing method, ...); the recorded
// balances/allowance and the host error string let a reader tell the
// common cases apart, but the error string is upstream text, not a
// parsed guarantee. Every evidence gap (no SDK/source, stale/wrong
// network, RPC failure, malformed return/auth) is UNKNOWN.
export const SEP41_TRANSFER_STATUSES = Object.freeze([
  "TRANSFER_SIMULATED", "TRANSFER_SIMULATION_FAILED",
  "INTERFACE_MISMATCH", "NOT_DEPLOYED", "UNKNOWN",
]);
export const SEP41_TRANSFER_METHODS = Object.freeze(
  ["balance", "allowance", "transfer", "transfer_from", "approve",
   "burn", "burn_from"]);
export const SEP41_ADMIN_METHODS = Object.freeze(
  ["admin", "authorized", "mint", "clawback", "set_authorized",
   "set_admin"]);

const TRANSFER_NOTE = "SEP-41 transfer/admin simulation is unsigned simulateTransaction evidence at one ledger: it does not sign or submit, does not grant authorization, and is not a safety, legitimacy, solvency, or value label. Re-simulate immediately before signing.";
const TRANSFER_LIMITATIONS = Object.freeze([
  "Simulation assumes authorization; the recorded auth entries still need real signatures from the named addresses before any submission.",
  "Fees, sequence numbers, resource footprint/TTL, and state changes after the checked ledger can still make a real transaction fail.",
  "For a SAC, classic trustline authorization/freeze/clawback state at submission time applies; a simulated mint/clawback/set_authorized does not prove the caller holds admin rights, only that the call shape simulates with admin authorization recorded.",
  "Admin probes are reported per call: a generic SEP-41 contract without admin() yields admin.present=null (unknown), not a mismatch.",
  "Host error strings on simulation failure are upstream text recorded verbatim (truncated); they are evidence, not a parsed result-code guarantee.",
]);
const I128_MAX = (1n << 127n) - 1n;

function parseI128Amount(v) {
  let amount = null;
  if (typeof v === "bigint") amount = v;
  else if (Number.isSafeInteger(v)) amount = BigInt(v);
  else if (typeof v === "string" && /^-?\d+$/.test(v.trim()))
    amount = BigInt(v.trim());
  if (amount === null || amount < 0n || amount > I128_MAX) return null;
  return amount;
}

// Best-effort auth-entry address extraction across SDK shapes
// (class instances with accessors, and plain-field objects). Returns
// null when the shape is not recognised; the caller records
// authRequired separately so an unparsed address is never invented.
function authEntryAddress(entry, sdk) {
  try {
    const cred = xdrField(entry, "credentials");
    if (!cred) return null;
    const credType = xdrType(cred);
    if (credType === "sorobanCredentialsSourceAccount")
      return "source_account";
    const addr = xdrField(cred, "address");
    if (addr && typeof sdk?.Address?.fromScAddress === "function") {
      try {
        const parsed = sdk.Address.fromScAddress(addr);
        const s = typeof parsed?.toString === "function"
          ? parsed.toString() : null;
        if (s && (isAccountAddress(s) || isContractAddress(s) ||
            isMuxedContractAddress(s))) return s;
      } catch { /* plain shape: fall through to StrKey encoding */ }
    }
    // Plain shape: {address: {type:"scAddressTypeAccount",
    // accountId:{value:Uint8Array}}} or contractId equivalent.
    const acctBytes = bytesOf(xdrField(addr, "accountId"));
    if (acctBytes?.length === 32 && sdk?.StrKey?.encodeEd25519PublicKey)
      return sdk.StrKey.encodeEd25519PublicKey(acctBytes);
    const contractBytes = bytesOf(xdrField(addr, "contractId"));
    if (contractBytes?.length === 32 && sdk?.StrKey?.encodeContract)
      return sdk.StrKey.encodeContract(contractBytes);
    // Plain muxed-contract shape (CAP-84):
    // {type:"scAddressTypeMuxedContract", value:{contractId, id}}.
    if (xdrType(addr) === "scAddressTypeMuxedContract") {
      const muxed = xdrField(addr, "value");
      const baseBytes = bytesOf(xdrField(muxed, "contractId"));
      const idRaw = xdrField(muxed, "id");
      const id = typeof idRaw === "bigint" ? idRaw
        : Number.isSafeInteger(idRaw) ? BigInt(idRaw) : null;
      if (baseBytes?.length === 32 && id !== null &&
          sdk?.StrKey?.encodeContract && sdk?.StrKey?.encodeMuxedContract) {
        const raw = new Uint8Array(40);
        raw.set(baseBytes, 0);
        new DataView(raw.buffer).setBigUint64(32, id);
        return sdk.StrKey.encodeMuxedContract(raw);
      }
    }
  } catch { /* unparsed: null, never guessed */ }
  return null;
}

/**
 * Simulate SEP-41 transfer/allowance/burn and (when present) SAC
 * admin calls via unsigned simulateTransaction. Never throws for
 * upstream/hostile input; never signs or submits.
 *
 * @param {object} input verifySep41Sac input (contractId or
 *   assetCode/assetIssuer) plus {from (G.../C..., required),
 *   to (G.../C..., required), spender (optional G.../C...),
 *   amountRaw (i128 raw units, string|bigint|safe integer, >= 0),
 *   approveAmountRaw (default amountRaw), expirationLedger
 *   (default checked ledger + 1000), expectedAdmin (optional)}.
 * @param {object} opts verifySep41Sac opts plus {probeApprove,
 *   probeBurn, probeAdmin (booleans, default true)}. sourceAccount
 *   defaults to `from` when it is a G... account.
 */
export async function simulateSep41TransferAdmin(input = {}, opts = {}) {
  const now = typeof opts.now === "function" ? opts.now : Date.now;
  const checkedAt = new Date(now()).toISOString();
  const from = input.from == null ? null : String(input.from).trim() || null;
  const to = input.to == null ? null : String(input.to).trim() || null;
  const spender = input.spender == null ? null
    : String(input.spender).trim() || null;
  const amount = parseI128Amount(input.amountRaw);
  const approveAmount = input.approveAmountRaw == null ? amount
    : parseI128Amount(input.approveAmountRaw);
  const simulations = [];
  const base = (extra = {}) => ({
    verifiedTransferSimulation: false, safetyLabel: null,
    contractId: input.contractId ?? null,
    assetCode: input.assetCode ?? input.code ?? null,
    assetIssuer: input.assetIssuer ?? input.issuer ?? null,
    from, to, spender,
    amountRaw: amount?.toString() ?? null,
    approveAmountRaw: approveAmount?.toString() ?? null,
    expirationLedger: null, balances: null, allowanceRaw: null,
    admin: { present: null, address: null, authorizedFrom: null,
      authorizedTo: null, mintSimulated: null,
      clawbackSimulated: null, setAuthorizedSimulated: null,
      setAdminSimulated: null },
    simulations, minimalVerification: null,
    note: TRANSFER_NOTE, limitations: [...TRANSFER_LIMITATIONS],
    timestamp: checkedAt, ...extra });
  const finish = (status, reason, explanation, confidence, extra) =>
    ({ ...base(extra), status, reason, explanation, confidence });
  const unknown = (reason, explanation, extra) =>
    finish("UNKNOWN", reason, explanation, "none", extra);

  try {
    // G.../C.../W... subjects: a muxed-contract (W...) from/to/
    // spender keeps its muxed id through every simulated call.
    const validAddr = (a) => a !== null &&
      (isAccountAddress(a) || isContractAddress(a) ||
       isMuxedContractAddress(a));
    if (!validAddr(from))
      return unknown("invalid_from_address",
        "from must be a valid G... account, C... contract, or W... muxed-contract address.");
    if (!validAddr(to))
      return unknown("invalid_to_address",
        "to must be a valid G... account, C... contract, or W... muxed-contract address.");
    if (spender !== null && !validAddr(spender))
      return unknown("invalid_spender_address",
        "spender must be a valid G... account, C... contract, or W... muxed-contract address.");
    if (amount === null)
      return unknown("invalid_amount",
        "amountRaw must be a non-negative i128 integer in raw units (string, bigint, or safe integer).");
    if (approveAmount === null)
      return unknown("invalid_approve_amount",
        "approveAmountRaw must be a non-negative i128 integer in raw units.");
    if (input.expirationLedger != null &&
        (!Number.isInteger(input.expirationLedger) ||
         input.expirationLedger < 0 ||
         input.expirationLedger > 0xffffffff))
      return unknown("invalid_expiration_ledger",
        "expirationLedger must be a u32 ledger sequence.");
    const expectedAdmin = input.expectedAdmin == null ? null
      : String(input.expectedAdmin).trim() || null;
    if (expectedAdmin !== null &&
        !(isAccountAddress(expectedAdmin) ||
          isContractAddress(expectedAdmin)))
      return unknown("invalid_expected_admin",
        "expectedAdmin must be a valid G... account or C... contract address (a muxed W... address cannot hold the admin role).");

    const sdk = opts.sdk || null;
    const sourceAccount = opts.sourceAccount ??
      (isAccountAddress(from) ? from : null);
    // Minimal verification first: instance, executable, metadata and
    // balance(from) at a fresh ledger, with all its fail-closed rules.
    const minimal = await verifySep41Sac(input, {
      ...opts, sourceAccount, balanceFor: from });
    if (minimal.status !== "INTERFACE_VERIFIED_MINIMAL")
      return finish(minimal.status, minimal.reason,
        `Minimal SEP-41/SAC verification did not pass (${minimal.status}/${minimal.reason}): ${minimal.explanation} Transfer/admin simulation was not attempted.`,
        minimal.confidence,
        { contractId: minimal.contractId, minimalVerification: minimal });

    const contractId = minimal.contractId;
    const passphrase = minimal.provenance.networkPassphrase;
    const ledgerSequence = minimal.provenance.ledgerSequence;
    const expirationLedger = input.expirationLedger ??
      (ledgerSequence !== null ? ledgerSequence + 1000 : null);
    if (expirationLedger === null && spender !== null &&
        opts.probeApprove !== false)
      return unknown("expiration_ledger_unknown",
        "Checked ledger sequence is unreadable, so no approve expiration ledger can be derived; supply expirationLedger.",
        { contractId, minimalVerification: minimal });

    // Resolve the RPC server again (verifySep41Sac already validated
    // network/SSRF/passphrase; this only rebuilds the client handle).
    let server = opts.rpcServer || null;
    if (!server) {
      const rpcUrl = opts.rpcUrl
        ? String(opts.rpcUrl).trim().replace(/\/$/, "")
        : RPC_NETWORKS[opts.network ?? "mainnet"] ?? null;
      if (!rpcUrl || !sdk?.rpc?.Server)
        return unknown("rpc_capability_unavailable",
          "RPC server could not be rebuilt for transfer simulation.",
          { contractId, minimalVerification: minimal,
            expirationLedger });
      server = new sdk.rpc.Server(rpcUrl);
    }
    if (typeof server.simulateTransaction !== "function" ||
        (!opts.sourceAccountObject &&
         typeof server.getAccount !== "function"))
      return unknown("rpc_capability_unavailable",
        "RPC server does not expose getAccount/simulateTransaction; transfer behaviour is unverified.",
        { contractId, minimalVerification: minimal, expirationLedger });

    const timeoutRaw = Number(opts.timeoutMs ?? 30000);
    const timeoutMs = Number.isFinite(timeoutRaw)
      ? Math.min(90000, Math.max(100, Math.floor(timeoutRaw))) : 30000;
    const deadlineAt = now() + timeoutMs;
    const call = async (label, fn) => {
      const remaining = deadlineAt - now();
      if (remaining <= 0)
        throw Object.assign(new Error(`${label} timed out (${timeoutMs} ms deadline)`),
          { sep41Timeout: true });
      let timer;
      try {
        return await Promise.race([
          Promise.resolve().then(fn),
          new Promise((_, rej) => {
            timer = setTimeout(() => rej(Object.assign(
              new Error(`${label} timed out (${timeoutMs} ms deadline)`),
              { sep41Timeout: true })), remaining);
          })]);
      } finally { clearTimeout(timer); }
    };

    let account = opts.sourceAccountObject || null;
    if (!account) {
      try {
        account = await call("RPC getAccount",
          () => server.getAccount(sourceAccount));
      } catch (e) {
        return unknown(e?.sep41Timeout ? "timeout" : "rpc_unavailable",
          `RPC getAccount (simulation source) failed (${String(e?.message || e).slice(0, 200)}); transfer behaviour is unverified.`,
          { contractId, minimalVerification: minimal, expirationLedger });
      }
    }

    const addr = (a) => sdk.nativeToScVal(
      sdk.Address.fromString(a), { type: "address" });
    const i128 = (v) => sdk.nativeToScVal(v, { type: "i128" });
    // One unsigned simulation. Records its outcome in `simulations`
    // and returns the record; RPC transport failure is outcome
    // "unknown" with transportError set (distinct from a host-level
    // simulated_error, which is evidence the call would fail).
    const simulate = async (method, args, label = method) => {
      const record = { method: label, outcome: "unknown",
        returnType: null, returnValue: null, authRequired: null,
        authAddresses: [], error: null, transportError: false,
        ledgerSequence: null };
      simulations.push(record);
      let sim;
      try {
        const tx = new sdk.TransactionBuilder(account, {
          fee: sdk.BASE_FEE || "100", networkPassphrase: passphrase,
        }).addOperation(new sdk.Contract(contractId).call(method, ...args))
          .setTimeout(30).build();
        sim = await call(`RPC simulateTransaction ${label}()`,
          () => server.simulateTransaction(tx));
      } catch (e) {
        record.error = String(e?.message || e).slice(0, 300);
        record.transportError = true;
        record.timeout = !!e?.sep41Timeout;
        return record;
      }
      record.ledgerSequence = parseLedgerSequence(sim?.latestLedger);
      if (!sim || typeof sim !== "object" ||
          record.ledgerSequence === null) {
        record.error = "simulation response malformed (no consistent latestLedger)";
        record.transportError = true;
        return record;
      }
      if (sim.error) {
        record.outcome = "simulated_error";
        record.error = String(sim.error).slice(0, 500);
        return record;
      }
      const auth = sim.result?.auth;
      if (auth != null && !Array.isArray(auth)) {
        record.error = "simulation auth entries malformed (not an array)";
        record.transportError = true;
        return record;
      }
      record.authRequired = Array.isArray(auth) && auth.length > 0;
      // Source-account credentials mean the transaction source
      // account itself authorizes; name it explicitly.
      record.authAddresses = (auth ?? []).map((e) => {
        const who = authEntryAddress(e, sdk);
        return who === "source_account" ? sourceAccount : who;
      });
      const retval = sim.result?.retval;
      if (retval == null) {
        record.error = "simulation returned no value";
        record.transportError = true;
        return record;
      }
      record.returnType = xdrType(retval);
      try {
        const value = sdk.scValToNative(retval);
        record.returnValue = typeof value === "bigint"
          ? value.toString()
          : value && typeof value === "object" &&
              typeof value.toString === "function" &&
              (isAccountAddress(value.toString()) ||
               isContractAddress(value.toString()) ||
               isMuxedContractAddress(value.toString()))
            ? value.toString()
            : value === undefined ? null : value;
        record.nativeValue = value;
      } catch {
        record.error = "return value undecodable";
        record.transportError = true;
        return record;
      }
      record.outcome = "simulated_ok";
      return record;
    };
    const strip = () => simulations.forEach((r) => delete r.nativeValue);
    const done = (status, reason, explanation, confidence, extra) => {
      strip();
      return finish(status, reason, explanation, confidence,
        { contractId, minimalVerification: minimal, expirationLedger,
          ...extra });
    };
    const transportUnknown = (record, what) => done("UNKNOWN",
      record.timeout ? "timeout" : "rpc_unavailable",
      `${what} simulation could not be completed (${record.error}); transfer behaviour is unverified, not failed.`,
      "none", { balances, allowanceRaw, admin });

    // Balances + allowance (read-only; auth must NOT be required).
    const balances = { from: null, to: null };
    let allowanceRaw = null;
    const admin = { present: null, address: null,
      authorizedFrom: null, authorizedTo: null, mintSimulated: null,
      clawbackSimulated: null, setAuthorizedSimulated: null,
      setAdminSimulated: null };
    for (const [key, who] of [["from", from], ["to", to]]) {
      const r = await simulate("balance", [addr(who)], `balance_${key}`);
      if (r.transportError) return transportUnknown(r, `balance(${key})`);
      if (r.outcome !== "simulated_ok" || r.authRequired)
        return done("UNKNOWN", "balance_simulation_failed",
          `balance(${who}) did not simulate cleanly after minimal verification passed (${r.error || "auth unexpectedly required"}); refusing to judge transfer behaviour on inconsistent evidence.`,
          "none", { balances, allowanceRaw, admin });
      const v = parseI128Amount(r.nativeValue);
      if (v === null)
        return done("INTERFACE_MISMATCH", "balance_malformed",
          `balance(${who}) returned a negative or non-i128 value (${String(r.returnValue)}); SEP-41 balances are non-negative i128.`,
          "medium", { balances, allowanceRaw, admin });
      balances[key] = v.toString();
    }
    if (spender !== null) {
      const r = await simulate("allowance",
        [addr(from), addr(spender)], "allowance");
      if (r.transportError) return transportUnknown(r, "allowance");
      if (r.outcome === "simulated_ok" && !r.authRequired) {
        const v = parseI128Amount(r.nativeValue);
        if (v === null)
          return done("INTERFACE_MISMATCH", "allowance_malformed",
            `allowance(${from}, ${spender}) returned a negative or non-i128 value (${String(r.returnValue)}); SEP-41 allowances are non-negative i128.`,
            "medium", { balances, allowanceRaw, admin });
        allowanceRaw = v.toString();
      }
      // A simulated_error here (e.g. method absent on a minimal
      // token) is recorded per-call; transfer evidence still stands.
    }

    // Transfer itself: the headline probe.
    const transfer = await simulate("transfer",
      [addr(from), addr(to), i128(amount)], "transfer");
    if (transfer.transportError)
      return transportUnknown(transfer, "transfer");
    if (transfer.outcome === "simulated_ok" &&
        transfer.returnType !== null &&
        transfer.returnType !== "scvVoid")
      return done("INTERFACE_MISMATCH", "transfer_return_type_mismatch",
        `transfer() returned ${transfer.returnType}; SEP-41 transfer returns void.`,
        "medium", { balances, allowanceRaw, admin });

    // Remaining SEP-41 probes (each recorded; none overrides the
    // transfer outcome, transport failure makes the whole result
    // UNKNOWN because the probe set would be incomplete evidence).
    const probes = [];
    if (spender !== null)
      probes.push(["transfer_from",
        [addr(spender), addr(from), addr(to), i128(amount)],
        "transfer_from"]);
    if (spender !== null && opts.probeApprove !== false)
      probes.push(["approve",
        [addr(from), addr(spender), i128(approveAmount),
         sdk.nativeToScVal(expirationLedger, { type: "u32" })],
        "approve"]);
    if (opts.probeBurn !== false)
      probes.push(["burn", [addr(from), i128(amount)], "burn"]);
    if (spender !== null && opts.probeBurn !== false)
      probes.push(["burn_from",
        [addr(spender), addr(from), i128(amount)], "burn_from"]);
    for (const [method, args, label] of probes) {
      const r = await simulate(method, args, label);
      if (r.transportError) return transportUnknown(r, label);
    }

    // SAC admin surface, when present. admin() simulated_error means
    // "no admin surface proven" (generic SEP-41), recorded as
    // present=null — never a mismatch and never a failure.
    if (opts.probeAdmin !== false) {
      const adminRec = await simulate("admin", [], "admin");
      if (adminRec.transportError)
        return transportUnknown(adminRec, "admin");
      if (adminRec.outcome === "simulated_ok") {
        const who = typeof adminRec.returnValue === "string" &&
          (isAccountAddress(adminRec.returnValue) ||
           isContractAddress(adminRec.returnValue))
          ? adminRec.returnValue : null;
        if (who === null)
          return done("UNKNOWN", "admin_return_malformed",
            `admin() simulated but returned no readable address (${String(adminRec.returnValue)}); admin surface is unverified.`,
            "none", { balances, allowanceRaw, admin });
        admin.present = true;
        admin.address = who;
        if (expectedAdmin !== null && who !== expectedAdmin)
          return done("INTERFACE_MISMATCH", "admin_mismatch",
            `admin() returned ${who}, expected ${expectedAdmin}.`,
            "medium", { balances, allowanceRaw, admin });
        const boolProbe = async (label, args) => {
          const r = await simulate("authorized", args, label);
          if (r.transportError) return r;
          return r.outcome === "simulated_ok" &&
            typeof r.nativeValue === "boolean" ? r.nativeValue : null;
        };
        const authFrom = await boolProbe("authorized_from", [addr(from)]);
        if (authFrom?.transportError)
          return transportUnknown(authFrom, "authorized(from)");
        admin.authorizedFrom = authFrom;
        const authTo = await boolProbe("authorized_to", [addr(to)]);
        if (authTo?.transportError)
          return transportUnknown(authTo, "authorized(to)");
        admin.authorizedTo = authTo;
        const adminProbes = [
          ["mint", [addr(to), i128(amount)], "mint", "mintSimulated"],
          ["clawback", [addr(from), i128(amount)], "clawback",
            "clawbackSimulated"],
          ["set_authorized",
            [addr(to), sdk.nativeToScVal(true, { type: "bool" })],
            "set_authorized", "setAuthorizedSimulated"],
          ["set_admin", [addr(who)], "set_admin", "setAdminSimulated"],
        ];
        for (const [method, args, label, field] of adminProbes) {
          const r = await simulate(method, args, label);
          if (r.transportError) return transportUnknown(r, label);
          admin[field] = r.outcome === "simulated_ok";
        }
      }
    }

    if (transfer.outcome !== "simulated_ok") {
      const insufficient = BigInt(balances.from) < amount;
      return done("TRANSFER_SIMULATION_FAILED",
        "transfer_simulation_failed",
        `Simulating transfer(${from} -> ${to}, ${amount} raw) was rejected by the host at ledger ${transfer.ledgerSequence} (${transfer.error}). balance(from)=${balances.from} raw${insufficient ? " is below the amount" : ""}${allowanceRaw !== null ? `, allowance(from, spender)=${allowanceRaw} raw` : ""}. This is evidence that exact call would fail at that ledger, not a safety label.`,
        "medium", { balances, allowanceRaw, admin });
    }
    return done("TRANSFER_SIMULATED", "transfer_simulated",
      `transfer(${from} -> ${to}, ${amount} raw) simulated successfully at ledger ${transfer.ledgerSequence} on ${contractId} (balance(from)=${balances.from}, balance(to)=${balances.to}${allowanceRaw !== null ? `, allowance=${allowanceRaw}` : ""} raw; auth ${transfer.authRequired ? `required from ${transfer.authAddresses.map((a) => a ?? "unparsed").join(", ")}` : "not required by simulation"}). Simulation only: nothing was signed or submitted, and this is not a safety label.`,
      minimal.confidence, { verifiedTransferSimulation: true,
        balances, allowanceRaw, admin });
  } catch (e) {
    stripSafe(simulations);
    return unknown("simulation_failed",
      `SEP-41 transfer/admin simulation failed unexpectedly (${String(e?.message || e).slice(0, 200)}); transfer behaviour is unverified.`,
      { simulations });
  }
}
function stripSafe(simulations) {
  for (const r of simulations) delete r.nativeValue;
}

// ---------------------------------------------------------------------
// Read-only SEP-41 allowance check for an agent about to call
// transfer_from(spender, from, to, amount): how much allowance does
// `spender` currently hold over `from`, is it enough for the
// intended amount, and has it expired?
//
// Honest interface limit, stated in every result: SEP-41 exposes
// allowance(from, spender) -> i128 only. The expiration ledger set
// by approve(from, spender, amount, expiration_ledger) has NO
// standard getter, and the storage layout that holds it is
// implementation-specific, so this checker never invents an
// expiration read. Expiration is judged only from a caller-supplied
// knownExpirationLedger (recorded by the host when the approve
// transaction was built/submitted) against the checked ledger; a
// positive allowance at the checked ledger additionally implies
// "not yet expired at that ledger" for a compliant token (which
// returns 0 once expired) — labelled as that inference, not as a
// read expiration. Hosts that need expiration proof can pass
// opts.requireKnownExpiration and get UNKNOWN without one.
//
// Read-only like the rest of this module: minimal verification plus
// one unsigned allowance() simulation; never signs or submits.
export const SEP41_ALLOWANCE_STATUSES = Object.freeze([
  "ALLOWANCE_SUFFICIENT", "ALLOWANCE_INSUFFICIENT",
  "ALLOWANCE_EXPIRED", "INTERFACE_MISMATCH", "NOT_DEPLOYED",
  "UNKNOWN",
]);
const ALLOWANCE_NOTE = "SEP-41 allowance check is unsigned simulateTransaction evidence at one ledger: allowance(from, spender) amount only. The approve expiration ledger has no SEP-41 getter and was not read on-chain; expiration is judged only from a caller-supplied knownExpirationLedger. Nothing was signed or submitted, and this is not a safety label. Re-check immediately before transfer_from.";
const ALLOWANCE_LIMITATIONS = Object.freeze([
  "SEP-41 allowance() returns the amount only; the expiration ledger is not exposed by the interface and is never guessed from contract storage (implementation-specific).",
  "A positive allowance implies not-yet-expired at the checked ledger only for a compliant token implementation; a non-compliant contract can return any amount.",
  "Allowance, balance, authorization/freeze state, fees and sequence can all change after the checked ledger; a sufficient allowance does not prove transfer_from will succeed.",
  "Simulation assumes no authorization for the read-only allowance() call; auth entries on it are treated as unverified interface behaviour (UNKNOWN).",
]);

/**
 * Check a SEP-41 allowance read-only before transfer_from.
 * Never throws for upstream/hostile input; never signs/submits.
 *
 * @param {object} input verifySep41Sac input (contractId or
 *   assetCode/assetIssuer) plus {from (G.../C.../W..., required),
 *   spender (G.../C.../W..., required), requiredAmountRaw
 *   (optional i128 raw units the agent intends to move;
 *   amountRaw accepted as alias), knownExpirationLedger
 *   (optional u32 recorded at approve time; expirationLedger
 *   accepted as alias)}.
 * @param {object} opts verifySep41Sac opts plus
 *   {requireKnownExpiration (boolean)}.
 */
export async function checkSep41Allowance(input = {}, opts = {}) {
  const now = typeof opts.now === "function" ? opts.now : Date.now;
  const checkedAt = new Date(now()).toISOString();
  const from = input.from == null ? null : String(input.from).trim() || null;
  const spender = input.spender == null ? null
    : String(input.spender).trim() || null;
  const requiredRaw = input.requiredAmountRaw ?? input.amountRaw ?? null;
  const required = requiredRaw === null ? null
    : parseI128Amount(requiredRaw);
  const knownExpiration = input.knownExpirationLedger ??
    input.expirationLedger ?? null;
  const base = (extra = {}) => ({
    safetyLabel: null, contractId: input.contractId ?? null,
    assetCode: input.assetCode ?? input.code ?? null,
    assetIssuer: input.assetIssuer ?? input.issuer ?? null,
    from, spender,
    fromMuxedContract: from ? decodeMuxedContractAddress(from) : null,
    spenderMuxedContract: spender
      ? decodeMuxedContractAddress(spender) : null,
    allowanceRaw: null,
    requiredAmountRaw: required?.toString() ?? null,
    sufficientForRequired: null, readyForTransferFrom: false,
    expirationLedger: knownExpiration,
    expirationSource: knownExpiration === null
      ? "not_exposed_by_sep41" : "caller_supplied",
    expirationState: "unknown", ledgersRemaining: null,
    ledgerSequence: null, minimalVerification: null,
    note: ALLOWANCE_NOTE, limitations: [...ALLOWANCE_LIMITATIONS],
    timestamp: checkedAt, ...extra });
  const finish = (status, reason, explanation, confidence, extra) =>
    ({ ...base(extra), status, reason, explanation, confidence });
  const unknown = (reason, explanation, extra) =>
    finish("UNKNOWN", reason, explanation, "none", extra);

  try {
    const validAddr = (a) => a !== null &&
      (isAccountAddress(a) || isContractAddress(a) ||
       isMuxedContractAddress(a));
    if (!validAddr(from))
      return unknown("invalid_from_address",
        "from must be a valid G... account, C... contract, or W... muxed-contract address.");
    if (!validAddr(spender))
      return unknown("invalid_spender_address",
        "spender must be a valid G... account, C... contract, or W... muxed-contract address.");
    if (requiredRaw !== null && required === null)
      return unknown("invalid_required_amount",
        "requiredAmountRaw must be a non-negative i128 integer in raw units (string, bigint, or safe integer).");
    if (knownExpiration !== null &&
        (!Number.isInteger(knownExpiration) || knownExpiration < 0 ||
         knownExpiration > 0xffffffff))
      return unknown("invalid_expiration_ledger",
        "knownExpirationLedger must be a u32 ledger sequence.");
    if (opts.requireKnownExpiration === true &&
        knownExpiration === null)
      return unknown("expiration_not_exposed",
        "SEP-41 allowance() does not expose the approve expiration ledger, and no knownExpirationLedger was supplied; expiration is unproven and requireKnownExpiration refuses to proceed without it. Record the expiration ledger when the approve transaction is built.");

    const sdk = opts.sdk || null;
    const sourceAccount = opts.sourceAccount ??
      (isAccountAddress(from) ? from
        : isAccountAddress(spender) ? spender : null);
    const minimal = await verifySep41Sac(input, {
      ...opts, sourceAccount, balanceFor: from });
    if (minimal.status !== "INTERFACE_VERIFIED_MINIMAL")
      return finish(minimal.status, minimal.reason,
        `Minimal SEP-41/SAC verification did not pass (${minimal.status}/${minimal.reason}): ${minimal.explanation} Allowance was not read.`,
        minimal.confidence,
        { contractId: minimal.contractId, minimalVerification: minimal,
          ledgerSequence: minimal.provenance.ledgerSequence });

    const contractId = minimal.contractId;
    const passphrase = minimal.provenance.networkPassphrase;
    const ledgerSequence = minimal.provenance.ledgerSequence;
    const withMinimal = { contractId, minimalVerification: minimal,
      ledgerSequence };

    let server = opts.rpcServer || null;
    if (!server) {
      const rpcUrl = opts.rpcUrl
        ? String(opts.rpcUrl).trim().replace(/\/$/, "")
        : RPC_NETWORKS[opts.network ?? "mainnet"] ?? null;
      if (!rpcUrl || !sdk?.rpc?.Server)
        return unknown("rpc_capability_unavailable",
          "RPC server could not be rebuilt for the allowance simulation.",
          withMinimal);
      server = new sdk.rpc.Server(rpcUrl);
    }
    if (typeof server.simulateTransaction !== "function" ||
        (!opts.sourceAccountObject &&
         typeof server.getAccount !== "function"))
      return unknown("rpc_capability_unavailable",
        "RPC server does not expose getAccount/simulateTransaction; allowance is unverified.",
        withMinimal);

    const timeoutRaw = Number(opts.timeoutMs ?? 20000);
    const timeoutMs = Number.isFinite(timeoutRaw)
      ? Math.min(60000, Math.max(100, Math.floor(timeoutRaw))) : 20000;
    const deadlineAt = now() + timeoutMs;
    const call = async (label, fn) => {
      const remaining = deadlineAt - now();
      if (remaining <= 0)
        throw Object.assign(new Error(`${label} timed out (${timeoutMs} ms deadline)`),
          { sep41Timeout: true });
      let timer;
      try {
        return await Promise.race([
          Promise.resolve().then(fn),
          new Promise((_, rej) => {
            timer = setTimeout(() => rej(Object.assign(
              new Error(`${label} timed out (${timeoutMs} ms deadline)`),
              { sep41Timeout: true })), remaining);
          })]);
      } finally { clearTimeout(timer); }
    };

    let account = opts.sourceAccountObject || null;
    if (!account) {
      try {
        account = await call("RPC getAccount",
          () => server.getAccount(sourceAccount));
      } catch (e) {
        return unknown(e?.sep41Timeout ? "timeout" : "rpc_unavailable",
          `RPC getAccount (simulation source) failed (${String(e?.message || e).slice(0, 200)}); allowance is unverified.`,
          withMinimal);
      }
    }

    let sim;
    try {
      const addr = (a) => sdk.nativeToScVal(
        sdk.Address.fromString(a), { type: "address" });
      const tx = new sdk.TransactionBuilder(account, {
        fee: sdk.BASE_FEE || "100", networkPassphrase: passphrase,
      }).addOperation(new sdk.Contract(contractId)
        .call("allowance", addr(from), addr(spender)))
        .setTimeout(30).build();
      sim = await call("RPC simulateTransaction allowance()",
        () => server.simulateTransaction(tx));
    } catch (e) {
      return unknown(e?.sep41Timeout ? "timeout" : "rpc_unavailable",
        `RPC simulateTransaction allowance() failed (${String(e?.message || e).slice(0, 200)}); allowance is unverified, not zero.`,
        withMinimal);
    }
    const simLedger = parseLedgerSequence(sim?.latestLedger);
    if (!sim || typeof sim !== "object" || simLedger === null ||
        (ledgerSequence !== null &&
         (simLedger < ledgerSequence - 10 ||
          simLedger > ledgerSequence + 1000)))
      return unknown("simulation_response_malformed",
        "simulateTransaction allowance() returned no consistent latestLedger; allowance is unverified.",
        withMinimal);
    if (sim.error)
      return unknown("allowance_simulation_failed",
        `Simulating allowance(${from}, ${spender}) failed (${String(sim.error).slice(0, 300)}); this may mean a missing allowance method or archived state, so the allowance is UNKNOWN, not zero.`,
        { ...withMinimal, ledgerSequence: simLedger });
    const auth = sim.result?.auth;
    if (auth != null && (!Array.isArray(auth) || auth.length > 0))
      return unknown("simulation_auth_unexpected",
        "Simulating read-only allowance() required authorization entries; refusing to sign anything and treating the allowance as unverified.",
        { ...withMinimal, ledgerSequence: simLedger });
    const retval = sim.result?.retval;
    if (retval == null)
      return unknown("simulation_no_return_value",
        "Simulating allowance() returned no value; allowance is unverified.",
        { ...withMinimal, ledgerSequence: simLedger });
    const retType = xdrType(retval);
    if (retType !== null && retType !== "scvI128")
      return finish("INTERFACE_MISMATCH", "allowance_return_type_mismatch",
        `allowance() returned ${retType}; SEP-41 requires scvI128.`,
        "medium", { ...withMinimal, ledgerSequence: simLedger });
    let value;
    try { value = sdk.scValToNative(retval); }
    catch {
      return unknown("return_value_undecodable",
        "allowance() return value could not be decoded; allowance is unverified.",
        { ...withMinimal, ledgerSequence: simLedger });
    }
    const allowance = parseI128Amount(value);
    if (allowance === null)
      return finish("INTERFACE_MISMATCH", "allowance_malformed",
        `allowance(${from}, ${spender}) returned a negative or non-i128 value (${String(value)}); SEP-41 allowances are non-negative i128.`,
        "medium", { ...withMinimal, ledgerSequence: simLedger });

    // Expiration judgement: caller-supplied ledger only. The
    // allowance is valid through its expiration ledger and expired
    // once the checked ledger passes it.
    let expirationState = "unknown", ledgersRemaining = null;
    if (knownExpiration !== null) {
      ledgersRemaining = knownExpiration - simLedger;
      expirationState = ledgersRemaining < 0 ? "expired" : "active";
    }
    const sufficientForRequired = required === null ? null
      : allowance >= required;
    const judged = { ...withMinimal, ledgerSequence: simLedger,
      allowanceRaw: allowance.toString(), sufficientForRequired,
      expirationState, ledgersRemaining };
    const expiryText = knownExpiration !== null
      ? ` Caller-supplied expiration ledger ${knownExpiration} is ${expirationState} at ledger ${simLedger} (${ledgersRemaining} ledgers remaining).`
      : " Expiration ledger is not exposed by SEP-41 allowance() and was not supplied, so expiry beyond this ledger is unproven" +
        (allowance > 0n
          ? " (a positive allowance implies not-yet-expired at this ledger for a compliant token)."
          : ".");
    if (expirationState === "expired")
      return finish("ALLOWANCE_EXPIRED", "allowance_expired",
        `allowance(${from}, ${spender})=${allowance} raw at ledger ${simLedger}, but the caller-supplied expiration ledger ${knownExpiration} has passed; transfer_from would fail until ${from} approves again. Re-approve with a future expiration ledger. This is not a safety label.`,
        "medium", judged);
    if (required !== null && !sufficientForRequired)
      return finish("ALLOWANCE_INSUFFICIENT", "allowance_insufficient",
        `allowance(${from}, ${spender})=${allowance} raw at ledger ${simLedger} is below the required ${required} raw; transfer_from of that amount would fail. ${from} must approve at least ${required} raw (with a future expiration ledger) first.${expiryText} This is not a safety label.`,
        "medium", judged);
    if (required === null && allowance === 0n)
      return finish("ALLOWANCE_INSUFFICIENT", "allowance_zero",
        `allowance(${from}, ${spender})=0 raw at ledger ${simLedger}; no transfer_from amount can move until ${from} approves the spender.${expiryText} This is not a safety label.`,
        "medium", judged);
    return finish("ALLOWANCE_SUFFICIENT", "allowance_sufficient",
      `allowance(${from}, ${spender})=${allowance} raw at ledger ${simLedger}${required !== null ? ` covers the required ${required} raw` : ""}; ready for transfer_from at this ledger, subject to balance/authorization/fees at submission.${expiryText} Simulation only: nothing was signed or submitted, and this is not a safety label.`,
      minimal.confidence, { ...judged, readyForTransferFrom: true });
  } catch (e) {
    return unknown("allowance_check_failed",
      `SEP-41 allowance check failed unexpectedly (${String(e?.message || e).slice(0, 200)}); allowance is unverified.`);
  }
}
