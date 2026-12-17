// LedgerProvider abstraction (P0): the ONLY place that talks to a ledger
// data source. Core verdict logic, claimable audit, tracking and XDR
// building consume normalized records through this interface and never
// construct Horizon paths or RPC calls themselves.
//
// Two implementations:
//   HorizonProvider — REST reads against Horizon (mainnet/testnet/custom
//                     https URL). Full capability set.
//   RpcProvider     — Stellar RPC via an injected @stellar/stellar-sdk
//                     (keeps this module dependency-free). Supported
//                     where RPC genuinely supports it; capabilities RPC
//                     does not have (claimable listing by sponsor/
//                     claimant, asset holder stats) throw a typed
//                     CAPABILITY_UNAVAILABLE error instead of silently
//                     returning partial data. See PROVIDER_CAPABILITIES
//                     and docs/p0-audit.md for the equivalence table.
//
// Normalized records deliberately keep the Horizon account JSON shape
// (balances[], flags{}, data{}, subentry_count, sequence) so existing
// verdict logic and public API consumers are unchanged; the RPC provider
// translates ledger entries into that same shape.
//
// Freshness/uncertainty model: every read that a verdict depends on is
// either present, or explicitly unavailable. Nothing in this layer
// invents a fallback value (no default base reserve, no default fee):
// unavailable data surfaces as null / a thrown ProviderError and the
// caller must downgrade the verdict (see UNCERTAINTY in core.js).
import { validatePublicHttpsUrl } from "./ssrf.js";

export const NETWORKS = {
  mainnet: "https://horizon.stellar.org",
  testnet: "https://horizon-testnet.stellar.org",
};
export const RPC_NETWORKS = {
  mainnet: "https://mainnet.sorobanrpc.com",
  testnet: "https://soroban-testnet.stellar.org",
};
export const NETWORK_PASSPHRASES = {
  mainnet: "Public Global Stellar Network ; September 2015",
  testnet: "Test SDF Network ; September 2015",
};

// Resolve the network passphrase for XDR building. A custom https URL is
// NOT silently treated as mainnet/public (that once produced XDR signed
// for the wrong network): callers must pass opts.networkPassphrase.
export function resolveNetworkPassphrase(network, opts = {}) {
  if (opts.networkPassphrase) return opts.networkPassphrase;
  if (NETWORK_PASSPHRASES[network]) return NETWORK_PASSPHRASES[network];
  throw new Error(
    `cannot determine network passphrase for "${network}": pass networkPassphrase explicitly for custom networks (refusing to default to PUBLIC)`);
}

// Error taxonomy, identical for Horizon and RPC (parity rule): every
// upstream failure surfaces as one of these codes, never as a raw SDK /
// fetch error and never as an invented code. Not-found is NOT an error:
// it is an explicit null (see negative-cache provenance below).
export const PROVIDER_ERROR_CODES = Object.freeze([
  "PROVIDER_UNAVAILABLE", "CAPABILITY_UNAVAILABLE", "INVALID_NETWORK",
]);
export class ProviderError extends Error {
  constructor(code, message, cause, opts = {}) {
    super(message);
    this.name = "ProviderError";
    this.code = code; // one of PROVIDER_ERROR_CODES
    if (cause) this.cause = cause;
    // status: upstream HTTP status when known; retryable:false marks a
    // deterministic rejection (e.g. Horizon 4xx) that failover/retry
    // cannot fix; provider/operation name where it failed.
    if (opts.status != null) this.status = opts.status;
    if (opts.retryable != null) this.retryable = opts.retryable;
    if (opts.provider) this.provider = opts.provider;
    if (opts.operation) this.operation = opts.operation;
  }
}
// Normalize any thrown value into the shared taxonomy. Already-typed
// ProviderErrors pass through (provider/operation filled in if absent).
export function normalizeProviderError(e, { provider = "provider", operation = "read" } = {}) {
  if (e instanceof ProviderError) {
    if (!e.provider) e.provider = provider;
    if (!e.operation) e.operation = operation;
    return e;
  }
  // HTTP status wherever the upstream put it: fetch-style e.status or
  // axios/SDK-style e.response.status. The FINAL error must carry it
  // structured, not only inside the message text.
  const rawStatus = e && (e.status ?? (e.response && e.response.status));
  const status = Number.isSafeInteger(rawStatus) &&
    rawStatus >= 100 && rawStatus <= 599 ? rawStatus : null;
  const label = provider === "rpc" ? "Stellar RPC" : provider === "horizon" ? "Horizon" : provider;
  return new ProviderError("PROVIDER_UNAVAILABLE",
    `${label} ${operation} failed: ${(e && e.message) || e}`, e,
    { status, retryable: !(status >= 400 && status < 500 && status !== 429),
      provider, operation });
}

// --- Resilience helpers (retry / circuit breaker / bounded cache) ---
// Retry-After: delta-seconds or HTTP-date; anything else is ignored
// (null), never guessed. Result is milliseconds >= 0.
export function parseRetryAfterMs(value, nowMs = Date.now()) {
  if (value == null) return null;
  const s = String(value).trim();
  if (/^\d+$/.test(s)) return Number(s) * 1000;
  const t = Date.parse(s);
  return Number.isFinite(t) ? Math.max(0, t - nowMs) : null;
}
// Exponential backoff with full jitter: delay in [0, min(cap,
// base * 2^attempt)], raised to at least the server's Retry-After
// (itself capped by maxDelayMs so a hostile/buggy upstream cannot
// park a batch forever; the cap is documented, default 30s).
export function computeRetryDelayMs(attempt, { baseMs = 300, maxDelayMs = 30000,
  retryAfterMs = null, randomFn = Math.random } = {}) {
  const ceiling = Math.min(maxDelayMs, baseMs * 2 ** attempt);
  const jittered = Math.floor(randomFn() * ceiling);
  return retryAfterMs == null ? jittered
    : Math.max(jittered, Math.min(retryAfterMs, maxDelayMs));
}
// Simple circuit breaker: after `threshold` consecutive final
// failures it opens for `resetMs`; then one half-open probe is let
// through (concurrent callers still fail fast) and its outcome
// closes or re-opens the breaker. Success resets the count.
// threshold <= 0 / breaker === false disables it.
export function createCircuitBreaker(opts = {}) {
  const threshold = opts === false ? 0 : (opts.threshold ?? 5);
  const resetMs = opts === false ? 0 : (opts.resetMs ?? 30000);
  const nowFn = (opts && opts.nowFn) || (() => Date.now());
  let failures = 0, openedAt = null, probeInFlight = false;
  return {
    get enabled() { return threshold > 0; },
    get state() { if (openedAt === null) return "closed";
      return nowFn() - openedAt >= resetMs ? "half-open" : "open"; },
    // Returns true when the caller may proceed. A half-open caller
    // claims the single probe slot until it reports success/failure.
    tryAcquire() {
      if (threshold <= 0 || openedAt === null) return true;
      if (nowFn() - openedAt < resetMs || probeInFlight) return false;
      probeInFlight = true; return true;
    },
    onSuccess() { failures = 0; openedAt = null; probeInFlight = false; },
    onFailure() { probeInFlight = false; failures++;
      if (threshold > 0 && failures >= threshold) openedAt = nowFn(); },
    snapshot() { return { state: this.state, consecutiveFailures: failures,
      threshold, resetMs }; },
  };
}
const clampInt = (v, dflt, lo, hi) => Number.isFinite(v)
  ? Math.min(hi, Math.max(lo, Math.floor(v))) : dflt;
// Bounded LRU insert: Map iteration order is insertion order; a hit
// re-inserts (see providers), so evicting from the front evicts the
// least-recently-used entries. Keeps a long-lived process (REST/MCP)
// from growing the account cache without bound.
function cacheSetBounded(cache, key, entry, maxEntries) {
  if (cache.has(key)) cache.delete(key);
  cache.set(key, entry);
  while (cache.size > maxEntries) cache.delete(cache.keys().next().value);
}
function cacheTouch(cache, key) {
  const entry = cache.get(key);
  if (entry !== undefined) { cache.delete(key); cache.set(key, entry); }
  return entry;
}

