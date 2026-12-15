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
export function assessFreshness(ledger, checkedAt, opts = {}) {
  const maxAgeSeconds = opts.maxAgeSeconds ?? 60;
  if (!ledger || ledger.sequence == null || !ledger.closedAt)
    return { state: UNCERTAINTY.INSUFFICIENT_DATA, ageSeconds: null, maxAgeSeconds,
      reason: "latest ledger sequence/close time could not be read" };
  const ageMs = Date.parse(checkedAt) - Date.parse(ledger.closedAt);
  if (!Number.isFinite(ageMs))
    return { state: UNCERTAINTY.INSUFFICIENT_DATA, ageSeconds: null, maxAgeSeconds,
      reason: "ledger close time is unparseable" };
  const ageSeconds = Math.round(ageMs / 1000);
  // Small negative ages are clock skew between provider and caller.
  if (ageSeconds > maxAgeSeconds)
    return { state: UNCERTAINTY.STALE, ageSeconds, maxAgeSeconds,
      reason: `latest ledger closed ${ageSeconds}s before the check (limit ${maxAgeSeconds}s); provider may be lagging` };
  return { state: UNCERTAINTY.FRESH, ageSeconds, maxAgeSeconds, reason: null };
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
    this.cache = new Map(); // path -> { promise, expiresAt }
    this.capabilities = PROVIDER_CAPABILITIES.horizon;
    // P3 metrics: real request counts (network fetches, cache hits,
    // retries, errors) for benchmark throughput/request reporting.
    this.stats = { requests: 0, cacheHits: 0, retries: 0, errors: 0 };
  }
  clearCache() { this.cache.clear(); }
  statsSnapshot() { return { ...this.stats }; }
  resetStats() { this.stats = { requests: 0, cacheHits: 0, retries: 0, errors: 0 }; }
  async get(path, opts = {}) {
    const now = this.nowFn();
    const hit = this.cache.get(path);
    if (!opts.fresh && hit && hit.expiresAt > now) { this.stats.cacheHits++; return hit.promise; }
    const p = (async () => {
      let lastErr;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const ctrl = new AbortController();
          const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
          let res;
          this.stats.requests++; if (attempt > 0) this.stats.retries++;
          try { res = await this.fetchFn(this.base + path, { signal: ctrl.signal }); }
          finally { clearTimeout(timer); }
          if (res.status === 404) return null;
          if (res.status === 429 || res.status >= 500) lastErr = new Error(`Horizon ${res.status} for ${path}`);
          else if (!res.ok) throw new Error(`Horizon ${res.status} for ${path}`);
          else return await res.json();
        } catch (e) {
          if (/^Horizon 4/.test(e.message)) throw e;
          lastErr = e.name === "AbortError" ? new Error(`Horizon timeout after ${this.timeoutMs}ms for ${path}`) : e;
        }
        if (attempt < 2) await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
      }
      this.stats.errors++;
      throw new ProviderError("PROVIDER_UNAVAILABLE",
        (lastErr && lastErr.message) || `Horizon unavailable for ${path} after retries`, lastErr);
    })();
    if (this.cacheTtlMs > 0) this.cache.set(path, { promise: p, expiresAt: now + this.cacheTtlMs });
    // A failed fetch must not poison the cache: later checks retry fresh.
    p.catch(() => { const cur = this.cache.get(path); if (cur && cur.promise === p) this.cache.delete(path); });
    return p;
  }
  // Normalized account record or null (404). Throws ProviderError when
  // the read itself failed — callers must not treat that as "not found".
  async getAccount(id, opts = {}) { return this.get(`/accounts/${id}`, opts); }
  account(id, opts) { return this.getAccount(id, opts); } // legacy alias
  async getLatestLedger(opts = {}) {
    const d = await this.get("/ledgers?order=desc&limit=1", opts);
    const rec = d && d._embedded && d._embedded.records[0];
    if (!rec || rec.sequence == null || !rec.closed_at) return null;
    return { sequence: rec.sequence, closedAt: rec.closed_at,
      baseReserveInStroops: rec.base_reserve_in_stroops ?? null };
  }
  latestLedger(opts) { return this.getLatestLedger(opts); }
  // Base reserve in stroops, or null when it cannot be read. NEVER a
  // guessed default: reserve math on a guessed value can flip a verdict.
  async getBaseReserveStroops() {
    const l = await this.getLatestLedger();
    return l && l.baseReserveInStroops != null ? Number(l.baseReserveInStroops) : null;
  }
  // Legacy shape: XLM number, or null when unreadable (was: silent 0.5).
  async baseReserve() {
    const s = await this.getBaseReserveStroops();
    return s == null ? null : s / 1e7;
  }
  async feeStats() { return this.get("/fee_stats"); }
  async getFeeEstimate() {
    const d = await this.feeStats();
    const fc = d && d.fee_charged;
    if (!fc) return null;
    const mode = Number(fc.mode), p90 = Number(fc.p90);
    if (!Number.isFinite(mode) || !Number.isFinite(p90)) return null;
    return { modeStroops: mode, p90Stroops: p90,
      modeXlm: fmtStroopsLocal(BigInt(mode)), p90Xlm: fmtStroopsLocal(BigInt(p90)),
      source: `Horizon ${this.network} GET /fee_stats fee_charged` };
  }
  feeEstimate() { return this.getFeeEstimate(); }
  async getTransaction(hash) {
    const tx = await this.get(`/transactions/${String(hash).toLowerCase()}`);
    if (!tx) return null;
    return { hash: tx.hash || String(hash).toLowerCase(), successful: tx.successful,
      ledger: tx.ledger ?? null, createdAt: tx.created_at ?? null,
      feeChargedStroops: tx.fee_charged ?? null, sourceAccount: tx.source_account ?? null,
      operationCount: tx.operation_count ?? null, raw: tx };
  }
  async getTransactionOperations(hash) {
    const d = await this.get(`/transactions/${String(hash).toLowerCase()}/operations?limit=100`);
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
    let path = `/claimable_balances?limit=200&order=asc${sponsor ? `&sponsor=${sponsor}` : ""}${claimant ? `&claimant=${claimant}` : ""}`;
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
    this.nowFn = opts.nowFn || (() => Date.now());
    this.cache = new Map();
    this.stats = { requests: 0, cacheHits: 0, retries: 0, errors: 0 };
  }
  clearCache() { this.cache.clear(); }
  statsSnapshot() { return { ...this.stats }; }
  resetStats() { this.stats = { requests: 0, cacheHits: 0, retries: 0, errors: 0 }; }
  requireServer(capability) {
    if (!this.server) throw new ProviderError("CAPABILITY_UNAVAILABLE",
      `RPC ${capability} requires an injected @stellar/stellar-sdk (opts.sdk) or rpc.Server (opts.rpcServer); this module stays dependency-free`);
    return this.server;
  }
  async cached(key, fn, opts = {}) {
    const now = this.nowFn();
    const hit = this.cache.get(key);
    if (!opts.fresh && hit && hit.expiresAt > now) { this.stats.cacheHits++; return hit.promise; }
    this.stats.requests++;
    const p = (async () => fn())();
    if (this.cacheTtlMs > 0) this.cache.set(key, { promise: p, expiresAt: now + this.cacheTtlMs });
    p.catch(() => { const cur = this.cache.get(key); if (cur && cur.promise === p) this.cache.delete(key); });
    return p;
  }
  async getLatestLedger(opts = {}) {
    const server = this.requireServer("getLatestLedger");
    return this.cached("latestLedger", async () => {
      const l = await server.getLatestLedger();
      if (!l || l.sequence == null) return null;
      const closeTime = l.closeTime ?? l.close_time ?? null;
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
          if (br != null) baseReserveInStroops = Number(br);
        } catch { baseReserveInStroops = null; }
      }
      return { sequence: l.sequence,
        closedAt: closeTime != null ? new Date(Number(closeTime) * 1000).toISOString() : null,
        baseReserveInStroops };
    }, opts);
  }
  latestLedger(opts) { return this.getLatestLedger(opts); }
  async getBaseReserveStroops() {
    const l = await this.getLatestLedger();
    return l && l.baseReserveInStroops != null ? l.baseReserveInStroops : null;
  }
  async baseReserve() {
    const s = await this.getBaseReserveStroops();
    return s == null ? null : s / 1e7;
  }
  async getFeeEstimate() {
    const server = this.requireServer("getFeeStats");
    return this.cached("feeEstimate", async () => {
      const d = await server.getFeeStats();
      const inc = d && (d.inclusionFee || d.inclusion_fee);
      if (!inc) return null;
      const mode = Number(inc.mode), p90 = Number(inc.p90);
      if (!Number.isFinite(mode) || !Number.isFinite(p90)) return null;
      return { modeStroops: mode, p90Stroops: p90,
        modeXlm: fmtStroopsLocal(BigInt(mode)), p90Xlm: fmtStroopsLocal(BigInt(p90)),
        source: `Stellar RPC ${this.network} getFeeStats inclusionFee` };
    });
  }
  feeEstimate() { return this.getFeeEstimate(); }
  // Normalized account. RPC cannot list all balances: pass
  // opts.asset {code, issuer} to include that trustline (the payment
  // being checked). Without it, balances contains native only and
  // `balancesComplete:false` says so explicitly.
  async getAccount(id, opts = {}) {
    const server = this.requireServer("getAccountEntry");
    const assetKey = opts.asset ? `${opts.asset.code}:${opts.asset.issuer}` : "";
    return this.cached(`account:${id}:${assetKey}`, async () => {
      let entry;
      try { entry = await server.getAccountEntry(id); }
      catch (e) {
        if (/not found/i.test(String(e && e.message))) return null;
        this.stats.errors++;
        throw new ProviderError("PROVIDER_UNAVAILABLE", `RPC getAccountEntry failed for ${id}: ${e.message || e}`, e);
      }
      if (!entry) return null;
      const balances = [{ asset_type: "native",
        balance: fmtStroopsLocal(toBig(xdrVal(entry, "balance")) ?? 0n),
        buying_liabilities: "0.0000000", selling_liabilities: "0.0000000" }];
      let balancesComplete = false;
      if (opts.asset && opts.asset.issuer) {
        balancesComplete = true; // complete for the checked asset
        try {
          const tl = await server.getTrustline(id, new this.sdk.Asset(opts.asset.code, opts.asset.issuer));
          if (tl) {
            const flags = Number(xdrVal(tl, "flags") ?? 0);
            const liab = xdrVal(tl, "liabilities") || {};
            balances.push({ asset_type: opts.asset.code.length <= 4 ? "credit_alphanum4" : "credit_alphanum12",
              asset_code: opts.asset.code, asset_issuer: opts.asset.issuer,
              balance: fmtStroopsLocal(toBig(xdrVal(tl, "balance")) ?? 0n),
              limit: fmtStroopsLocal(toBig(xdrVal(tl, "limit")) ?? 0n),
              buying_liabilities: fmtStroopsLocal(toBig(xdrVal(liab, "buying")) ?? 0n),
              selling_liabilities: fmtStroopsLocal(toBig(xdrVal(liab, "selling")) ?? 0n),
              // TrustLineFlags: authorized=1, authorizedToMaintainLiabilities=2, clawbackEnabled=4
              is_authorized: (flags & 1) !== 0,
              is_authorized_to_maintain_liabilities: (flags & 2) !== 0,
              is_clawback_enabled: (flags & 4) !== 0 });
          }
        } catch (e) {
          if (!/not found/i.test(String(e && e.message)))
            this.stats.errors++;
        throw new ProviderError("PROVIDER_UNAVAILABLE", `RPC getTrustline failed for ${id}: ${e.message || e}`, e);
          // No trustline entry = no trustline; balances stays native-only.
        }
      }
      const acctFlags = Number(xdrVal(entry, "flags") ?? 0);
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
        subentry_count: Number(xdrVal(entry, "numSubEntries") ?? 0),
        num_sponsoring: v2body ? Number(xdrVal(v2body, "numSponsoring") ?? 0) : 0,
        num_sponsored: v2body ? Number(xdrVal(v2body, "numSponsored") ?? 0) : 0,
        home_domain: (() => { const hd = xdrVal(entry, "homeDomain");
          if (hd == null) return null;
          if (typeof hd === "string") return hd || null;
          if (hd.bytes instanceof Uint8Array) return new TextDecoder().decode(hd.bytes) || null;
          return String(hd) || null; })(),
        flags: { auth_required: (acctFlags & 1) !== 0, auth_revocable: (acctFlags & 2) !== 0,
          auth_immutable: (acctFlags & 4) !== 0, auth_clawback_enabled: (acctFlags & 8) !== 0 },
        balances, balancesComplete, data,
      };
    });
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
    const entries = (res && res.entries) || [];
    if (!entries.length) return false;
    const val = entries[0].val;
    const dataEntry = val && xdrVal(val, "data");
    const raw = dataEntry ? xdrVal(dataEntry, "dataValue") : null;
    if (raw == null) return undefined;
    return String(raw) === "1" || (raw instanceof Uint8Array && raw[0] === 0x31);
  }
  async getTransaction(hash) {
    const server = this.requireServer("getTransaction");
    const tx = await server.getTransaction(String(hash).toLowerCase());
    if (!tx || tx.status === "NOT_FOUND") return null;
    return { hash: String(hash).toLowerCase(),
      successful: tx.status === "SUCCESS" ? true : tx.status === "FAILED" ? false : null,
      ledger: tx.ledger ?? null,
      createdAt: tx.createdAt != null ? new Date(Number(tx.createdAt) * 1000).toISOString() : null,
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
  if (client instanceof HorizonProvider || client instanceof RpcProvider) return client;
  if (typeof client.getAccount === "function" && typeof client.getLatestLedger === "function") return client;
  const legacy = client;
  return {
    kind: legacy.kind || "legacy",
    network: legacy.network || "mainnet",
    base: legacy.base || "",
    capabilities: null,
    clearCache: () => legacy.clearCache && legacy.clearCache(),
    describeSource: () => legacy.describeSource ? legacy.describeSource()
      : `Horizon ${legacy.network || "mainnet"}${legacy.base ? ` (${legacy.base})` : ""}`,
    getAccount: (id, opts) => legacy.account(id, opts),
    account: (id, opts) => legacy.account(id, opts),
    getLatestLedger: async (opts) => {
      if (!legacy.latestLedger) return null;
      const l = await legacy.latestLedger(opts);
      if (!l || l.sequence == null || !l.closedAt) return null;
      return l;
    },
    latestLedger: function (opts) { return this.getLatestLedger(opts); },
    getBaseReserveStroops: async () => {
      if (legacy.getBaseReserveStroops) return legacy.getBaseReserveStroops();
      if (!legacy.baseReserve) return null;
      const v = await legacy.baseReserve();
      return v == null ? null : Math.round(Number(v) * 1e7);
    },
    baseReserve: async function () {
      const s = await this.getBaseReserveStroops();
      return s == null ? null : s / 1e7;
    },
    getFeeEstimate: () => legacy.feeEstimate ? legacy.feeEstimate() : null,
    feeEstimate: function () { return this.getFeeEstimate(); },
    getTransaction: async (hash) => {
      if (legacy.getTransaction) return legacy.getTransaction(hash);
      if (!legacy.get) throw new ProviderError("CAPABILITY_UNAVAILABLE", "legacy client cannot read transactions");
      const tx = await legacy.get(`/transactions/${String(hash).toLowerCase()}`);
      if (!tx) return null;
      return { hash: tx.hash || String(hash).toLowerCase(), successful: tx.successful,
        ledger: tx.ledger ?? null, createdAt: tx.created_at ?? null,
        feeChargedStroops: tx.fee_charged ?? null, sourceAccount: tx.source_account ?? null,
        operationCount: tx.operation_count ?? null, raw: tx };
    },
    getTransactionOperations: async (hash) => {
      if (legacy.getTransactionOperations) return legacy.getTransactionOperations(hash);
      if (!legacy.get) return null;
      const d = await legacy.get(`/transactions/${String(hash).toLowerCase()}/operations?limit=100`);
      const recs = d && d._embedded && d._embedded.records;
      if (!Array.isArray(recs)) return null;
      return recs.map((op) => ({ type: op.type, sourceAccount: op.source_account || null,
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
