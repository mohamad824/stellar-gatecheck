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

export class ProviderError extends Error {
  constructor(code, message, cause) {
    super(message);
    this.name = "ProviderError";
    this.code = code; // PROVIDER_UNAVAILABLE | CAPABILITY_UNAVAILABLE | INVALID_NETWORK
    if (cause) this.cause = cause;
  }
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
export function parseClosedAt(v) {
  if (v instanceof Date) return Number.isFinite(v.getTime()) ? v.toISOString() : null;
  if (typeof v !== "string" || !v.trim()) return null;
  return Number.isFinite(Date.parse(v)) ? v : null;
}
// Fee estimate validation shared by Horizon/RPC: present-but-invalid
// (negative, fractional, garbage, p90 < mode) is MALFORMED, distinct
// from absent/unavailable — core downgrades malformed to RISKY even
// for recipient-only verdicts that do not depend on the fee.
export function validateFeeEstimate(modeRaw, p90Raw, source) {
  const mode = parseStroopsInt(modeRaw), p90 = parseStroopsInt(p90Raw);
  if (mode === null || p90 === null || p90 < mode || mode < 100) // protocol min fee 100 stroops/op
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
      circuitOpenRejections: 0, dedupedInFlight: 0 };
  }
  clearCache() { this.cache.clear(); }
  statsSnapshot() { return { ...this.stats, cacheEntries: this.cache.size,
    circuitBreaker: this.breaker.snapshot() }; }
  resetStats() { this.stats = { requests: 0, cacheHits: 0, retries: 0, errors: 0,
    circuitOpenRejections: 0, dedupedInFlight: 0 }; }
  async get(path, opts = {}) {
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
      this.stats.cacheHits++; cacheTouch(this.cache, path); return hit.promise; }
    // In-flight dedupe: an identical read already on the wire returns
    // data fetched now, so even a fresh caller joins it instead of
    // amplifying upstream load. Its ledger tag stays the older one,
    // so the freshness gate can still downgrade — never upgrade.
    if (hit && hit.pending) { this.stats.dedupedInFlight++;
      cacheTouch(this.cache, path); return hit.promise; }
    if (!this.breaker.tryAcquire()) { this.stats.circuitOpenRejections++;
      throw new ProviderError("PROVIDER_UNAVAILABLE",
        `Horizon circuit breaker open for ${path}: failing fast after repeated upstream failures; retry later`); }
    const entry = { promise: null, pending: true, expiresAt: now + this.cacheTtlMs,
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
            lastErr = new Error(`Horizon ${res.status} for ${path}`);
            retryAfterMs = parseRetryAfterMs(
              res.headers && typeof res.headers.get === "function"
                ? res.headers.get("retry-after") : null, this.nowFn());
          } else if (!res.ok) { clearTimeout(timer);
            throw new ProviderError("PROVIDER_ERROR", `Horizon ${res.status} for ${path}`); }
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
          if (/^Horizon 4/.test(e.message)) { this.breaker.onSuccess(); throw e; }
          clearTimeout(timer);
          lastErr = e.name === "AbortError" ? new Error(`Horizon timeout after ${this.timeoutMs}ms for ${path}`) : e;
        }
        if (attempt < this.maxRetries)
          await this.sleepFn(computeRetryDelayMs(attempt,
            { baseMs: this.retryBaseMs, maxDelayMs: this.maxRetryDelayMs,
              retryAfterMs, randomFn: this.randomFn }));
      }
      this.stats.errors++; this.breaker.onFailure();
      throw new ProviderError("PROVIDER_UNAVAILABLE",
        (lastErr && lastErr.message) || `Horizon unavailable for ${path} after retries`, lastErr);
    })();
    entry.promise = p;
    p.then(() => { entry.pending = false; }, () => { entry.pending = false; });
    if (this.cacheTtlMs > 0) cacheSetBounded(this.cache, path, entry, this.maxCacheEntries);
    else { // TTL disabled: still register in-flight for dedupe, drop on settle
      cacheSetBounded(this.cache, path, entry, this.maxCacheEntries);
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
    return p;
  }
  // Normalized account record or null (404). Throws ProviderError when
  // the read itself failed — callers must not treat that as "not found".
  // opts.ledgerSequence tags/judges the cache entry (see constructor).
  async getAccount(id, opts = {}) {
    const path = `/accounts/${encodeURIComponent(id)}`;
    const requested = parseLedgerSequence(opts.ledgerSequence) ?? this.lastKnownLedgerSequence;
    const acct = await this.get(path, opts);
    if (!acct || typeof acct !== "object" || Array.isArray(acct)) return acct;
    // Annotate (on a copy) the ledger this account state was read at,
    // so provenance never claims a newer ledger than the account read.
    const entry = this.cache.get(path);
    return { ...acct,
      cached_at_ledger: entry ? entry.cachedAtLedger : requested,
      cached_at_ledger_closed_at: entry ? entry.cachedAtLedgerClosedAt : parseClosedAt(opts.ledgerClosedAt) };
  }
  account(id, opts) { return this.getAccount(id, opts); } // legacy alias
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
    const fc = d && typeof d === "object" ? d.fee_charged : null;
    if (!fc || typeof fc !== "object") return null;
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
  async getTransactionOperations(hash) {
    const d = await this.get(`/transactions/${encodeURIComponent(String(hash).toLowerCase())}/operations?limit=100`);
    const recs = d && d._embedded && d._embedded.records;
    if (!Array.isArray(recs)) return null;
    return recs.map((op) => ({ type: op.type, sourceAccount: op.source_account || null,
      destination: op.to || op.account || op.into || null,
      assetCode: op.asset_type === "native" ? "XLM" : (op.asset_code || null),
      assetIssuer: op.asset_issuer || "", amount: op.amount || op.starting_balance || null,
      raw: op }));
  }
  async listClaimableBalances({ sponsor = "", claimant = "", limit = 200 } = {}) {
    const records = [];
    limit = Math.min(1000, Math.max(1, Math.floor(Number(limit)) || 200));
    let path = `/claimable_balances?limit=200&order=asc${sponsor ? `&sponsor=${encodeURIComponent(sponsor)}` : ""}${claimant ? `&claimant=${encodeURIComponent(claimant)}` : ""}`;
    while (path && records.length <= limit) {
      const page = await this.get(path);
      const recs = (page && page._embedded && page._embedded.records) || [];
      records.push(...recs);
      const next = page && page._links && page._links.next && page._links.next.href;
      path = next && recs.length ? next.replace(/^https?:\/\/[^/]+/, "") : null;
      if (path && !path.startsWith("/claimable_balances")) path = null;
    }
    return { records: records.slice(0, limit), truncated: records.length > limit };
  }
  async getAssetStats(code, issuer) {
    const d = await this.get(`/assets?asset_code=${encodeURIComponent(code)}&asset_issuer=${encodeURIComponent(issuer)}`);
    return (d && d._embedded && d._embedded.records[0]) || null;
  }
  async listAssetsByCode(code, limit = 200) {
    const d = await this.get(`/assets?asset_code=${encodeURIComponent(code)}&limit=${limit}`);
    return (d && d._embedded && d._embedded.records) || [];
  }
  describeSource() { return `Horizon ${this.network} (${this.base})`; }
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
      circuitOpenRejections: 0, dedupedInFlight: 0 };
  }
  clearCache() { this.cache.clear(); }
  statsSnapshot() { return { ...this.stats, cacheEntries: this.cache.size,
    circuitBreaker: this.breaker.snapshot() }; }
  resetStats() { this.stats = { requests: 0, cacheHits: 0, retries: 0, errors: 0,
    circuitOpenRejections: 0, dedupedInFlight: 0 }; }
  requireServer(capability) {
    if (!this.server) throw new ProviderError("CAPABILITY_UNAVAILABLE",
      `RPC ${capability} requires an injected @stellar/stellar-sdk (opts.sdk) or rpc.Server (opts.rpcServer); this module stays dependency-free`);
    return this.server;
  }
  async cached(key, fn, opts = {}) {
    const now = this.nowFn();
    const requestedLedger = parseLedgerSequence(opts.ledgerSequence);
    const effectiveLedger = requestedLedger ?? this.lastKnownLedgerSequence;
    const maxLag = Number.isSafeInteger(opts.maxCacheLedgerLag) && opts.maxCacheLedgerLag >= 0
      ? opts.maxCacheLedgerLag : 2;
    const hit = this.cache.get(key);
    const ledgerStale = hit && effectiveLedger !== null &&
      (hit.cachedAtLedger === null || Math.abs(effectiveLedger - hit.cachedAtLedger) > maxLag);
    if (!opts.fresh && hit && hit.expiresAt > now && !ledgerStale) {
      this.stats.cacheHits++; cacheTouch(this.cache, key); return hit.promise; }
    if (hit && hit.pending) { this.stats.dedupedInFlight++;
      cacheTouch(this.cache, key); return hit.promise; }
    if (!this.breaker.tryAcquire()) { this.stats.circuitOpenRejections++;
      throw new ProviderError("PROVIDER_UNAVAILABLE",
        `Stellar RPC circuit breaker open for ${key}: failing fast after repeated upstream failures; retry later`); }
    this.stats.requests++;
    const entry = { promise: null, pending: true, expiresAt: now + this.cacheTtlMs,
      cachedAtLedger: effectiveLedger,
      cachedAtLedgerClosedAt: effectiveLedger !== null && effectiveLedger === this.lastKnownLedgerSequence
        ? this.lastKnownLedgerClosedAt : parseClosedAt(opts.ledgerClosedAt) };
    const p = (async () => {
      let timer;
      try { return await Promise.race([fn(),
        new Promise((_, rej) => { timer = setTimeout(() =>
          rej(new ProviderError("PROVIDER_UNAVAILABLE",
            `Stellar RPC timeout after ${this.timeoutMs}ms for ${key}`)), this.timeoutMs); })]); }
      finally { clearTimeout(timer); }
    })();
    entry.promise = p;
    p.then(() => { entry.pending = false; this.breaker.onSuccess(); },
      () => { entry.pending = false; this.breaker.onFailure(); });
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
    return p;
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
      const inc = d && typeof d === "object" ? (d.inclusionFee || d.inclusion_fee) : null;
      if (!inc || typeof inc !== "object") return null;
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
    const server = this.requireServer("getAccountEntry");
    const assetKey = opts.asset ? `${opts.asset.code}:${opts.asset.issuer}` : "";
    const cacheKey = `account:${id}:${assetKey}`;
    const requested = parseLedgerSequence(opts.ledgerSequence) ?? this.lastKnownLedgerSequence;
    const acct = await this.cached(cacheKey, async () => {
      let entry;
      try { entry = await server.getAccountEntry(id); }
      catch (e) {
        // SDK wraps ALL failures as "Account not found: <id>"; only that
        // exact shape is treated as absence, anything else is unavailable
        // (never a false op_no_destination from a transient RPC error).
        if (String(e && e.message) === `Account not found: ${id}`) return null;
        this.stats.errors++;
        throw new ProviderError("PROVIDER_UNAVAILABLE", `RPC getAccountEntry failed for ${id}: ${e.message || e}`, e);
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
            this.stats.errors++;
            throw new ProviderError("PROVIDER_UNAVAILABLE", `RPC getTrustline failed for ${id}: ${e.message || e}`, e);
          }
        }
      }
      const acctFlags = parseStroopsInt(xdrVal(entry, "flags"));
      if (acctFlags === null) malformed.push("flags");
      // AccountFlags: authRequired=1, authRevocable=2, authImmutable=4, authClawbackEnabled=8
      const data = {};
      const memoRequired = await this.readMemoRequired(id).catch(() => undefined);
      if (memoRequired !== undefined) data["config.memo_required"] = memoRequired ? btoa("1") : btoa("0");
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
        ...(memoRequired === undefined ? { memo_required_unavailable: true } : {}),
        ...(malformed.length ? { provider_data_malformed: [...new Set(malformed)] } : {}),
      };
    }, opts);
    if (!acct || typeof acct !== "object" || Array.isArray(acct)) return acct;
    const entry = this.cache.get(cacheKey);
    return { ...acct,
      cached_at_ledger: entry ? entry.cachedAtLedger : requested,
      cached_at_ledger_closed_at: entry ? entry.cachedAtLedgerClosedAt : parseClosedAt(opts.ledgerClosedAt) };
  }
  account(id, opts) { return this.getAccount(id, opts); }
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
    const tx = await server.getTransaction(String(hash).toLowerCase());
    if (!tx || tx.status === "NOT_FOUND") return null;
    return { hash: String(hash).toLowerCase(),
      successful: tx.status === "SUCCESS" ? true : tx.status === "FAILED" ? false : null,
      ledger: parseLedgerSequence(tx.ledger),
      createdAt: (() => { const secs = parseStroopsInt(tx.createdAt, { positive: true });
        const d = secs === null ? null : new Date(secs * 1000);
        return d && Number.isFinite(d.getTime()) ? d.toISOString() : null; })(),
      feeChargedStroops: null, sourceAccount: null, operationCount: null, raw: tx };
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
    try { return await server.getClaimableBalance(id); }
    catch (e) {
      if (/not found/i.test(String(e && e.message))) return null;
      this.stats.errors++;
      throw new ProviderError("PROVIDER_UNAVAILABLE", `RPC getClaimableBalance failed: ${e.message || e}`, e);
    }
  }
  async getAssetStats() {
    throw new ProviderError("CAPABILITY_UNAVAILABLE",
      "Stellar RPC has no asset holder statistics; use HorizonProvider for asset intelligence");
  }
  async listAssetsByCode() {
    throw new ProviderError("CAPABILITY_UNAVAILABLE",
      "Stellar RPC cannot enumerate issuers by asset code; use HorizonProvider for asset intelligence");
  }
  // Official SDK payment preflight, when the injected SDK provides it
  // (rpc.preflightPayment in current SDK docs; absent in 17.5.0).
  // Advisory cross-check only — never a substitute for our verdict.
  async preflightPayment(request) {
    const fn = this.sdk && this.sdk.rpc && this.sdk.rpc.preflightPayment;
    if (!fn) throw new ProviderError("CAPABILITY_UNAVAILABLE",
      "injected SDK does not expose rpc.preflightPayment (absent in @stellar/stellar-sdk 17.5.0)");
    return fn(this.requireServer("preflightPayment"), request);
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
    this.kind = this.providers[0].kind;
    this.base = this.providers[0].base || "";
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
  describeSource() {
    return `failover[${this.providers.map((p) => p.describeSource()).join(" -> ")}] active=${this.activeIndex}`;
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
      try { return await provider[method](...args); }
      catch (e) {
        lastErr = e;
        if (e && e.code === "PROVIDER_UNAVAILABLE" && i + 1 < this.providers.length) {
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
      const n = Number(v);
      return Number.isFinite(n) ? Math.round(n * 1e7) : v;
    },
    baseReserve: async function () {
      const s = await this.getBaseReserveStroops();
      return s == null ? null : s / 1e7;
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
      if (legacy.getTransactionOperations) return legacy.getTransactionOperations(hash);
      if (!legacy.get) return null;
      const d = await legacy.get(`/transactions/${encodeURIComponent(String(hash).toLowerCase())}/operations?limit=100`);
      const recs = d && d._embedded && d._embedded.records;
      if (!Array.isArray(recs)) return null;
      return recs.filter((op) => op && typeof op === "object").map((op) => ({ type: op.type, sourceAccount: op.source_account || null,
        destination: op.to || op.account || op.into || null,
        assetCode: op.asset_type === "native" ? "XLM" : (op.asset_code || null),
        assetIssuer: op.asset_issuer || "", amount: op.amount || op.starting_balance || null, raw: op }));
    },
    listClaimableBalances: async (q) => {
      if (legacy.listClaimableBalances) return legacy.listClaimableBalances(q);
      throw new ProviderError("CAPABILITY_UNAVAILABLE", "legacy client cannot list claimable balances");
    },
    getAssetStats: async (code, issuer) => {
      if (legacy.getAssetStats) return legacy.getAssetStats(code, issuer);
      if (!legacy.get) return null;
      const d = await legacy.get(`/assets?asset_code=${encodeURIComponent(code)}&asset_issuer=${encodeURIComponent(issuer)}`);
      return (d && d._embedded && d._embedded.records[0]) || null;
    },
    listAssetsByCode: async (code, limit = 200) => {
      if (legacy.listAssetsByCode) return legacy.listAssetsByCode(code, limit);
      if (!legacy.get) return [];
      const d = await legacy.get(`/assets?asset_code=${encodeURIComponent(code)}&limit=${limit}`);
      return (d && d._embedded && d._embedded.records) || [];
    },
    get: legacy.get ? legacy.get.bind(legacy) : undefined,
  };
}