// --- Pagination truncation (explicit, never silent) -------------------
// Every list read reports whether it is complete. Array-returning APIs
// keep their array shape for compatibility and carry non-enumerable
// `truncated` / `pagination` properties; object-returning APIs
// (listClaimableBalances) carry the same fields in JSON. truncated is
// true only when records were actually left behind (limit/page cap) or
// completeness cannot be proven (full page but no usable next link);
// a short final page is complete even though Horizon always emits a
// next link. truncated === null means "unknown" (legacy client).
export function attachPagination(records, meta) {
  const pagination = Object.freeze({ complete: meta.truncated === null ? null : !meta.truncated,
    truncationReason: null, ...meta, returnedCount: records.length });
  Object.defineProperties(records, {
    truncated: { value: pagination.truncated },
    pagination: { value: pagination },
  });
  return records;
}
// Records array of a Horizon HAL page, or null when the page shape is
// malformed (callers turn that into PROVIDER_UNAVAILABLE, not []).
function pageRecords(page) {
  const recs = page && typeof page === "object" && page._embedded
    && page._embedded.records;
  return Array.isArray(recs) ? recs : null;
}
// Next-page path from a HAL page, restricted to the same endpoint
// prefix (a hostile/buggy next link must not steer reads elsewhere).
// Returns { path } or { path: null, invalid: true }.
// Anti-traversal: the pathname must be exactly the prefix or under
// prefix + "/" ("/assetsXYZ" is not "/assets"), and no path segment
// may be "." / ".." in raw or percent-encoded form ("/assets/../
// accounts", "/assets/%2e%2e/accounts", "/assets/..%2faccounts").
// WHATWG URL parsing already collapses plain/encoded dot segments,
// which then fails the prefix check; the explicit segment scan
// catches encodings the parser leaves behind. Backslashes, control
// characters and fragments are refused outright. Only pathname+query
// are ever returned, so the host in the href can never steer the
// fetch off the configured base.
function nextPagePath(page, prefix) {
  const href = page && page._links && page._links.next && page._links.next.href;
  if (typeof href !== "string" || !href) return { path: null, invalid: true };
  if (/[\\\u0000-\u0020\u007f#]/.test(href)) return { path: null, invalid: true };
  let url;
  try { url = new URL(href, "https://pagination.invalid"); }
  catch { return { path: null, invalid: true }; }
  const path = url.pathname;
  if (path !== prefix && !path.startsWith(prefix + "/"))
    return { path: null, invalid: true };
  for (const segment of path.split("/")) {
    let decoded;
    try { decoded = decodeURIComponent(segment); }
    catch { return { path: null, invalid: true }; }
    if (decoded === "." || decoded === ".." ||
        decoded.includes("/") || decoded.includes("\\"))
      return { path: null, invalid: true };
  }
  return { path: path + url.search };
}

// Shared HAL pagination over any page getter (HorizonProvider.get or a
// legacy client's get): same truncation semantics everywhere.
export async function paginatePages(getPage, firstPath, prefix,
    { limit, pageSize, provider = "horizon" }) {
  const records = [], seen = new Set();
  let path = firstPath, pagesFetched = 0;
  let truncated = false, truncationReason = null;
  const maxPages = Math.ceil(limit / pageSize) + 2;
  while (path) {
    if (pagesFetched >= maxPages) { truncated = true; truncationReason = "page_cap_reached"; break; }
    if (seen.has(path)) { truncated = true; truncationReason = "invalid_next_link"; break; }
    seen.add(path);
    const page = await getPage(path);
    pagesFetched++;
    const recs = pageRecords(page);
    if (recs === null) throw new ProviderError("PROVIDER_UNAVAILABLE",
      `${provider === "rpc" ? "Stellar RPC" : "Horizon"} returned a malformed page for ${path} (no _embedded.records array); refusing to treat it as an empty list`,
      null, { provider, operation: `GET ${path}` });
    records.push(...recs);
    if (records.length > limit) { truncated = true; truncationReason = "limit_reached"; break; }
    if (recs.length < pageSize) break;
    const next = nextPagePath(page, prefix);
    if (!next.path) { truncated = true; truncationReason = "invalid_next_link"; break; }
    path = next.path;
  }
  return { records: records.slice(0, limit), truncated, truncationReason,
    returnedCount: Math.min(records.length, limit), limit, pagesFetched };
}

// --- Contract (C...) addresses, SAC, SEP-41 ---------------------------
// StrKey validation without the SDK: base32 + CRC16-XModem, version
// byte 0x10 for contracts (SEP-23), 56 chars / 35 raw bytes.
const B32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function strKeyPayloadValid(addr, versionByte, expectedLength = 56) {
  if (typeof addr !== "string" || addr.length !== expectedLength) return false;
  let bits = 0, value = 0; const out = [];
  for (const ch of addr) {
    const idx = B32_ALPHABET.indexOf(ch);
    if (idx < 0) return false;
    value = (value << 5) | idx; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 0xff); bits -= 8; }
  }
  // 69-char muxed StrKeys (M.../W...) decode to 43 raw bytes
  // (1 version + 40 payload + 2 CRC); 56-char keys to 35
  // (1 + 32 + 2). This previously expected 41 for muxed keys, which
  // made isMuxedAddress reject every valid M... address.
  const rawLength = expectedLength === 69 ? 43 : 35;
  if (out.length !== rawLength || out[0] !== versionByte) return false;
  let crc = 0;
  for (const b of out.slice(0, -2)) {
    crc ^= b << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc === (out[rawLength - 2] | (out[rawLength - 1] << 8));
}
export function isContractAddress(addr) {
  return typeof addr === "string" && addr === addr.trim() &&
    addr.startsWith("C") && strKeyPayloadValid(addr, 0x10);
}
export function isAccountAddress(addr) {
  return typeof addr === "string" && addr === addr.trim() &&
    addr.startsWith("G") && strKeyPayloadValid(addr, 0x30);
}
export function isMuxedAddress(addr) {
  return typeof addr === "string" && addr === addr.trim() &&
    addr.startsWith("M") && strKeyPayloadValid(addr, 0x60, 69);
}
// Muxed contract (W...) addresses, Protocol 30 / CAP-84: StrKey
// version byte 0xb0 (22 << 3), 69 chars / 43 raw bytes with checksum,
// payload = version byte + 32-byte contract id + 8-byte big-endian
// uint64 muxed id. Verified against the installed
// @stellar/stellar-sdk 17.5.0 (StrKey.encodeMuxedContract /
// decodeMuxedContract / isValidMuxedContract, Address type
// "muxedContract"); this dependency-free decode exists so the core
// verdict path can recognise W... without importing the SDK. A W...
// address is a Soroban (SEP-41) address like C..., never a classic
// account: the embedded contract id is the pooled contract and the
// muxed id identifies the sub-account at it, exactly as M... does
// for a G... account. Dropping the id would misdirect credit, so
// every surface that accepts W... must preserve it verbatim.
function strKeyRawBytes(addr) {
  let bits = 0, value = 0; const out = [];
  for (const ch of addr) {
    const idx = B32_ALPHABET.indexOf(ch);
    if (idx < 0) return null;
    value = (value << 5) | idx; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 0xff); bits -= 8; }
  }
  return Uint8Array.from(out);
}
function encodeStrKey(versionByte, payload) {
  const body = new Uint8Array(1 + payload.length);
  body[0] = versionByte; body.set(payload, 1);
  let crc = 0;
  for (const b of body) {
    crc ^= b << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  const full = new Uint8Array(body.length + 2);
  full.set(body); full[body.length] = crc & 0xff; full[body.length + 1] = crc >> 8;
  let bits = 0, value = 0, out = "";
  for (const b of full) {
    value = (value << 8) | b; bits += 8;
    while (bits >= 5) { out += B32_ALPHABET[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}
export function isMuxedContractAddress(addr) {
  return typeof addr === "string" && addr === addr.trim() &&
    addr.startsWith("W") && strKeyPayloadValid(addr, 0xb0, 69);
}
/**
 * Decode a W... muxed contract address into its base contract id
 * (C...) and muxed id (decimal string, uint64). Returns null for
 * anything that is not a checksum-valid W... StrKey — a corrupted
 * W... is invalid, never "close enough" to its base contract.
 */
export function decodeMuxedContractAddress(addr) {
  if (!isMuxedContractAddress(addr)) return null;
  const raw = strKeyRawBytes(addr);
  if (!raw || raw.length !== 43) return null;
  let muxedId = 0n;
  for (let i = 33; i < 41; i++) muxedId = (muxedId << 8n) | BigInt(raw[i]);
  return Object.freeze({ address: addr,
    contractId: encodeStrKey(0x10, raw.slice(1, 33)),
    muxedId: muxedId.toString() });
}
/**
 * Encode a C... contract id + uint64 muxed id (bigint, decimal
 * string, or safe integer) as a W... address, or null when either
 * part is invalid. Inverse of decodeMuxedContractAddress.
 */
export function encodeMuxedContractAddress(contractId, muxedId) {
  if (!isContractAddress(contractId)) return null;
  let id;
  if (typeof muxedId === "bigint") id = muxedId;
  else if (typeof muxedId === "string" && /^\d+$/.test(muxedId.trim()))
    id = BigInt(muxedId.trim());
  else if (Number.isSafeInteger(muxedId) && muxedId >= 0)
    id = BigInt(muxedId);
  else return null;
  if (id < 0n || id > 18446744073709551615n) return null;
  const raw = strKeyRawBytes(contractId);
  if (!raw || raw.length !== 35) return null;
  const payload = new Uint8Array(40);
  payload.set(raw.slice(1, 33), 0);
  for (let i = 39; i >= 32; i--) { payload[i] = Number(id & 0xffn); id >>= 8n; }
  return encodeStrKey(0xb0, payload);
}
// Stellar Asset Contract id for a classic asset (or native XLM),
// derived ONLY through an injected SDK (Asset.contractId, verified
// against @stellar/stellar-sdk 17.5.0: native mainnet SAC
// CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA). This
// module stays dependency-free, so without an SDK this is a typed
// CAPABILITY_UNAVAILABLE, never a hand-rolled guess. Derivation proves
// the contract id for the asset+passphrase; it does NOT prove the SAC
// is deployed/initialized on-chain or verify SEP-41 calls
// (balance/decimals/transfer) — that needs RPC simulation, not done
// here and stated as unverified in the result.
export function deriveSacContractId(sdk, asset, networkPassphrase) {
  if (!sdk || typeof sdk.Asset !== "function")
    throw new ProviderError("CAPABILITY_UNAVAILABLE",
      "SAC contract-id derivation requires an injected @stellar/stellar-sdk (opts.sdk); this module stays dependency-free");
  if (!networkPassphrase)
    throw new ProviderError("INVALID_NETWORK",
      "SAC contract-id derivation requires an explicit network passphrase (the id is network-specific)");
  const code = asset && String(asset.code || "").trim();
  const issuer = asset && String(asset.issuer || "").trim();
  const classic = code === "XLM" && !issuer ? sdk.Asset.native()
    : new sdk.Asset(code, issuer);
  const contractId = classic.contractId(networkPassphrase);
  if (!isContractAddress(contractId))
    throw new ProviderError("PROVIDER_UNAVAILABLE",
      `SDK derived a malformed SAC contract id for ${code}:${issuer || "native"}`);
  return { contractId, assetCode: code || "XLM", assetIssuer: issuer || null,
    networkPassphrase, kind: "stellar_asset_contract",
    sep41: { interface: "SEP-41 token interface (implemented by the SAC)",
      verifiedOnChain: false,
      note: "Contract id derived via SDK only; SAC deployment and SEP-41 balance/decimals/transfer behaviour were not simulated or verified on-chain." },
    source: "injected @stellar/stellar-sdk Asset.contractId" };
}

// --- Federation lookup (SEP-2, read-only) -----------------------------
// Resolves `name*domain` via the domain's stellar.toml
// FEDERATION_SERVER, then GET ?q=<address>&type=name. Read-only: no
// signing, no payment. The resolved account/memo are claims by that
// domain's server, not on-chain proof — callers must still gatecheck
// the account.
//
// Anti-SSRF (the domain and the FEDERATION_SERVER URL are both
// attacker-influenced): every URL — stellar.toml and federation
// server alike — must pass the shared webhook validator
// (src/ssrf.js validatePublicHttpsUrl: https, public host, no
// credentials/fragment, port 443 unless the host allowlists more).
// Redirects are refused (redirect:"error" plus an explicit 3xx /
// final-URL check for fetch implementations that follow anyway), so
// a public endpoint cannot bounce the lookup to private space.
// Response bodies are capped WHILE streaming (64 KiB), and one total
// deadline covers toml + lookup. DNS-level rebinding (a public name
// resolving to a private address) cannot be pinned through fetch
// and remains the host's responsibility; stated, not hidden.
const FEDERATION_MAX_BYTES = 65536;
export function parseFederationAddress(address) {
  const s = String(address || "").trim();
  if (s.length > 320) return null;
  const star = s.indexOf("*");
  if (star <= 0 || star !== s.lastIndexOf("*")) return null;
  const name = s.slice(0, star), domain = s.slice(star + 1).toLowerCase();
  // Name: no whitespace/control or URL-structural characters; it is
  // sent as a query value, never interpolated into a path/host.
  if (name.length > 128 || !/^[^\s*\/?#\\@]+(@[^\s*\/?#\\@]+)?$/.test(name) ||
      /[\u0000-\u001f\u007f]/.test(name)) return null;
  if (domain.length > 253 ||
      !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(domain))
    return null;
  // Same public-host rule as webhooks: .local/.internal/.corp/... and
  // IP literals are not federation domains.
  if (!validatePublicHttpsUrl(`https://${domain}/`,
      { label: "federation domain" }).ok) return null;
  return { name, domain, stellarAddress: `${name}*${domain}` };
}
function federationError(message, opts = {}) {
  return new ProviderError("PROVIDER_UNAVAILABLE", message, null,
    { provider: "federation", operation: "resolveFederationAddress", ...opts });
}
// Read a response body with a hard byte cap enforced while streaming
// and a shared deadline. A body that exceeds the cap is cancelled,
// never fully buffered first (the previous text()-then-measure shape
// let a hostile server stream unbounded data into memory).
async function federationReadBody(res, url, deadlineAt) {
  const remaining = () => deadlineAt - Date.now();
  const declared = Number(res.headers?.get?.("content-length"));
  if (Number.isFinite(declared) && declared > FEDERATION_MAX_BYTES)
    throw federationError(
      `federation response from ${url} declares ${declared} bytes, over the ${FEDERATION_MAX_BYTES}-byte cap`);
  const withDeadline = (promise) => {
    let timer;
    return Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(federationError(
        `federation lookup timed out for ${url}`)),
        Math.max(0, remaining()));
    })]).finally(() => clearTimeout(timer));
  };
  let bytes;
  const reader = res.body && typeof res.body.getReader === "function"
    ? res.body.getReader() : null;
  if (reader) {
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await withDeadline(reader.read());
      if (done) break;
      const chunk = value instanceof Uint8Array
        ? value : new TextEncoder().encode(String(value ?? ""));
      total += chunk.byteLength;
      if (total > FEDERATION_MAX_BYTES) {
        try { await reader.cancel(); } catch { /* already closed */ }
        throw federationError(
          `federation response from ${url} exceeds ${FEDERATION_MAX_BYTES} bytes`);
      }
      chunks.push(chunk);
    }
    bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  } else if (typeof res.text === "function") {
    const text = await withDeadline(res.text());
    if (typeof text !== "string")
      throw federationError(`federation response from ${url} is not text`);
    bytes = new TextEncoder().encode(text);
    if (bytes.byteLength > FEDERATION_MAX_BYTES)
      throw federationError(
        `federation response from ${url} exceeds ${FEDERATION_MAX_BYTES} bytes`);
  } else {
    throw federationError(`federation response from ${url} has no readable body`);
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw federationError(`federation response from ${url} is not valid UTF-8`);
  }
}
async function federationFetchText(fetchFn, url, deadlineAt, validateOpts) {
  const check = validatePublicHttpsUrl(url,
    { label: "federation url", ...validateOpts });
  if (!check.ok)
    throw federationError(
      `federation lookup refused: ${check.problems.join("; ")}`);
  const remaining = deadlineAt - Date.now();
  if (remaining <= 0)
    throw federationError(`federation lookup timed out for ${url}`);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), remaining);
  try {
    const res = await Promise.race([
      Promise.resolve().then(() => fetchFn(url, {
        signal: ctrl.signal, redirect: "error",
        headers: { accept: "application/json, text/plain" } })),
      new Promise((_, rej) => ctrl.signal.addEventListener("abort",
        () => rej(Object.assign(new Error("aborted"), { name: "AbortError" })),
        { once: true }))]);
    if (!res || typeof res.status !== "number")
      throw federationError(`federation lookup GET ${url} returned no response`);
    // Redirects are errors, never followed: the Location could point
    // at private space. Also catch fetch implementations that
    // followed despite redirect:"error" via the final URL.
    if (res.status >= 300 && res.status < 400)
      throw federationError(
        `federation lookup GET ${url} -> HTTP ${res.status} redirect refused (redirects are never followed)`,
        { status: res.status, retryable: false });
    if (typeof res.url === "string" && res.url && res.url !== url)
      throw federationError(
        `federation lookup GET ${url} was redirected to ${res.url}; redirects are refused`,
        { retryable: false });
    if (res.status === 404) {
      try { await res.body?.cancel?.(); } catch { /* ignore */ }
      return { status: 404, text: null };
    }
    if (!res.ok) throw federationError(
      `federation lookup GET ${url} -> HTTP ${res.status}`,
      { status: res.status, retryable: res.status === 429 || res.status >= 500 });
    const text = await federationReadBody(res, url, deadlineAt);
    return { status: res.status, text };
  } catch (e) {
    if (e instanceof ProviderError) throw e;
    throw normalizeProviderError(
      e && e.name === "AbortError"
        ? new Error(`timeout for ${url} (total federation deadline)`) : e,
      { provider: "federation", operation: "resolveFederationAddress" });
  } finally { clearTimeout(timer); }
}
// FEDERATION_SERVER is a TOP-LEVEL stellar.toml key (SEP-1). A key
// nested under a [table] header, or inside a multiline string, is
// not the federation server and must not be honoured; duplicate
// top-level declarations are ambiguous and refused.
function parseTopLevelFederationServer(toml) {
  const found = [];
  let multiline = null; // '"""' or "'''"
  for (const rawLine of String(toml).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (multiline) {
      if (line.includes(multiline)) multiline = null;
      continue;
    }
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("[")) break; // first table header: top level ends
    const triple = line.includes('"""') ? '"""'
      : line.includes("'''") ? "'''" : null;
    const m = /^FEDERATION_SERVER\s*=\s*(?:"([^"\\]*)"|'([^']*)')\s*(?:#.*)?$/
      .exec(line);
    if (m) found.push(m[1] ?? m[2]);
    else if (/^FEDERATION_SERVER\s*=/.test(line))
      return { server: null, malformed: true };
    if (triple && line.split(triple).length < 3) multiline = triple;
  }
  if (found.length > 1) return { server: null, malformed: true };
  return { server: found[0] ?? null, malformed: false };
}
// Validate the SEP-2 memo pair. A memo the caller cannot use exactly
// as returned (wrong type, overlong text, non-uint64 id, non-32-byte
// hash, one half missing, non-string silently dropped) is refused
// rather than half-trusted: paying with a dropped/garbled memo at a
// pooled account is the exact failure federation exists to prevent.
function validateFederationMemo(body, server) {
  const hasType = body.memo_type !== undefined && body.memo_type !== null;
  const hasMemo = body.memo !== undefined && body.memo !== null;
  if (!hasType && !hasMemo) return { memoType: null, memo: null };
  const bad = (why) => { throw federationError(
    `federation server ${server} returned an invalid memo (${why}); refusing to trust the response`); };
  if (hasType !== hasMemo) bad("memo_type and memo must be returned together");
  const memoType = body.memo_type, memo = body.memo;
  if (typeof memoType !== "string" || typeof memo !== "string" || !memo)
    bad("memo_type and memo must be non-empty strings");
  if (/[\u0000-\u001f\u007f]/.test(memo)) bad("memo contains control characters");
  if (memoType === "text") {
    if (new TextEncoder().encode(memo).length > 28)
      bad("text memo exceeds 28 bytes");
  } else if (memoType === "id") {
    if (!/^(0|[1-9]\d*)$/.test(memo) || BigInt(memo) > 18446744073709551615n)
      bad("id memo is not a uint64");
  } else if (memoType === "hash") {
    const hexOk = /^[0-9a-fA-F]{64}$/.test(memo);
    let b64Ok = false;
    if (!hexOk && /^[A-Za-z0-9+/]{43}=$/.test(memo)) {
      try { b64Ok = atob(memo).length === 32; } catch { b64Ok = false; }
    }
    if (!hexOk && !b64Ok) bad("hash memo is not 32 bytes (base64 or hex)");
  } else bad(`unknown memo_type ${JSON.stringify(memoType)}`);
  return { memoType, memo };
}
export async function resolveFederationAddress(address, opts = {}) {
  const parsed = parseFederationAddress(address);
  if (!parsed) throw new ProviderError("INVALID_NETWORK",
    `"${address}" is not a federation address (expected name*domain with a public domain)`,
    null, { provider: "federation", operation: "resolveFederationAddress" });
  const fetchFn = opts.fetchFn || ((...a) => fetch(...a));
  const timeoutRaw = Number(opts.timeoutMs ?? 10000);
  const timeoutMs = Number.isFinite(timeoutRaw)
    ? Math.min(30000, Math.max(100, Math.floor(timeoutRaw))) : 10000;
  const deadlineAt = Date.now() + timeoutMs; // total: toml + lookup
  const validateOpts = {
    allowHttp: opts.allowHttp === true,
    allowedPorts: Array.isArray(opts.allowedPorts) &&
        opts.allowedPorts.length &&
        opts.allowedPorts.every((p) => Number.isInteger(p) && p > 0 && p < 65536)
      ? opts.allowedPorts : (opts.allowHttp ? [80, 443] : [443]),
  };
  let server = opts.federationServerUrl || null;
  if (server !== null && typeof server !== "string")
    throw federationError("federationServerUrl must be a string URL");
  let tomlUrl = null;
  if (!server) {
    tomlUrl = `https://${parsed.domain}/.well-known/stellar.toml`;
    const toml = await federationFetchText(fetchFn, tomlUrl, deadlineAt,
      { allowedPorts: [443] });
    if (toml.status === 404) return { found: false, ...parsed, accountId: null,
      memoType: null, memo: null, federationServer: null, tomlUrl,
      reason: "no stellar.toml at domain (HTTP 404); no federation server declared",
      source: `SEP-2 lookup via ${tomlUrl}` };
    const declared = parseTopLevelFederationServer(toml.text);
    if (declared.malformed)
      throw federationError(
        `stellar.toml at ${tomlUrl} declares FEDERATION_SERVER ambiguously or malformed at top level; refusing to guess`);
    if (!declared.server) return { found: false, ...parsed, accountId: null,
      memoType: null, memo: null, federationServer: null, tomlUrl,
      reason: "stellar.toml declares no top-level FEDERATION_SERVER",
      source: `SEP-2 lookup via ${tomlUrl}` };
    server = declared.server;
  }
  let serverUrl;
  try { serverUrl = new URL(server); } catch {
    throw federationError(
      `federation server URL "${server}" is not a valid URL`); }
  const serverCheck = validatePublicHttpsUrl(serverUrl.toString(),
    { label: "federation server url", ...validateOpts });
  if (!serverCheck.ok)
    throw federationError(
      `federation server URL "${server}" refused: ${serverCheck.problems.join("; ")}` +
      (serverUrl.protocol !== "https:" && !validateOpts.allowHttp
        ? " (not https; refusing plaintext lookup)" : ""));
  serverUrl.searchParams.set("q", parsed.stellarAddress);
  serverUrl.searchParams.set("type", "name");
  const res = await federationFetchText(fetchFn, serverUrl.toString(),
    deadlineAt, validateOpts);
  if (res.status === 404) return { found: false, ...parsed, accountId: null,
    memoType: null, memo: null, federationServer: server, tomlUrl,
    reason: "federation server returned 404 for this address",
    source: `SEP-2 lookup via ${server}` };
  let body;
  try { body = JSON.parse(res.text); } catch {
    throw federationError(
      `federation server ${server} returned non-JSON response`); }
  if (!body || typeof body !== "object" || Array.isArray(body))
    throw federationError(
      `federation server ${server} returned a non-object JSON response`);
  if (body.stellar_address !== undefined &&
      body.stellar_address !== parsed.stellarAddress)
    throw federationError(
      `federation server ${server} answered for a different stellar_address; refusing to trust the response`);
  const accountId = typeof body.account_id === "string" ? body.account_id : null;
  if (!accountId || accountId !== accountId.trim() ||
      !(isAccountAddress(accountId) || isMuxedAddress(accountId)))
    throw federationError(
      `federation server ${server} returned no valid account_id; refusing to trust the response`);
  const { memoType, memo } = validateFederationMemo(body, server);
  return { found: true, ...parsed, accountId, memoType, memo,
    federationServer: server, tomlUrl,
    note: "Account/memo are claims by the domain's federation server, not on-chain proof; gatecheck the account before paying.",
    source: `SEP-2 lookup via ${server}` };
}

// Capability equivalence, honestly stated. `true` = implemented and
// tested; string = implemented with the stated limitation; false =
// throws CAPABILITY_UNAVAILABLE.
export const PROVIDER_CAPABILITIES = {
  horizon: {
    account: true, trustlineViaAccount: true, memoRequiredData: true,
    latestLedger: true, baseReserve: true, feeEstimate: true,
    transaction: true, transactionOperations: true,
    claimableListBySponsorOrClaimant: true, claimableById: true,
    assetStats: true, assetIssuersByCode: true,
    pathFinding: "Horizon /paths strict-send + strict-receive, read fresh (cache bypassed); a quote is advisory, never an execution guarantee",
    federationLookup: "SEP-2 read-only via domain stellar.toml; result is the domain server's claim, not on-chain proof",
    sacContractId: "only with an injected SDK (deriveSacContractId); SEP-41 on-chain behaviour unverified",
  },
  rpc: {
    account: "via injected SDK getAccountEntry; balances = native + the one requested trustline (RPC has no list-all-balances call)",
    trustlineViaAccount: "only for the asset passed to getAccount(id, {asset})",
    memoRequiredData: "via getLedgerEntries data entry when SDK exposes xdr builders; otherwise unavailable",
    latestLedger: true,
    baseReserve: "parsed from getLatestLedger headerXdr when present; null (insufficient data) otherwise, never guessed",
    feeEstimate: "RPC getFeeStats inclusionFee distribution",
    transaction: "status only (SUCCESS/FAILED/NOT_FOUND); no fee_charged/created_at parity",
    transactionOperations: false,
    claimableListBySponsorOrClaimant: false,
    claimableById: "via injected SDK getClaimableBalance",
    assetStats: false,
    assetIssuersByCode: false,
    pathFinding: false,
    federationLookup: "SEP-2 read-only via domain stellar.toml (not an RPC call); result is the domain server's claim, not on-chain proof",
    sacContractId: "via injected SDK Asset.contractId; SEP-41 on-chain behaviour unverified (no simulation)",
  },
};

const fmtStroopsLocal = (v) => {
  const neg = v < 0n; const a = neg ? -v : v;
  return `${neg ? "-" : ""}${a / 10000000n}.${String(a % 10000000n).padStart(7, "0")}`;
};

// Freshness assessment for a ledger read. States are internal
// uncertainty labels; the public verdict status stays GO/RISKY/
// WILL_FAIL/ERROR (uncertainty downgrades GO to RISKY, never invents a
// new public status).
export const UNCERTAINTY = {
  FRESH: "FRESH",
  STALE: "STALE",
  INSUFFICIENT_DATA: "INSUFFICIENT_DATA",
  PROVIDER_UNAVAILABLE: "PROVIDER_UNAVAILABLE",
};

// --- Schema validation helpers (P0 false-GO closure) -----------------
// Provider data is untrusted input: a malformed value must surface as
// unavailable/malformed, never be coerced into a convenient default
// (negative reserve inflating spendable balance, missing is_authorized
// read as authorized, garbage memo_required read as "not required").
// These return null for anything that is not exactly the expected shape.
export function parseLedgerSequence(v) {
  if (typeof v === "bigint") return v >= 1n && v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : null;
  if (typeof v === "number") return Number.isSafeInteger(v) && v >= 1 ? v : null;
  if (typeof v === "string" && /^\d+$/.test(v.trim())) {
    const n = Number(v.trim());
    return Number.isSafeInteger(n) && n >= 1 ? n : null;
  }
  return null;
}
export function parseStroopsInt(v, { positive = false } = {}) {
  let n = null;
  if (typeof v === "bigint") n = v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : null;
  else if (typeof v === "number") n = Number.isSafeInteger(v) ? v : null;
  else if (typeof v === "string" && /^-?\d+$/.test(v.trim())) {
    const parsed = Number(v.trim());
    n = Number.isSafeInteger(parsed) ? parsed : null;
  }
  if (n === null) return null;
  return positive ? (n > 0 ? n : null) : (n >= 0 ? n : null);
}
// Bounded memo: the same ledger close-time string is re-parsed for
// every row of a batch (provenance, freshness, receipt). Pure
// function of the string, so caching cannot change a verdict.
const closedAtMemo = new Map();
export function parseClosedAt(v) {
  if (v instanceof Date) return Number.isFinite(v.getTime()) ? v.toISOString() : null;
  if (typeof v !== "string" || !v.trim()) return null;
  if (closedAtMemo.has(v)) return closedAtMemo.get(v);
  const parsed = Number.isFinite(Date.parse(v)) ? v : null;
  closedAtMemo.set(v, parsed);
  if (closedAtMemo.size > 512)
    closedAtMemo.delete(closedAtMemo.keys().next().value);
  return parsed;
}
// Fee estimate validation shared by Horizon/RPC: present-but-invalid
// (negative, fractional, garbage, p90 < mode) is MALFORMED, distinct
// from absent/unavailable — core downgrades malformed to RISKY even
// for recipient-only verdicts that do not depend on the fee.
export function validateFeeEstimate(modeRaw, p90Raw, source) {
  const mode = parseStroopsInt(modeRaw), p90 = parseStroopsInt(p90Raw);
  // Zero/garbage/inverted distributions are malformed. A positive
  // estimate below the 100-stroop protocol minimum is usable data:
  // core applies the minimum fee as the binding floor.
  if (mode === null || p90 === null || p90 < mode || mode <= 0)
    return { malformed: true, malformedFields: ["fee_estimate"],
      modeStroops: null, p90Stroops: null, modeXlm: null, p90Xlm: null, source };
  return { modeStroops: mode, p90Stroops: p90,
    modeXlm: fmtStroopsLocal(BigInt(mode)), p90Xlm: fmtStroopsLocal(BigInt(p90)), source };
}

export function assessFreshness(ledger, checkedAt, opts = {}) {
  const rawMax = opts.maxAgeSeconds ?? 60;
  const maxAgeSeconds = Number.isFinite(rawMax) && rawMax >= 0 ? Math.min(rawMax, 600) : 60;
  const sequence = ledger ? parseLedgerSequence(ledger.sequence) : null;
  const closedAt = ledger ? parseClosedAt(ledger.closedAt) : null;
  if (!ledger || sequence === null || closedAt === null)
    return { state: UNCERTAINTY.INSUFFICIENT_DATA, ageSeconds: null, maxAgeSeconds, sequence,
      reason: "latest ledger sequence/close time could not be read or is malformed" };
  const ageMs = Date.parse(checkedAt) - Date.parse(closedAt);
  if (!Number.isFinite(ageMs))
    return { state: UNCERTAINTY.INSUFFICIENT_DATA, ageSeconds: null, maxAgeSeconds, sequence,
      reason: "check time is unparseable, so ledger freshness cannot be established" };
  const ageSeconds = Math.round(ageMs / 1000);
  // Freshness is two-sided: a close time far in the FUTURE is not
  // "extra fresh", it is a provider/clock inconsistency (a lagging or
  // misconfigured replica, or fabricated data). Small negative ages
  // within the same limit are clock skew and stay FRESH.
  if (ageMs < -maxAgeSeconds * 1000)
    return { state: UNCERTAINTY.STALE, ageSeconds, maxAgeSeconds, sequence,
      reason: `latest ledger close time is ${-ageSeconds}s in the future (limit ${maxAgeSeconds}s); provider clock/data is inconsistent` };
  if (ageMs > maxAgeSeconds * 1000)
    return { state: UNCERTAINTY.STALE, ageSeconds, maxAgeSeconds, sequence,
      reason: `latest ledger closed ${ageSeconds}s before the check (limit ${maxAgeSeconds}s); provider may be lagging` };
  return { state: UNCERTAINTY.FRESH, ageSeconds, maxAgeSeconds, sequence, reason: null };
}

// Horizon account-envelope validation. A real Horizon account record
// always carries account_id alongside id, sequence, the subentry /
// sponsoring counts, flags, data, signers, thresholds, and a balances
// array whose native entry exists and whose every entry carries both
// liabilities. Core gives absent fields legacy/mock defaults
// (liabilities 0, counts 0, signers+thresholds unflagged), which is
// right for direct evaluatePayment mock shapes — but on the Horizon
// path a record that claims the full envelope (account_id present)
// yet is missing verdict-feeding fields is truncated/corrupt upstream
// data: capacity, spendable, reserve, and authorization would all be
// computed from invented defaults. Mark the missing fields
// provider_data_malformed (core turns that into a RISKY
// INSUFFICIENT_DATA finding for destination/issuer/source alike)
// instead of passing the raw JSON through. Records without
// account_id keep the documented legacy/mock tolerance unchanged.
// Present-but-malformed values are core's schema checks, not repeated
// here; only absence is judged.
function horizonAccountMalformedFields(acct) {
  if (!acct || typeof acct !== "object" || Array.isArray(acct)) return [];
  if (acct.account_id === undefined) return []; // legacy/mock shape
  const missing = [];
  for (const field of ["id", "sequence", "subentry_count",
      "num_sponsoring", "num_sponsored", "flags", "data",
      "signers", "thresholds"])
    if (acct[field] === undefined) missing.push(field);
  if (!Array.isArray(acct.balances)) missing.push("balances");
  else {
    const natives = acct.balances.filter((b) =>
      b && typeof b === "object" && !Array.isArray(b) &&
      b.asset_type === "native").length;
    if (natives !== 1) missing.push("balances.native");
    acct.balances.forEach((b, i) => {
      if (!b || typeof b !== "object" || Array.isArray(b)) {
        missing.push(`balances[${i}]`); return;
      }
      if (b.buying_liabilities === undefined)
        missing.push(`balances[${i}].buying_liabilities`);
      if (b.selling_liabilities === undefined)
        missing.push(`balances[${i}].selling_liabilities`);
    });
  }
  return missing;
}

// ---------------------------------------------------------------------
// Horizon provider
// ---------------------------------------------------------------------
export class HorizonProvider {
  constructor(network = "mainnet", fetchFn = (...a) => fetch(...a), opts = {}) {
    if (!NETWORKS[network] && !/^https:\/\//.test(network))
      throw new ProviderError("INVALID_NETWORK", `unknown network "${network}" (use mainnet, testnet, or an https Horizon URL)`);
    this.kind = "horizon";
    this.network = network;
    this.base = NETWORKS[network] || network.replace(/\/$/, "");
    this.fetchFn = fetchFn;
    this.timeoutMs = opts.timeoutMs || 10000;
    // Cache with TTL: a long-lived process must not serve verdicts from
    // indefinitely old account state. Default 15s (~3 ledgers); batch
    // dedupe still works inside one batch run. cacheTtlMs: 0 disables.
    this.cacheTtlMs = opts.cacheTtlMs ?? 15000;
    // Negative cache (404/not-found) gets a SHORTER honest TTL: an
    // account can be created/funded right after a 404, so a negative
    // answer must not be served as long as a positive record. Default
    // min(cacheTtlMs, 5s); opts.negativeCacheTtlMs overrides (0 =
    // never serve a settled 404 from cache).
    this.negativeCacheTtlMs = opts.negativeCacheTtlMs
      ?? Math.min(this.cacheTtlMs, 5000);
    this.nowFn = opts.nowFn || (() => Date.now());
    // path -> { promise, expiresAt, cachedAtLedger }. The ledger tag is
    // the P0 cache guard: TTL alone let a cached account (read at
    // ledger N) be served under a fresh provenance claiming ledger
    // N+10. Entries are refetched once the known/requested ledger has
    // moved more than maxCacheLedgerLag (default 2) past the tag.
    this.cache = new Map();
    this.lastKnownLedgerSequence = null;
    this.lastKnownLedgerClosedAt = null;
    this.capabilities = PROVIDER_CAPABILITIES.horizon;
    // Resilience opts: bounded LRU cache (default 2048 entries),
    // retries with exponential backoff + full jitter + Retry-After
    // (maxRetries default 2, i.e. 3 attempts as before), and a
    // circuit breaker (5 consecutive final failures -> 30s open;
    // opts.circuitBreaker === false disables). sleepFn/randomFn are
    // injectable for deterministic tests.
    this.maxCacheEntries = clampInt(opts.maxCacheEntries, 2048, 1, 100000);
    this.maxRetries = clampInt(opts.maxRetries, 2, 0, 5);
    this.retryBaseMs = clampInt(opts.retryBaseMs, 300, 0, 60000);
    this.maxRetryDelayMs = clampInt(opts.maxRetryDelayMs, 30000, 0, 300000);
    this.sleepFn = opts.sleepFn || ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.randomFn = opts.randomFn || Math.random;
    this.breaker = createCircuitBreaker(opts.circuitBreaker === false ? false
      : { ...(opts.circuitBreaker || {}), nowFn: this.nowFn });
    // P3 metrics: real request counts (network fetches, cache hits,
    // retries, errors) for benchmark throughput/request reporting.
    this.stats = { requests: 0, cacheHits: 0, retries: 0, errors: 0,
      circuitOpenRejections: 0, dedupedInFlight: 0,
      negativeResponses: 0, negativeCacheHits: 0 };
  }
  clearCache() { this.cache.clear(); }
  statsSnapshot() { return { ...this.stats, cacheEntries: this.cache.size,
    circuitBreaker: this.breaker.snapshot() }; }
  resetStats() { this.stats = { requests: 0, cacheHits: 0, retries: 0, errors: 0,
    circuitOpenRejections: 0, dedupedInFlight: 0,
    negativeResponses: 0, negativeCacheHits: 0 }; }
  // Cache provenance for one read: whether it was served from cache,
  // how old the entry is, and which TTL governs it (negative entries
  // carry the shorter negative TTL). This is what makes a cached 404
  // honest instead of indistinguishable from a fresh one.
  cacheMeta(entry, { cached, dedupedInFlight = false } = {}) {
    const now = this.nowFn();
    return { cached, dedupedInFlight,
      negative: entry.negative === true,
      cacheAgeMs: cached && entry.settledAtMs != null
        ? Math.max(0, now - entry.settledAtMs) : 0,
      ttlMs: entry.negative ? this.negativeCacheTtlMs : this.cacheTtlMs,
      negativeCacheTtlMs: this.negativeCacheTtlMs,
      fetchedAt: entry.settledAtMs != null
        ? new Date(entry.settledAtMs).toISOString() : null,
      cachedAtLedger: entry.cachedAtLedger,
      cachedAtLedgerClosedAt: entry.cachedAtLedgerClosedAt,
      source: `Horizon ${this.network} (${this.base})` };
  }
  async get(path, opts = {}) { return (await this.getWithMeta(path, opts)).data; }
  async getWithMeta(path, opts = {}) {
    const now = this.nowFn();
    const requestedLedger = parseLedgerSequence(opts.ledgerSequence);
    const effectiveLedger = requestedLedger ?? this.lastKnownLedgerSequence;
    const maxLag = Number.isSafeInteger(opts.maxCacheLedgerLag) && opts.maxCacheLedgerLag >= 0
      ? opts.maxCacheLedgerLag : 2;
    const hit = this.cache.get(path);
    // A cache entry with no ledger tag cannot be proven current once a
    // ledger is known: refetch once and tag it. An entry tagged more
    // than maxLag ledgers behind (or ahead of, on regression) the
    // effective ledger is stale regardless of TTL.
    const ledgerStale = hit && effectiveLedger !== null &&
      (hit.cachedAtLedger === null || Math.abs(effectiveLedger - hit.cachedAtLedger) > maxLag);
    if (!opts.fresh && hit && hit.expiresAt > now && !ledgerStale) {
      this.stats.cacheHits++; cacheTouch(this.cache, path);
      const data = await hit.promise;
      if (data === null) this.stats.negativeCacheHits++;
      return { data, ...this.cacheMeta(hit, { cached: !hit.pending, dedupedInFlight: hit.pending }) }; }
    // In-flight dedupe: an identical read already on the wire returns
    // data fetched now, so even a fresh caller joins it instead of
    // amplifying upstream load. Its ledger tag stays the older one,
    // so the freshness gate can still downgrade — never upgrade.
    if (hit && hit.pending) { this.stats.dedupedInFlight++;
      cacheTouch(this.cache, path);
      const data = await hit.promise;
      return { data, ...this.cacheMeta(hit, { cached: false, dedupedInFlight: true }) }; }
    if (!this.breaker.tryAcquire()) { this.stats.circuitOpenRejections++;
      throw new ProviderError("PROVIDER_UNAVAILABLE",
        `Horizon circuit breaker open for ${path}: failing fast after repeated upstream failures; retry later`,
        null, { provider: "horizon", operation: `GET ${path}` }); }
    const entry = { promise: null, pending: true, expiresAt: now + this.cacheTtlMs,
      startedAtMs: now, settledAtMs: null, negative: false,
      cachedAtLedger: effectiveLedger,
      cachedAtLedgerClosedAt: effectiveLedger !== null && effectiveLedger === this.lastKnownLedgerSequence
        ? this.lastKnownLedgerClosedAt : parseClosedAt(opts.ledgerClosedAt) };
    const p = (async () => {
      let lastErr;
      for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
        let retryAfterMs = null;
        let timer = null;
        try {
          const ctrl = new AbortController();
          timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
          let res;
          this.stats.requests++; if (attempt > 0) this.stats.retries++;
          // Race the header wait against the abort signal too: a
          // fetchFn that never resolves (and ignores the signal) must
          // still time out instead of hanging the verdict forever.
          try { res = await Promise.race([
            this.fetchFn(this.base + path, { signal: ctrl.signal }),
            new Promise((_, rej) => ctrl.signal.addEventListener("abort",
              () => rej(Object.assign(new Error("aborted"), { name: "AbortError" })),
              { once: true }))]); }
          catch (e) { clearTimeout(timer); throw e; }
          if (res.status === 404) { clearTimeout(timer); this.breaker.onSuccess(); return null; }
          if (res.status === 429 || res.status >= 500) {
            clearTimeout(timer);
            // Structured status on the final error (not just in the
            // message): normalizeProviderError/failover read e.status.
            lastErr = Object.assign(new Error(`Horizon ${res.status} for ${path}`),
              { status: res.status });
            retryAfterMs = parseRetryAfterMs(
              res.headers && typeof res.headers.get === "function"
                ? res.headers.get("retry-after") : null, this.nowFn());
          } else if (!res.ok) { clearTimeout(timer);
            // Deterministic 4xx: same taxonomy as RPC failures
            // (PROVIDER_UNAVAILABLE + status + retryable:false), so
            // failover/error handling sees one shape from both.
            throw new ProviderError("PROVIDER_UNAVAILABLE",
              `Horizon ${res.status} for ${path}`, null,
              { status: res.status, retryable: false,
                provider: "horizon", operation: `GET ${path}` }); }
          else { try {
              // Race the body read against the abort signal too: a body
              // that never settles must time out even if fetchFn ignores
              // the signal.
              const data = await Promise.race([res.json(),
                new Promise((_, rej) => ctrl.signal.addEventListener("abort",
                  () => rej(Object.assign(new Error("aborted"), { name: "AbortError" })),
                  { once: true }))]);
              this.breaker.onSuccess(); return data; }
            finally { clearTimeout(timer); } }
        } catch (e) {
          // A 4xx proves the upstream is alive: it must release a
          // half-open probe slot, not wedge the breaker half-open.
          if (e instanceof ProviderError && e.retryable === false) {
            this.breaker.onSuccess(); this.stats.errors++; throw e; }
          clearTimeout(timer);
          lastErr = e.name === "AbortError" ? new Error(`Horizon timeout after ${this.timeoutMs}ms for ${path}`) : e;
        }
        if (attempt < this.maxRetries)
          await this.sleepFn(computeRetryDelayMs(attempt,
            { baseMs: this.retryBaseMs, maxDelayMs: this.maxRetryDelayMs,
              retryAfterMs, randomFn: this.randomFn }));
      }
      this.stats.errors++; this.breaker.onFailure();
      throw normalizeProviderError(lastErr
        || new Error(`Horizon unavailable for ${path} after retries`),
        { provider: "horizon", operation: `GET ${path}` });
    })();
    entry.promise = p;
    p.then((data) => { entry.pending = false; entry.settledAtMs = this.nowFn();
        if (data === null) { // negative entry: shorter honest TTL
          entry.negative = true; this.stats.negativeResponses++;
          entry.expiresAt = Math.min(entry.expiresAt,
            entry.settledAtMs + this.negativeCacheTtlMs);
          if (this.negativeCacheTtlMs <= 0) {
            const cur = this.cache.get(path);
            if (cur === entry) this.cache.delete(path); }
        } },
      () => { entry.pending = false; entry.settledAtMs = this.nowFn(); });
    cacheSetBounded(this.cache, path, entry, this.maxCacheEntries);
    if (this.cacheTtlMs <= 0) { // TTL disabled: drop on settle
      p.then(() => { const cur = this.cache.get(path);
        if (cur === entry) this.cache.delete(path); },
        () => { const cur = this.cache.get(path);
          if (cur === entry) this.cache.delete(path); });
    }
    // A ledger read teaches the provider the current sequence: record
    // it so later account reads can judge their cache tag against it,
    // and tag the ledger entry itself with the sequence it proved.
    p.then((d) => {
      if (!path.startsWith("/ledgers")) return;
      const rec = d && d._embedded && Array.isArray(d._embedded.records) && d._embedded.records[0];
      const seq = rec ? parseLedgerSequence(rec.sequence) : null;
      if (seq !== null) {
        this.lastKnownLedgerSequence = seq;
        this.lastKnownLedgerClosedAt = parseClosedAt(rec.closed_at);
        entry.cachedAtLedger = seq;
        entry.cachedAtLedgerClosedAt = this.lastKnownLedgerClosedAt;
      }
    }, () => {});
    // A failed fetch must not poison the cache: later checks retry fresh.
    p.catch(() => { const cur = this.cache.get(path); if (cur && cur.promise === p) this.cache.delete(path); });
    const data = await p;
    return { data, ...this.cacheMeta(entry, { cached: false }) };
  }
  // Normalized account record or null (404). Throws ProviderError when
  // the read itself failed — callers must not treat that as "not found".
  // opts.ledgerSequence tags/judges the cache entry (see constructor).
  async getAccount(id, opts = {}) {
    return (await this.getAccountLookup(id, opts)).account;
  }
  // Account read with cache provenance. A not-found (404) result is
  // { account: null, notFound: true, cached, cacheAgeMs, ttlMs, ... }:
  // a CACHED 404 says so, with its age and the negative TTL that
  // bounds it, instead of posing as a fresh read.
  async getAccountLookup(id, opts = {}) {
    const path = `/accounts/${encodeURIComponent(id)}`;
    const requested = parseLedgerSequence(opts.ledgerSequence) ?? this.lastKnownLedgerSequence;
    const { data: acct, ...meta } = await this.getWithMeta(path, opts);
    if (!acct || typeof acct !== "object" || Array.isArray(acct))
      return { account: acct ?? null, notFound: acct == null, ...meta };
    // Annotate (on a copy) the ledger this account state was read at,
    // so provenance never claims a newer ledger than the account read.
    // A truncated full-envelope record is marked provider_data_malformed
    // on the copy (the cached raw body is never mutated), so core
    // downgrades the verdict to RISKY instead of defaulting the
    // missing fields.
    const malformed = horizonAccountMalformedFields(acct);
    const entry = this.cache.get(path);
    return { account: { ...acct,
        ...(malformed.length ? { provider_data_malformed: [...new Set([
          ...(Array.isArray(acct.provider_data_malformed)
            ? acct.provider_data_malformed : []), ...malformed])] } : {}),
        cached_at_ledger: entry ? entry.cachedAtLedger : requested,
        cached_at_ledger_closed_at: entry ? entry.cachedAtLedgerClosedAt : parseClosedAt(opts.ledgerClosedAt) },
      notFound: false, ...meta };
  }
  account(id, opts) { return this.getAccount(id, opts); } // legacy alias
  resolveFederationAddress(address, opts = {}) {
    return resolveFederationAddress(address, { fetchFn: this.fetchFn,
      timeoutMs: this.timeoutMs, ...opts });
  }
  deriveSacContractId(asset, opts = {}) {
    return deriveSacContractId(opts.sdk, asset,
      resolveNetworkPassphrase(this.network, opts));
  }
  async getLatestLedger(opts = {}) {
    const d = await this.get("/ledgers?order=desc&limit=1", opts);
    const rec = d && d._embedded && Array.isArray(d._embedded.records) && d._embedded.records[0];
    if (!rec || typeof rec !== "object") return null;
    const sequence = parseLedgerSequence(rec.sequence);
    const closedAt = parseClosedAt(rec.closed_at);
    // Garbage sequence / null-or-garbage close time: no usable ledger.
    // Core turns this into INSUFFICIENT_DATA, never GO.
    if (sequence === null || closedAt === null) return null;
    this.lastKnownLedgerSequence = sequence;
    this.lastKnownLedgerClosedAt = closedAt;
    const malformedFields = [];
    let baseReserveInStroops = null;
    if (rec.base_reserve_in_stroops != null) {
      baseReserveInStroops = parseStroopsInt(rec.base_reserve_in_stroops, { positive: true });
      if (baseReserveInStroops === null) malformedFields.push("base_reserve_in_stroops");
    }
    return { sequence, closedAt, baseReserveInStroops,
      ...(malformedFields.length ? { malformedFields } : {}) };
  }
  latestLedger(opts) { return this.getLatestLedger(opts); }
  // Base reserve in stroops, or null when it cannot be read. NEVER a
  // guessed default: reserve math on a guessed value can flip a verdict.
  async getBaseReserveStroops() {
    const l = await this.getLatestLedger();
    // Positive integer stroops only: a negative/zero/garbage reserve
    // is malformed data (flagged on the ledger record), never a value
    // reserve math may consume.
    return l ? parseStroopsInt(l.baseReserveInStroops, { positive: true }) : null;
  }
  // Legacy shape: XLM number, or null when unreadable (was: silent 0.5).
  async baseReserve() {
    const s = await this.getBaseReserveStroops();
    return s == null ? null : s / 1e7;
  }
  async feeStats() { return this.get("/fee_stats"); }
  async getFeeEstimate(opts = {}) {
    const d = await this.get("/fee_stats", opts);
    const fc = d && typeof d === "object" && !Array.isArray(d) ? d.fee_charged : null;
    // A successfully-read but broken envelope (no fee_charged object,
    // 404 body, array/string fee_charged) is MALFORMED data, exactly
    // like garbage mode/p90: core downgrades it to RISKY even for
    // recipient-only verdicts. Returning null here once read as
    // "fee unavailable" and let recipient-only verdicts stay GO on a
    // broken fee read. A thrown read still surfaces as unavailable.
    if (!fc || typeof fc !== "object" || Array.isArray(fc))
      return validateFeeEstimate(undefined, undefined,
        `Horizon ${this.network} GET /fee_stats fee_charged (envelope malformed)`);
    return validateFeeEstimate(fc.mode, fc.p90,
      `Horizon ${this.network} GET /fee_stats fee_charged`);
  }
  feeEstimate(opts) { return this.getFeeEstimate(opts); }
  async getTransaction(hash) {
    const tx = await this.get(`/transactions/${encodeURIComponent(String(hash).toLowerCase())}`);
    if (!tx) return null;
    return { hash: tx.hash || String(hash).toLowerCase(), successful: tx.successful,
      ledger: tx.ledger ?? null, createdAt: tx.created_at ?? null,
      feeChargedStroops: tx.fee_charged ?? null, sourceAccount: tx.source_account ?? null,
      operationCount: tx.operation_count ?? null, raw: tx };
  }
  // Follow HAL pagination to `limit` records, proving completeness:
  // a short final page is complete; hitting the limit with more
  // records behind it, a page cap, or an unusable next link on a full
  // page is truncated with a reason. A malformed page is a provider
  // error, never an empty list. Returns sliced records + metadata.
  async paginate(firstPath, prefix, { limit, pageSize }) {
    return paginatePages((path) => this.get(path), firstPath, prefix,
      { limit, pageSize, provider: "horizon" });
  }
  // All operations of a transaction (paginated; a classic tx holds at
  // most 100 ops, cap 1000 here). Null only when the tx itself 404s.
  // The returned array carries .truncated/.pagination.
  async getTransactionOperations(hash) {
    const h = encodeURIComponent(String(hash).toLowerCase());
    const first = await this.get(`/transactions/${h}/operations?limit=100`);
    if (first === null) return null;
    // Reuse the first page through the cache: paginate() refetches the
    // same path from cache, so this costs no extra request.
    const { records, ...meta } = await this.paginate(
      `/transactions/${h}/operations?limit=100`,
      `/transactions/${h}/operations`, { limit: 1000, pageSize: 100 });
    const ops = records.filter((op) => op && typeof op === "object")
      .map((op) => ({ type: op.type, sourceAccount: op.source_account || null,
        destination: op.to || op.account || op.into || null,
        assetCode: op.asset_type === "native" ? "XLM" : (op.asset_code || null),
        assetIssuer: op.asset_issuer || "", amount: op.amount || op.starting_balance || null,
        raw: op }));
    return attachPagination(ops, meta);
  }
  async listClaimableBalances({ sponsor = "", claimant = "", limit = 200 } = {}) {
    limit = Math.min(1000, Math.max(1, Math.floor(Number(limit)) || 200));
    const pageSize = Math.min(200, limit);
    const first = `/claimable_balances?limit=${pageSize}&order=asc${sponsor ? `&sponsor=${encodeURIComponent(sponsor)}` : ""}${claimant ? `&claimant=${encodeURIComponent(claimant)}` : ""}`;
    const result = await this.paginate(first, "/claimable_balances", { limit, pageSize });
    attachPagination(result.records, result);
    return result;
  }
  async getClaimableBalance(id) {
    return this.get(`/claimable_balances/${encodeURIComponent(String(id))}`);
  }
  async getAssetStats(code, issuer) {
    const d = await this.get(`/assets?asset_code=${encodeURIComponent(code)}&asset_issuer=${encodeURIComponent(issuer)}`);
    if (d === null) return null;
    const recs = pageRecords(d);
    if (recs === null) throw new ProviderError("PROVIDER_UNAVAILABLE",
      `Horizon returned a malformed /assets page for ${code}:${issuer}; refusing to treat it as not-found`,
      null, { provider: "horizon", operation: "GET /assets" });
    return recs[0] || null;
  }
  // Issuers using a code, up to `limit`. Array carries
  // .truncated/.pagination: exactly-at-limit with more issuers behind
  // it is flagged, not silently presented as the full surface.
  async listAssetsByCode(code, limit = 200) {
    limit = Math.min(1000, Math.max(1, Math.floor(Number(limit)) || 200));
    const pageSize = Math.min(200, limit);
    const { records, ...meta } = await this.paginate(
      `/assets?asset_code=${encodeURIComponent(code)}&limit=${pageSize}`,
      "/assets", { limit, pageSize });
    return attachPagination(records, meta);
  }
  // Horizon path finding (strict-send / strict-receive). The query is
  // the normalized shape src/path-quote.js validates; this is the
  // only place the /paths URL is built. Always read FRESH: a cached
  // quote served as current would misstate its own expiry. Returns
  // the raw path records array, or null on a Horizon 404 (no path /
  // account not found — the caller must not guess which). A malformed
  // envelope throws PROVIDER_UNAVAILABLE, never an empty list posing
  // as "no path exists".
  async findPaths(query, opts = {}) {
    const path = buildPathsPath(query);
    const d = await this.get(path, { ...opts, fresh: true });
    if (d === null) return null;
    const recs = pageRecords(d);
    if (recs === null) throw new ProviderError("PROVIDER_UNAVAILABLE",
      "Horizon returned a malformed /paths page; refusing to treat it as no-path",
      null, { provider: "horizon", operation: "GET /paths" });
    return recs;
  }
  describeSource() { return `Horizon ${this.network} (${this.base})`; }
}

// Normalized path query -> Horizon /paths path. Assets are
// {code, issuer}; native is code "XLM" with an empty issuer (an
// issued asset also coded XLM keeps its issuer and is NOT native).
export function buildPathsPath(query = {}) {
  const assetParams = (prefix, asset) => {
    const code = String(asset?.code || "").trim();
    const issuer = String(asset?.issuer || "").trim();
    if (code === "XLM" && !issuer)
      return [[`${prefix}_asset_type`, "native"]];
    return [[`${prefix}_asset_type`,
        code.length <= 4 ? "credit_alphanum4" : "credit_alphanum12"],
      [`${prefix}_asset_code`, code],
      [`${prefix}_asset_issuer`, issuer]];
  };
  const assetSpec = (asset) => {
    const code = String(asset?.code || "").trim();
    const issuer = String(asset?.issuer || "").trim();
    return code === "XLM" && !issuer ? "native" : `${code}:${issuer}`;
  };
  const q = new URLSearchParams();
  if (query.mode === "strict_send") {
    for (const [k, v] of assetParams("source", query.sourceAsset)) q.set(k, v);
    q.set("source_amount", String(query.sourceAmount));
    if (query.destinationAccount)
      q.set("destination_account", String(query.destinationAccount));
    else q.set("destination_assets", assetSpec(query.destinationAsset));
    return `/paths/strict-send?${q.toString()}`;
  }
  if (query.mode === "strict_receive") {
    for (const [k, v] of assetParams("destination", query.destinationAsset))
      q.set(k, v);
    q.set("destination_amount", String(query.destinationAmount));
    q.set("source_account", String(query.sourceAccount));
    return `/paths/strict-receive?${q.toString()}`;
  }
  throw new ProviderError("CAPABILITY_UNAVAILABLE",
    `unknown path-finding mode "${query.mode}" (use strict_send or strict_receive)`);
}

// ---------------------------------------------------------------------
// Stellar RPC provider (SDK injected; no hard dependency)
// ---------------------------------------------------------------------

const xdrVal = (obj, name) => {
  if (!obj) return undefined;
  const v = obj[name];
  return typeof v === "function" ? v.call(obj) : v;
};
// Liabilities live in ext.v1.liabilities on AccountEntry/TrustLineEntry
// (ext v0 = none, legitimately zero). Plain-object mocks may carry a
// direct `liabilities` field. Returns {buying, selling} raw or null when
// an ext v1 exists but liabilities are unreadable (never invent 0).
function liabilitiesOf(entry) {
  const direct = xdrVal(entry, "liabilities");
  if (direct) return { buying: xdrVal(direct, "buying"), selling: xdrVal(direct, "selling") };
  let ext = null;
  try { ext = xdrVal(entry, "ext"); } catch { return null; }
  if (!ext) return { buying: 0, selling: 0 };
  let v1 = null;
  try { v1 = xdrVal(ext, "v1"); } catch { v1 = null; }
  if (!v1) return { buying: 0, selling: 0 }; // ext v0
  let liab = null;
  try { liab = xdrVal(v1, "liabilities"); } catch { liab = null; }
  if (!liab) return null;
  return { buying: xdrVal(liab, "buying"), selling: xdrVal(liab, "selling") };
}
const toBig = (v) => { try { return v == null ? null : BigInt(String(v)); } catch { return null; } };
// Signer/threshold normalization from an RPC AccountEntry. XDR shape:
// thresholds is 4 bytes [masterWeight, low, med, high]; signers lists
// CO-signers only (the master key's weight is thresholds[0]). Horizon
// shape includes the master in signers — normalize to that so core's
// signer-readiness evaluation sees one shape from either provider.
// Returns {} when the entry carries neither field (plain mocks /
// undecodable shapes: readiness unknown, stated), or
// {signers, thresholds} / {malformedSigners:true} when present but
// unreadable — never invented weights.
function signerFieldsOf(entry, accountId, sdk) {
  const rawThresholds = xdrVal(entry, "thresholds");
  const rawSigners = xdrVal(entry, "signers");
  if (rawThresholds == null && rawSigners == null) return {};
  // Already Horizon-shaped (plain-object mocks): pass through.
  if (rawThresholds && typeof rawThresholds === "object" &&
      !ArrayBuffer.isView(rawThresholds) && !Array.isArray(rawThresholds) &&
      !("value" in rawThresholds) &&
      (Array.isArray(rawSigners) || rawSigners == null))
    return { thresholds: rawThresholds,
      ...(Array.isArray(rawSigners) ? { signers: rawSigners } : {}) };
  const bytes = rawThresholds instanceof Uint8Array ? rawThresholds
    : rawThresholds && rawThresholds.value instanceof Uint8Array
      ? rawThresholds.value
    : Array.isArray(rawThresholds) ? Uint8Array.from(rawThresholds) : null;
  if (!bytes || bytes.length !== 4 || !Array.isArray(rawSigners))
    return { malformedSigners: true };
  const encode = (fn, bytesArg) => {
    try { return sdk && sdk.StrKey && typeof sdk.StrKey[fn] === "function"
      ? sdk.StrKey[fn](Buffer.from(bytesArg)) : null; } catch { return null; }
  };
  const signers = [{ key: accountId, weight: bytes[0],
    type: "ed25519_public_key" }];
  for (const raw of rawSigners) {
    const weight = xdrVal(raw, "weight");
    const keyObj = xdrVal(raw, "key");
    if (!Number.isSafeInteger(weight)) return { malformedSigners: true };
    // Plain {key:"G...", weight} co-signer entries pass through.
    if (typeof keyObj === "string") { signers.push({ key: keyObj, weight }); continue; }
    if (!keyObj || typeof keyObj !== "object")
      return { malformedSigners: true };
    const type = keyObj.type ||
      (typeof keyObj.switch === "function" ? keyObj.switch().name : null);
    const payloadOf = (name) => {
      const v = xdrVal(keyObj, name);
      if (v instanceof Uint8Array) return v;
      if (v && v.value instanceof Uint8Array) return v.value;
      return null;
    };
    let key = null, signerType = null;
    if (type === "signerKeyTypeEd25519") {
      signerType = "ed25519_public_key";
      const b = payloadOf("ed25519");
      if (b) key = encode("encodeEd25519PublicKey", b);
    } else if (type === "signerKeyTypePreAuthTx") {
      signerType = "preauth_tx";
      const b = payloadOf("preAuthTx");
      if (b) key = encode("encodePreAuthTx", b);
    } else if (type === "signerKeyTypeHashX") {
      signerType = "sha256_hash";
      const b = payloadOf("hashX");
      if (b) key = encode("encodeSha256Hash", b);
    } else if (type === "signerKeyTypeEd25519SignedPayload") {
      signerType = "ed25519_signed_payload";
      const sp = xdrVal(keyObj, "ed25519SignedPayload");
      const ed = sp && xdrVal(sp, "ed25519");
      const payload = sp && xdrVal(sp, "payload");
      const edBytes = ed instanceof Uint8Array ? ed
        : ed && ed.value instanceof Uint8Array ? ed.value : null;
      const payloadBytes = payload instanceof Uint8Array ? payload
        : payload && payload.value instanceof Uint8Array ? payload.value : null;
      if (edBytes && payloadBytes && sdk && sdk.StrKey &&
          typeof sdk.StrKey.encodeSignedPayload === "function") {
        try { key = sdk.StrKey.encodeSignedPayload(
          Buffer.from(edBytes), Buffer.from(payloadBytes)); } catch { key = null; }
      }
    }
    if (!key || !signerType) return { malformedSigners: true };
    signers.push({ key, weight, type: signerType });
  }
  return { signers,
    thresholds: { low_threshold: bytes[1], med_threshold: bytes[2],
      high_threshold: bytes[3] } };
}

export class RpcProvider {
  // opts: { sdk, rpcServer, url, timeoutMs } — pass sdk (the
  // @stellar/stellar-sdk module) or a prebuilt rpc.Server-like object.
  constructor(network = "mainnet", opts = {}) {
    if (!RPC_NETWORKS[network] && !/^https:\/\//.test(network))
      throw new ProviderError("INVALID_NETWORK", `unknown network "${network}" (use mainnet, testnet, or an https RPC URL)`);
    this.kind = "rpc";
    this.network = network;
    this.base = opts.url || RPC_NETWORKS[network] || network.replace(/\/$/, "");
    this.sdk = opts.sdk || null;
    this.server = opts.rpcServer || null;
    if (!this.server && this.sdk && this.sdk.rpc && this.sdk.rpc.Server)
      this.server = new this.sdk.rpc.Server(this.base);
    this.capabilities = PROVIDER_CAPABILITIES.rpc;
    this.cacheTtlMs = opts.cacheTtlMs ?? 15000;
    // Same negative-cache rule as Horizon: not-found answers expire
    // sooner (default min(cacheTtlMs, 5s)) and carry provenance.
    this.negativeCacheTtlMs = opts.negativeCacheTtlMs
      ?? Math.min(this.cacheTtlMs, 5000);
    this.fetchFn = opts.fetchFn || null;
    this.timeoutMs = opts.timeoutMs || 10000;
    this.nowFn = opts.nowFn || (() => Date.now());
    this.cache = new Map(); // key -> { promise, expiresAt, cachedAtLedger }
    this.lastKnownLedgerSequence = null;
    this.lastKnownLedgerClosedAt = null;
    this.maxCacheEntries = clampInt(opts.maxCacheEntries, 2048, 1, 100000);
    // Breaker only (no retry): SDK error shapes vary by call, so
    // transient-vs-final cannot be classified as safely as HTTP
    // status codes; failing fast after repeated failures still
    // bounds upstream load. opts.circuitBreaker === false disables.
    this.breaker = createCircuitBreaker(opts.circuitBreaker === false ? false
      : { ...(opts.circuitBreaker || {}), nowFn: this.nowFn });
    this.stats = { requests: 0, cacheHits: 0, retries: 0, errors: 0,
      circuitOpenRejections: 0, dedupedInFlight: 0,
      negativeResponses: 0, negativeCacheHits: 0 };
  }
  clearCache() { this.cache.clear(); }
  statsSnapshot() { return { ...this.stats, cacheEntries: this.cache.size,
    circuitBreaker: this.breaker.snapshot() }; }
  resetStats() { this.stats = { requests: 0, cacheHits: 0, retries: 0, errors: 0,
    circuitOpenRejections: 0, dedupedInFlight: 0,
    negativeResponses: 0, negativeCacheHits: 0 }; }
  requireServer(capability) {
    if (!this.server) throw new ProviderError("CAPABILITY_UNAVAILABLE",
      `RPC ${capability} requires an injected @stellar/stellar-sdk (opts.sdk) or rpc.Server (opts.rpcServer); this module stays dependency-free`);
    return this.server;
  }
  cacheMeta(entry, { cached, dedupedInFlight = false } = {}) {
    const now = this.nowFn();
    return { cached, dedupedInFlight, negative: entry.negative === true,
      cacheAgeMs: cached && entry.settledAtMs != null
        ? Math.max(0, now - entry.settledAtMs) : 0,
      ttlMs: entry.negative ? this.negativeCacheTtlMs : this.cacheTtlMs,
      negativeCacheTtlMs: this.negativeCacheTtlMs,
      fetchedAt: entry.settledAtMs != null
        ? new Date(entry.settledAtMs).toISOString() : null,
      cachedAtLedger: entry.cachedAtLedger,
      cachedAtLedgerClosedAt: entry.cachedAtLedgerClosedAt,
      source: `Stellar RPC ${this.network} (${this.base})` };
  }
  async cached(key, fn, opts = {}) {
    return (await this.cachedWithMeta(key, fn, opts)).data;
  }
  async cachedWithMeta(key, fn, opts = {}) {
    const now = this.nowFn();
    const requestedLedger = parseLedgerSequence(opts.ledgerSequence);
    const effectiveLedger = requestedLedger ?? this.lastKnownLedgerSequence;
    const maxLag = Number.isSafeInteger(opts.maxCacheLedgerLag) && opts.maxCacheLedgerLag >= 0
      ? opts.maxCacheLedgerLag : 2;
    const hit = this.cache.get(key);
    const ledgerStale = hit && effectiveLedger !== null &&
      (hit.cachedAtLedger === null || Math.abs(effectiveLedger - hit.cachedAtLedger) > maxLag);
    if (!opts.fresh && hit && hit.expiresAt > now && !ledgerStale) {
      this.stats.cacheHits++; cacheTouch(this.cache, key);
      const data = await hit.promise;
      if (data === null) this.stats.negativeCacheHits++;
      return { data, ...this.cacheMeta(hit,
        { cached: !hit.pending, dedupedInFlight: hit.pending }) }; }
    if (hit && hit.pending) { this.stats.dedupedInFlight++;
      cacheTouch(this.cache, key);
      const data = await hit.promise;
      return { data, ...this.cacheMeta(hit, { cached: false, dedupedInFlight: true }) }; }
    if (!this.breaker.tryAcquire()) { this.stats.circuitOpenRejections++;
      throw new ProviderError("PROVIDER_UNAVAILABLE",
        `Stellar RPC circuit breaker open for ${key}: failing fast after repeated upstream failures; retry later`,
        null, { provider: "rpc", operation: key }); }
    this.stats.requests++;
    const entry = { promise: null, pending: true, expiresAt: now + this.cacheTtlMs,
      startedAtMs: now, settledAtMs: null, negative: false,
      cachedAtLedger: effectiveLedger,
      cachedAtLedgerClosedAt: effectiveLedger !== null && effectiveLedger === this.lastKnownLedgerSequence
        ? this.lastKnownLedgerClosedAt : parseClosedAt(opts.ledgerClosedAt) };
    const p = (async () => {
      let timer;
      try { return await Promise.race([fn(),
        new Promise((_, rej) => { timer = setTimeout(() =>
          rej(new ProviderError("PROVIDER_UNAVAILABLE",
            `Stellar RPC timeout after ${this.timeoutMs}ms for ${key}`,
            null, { provider: "rpc", operation: key })), this.timeoutMs); })]); }
      catch (e) { throw normalizeProviderError(e, { provider: "rpc", operation: key }); }
      finally { clearTimeout(timer); }
    })();
    entry.promise = p;
    p.then((data) => { entry.pending = false; entry.settledAtMs = this.nowFn();
        this.breaker.onSuccess();
        if (data === null) { entry.negative = true; this.stats.negativeResponses++;
          entry.expiresAt = Math.min(entry.expiresAt,
            entry.settledAtMs + this.negativeCacheTtlMs);
          if (this.negativeCacheTtlMs <= 0) {
            const cur = this.cache.get(key);
            if (cur === entry) this.cache.delete(key); } } },
      () => { entry.pending = false; entry.settledAtMs = this.nowFn();
        this.stats.errors++; this.breaker.onFailure(); });
    cacheSetBounded(this.cache, key, entry, this.maxCacheEntries);
    if (this.cacheTtlMs <= 0) p.then(() => { const cur = this.cache.get(key);
        if (cur === entry) this.cache.delete(key); },
      () => { const cur = this.cache.get(key);
        if (cur === entry) this.cache.delete(key); });
    if (key === "latestLedger") p.then((l) => {
      const seq = l ? parseLedgerSequence(l.sequence) : null;
      if (seq !== null) { this.lastKnownLedgerSequence = seq; entry.cachedAtLedger = seq; }
    }, () => {});
    p.catch(() => { const cur = this.cache.get(key); if (cur && cur.promise === p) this.cache.delete(key); });
    const data = await p;
    return { data, ...this.cacheMeta(entry, { cached: false }) };
  }
  async getLatestLedger(opts = {}) {
    const server = this.requireServer("getLatestLedger");
    return this.cached("latestLedger", async () => {
      const l = await server.getLatestLedger();
      if (!l || typeof l !== "object") return null;
      const sequence = parseLedgerSequence(l.sequence);
      if (sequence === null) return null;
      const closeTime = l.closeTime ?? l.close_time ?? null;
      const malformedFields = [];
      let closedAt = null;
      if (closeTime != null) {
        const secs = parseStroopsInt(closeTime, { positive: true });
        const date = secs === null ? null : new Date(secs * 1000);
        if (date && Number.isFinite(date.getTime())) closedAt = date.toISOString();
        else malformedFields.push("close_time");
      }
      let baseReserveInStroops = null;
      // Base reserve lives in the ledger header; parse it when the RPC
      // returns headerXdr and the SDK can decode it. Otherwise null —
      // insufficient data, never a guessed 0.5 XLM.
      if (l.headerXdr) {
        try {
          // SDK 17 returns a decoded LedgerHeader object; older/raw
          // shapes return a base64 string. Handle both, guess neither.
          const header = typeof l.headerXdr === "string"
            ? this.sdk.xdr.LedgerHeader.fromXDR(l.headerXdr, "base64")
            : l.headerXdr;
          const br = xdrVal(header, "baseReserve");
          if (br != null) {
            baseReserveInStroops = parseStroopsInt(br, { positive: true });
            if (baseReserveInStroops === null) malformedFields.push("base_reserve_in_stroops");
          }
        } catch { baseReserveInStroops = null; malformedFields.push("ledger_header"); }
      }
      this.lastKnownLedgerSequence = sequence;
      this.lastKnownLedgerClosedAt = closedAt;
      return { sequence, closedAt, baseReserveInStroops,
        ...(malformedFields.length ? { malformedFields } : {}) };
    }, opts);
  }
  latestLedger(opts) { return this.getLatestLedger(opts); }
  async getBaseReserveStroops() {
    const l = await this.getLatestLedger();
    return l ? parseStroopsInt(l.baseReserveInStroops, { positive: true }) : null;
  }
  async baseReserve() {
    const s = await this.getBaseReserveStroops();
    return s == null ? null : s / 1e7;
  }
  async getFeeEstimate(opts = {}) {
    const server = this.requireServer("getFeeStats");
    return this.cached("feeEstimate", async () => {
      const d = await server.getFeeStats();
      const inc = d && typeof d === "object" && !Array.isArray(d)
        ? (d.inclusionFee || d.inclusion_fee) : null;
      // Broken envelope = malformed, same rule as Horizon (see above):
      // RISKY consistently, never a silent recipient-only GO.
      if (!inc || typeof inc !== "object" || Array.isArray(inc))
        return validateFeeEstimate(undefined, undefined,
          `Stellar RPC ${this.network} getFeeStats inclusionFee (envelope malformed)`);
      return validateFeeEstimate(inc.mode, inc.p90,
        `Stellar RPC ${this.network} getFeeStats inclusionFee`);
    }, opts);
  }
  feeEstimate(opts) { return this.getFeeEstimate(opts); }
  // Normalized account. RPC cannot list all balances: pass
  // opts.asset {code, issuer} to include that trustline (the payment
  // being checked). Without it, balances contains native only and
  // `balancesComplete:false` says so explicitly.
  async getAccount(id, opts = {}) {
    return (await this.getAccountLookup(id, opts)).account;
  }
  // Same not-found provenance contract as HorizonProvider: a cached
  // RPC "Account not found" says cached:true with age + negative TTL.
  async getAccountLookup(id, opts = {}) {
    const server = this.requireServer("getAccountEntry");
    const assetKey = opts.asset ? `${opts.asset.code}:${opts.asset.issuer}` : "";
    const cacheKey = `account:${id}:${assetKey}`;
    const requested = parseLedgerSequence(opts.ledgerSequence) ?? this.lastKnownLedgerSequence;
    const { data: acct, ...meta } = await this.cachedWithMeta(cacheKey, async () => {
      let entry;
      try { entry = await server.getAccountEntry(id); }
      catch (e) {
        // SDK wraps ALL failures as "Account not found: <id>"; only that
        // exact shape is treated as absence, anything else is unavailable
        // (never a false op_no_destination from a transient RPC error).
        if (String(e && e.message) === `Account not found: ${id}`) return null;
        throw new ProviderError("PROVIDER_UNAVAILABLE", `RPC getAccountEntry failed for ${id}: ${e.message || e}`, e,
          { provider: "rpc", operation: "getAccountEntry" });
      }
      if (!entry || typeof entry !== "object")
        throw new ProviderError("PROVIDER_UNAVAILABLE", `RPC getAccountEntry returned no entry object for ${id}`);
      // Malformed entry fields are marked, never invented as 0/false:
      // core turns provider_data_malformed into RISKY/INSUFFICIENT_DATA.
      const malformed = [];
      const amt = (v, field) => {
        const b = toBig(v);
        if (b === null || b < 0n) { malformed.push(field); return null; }
        return fmtStroopsLocal(b);
      };
      const count = (v, field) => {
        const n = parseStroopsInt(v);
        if (n === null) { malformed.push(field); return v ?? null; }
        return n;
      };
      const nativeLiab = liabilitiesOf(entry);
      if (!nativeLiab) malformed.push("balances.native.liabilities");
      const balances = [{ asset_type: "native",
        balance: amt(xdrVal(entry, "balance"), "balances.native.balance"),
        buying_liabilities: nativeLiab ? amt(nativeLiab.buying, "balances.native.buying_liabilities") : null,
        selling_liabilities: nativeLiab ? amt(nativeLiab.selling, "balances.native.selling_liabilities") : null }];
      let balancesComplete = false;
      if (opts.asset && opts.asset.issuer) {
        balancesComplete = true; // complete for the checked asset
        try {
          const tl = await server.getTrustline(id, new this.sdk.Asset(opts.asset.code, opts.asset.issuer));
          if (tl) {
            const rawFlags = xdrVal(tl, "flags");
            const flags = parseStroopsInt(rawFlags);
            if (flags === null) malformed.push("trustline.flags");
            const liab = liabilitiesOf(tl);
            balances.push({ asset_type: String(opts.asset.code).length <= 4 ? "credit_alphanum4" : "credit_alphanum12",
              asset_code: opts.asset.code, asset_issuer: opts.asset.issuer,
              balance: amt(xdrVal(tl, "balance"), "trustline.balance"),
              limit: amt(xdrVal(tl, "limit"), "trustline.limit"),
              buying_liabilities: liab ? amt(liab.buying, "trustline.buying_liabilities") : null,
              selling_liabilities: liab ? amt(liab.selling, "trustline.selling_liabilities") : null,
              // TrustLineFlags: authorized=1, authorizedToMaintainLiabilities=2, clawbackEnabled=4.
              // Missing/garbage flags -> null (unknown), never authorized.
              is_authorized: flags === null ? null : (flags & 1) !== 0,
              is_authorized_to_maintain_liabilities: flags === null ? null : (flags & 2) !== 0,
              is_clawback_enabled: flags === null ? null : (flags & 4) !== 0 });
            if (!liab) malformed.push("trustline.liabilities");
          }
        } catch (e) {
          // No trustline entry = no trustline; balances stays native-only.
          if (!/^Trustline not found/i.test(String(e && e.message))) {
            throw new ProviderError("PROVIDER_UNAVAILABLE", `RPC getTrustline failed for ${id}: ${e.message || e}`, e,
              { provider: "rpc", operation: "getTrustline" });
          }
        }
      }
      const acctFlags = parseStroopsInt(xdrVal(entry, "flags"));
      if (acctFlags === null) malformed.push("flags");
      // AccountFlags: authRequired=1, authRevocable=2, authImmutable=4, authClawbackEnabled=8
      const data = {};
      const memoRequired = await this.readMemoRequired(id).catch(() => undefined);
      // Only a present data entry is represented: synthesizing a "0"
      // entry for an absent key would invent a subentry the account
      // does not have (core reads absence as not-required).
      if (memoRequired === true) data["config.memo_required"] = btoa("1");
      const signerFields = signerFieldsOf(entry, id, this.sdk);
      if (signerFields.malformedSigners) malformed.push("signers");
      const ext = xdrVal(entry, "ext");
      const v1 = ext ? xdrVal(ext, "v1") : null;
      const v2 = v1 ? xdrVal(v1, "ext") : null;
      const v2body = v2 ? xdrVal(v2, "v2") : null;
      return {
        id, account_id: id,
        sequence: String(xdrVal(entry, "seqNum") ?? ""),
        subentry_count: count(xdrVal(entry, "numSubEntries"), "subentry_count"),
        num_sponsoring: v2body ? count(xdrVal(v2body, "numSponsoring"), "num_sponsoring") : 0,
        num_sponsored: v2body ? count(xdrVal(v2body, "numSponsored"), "num_sponsored") : 0,
        home_domain: (() => { const hd = xdrVal(entry, "homeDomain");
          if (hd == null) return null;
          if (typeof hd === "string") return hd || null;
          if (hd.bytes instanceof Uint8Array) return new TextDecoder().decode(hd.bytes) || null;
          return String(hd) || null; })(),
        flags: acctFlags === null ? null
          : { auth_required: (acctFlags & 1) !== 0, auth_revocable: (acctFlags & 2) !== 0,
              auth_immutable: (acctFlags & 4) !== 0, auth_clawback_enabled: (acctFlags & 8) !== 0 },
        balances, balancesComplete, data,
        ...(signerFields.signers ? { signers: signerFields.signers } : {}),
        ...(signerFields.thresholds ? { thresholds: signerFields.thresholds } : {}),
        ...(memoRequired === undefined ? { memo_required_unavailable: true } : {}),
        ...(malformed.length ? { provider_data_malformed: [...new Set(malformed)] } : {}),
      };
    }, opts);
    if (!acct || typeof acct !== "object" || Array.isArray(acct))
      return { account: acct ?? null, notFound: acct == null, ...meta };
    const entry = this.cache.get(cacheKey);
    return { account: { ...acct,
        cached_at_ledger: entry ? entry.cachedAtLedger : requested,
        cached_at_ledger_closed_at: entry ? entry.cachedAtLedgerClosedAt : parseClosedAt(opts.ledgerClosedAt) },
      notFound: false, ...meta };
  }
  account(id, opts) { return this.getAccount(id, opts); }
  resolveFederationAddress(address, opts = {}) {
    return resolveFederationAddress(address,
      { ...(this.fetchFn ? { fetchFn: this.fetchFn } : {}),
        timeoutMs: this.timeoutMs, ...opts });
  }
  deriveSacContractId(asset, opts = {}) {
    return deriveSacContractId(opts.sdk || this.sdk, asset,
      resolveNetworkPassphrase(this.network, opts));
  }
  async readMemoRequired(id) {
    const server = this.server, SDK = this.sdk;
    if (!server || !SDK || !SDK.xdr || !server.getLedgerEntries) return undefined;
    const key = SDK.xdr.LedgerKey.data(new SDK.xdr.LedgerKeyData({
      accountId: SDK.Keypair.fromPublicKey(id).xdrAccountId(),
      dataName: "config.memo_required",
    }));
    const res = await server.getLedgerEntries(key);
    const entries = res && res.entries;
    if (!Array.isArray(entries)) return undefined;
    if (!entries.length) return false;
    const val = entries[0] && entries[0].val;
    const dataEntry = val && xdrVal(val, "data");
    const raw = dataEntry ? xdrVal(dataEntry, "dataValue") : null;
    if (raw == null) return undefined;
    // SEP-29 values are exactly "1" or "0". Anything else is malformed
    // data (undefined = unavailable), never "not required".
    const text = raw instanceof Uint8Array ? new TextDecoder().decode(raw)
      : raw.bytes instanceof Uint8Array ? new TextDecoder().decode(raw.bytes)
      : typeof raw === "string" ? raw : null;
    if (text === "1") return true;
    if (text === "0") return false;
    return undefined;
  }
  async getTransaction(hash) {
    const server = this.requireServer("getTransaction");
    // Cached like Horizon (NOT_FOUND under the negative TTL): parity
    // of both caching and error shape, not raw SDK throws.
    return this.cached(`transaction:${String(hash).toLowerCase()}`, async () => {
    const tx = await server.getTransaction(String(hash).toLowerCase());
    if (!tx || tx.status === "NOT_FOUND") return null;
    return { hash: String(hash).toLowerCase(),
      successful: tx.status === "SUCCESS" ? true : tx.status === "FAILED" ? false : null,
      ledger: parseLedgerSequence(tx.ledger),
      createdAt: (() => { const secs = parseStroopsInt(tx.createdAt, { positive: true });
        const d = secs === null ? null : new Date(secs * 1000);
        return d && Number.isFinite(d.getTime()) ? d.toISOString() : null; })(),
      feeChargedStroops: null, sourceAccount: null, operationCount: null, raw: tx };
    });
  }
  async getTransactionOperations() {
    throw new ProviderError("CAPABILITY_UNAVAILABLE",
      "Stellar RPC provider cannot list transaction operations in normalized form; use HorizonProvider for operation-level confirmation");
  }
  async listClaimableBalances() {
    throw new ProviderError("CAPABILITY_UNAVAILABLE",
      "Stellar RPC has no claimable-balance listing by sponsor/claimant; use HorizonProvider for claimable audit listing (RPC supports getClaimableBalance by id only)");
  }
  async getClaimableBalance(id) {
    const server = this.requireServer("getClaimableBalance");
    return this.cached(`claimable:${id}`, async () => {
      try { return await server.getClaimableBalance(id); }
      catch (e) {
        if (/not found/i.test(String(e && e.message))) return null;
        throw new ProviderError("PROVIDER_UNAVAILABLE", `RPC getClaimableBalance failed: ${e.message || e}`, e,
          { provider: "rpc", operation: "getClaimableBalance" });
      }
    });
  }
  async getAssetStats() {
    throw new ProviderError("CAPABILITY_UNAVAILABLE",
      "Stellar RPC has no asset holder statistics; use HorizonProvider for asset intelligence");
  }
  async listAssetsByCode() {
    throw new ProviderError("CAPABILITY_UNAVAILABLE",
      "Stellar RPC cannot enumerate issuers by asset code; use HorizonProvider for asset intelligence");
  }
  async findPaths() {
    throw new ProviderError("CAPABILITY_UNAVAILABLE",
      "Stellar RPC has no path-finding endpoint; use HorizonProvider for path payment quotes");
  }
  // Official SDK payment gatecheck, when the injected SDK provides it
  // (rpc.preflightPayment in current SDK docs; absent in 17.5.0).
  // Advisory cross-check only — never a substitute for our verdict.
  async preflightPayment(request) {
    const fn = this.sdk && this.sdk.rpc && this.sdk.rpc.preflightPayment;
    if (!fn) throw new ProviderError("CAPABILITY_UNAVAILABLE",
      "injected SDK does not expose rpc.preflightPayment (absent in @stellar/stellar-sdk 17.5.0)");
    try { return await fn(this.requireServer("preflightPayment"), request); }
    catch (e) { throw normalizeProviderError(e, { provider: "rpc", operation: "preflightPayment" }); }
  }
  describeSource() { return `Stellar RPC ${this.network} (${this.base})`; }
}

// Opt-in provider failover (rc.2): ordered read-only providers for the
// SAME network. Sticky: once the active provider fails with
// PROVIDER_UNAVAILABLE, later calls go to the next provider for a
// cooldown window instead of mixing two providers' ledger snapshots
// inside one verdict. CAPABILITY_UNAVAILABLE tries the next provider
// for that call only (e.g. RPC primary + Horizon for asset stats).
// Null results (404/not-found) are answers, never failover triggers.
// Not wired by default anywhere: hosts opt in explicitly, because a
// second provider is a second trust/latency decision.
export class FailoverProvider {
  constructor(providers, opts = {}) {
    if (!Array.isArray(providers) || providers.length < 2)
      throw new ProviderError("INVALID_NETWORK",
        "FailoverProvider requires at least two providers");
    this.providers = providers.map((p) => asProvider(p));
    this.network = this.providers[0].network;
    for (const p of this.providers)
      if (p.network !== this.network)
        throw new ProviderError("INVALID_NETWORK",
          `FailoverProvider providers must share one network (got ${this.network} and ${p.network})`);
    this.isFailover = true;
    // Provenance honesty: kind/base are LIVE getters naming whoever
    // last served a successful read (the primary before any read),
    // never frozen at the primary while a secondary serves the data.
    // lastServed + per-member served/failed counters feed
    // failoverSnapshot(), which core attaches to each verdict.
    this.lastServed = null;
    this.servedCounts = this.providers.map(() => 0);
    this.failedCounts = this.providers.map(() => 0);
    this.cooldownMs = Number.isFinite(opts.cooldownMs)
      ? Math.max(0, Math.floor(opts.cooldownMs)) : 30000;
    this.nowFn = opts.nowFn || (() => Date.now());
    this.activeIndex = 0;
    this.activeUntil = 0;
    this.stats = { failovers: 0, capabilityFallbacks: 0, calls: 0 };
    // Union of capabilities: a capability any member serves is served.
    const caps = {};
    for (const p of this.providers)
      for (const [k, v] of Object.entries(p.capabilities || {}))
        if (v) caps[k] = v;
    this.capabilities = Object.keys(caps).length ? caps : null;
  }
  get kind() {
    return this.lastServed ? this.lastServed.kind : this.providers[0].kind;
  }
  get base() {
    return this.lastServed ? this.lastServed.base : (this.providers[0].base || "");
  }
  memberSource(p) {
    return p.describeSource ? p.describeSource()
      : `${p.kind} ${p.network}${p.base ? ` (${p.base})` : ""}`;
  }
  describeSource() {
    const last = this.lastServed
      ? ` lastServed=${this.lastServed.index} (${this.lastServed.source})`
      : " lastServed=none";
    return `failover[${this.providers.map((p) => this.memberSource(p)).join(" -> ")}] active=${this.activeIndex}${last}`;
  }
  failoverSnapshot() {
    return { activeIndex: this.activeIndex,
      lastServed: this.lastServed ? { ...this.lastServed } : null,
      providers: this.providers.map((p, index) => ({ index, kind: p.kind,
        base: p.base || "", source: this.memberSource(p),
        servedCalls: this.servedCounts[index],
        failedCalls: this.failedCounts[index] })),
      failovers: this.stats.failovers,
      capabilityFallbacks: this.stats.capabilityFallbacks };
  }
  clearCache() { for (const p of this.providers) p.clearCache?.(); }
  statsSnapshot() { return { ...this.stats, activeIndex: this.activeIndex,
    providers: this.providers.map((p) => p.statsSnapshot ? p.statsSnapshot() : null) }; }
  async call(method, ...args) {
    this.stats.calls++;
    if (this.activeIndex > 0 && this.nowFn() >= this.activeUntil)
      this.activeIndex = 0; // cooldown over: probe the primary again
    let lastErr = null;
    for (let i = this.activeIndex; i < this.providers.length; i++) {
      const provider = this.providers[i];
      if (typeof provider[method] !== "function") {
        lastErr = new ProviderError("CAPABILITY_UNAVAILABLE",
          `provider ${provider.kind} has no ${method}`);
        this.stats.capabilityFallbacks++;
        continue;
      }
      try {
        const result = await provider[method](...args);
        this.servedCounts[i]++;
        this.lastServed = { index: i, kind: provider.kind,
          base: provider.base || "", source: this.memberSource(provider),
          method, at: new Date(this.nowFn()).toISOString() };
        return result;
      } catch (e) {
        this.failedCounts[i]++;
        lastErr = e;
        // Deterministic rejection (retryable:false, e.g. Horizon
        // 4xx) cannot be fixed by another provider: surface it.
        if (e && e.code === "PROVIDER_UNAVAILABLE" && e.retryable !== false
            && i + 1 < this.providers.length) {
          this.stats.failovers++;
          this.activeIndex = i + 1;
          this.activeUntil = this.nowFn() + this.cooldownMs;
          continue;
        }
        if (e && e.code === "CAPABILITY_UNAVAILABLE" && i + 1 < this.providers.length) {
          this.stats.capabilityFallbacks++;
          continue;
        }
        throw e;
      }
    }
    throw lastErr || new ProviderError("PROVIDER_UNAVAILABLE", "all failover providers unavailable");
  }
  getAccount(id, opts) { return this.call("getAccount", id, opts); }
  async getAccountLookup(id, opts) {
    try { return await this.call("getAccountLookup", id, opts); }
    catch (e) {
      // No member exposes cache provenance: fall back to getAccount
      // through the same failover chain and say provenance is unknown
      // (mirrors the legacy-client adapter), instead of failing every
      // verdict for a provenance nicety.
      if (!e || e.code !== "CAPABILITY_UNAVAILABLE") throw e;
      const account = await this.call("getAccount", id, opts);
      return { account: account ?? null, notFound: account == null,
        cached: null, dedupedInFlight: null, negative: account == null,
        cacheAgeMs: null, ttlMs: null, negativeCacheTtlMs: null,
        fetchedAt: null,
        cachedAtLedger: parseLedgerSequence(opts && opts.ledgerSequence),
        cachedAtLedgerClosedAt: parseClosedAt(opts && opts.ledgerClosedAt),
        source: `${this.describeSource()}; cache provenance not exposed` };
    }
  }
  resolveFederationAddress(address, opts) {
    return this.call("resolveFederationAddress", address, opts); }
  deriveSacContractId(asset, opts) {
    return this.call("deriveSacContractId", asset, opts); }
  account(id, opts) { return this.getAccount(id, opts); }
  getLatestLedger(opts) { return this.call("getLatestLedger", opts); }
  latestLedger(opts) { return this.getLatestLedger(opts); }
  getBaseReserveStroops() { return this.call("getBaseReserveStroops"); }
  async baseReserve() { const s = await this.getBaseReserveStroops();
    return s == null ? null : s / 1e7; }
  getFeeEstimate(opts) { return this.call("getFeeEstimate", opts); }
  feeEstimate(opts) { return this.getFeeEstimate(opts); }
  getTransaction(hash) { return this.call("getTransaction", hash); }
  getTransactionOperations(hash) { return this.call("getTransactionOperations", hash); }
  listClaimableBalances(q) { return this.call("listClaimableBalances", q); }
  getClaimableBalance(id) { return this.call("getClaimableBalance", id); }
  getAssetStats(code, issuer) { return this.call("getAssetStats", code, issuer); }
  listAssetsByCode(code, limit) { return this.call("listAssetsByCode", code, limit); }
  findPaths(query, opts) { return this.call("findPaths", query, opts); }
}

export function createProvider(opts = {}) {
  const kind = opts.kind || opts.provider || "horizon";
  if (kind === "horizon") return new HorizonProvider(opts.network || "mainnet", opts.fetchFn, opts);
  if (kind === "rpc") return new RpcProvider(opts.network || "mainnet", opts);
  throw new ProviderError("INVALID_NETWORK", `unknown provider kind "${kind}" (use horizon or rpc)`);
}

// Adapt a legacy client (pre-P0 HorizonClient shape, or a test/benchmark
// mock with account/baseReserve/feeEstimate/latestLedger) to the
// provider interface. Legacy mocks that return a numeric baseReserve are
// taken at their word; a null/undefined return means unavailable.
export function asProvider(client) {
  if (!client) throw new ProviderError("INVALID_NETWORK", "a ledger provider/client is required");
  if (client instanceof HorizonProvider || client instanceof RpcProvider || client instanceof FailoverProvider) return client;
  if (typeof client.getAccount === "function" && typeof client.getLatestLedger === "function") return client;
  const legacy = client;
  // Ledger tag per account read, so a legacy client with its own cache
  // is told to bypass it (fresh:true) once the ledger has moved >2
  // past the read a verdict would otherwise reuse.
  const accountLedgerTags = new Map();
  const legacyGetAccount = (id, opts = {}) => {
    const key = `${id}:${opts.asset ? `${opts.asset.code}:${opts.asset.issuer}` : ""}`;
    const requested = parseLedgerSequence(opts.ledgerSequence);
    const maxLag = Number.isSafeInteger(opts.maxCacheLedgerLag) && opts.maxCacheLedgerLag >= 0
      ? opts.maxCacheLedgerLag : 2;
    const tagged = accountLedgerTags.get(key);
    const stale = requested !== null && tagged !== undefined &&
      (tagged === null || Math.abs(requested - tagged) > maxLag);
    if (requested !== null && (tagged === undefined || stale))
      accountLedgerTags.set(key, requested);
    return Promise.resolve(legacy.account(id, stale ? { ...opts, fresh: true } : opts))
      .then((acct) => acct && typeof acct === "object" && !Array.isArray(acct)
        ? { ...acct, cached_at_ledger: requested,
            cached_at_ledger_closed_at: parseClosedAt(opts.ledgerClosedAt) }
        : acct);
  };
  return {
    kind: legacy.kind || "legacy",
    network: legacy.network || "mainnet",
    base: legacy.base || "",
    capabilities: null,
    clearCache: () => legacy.clearCache && legacy.clearCache(),
    describeSource: () => legacy.describeSource ? legacy.describeSource()
      : `Horizon ${legacy.network || "mainnet"}${legacy.base ? ` (${legacy.base})` : ""}`,
    getAccount: legacyGetAccount,
    account: legacyGetAccount,
    // Legacy clients expose no cache provenance: say so explicitly
    // (cached/ttl unknown = null) instead of inventing a fresh read.
    getAccountLookup: async (id, opts = {}) => {
      if (legacy.getAccountLookup) return legacy.getAccountLookup(id, opts);
      const account = await legacyGetAccount(id, opts);
      return { account: account ?? null, notFound: account == null,
        cached: null, dedupedInFlight: null, negative: account == null,
        cacheAgeMs: null, ttlMs: null, negativeCacheTtlMs: null,
        fetchedAt: null,
        cachedAtLedger: parseLedgerSequence(opts.ledgerSequence),
        cachedAtLedgerClosedAt: parseClosedAt(opts.ledgerClosedAt),
        source: `legacy client (${legacy.network || "mainnet"}); cache provenance not exposed` };
    },
    resolveFederationAddress: (address, opts = {}) =>
      legacy.resolveFederationAddress ? legacy.resolveFederationAddress(address, opts)
        : resolveFederationAddress(address, opts),
    deriveSacContractId: (asset, opts = {}) =>
      deriveSacContractId(opts.sdk, asset,
        resolveNetworkPassphrase(legacy.network || "mainnet", opts)),
    getLatestLedger: async (opts) => {
      if (!legacy.latestLedger) return null;
      const l = await legacy.latestLedger(opts);
      // Pass malformed records through untouched: core's freshness
      // assessment flags them INSUFFICIENT_DATA. Swallowing them into
      // null here would lose the sequence/malformed distinction.
      if (!l || typeof l !== "object") return null;
      return l;
    },
    latestLedger: function (opts) { return this.getLatestLedger(opts); },
    getBaseReserveStroops: async () => {
      // Invalid values (negative/zero/garbage) are passed through as
      // the malformed signal core flags RISKY; they are never consumed
      // as a reserve. null/undefined means unavailable.
      if (legacy.getBaseReserveStroops) return legacy.getBaseReserveStroops();
      if (!legacy.baseReserve) return null;
      const v = await legacy.baseReserve();
      if (v == null) return null;
      // Strict raw-value contract: a text reserve, or one with more
      // than 7 decimal places (not an integer number of stroops),
      // is passed through as the malformed signal — never coerced
      // or rounded into a plausible reserve.
      if (typeof v !== "number" || !Number.isFinite(v)) return v;
      const stroops = v * 1e7;
      return Math.abs(stroops - Math.round(stroops)) > 1e-4
        ? stroops : Math.round(stroops);
    },
    baseReserve: async function () {
      const s = await this.getBaseReserveStroops();
      return typeof s === "number" && Number.isInteger(s) ? s / 1e7 : null;
    },
    getFeeEstimate: (opts) => legacy.feeEstimate ? legacy.feeEstimate(opts) : null,
    feeEstimate: function (opts) { return this.getFeeEstimate(opts); },
    getTransaction: async (hash) => {
      if (legacy.getTransaction) return legacy.getTransaction(hash);
      if (!legacy.get) throw new ProviderError("CAPABILITY_UNAVAILABLE", "legacy client cannot read transactions");
      const tx = await legacy.get(`/transactions/${encodeURIComponent(String(hash).toLowerCase())}`);
      if (!tx) return null;
      return { hash: tx.hash || String(hash).toLowerCase(), successful: tx.successful,
        ledger: tx.ledger ?? null, createdAt: tx.created_at ?? null,
        feeChargedStroops: tx.fee_charged ?? null, sourceAccount: tx.source_account ?? null,
        operationCount: tx.operation_count ?? null, raw: tx };
    },
    getTransactionOperations: async (hash) => {
      if (legacy.getTransactionOperations) {
        const ops = await legacy.getTransactionOperations(hash);
        // Unknown completeness is explicit (truncated: null), never
        // silently presented as a complete operation list.
        return Array.isArray(ops) && ops.truncated === undefined
          ? attachPagination([...ops], { truncated: null,
              truncationReason: "legacy_client_did_not_report", limit: null, pagesFetched: null })
          : ops;
      }
      if (!legacy.get) return null;
      const h = encodeURIComponent(String(hash).toLowerCase());
      const first = await legacy.get(`/transactions/${h}/operations?limit=100`);
      if (first === null) return null;
      const { records, ...meta } = await paginatePages(
        (path) => legacy.get(path), `/transactions/${h}/operations?limit=100`,
        `/transactions/${h}/operations`, { limit: 1000, pageSize: 100 });
      const ops = records.filter((op) => op && typeof op === "object")
        .map((op) => ({ type: op.type, sourceAccount: op.source_account || null,
          destination: op.to || op.account || op.into || null,
          assetCode: op.asset_type === "native" ? "XLM" : (op.asset_code || null),
          assetIssuer: op.asset_issuer || "", amount: op.amount || op.starting_balance || null, raw: op }));
      return attachPagination(ops, meta);
    },
    listClaimableBalances: async (q) => {
      if (legacy.listClaimableBalances) {
        const r = await legacy.listClaimableBalances(q);
        if (r && Array.isArray(r.records) && r.truncated === undefined)
          return { ...r, truncated: null, truncationReason: "legacy_client_did_not_report",
            returnedCount: r.records.length, limit: q?.limit ?? null, pagesFetched: null };
        return r;
      }
      throw new ProviderError("CAPABILITY_UNAVAILABLE", "legacy client cannot list claimable balances");
    },
    getClaimableBalance: async (id) => {
      if (legacy.getClaimableBalance) return legacy.getClaimableBalance(id);
      if (!legacy.get) throw new ProviderError("CAPABILITY_UNAVAILABLE",
        "legacy client cannot read claimable balances by id");
      return legacy.get(`/claimable_balances/${encodeURIComponent(String(id))}`);
    },
    getAssetStats: async (code, issuer) => {
      if (legacy.getAssetStats) return legacy.getAssetStats(code, issuer);
      if (!legacy.get) return null;
      const d = await legacy.get(`/assets?asset_code=${encodeURIComponent(code)}&asset_issuer=${encodeURIComponent(issuer)}`);
      if (d === null) return null;
      const recs = pageRecords(d);
      if (recs === null) throw new ProviderError("PROVIDER_UNAVAILABLE",
        `legacy client returned a malformed /assets page for ${code}:${issuer}`,
        null, { provider: "horizon", operation: "GET /assets" });
      return recs[0] || null;
    },
    listAssetsByCode: async (code, limit = 200) => {
      if (legacy.listAssetsByCode) {
        const recs = await legacy.listAssetsByCode(code, limit);
        return Array.isArray(recs) && recs.truncated === undefined
          ? attachPagination([...recs], { truncated: null,
              truncationReason: "legacy_client_did_not_report", limit, pagesFetched: null })
          : recs;
      }
      if (!legacy.get) return attachPagination([], { truncated: null,
        truncationReason: "legacy_client_cannot_list_assets", limit, pagesFetched: 0 });
      limit = Math.min(1000, Math.max(1, Math.floor(Number(limit)) || 200));
      const pageSize = Math.min(200, limit);
      const { records, ...meta } = await paginatePages(
        (path) => legacy.get(path),
        `/assets?asset_code=${encodeURIComponent(code)}&limit=${pageSize}`,
        "/assets", { limit, pageSize });
      return attachPagination(records, meta);
    },
    findPaths: async (query) => {
      if (legacy.findPaths) return legacy.findPaths(query);
      if (!legacy.get) throw new ProviderError("CAPABILITY_UNAVAILABLE",
        "legacy client cannot find payment paths");
      const d = await legacy.get(buildPathsPath(query));
      if (d === null) return null;
      const recs = pageRecords(d);
      if (recs === null) throw new ProviderError("PROVIDER_UNAVAILABLE",
        "legacy client returned a malformed /paths page",
        null, { provider: "horizon", operation: "GET /paths" });
      return recs;
    },
    get: legacy.get ? legacy.get.bind(legacy) : undefined,
  };
}
