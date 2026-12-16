#!/usr/bin/env node
// REST API (node:http, no framework): same engines as SDK/CLI/MCP.
// Read-only ledger calls; never signs. Canonical command: node cli.mjs rest [port]
// P2 hardening: stable route schema (GET /v1/schema), argument validation,
// per-IP rate limit, body-size cap, additive error codes. Success bodies
// keep their pre-P2 shape for compatibility; schema version is also sent
// as the X-Gatecheck-Schema header.
//
// P3 LedgerProvider injection (schema stays stellar-gatecheck/rest@1;
// everything below is additive within rest@1):
// - createRestServer({ provider })         one injected LedgerProvider
//   (or legacy client) used for every ledger route.
// - createRestServer({ providerFactory })  (network, requestedKind) =>
//   provider, called per request (may return a promise). The first
//   argument is the network ("mainnet"|"testnet"); the second is the
//   body's requested provider kind or null. Factories written for the
//   one-argument form keep working.
// - createRestServer({ client })           legacy alias, unchanged.
// - Body { provider: "horizon" | "rpc" } selects the provider kind per
//   request. With no injection the server constructs that kind itself
//   (RPC via the bundled @stellar/stellar-sdk, imported lazily). With
//   an injected provider/factory the selection is honoured or refused
//   explicitly — never silently served by the other kind.
// - Capability-unavailable is explicit: when the selected provider does
//   not support a route (PROVIDER_CAPABILITIES in provider.js; e.g.
//   asset holder stats / issuer enumeration on Stellar RPC), the route
//   returns 501 { code: "capability_unavailable", provider, route,
//   capabilities: [...missing], schema } instead of partial data.
//   ProviderError CAPABILITY_UNAVAILABLE thrown mid-route maps the same.
// - An injected provider bound to one network refuses an explicit body
//   network that differs (400 provider_network_mismatch) rather than
//   answering for the wrong network.
// - Bind host defaults to 127.0.0.1 (opts.host overrides). The default
//   is applied even when the caller does server.listen(port, cb), so
//   `node cli.mjs rest` is loopback-only unless
//   the operator explicitly opts into another host.
// - Default version is src/version.js VERSION (opts.version overrides).
// - Optional observability (opts.observability from
//   createObservability() in src/observability.js, or a partial
//   { logger, metrics, health, audit }): every response carries an
//   x-correlation-id header (echoing a valid inbound one), requests
//   are logged/counted by route+status class only (never bodies,
//   addresses or memos), and GET /health gains an additive
//   observability summary. Observability failures never break a
//   request. Risk policy (src/policy.js) is deliberately NOT enforced
//   here: these routes are read-only and policy state must come from
//   the host, never from a request body.
import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { HorizonClient, gatecheckOne, gatecheckBatch, summarize } from "./core.js";
import { RpcProvider, PROVIDER_CAPABILITIES, ProviderError } from "./provider.js";
import { buildRepairPlan, buildBatchRepairPlan } from "./repair.js";
import { analyzeBatch } from "./intelligence.js";
import { optimizeBatch } from "./batch-optimizer.js";
import { assetIntelligence } from "./asset.js";
import { classifyFailure, parseResultCodes } from "./failure-intelligence.js";
import { VERSION } from "./version.js";
import { validateUnsignedXdr, verifyReceipt, validateToolArguments,
  createRateLimiter } from "./guardian.js";
import { sanitizeCorrelationId, generateCorrelationId }
  from "./observability.js";

export const REST_SCHEMA = "stellar-gatecheck/rest@1";
// Security headers on every REST response (OWASP ZAP baseline
// 2026-12-16: X-Content-Type-Options and Cross-Origin-Resource-Policy
// were missing; verdicts must also never be cached by intermediaries).
const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "cross-origin-resource-policy": "same-origin",
  "cache-control": "no-store",
};
// Loopback hosts need no auth token; anything else is fail-closed
// (see createRestServer): a non-loopback bind without opts.authToken
// throws unless the operator explicitly passes
// allowUnauthenticatedNonLoopback: true.
const IPV4_OCTET = "(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])";
const LOOPBACK_127 = new RegExp(`^127\\.${IPV4_OCTET}\\.${IPV4_OCTET}\\.${IPV4_OCTET}$`);
export function isLoopbackHost(host) {
  const h = String(host || "").trim().toLowerCase().replace(/^\[|\]$/g, "");
  // Strict 127.0.0.0/8 only: "127.evil.example", "127.999.0.1" and the
  // shorthand "127.1" are NOT loopback here (fail closed: they need a
  // token), even if some resolver might treat them as local.
  return h === "localhost" || h === "::1" ||
    h === "0:0:0:0:0:0:0:1" || LOOPBACK_127.test(h);
}
// Error text leaving the server must never carry a credentialed
// upstream URL (operator-configured Horizon/RPC URLs may embed
// user:password or api-key query values). Strip userinfo and
// credential-looking query parameters from any URL in a message.
export function redactUrlCredentials(text) {
  return String(text ?? "")
    .replace(/([a-z][a-z0-9+.-]{0,31}:\/\/)[^/@\s]{1,512}@/gi, "$1[redacted]@")
    .replace(/([?&](?:api[-_]?key|access[-_]?token|token|secret|password|auth)=)[^&\s"']{1,512}/gi,
      "$1[redacted]");
}
function tokenMatches(header, token) {
  const m = /^Bearer[ \t]+(\S+)$/i.exec(String(header || ""));
  if (!m) return false;
  const a = Buffer.from(m[1]), b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}
export const REST_DEFAULT_HOST = "127.0.0.1";
export const REST_DEFAULT_VERSION = VERSION;
export const REST_PROVIDER_KINDS = ["horizon", "rpc"];
export const REST_ROUTES = [
  { method: "GET", path: "/health", description: "liveness + version" },
  { method: "GET", path: "/v1/schema", description: "this route schema" },
  { method: "POST", path: "/v1/check", body: "{destination, amount, assetCode?, assetIssuer?, memo?, source?, network?, provider?: horizon|rpc}" },
  { method: "POST", path: "/v1/repair", body: "same as /v1/check -> {result, plan}" },
  { method: "POST", path: "/v1/batch", body: "{payments[<=500], network?, provider?} -> {summary, results, repair, intelligence}" },
  { method: "POST", path: "/v1/batch-optimize", body: "{payments[<=500], network?, provider?} -> batch optimizer report (incl. sequential simulation)" },
  { method: "POST", path: "/v1/asset", body: "{assetCode, assetIssuer?, network?, provider?} (asset holder stats: horizon only; rpc -> 501 capability_unavailable)" },
  { method: "POST", path: "/v1/failure-classify", body: "{code} or {extras:{result_codes:{transaction,operations}}}" },
  { method: "POST", path: "/v1/validate-xdr", body: "{xdr, expectedSource?, network?}" },
  { method: "POST", path: "/v1/verify-receipt", body: "{receipt}" },
];
const ROUTE_PATHS = REST_ROUTES.map((r) => r.path);
// Ledger capabilities each route needs from the selected provider.
// Routes absent here need no ledger provider at all. A capability whose
// PROVIDER_CAPABILITIES value is a string is supported with the stated
// limitation; only `false` is unavailable.
const ROUTE_CAPABILITIES = {
  "/v1/check": ["account", "latestLedger", "baseReserve", "feeEstimate"],
  "/v1/repair": ["account", "latestLedger", "baseReserve", "feeEstimate"],
  "/v1/batch": ["account", "latestLedger", "baseReserve", "feeEstimate"],
  "/v1/batch-optimize": ["account", "latestLedger", "baseReserve", "feeEstimate"],
  "/v1/asset": ["assetStats", "assetIssuersByCode"],
};

class RestProviderError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message); this.status = status; this.code = code; this.extra = extra;
  }
}
const capabilityUnavailable = (providerKind, route, missing, message) =>
  new RestProviderError(501, "capability_unavailable",
    message || `provider "${providerKind}" does not support ${route} (missing capability: ${missing.join(", ")}); no partial data is returned`,
    { provider: providerKind, route, capabilities: missing });

function providerKindOf(provider, fallback = null) {
  const k = provider && provider.kind;
  return REST_PROVIDER_KINDS.includes(k) ? k : fallback;
}
function missingCapabilities(provider, route, body) {
  let required = ROUTE_CAPABILITIES[route] || [];
  // Native XLM asset identity needs no holder stats/issuer enumeration.
  if (route === "/v1/asset" && body.assetCode === "XLM" && !body.assetIssuer)
    required = [];
  if (!required.length) return [];
  const caps = provider.capabilities
    || PROVIDER_CAPABILITIES[providerKindOf(provider)] || null;
  // A capability is missing when the table says false OR the method the
  // route will actually call is absent (a table must not mask a
  // provider object that cannot serve the route).
  const has = (m) => typeof provider[m] === "function";
  const methodFor = { account: () => has("getAccount") || has("account"),
    latestLedger: () => has("getLatestLedger") || has("latestLedger"),
    baseReserve: () => has("getBaseReserveStroops") || has("baseReserve"),
    feeEstimate: () => has("getFeeEstimate") || has("feeEstimate"),
    assetStats: () => has("getAssetStats") || has("get"),
    assetIssuersByCode: () => has("listAssetsByCode") || has("get") };
  return required.filter((c) => (caps && caps[c] === false)
    || (methodFor[c] && !methodFor[c]()));
}

export function createRestServer(opts = {}) {
  const limiter = opts.rateLimiter || createRateLimiter(
    { maxPerMinute: opts.maxPerMinute ?? 120 });
  // Upstream-amplification budget: batch routes are charged per row
  // (each row is at least one upstream account read), single checks
  // per request, non-ledger routes not at all. Separate from the
  // per-request limiter so a 500-row batch is allowed but bounded:
  // default 2000 charged rows/min/IP (opts.maxUpstreamPerMinute).
  const upstreamLimiter = opts.upstreamRateLimiter || createRateLimiter(
    { maxPerMinute: opts.maxUpstreamPerMinute ?? 2000 });
  const maxBody = opts.maxBodyBytes ?? 1e6;
  // Concurrency cap: rate limits bound requests/minute, not how many
  // slow upstream-bound requests pile up at once. Beyond the cap the
  // server answers 503 immediately instead of queueing unboundedly.
  const maxConcurrent = Number.isFinite(opts.maxConcurrentRequests)
    ? Math.min(1024, Math.max(1, Math.floor(opts.maxConcurrentRequests))) : 32;
  const requestTimeoutMs = Number.isFinite(opts.requestTimeoutMs)
    ? Math.max(1000, Math.floor(opts.requestTimeoutMs)) : 30000;
  const headersTimeoutMs = Number.isFinite(opts.headersTimeoutMs)
    ? Math.min(requestTimeoutMs, Math.max(1000, Math.floor(opts.headersTimeoutMs)))
    : Math.min(10000, requestTimeoutMs);
  // Per-request work deadline: when it fires the handler answers
  // 504 deadline_exceeded (if nothing was sent yet) and aborts the
  // AbortSignal handed to batch work so no new rows start. Defaults
  // to requestTimeoutMs; opts.deadlineMs may set a tighter bound.
  const deadlineMs = Number.isFinite(opts.deadlineMs)
    ? Math.max(50, Math.floor(opts.deadlineMs)) : requestTimeoutMs;
  let inFlight = 0;
  const host = opts.host || REST_DEFAULT_HOST;
  const authToken = typeof opts.authToken === "string" && opts.authToken
    ? opts.authToken : null;
  if (!isLoopbackHost(host) && !authToken && !opts.allowUnauthenticatedNonLoopback)
    throw new Error(`refusing non-loopback bind "${host}" without an auth token: pass opts.authToken (or GATECHECK_AUTH_TOKEN) or explicitly allowUnauthenticatedNonLoopback: true`);
  // Providers constructed by this server are shared across requests
  // (per kind+network) so their TTL/ledger-tagged cache and circuit
  // breaker actually persist; previously every request built a cold
  // provider. Injected providers/factories are untouched.
  const sharedProviders = new Map();
  const version = opts.version || REST_DEFAULT_VERSION;
  const defaultKind = REST_PROVIDER_KINDS.includes(opts.defaultProvider)
    ? opts.defaultProvider
    : typeof opts.provider === "string" && REST_PROVIDER_KINDS.includes(opts.provider)
      ? opts.provider : "horizon";
  const injected = (opts.provider && typeof opts.provider === "object")
    ? opts.provider : (opts.client || null);

  async function resolveProvider(body, route) {
    const network = body.network || "mainnet";
    const requested = body.provider || null; // validated horizon|rpc|null
    let provider = null;
    if (typeof opts.providerFactory === "function") {
      provider = await opts.providerFactory(network, requested);
      if (!provider) throw capabilityUnavailable(requested || defaultKind, route,
        ROUTE_CAPABILITIES[route] || [],
        `providerFactory returned no provider for network "${network}"${requested ? ` / provider "${requested}"` : ""}`);
    } else if (injected) provider = injected;
    else {
      const kind = requested || defaultKind;
      if (opts.sharedProviders !== false
        && sharedProviders.has(`${kind}:${network}`))
        provider = sharedProviders.get(`${kind}:${network}`);
      else if (kind === "rpc") {
        const sdk = opts.sdk || await import("@stellar/stellar-sdk").catch(() => {
          throw capabilityUnavailable("rpc", route, ROUTE_CAPABILITIES[route] || [],
            "Stellar RPC provider requires @stellar/stellar-sdk, which could not be loaded");
        });
        provider = new RpcProvider(network, { sdk, rpcServer: opts.rpcServer,
          url: opts.rpcUrl, ...(opts.providerOpts || {}) });
      } else provider = new HorizonClient(network, opts.fetchFn, opts.providerOpts || {});
      if (opts.sharedProviders !== false)
        sharedProviders.set(`${kind}:${network}`, provider);
    }
    const kind = providerKindOf(provider,
      injected && provider === injected && !opts.providerFactory ? "horizon" : null);
    if (requested && kind && requested !== kind)
      throw capabilityUnavailable(requested, route, ROUTE_CAPABILITIES[route] || [],
        `provider "${requested}" was requested but this server is configured with a "${kind}" provider; refusing to answer with the other provider kind`);
    if (body.network && ["mainnet", "testnet"].includes(provider.network)
      && provider.network !== body.network)
      throw new RestProviderError(400, "provider_network_mismatch",
        `injected provider is bound to network "${provider.network}" but the request asked for "${body.network}"; refusing to answer for the wrong network`,
        { provider: kind, providerNetwork: provider.network, network: body.network, route });
    // An RpcProvider constructed without an injected SDK/rpc.Server
    // cannot serve any ledger route; say so as capability_unavailable
    // instead of letting it surface as a vague ERROR verdict.
    if (provider.kind === "rpc" && "server" in provider && !provider.server)
      throw capabilityUnavailable("rpc", route, ROUTE_CAPABILITIES[route] || [],
        "Stellar RPC provider has no injected @stellar/stellar-sdk or rpc.Server (opts.sdk / opts.rpcServer); it cannot serve this route");
    const missing = missingCapabilities(provider, route, body);
    if (missing.length) throw capabilityUnavailable(kind || requested || "custom",
      route, missing);
    return provider;
  }

  const obs = (opts.observability && typeof opts.observability === "object")
    ? opts.observability : null;
  const server = createServer(async (req, res) => {
    const startedAt = Date.now();
    let pathname = null;
    try { pathname = new URL(req.url, "http://localhost").pathname; } catch { /* handled below */ }
    // Liveness must stay answerable exactly when the server is
    // saturated: GET /health is outside the concurrency cap (it is
    // still rate-limited below and does no ledger work).
    const isHealth = req.method === "GET" && pathname === "/health";
    if (!isHealth && inFlight >= maxConcurrent) {
      res.writeHead(503, { "content-type": "application/json",
        ...SECURITY_HEADERS,
        "x-gatecheck-schema": REST_SCHEMA, "retry-after": "1" });
      res.end(JSON.stringify({ error: `too many concurrent requests (cap ${maxConcurrent}); retry later`,
        code: "too_many_concurrent_requests", schema: REST_SCHEMA }));
      return;
    }
    if (!isHealth) inFlight++;
    let released = false;
    // The concurrency slot is held until the HANDLER finishes, not
    // until the response finishes: a deadline 504 (or a client
    // disconnect) ends the response while upstream work may still
    // be running, and releasing then let unbounded slow work pile
    // up behind repeated 504s. Released in the finally below.
    const release = () => { if (!released) { released = true; if (!isHealth) inFlight--; } };
    const correlationId = sanitizeCorrelationId(req.headers["x-correlation-id"])
      || generateCorrelationId();
    let routeLabel = "unknown", observed = false;
    const send = (code, obj, headers = {}) => {
      if (res.writableEnded || res.headersSent) return;
      res.writeHead(code, { "content-type": "application/json",
        ...SECURITY_HEADERS,
        "x-gatecheck-schema": REST_SCHEMA,
        "x-correlation-id": correlationId, ...headers });
      res.end(JSON.stringify(obj));
      if (obs && !observed) {
        observed = true;
        try {
          obs.metrics?.inc("rest_requests_total",
            { route: routeLabel, status: `${Math.floor(code / 100)}xx` });
          obs.metrics?.observe?.("rest_request_duration_ms",
            Math.max(0, Date.now() - startedAt));
          const lvl = code >= 500 ? "error" : code >= 400 ? "warn" : "info";
          obs.logger?.[lvl]?.("rest_request", { correlationId,
            method: req.method, route: routeLabel, status: code,
            durationMs: Math.max(0, Date.now() - startedAt) });
        } catch { /* observability must never break the request path */ }
      }
    };
    const fail = (code, errorCode, message, extra = {}) =>
      send(code, { error: redactUrlCredentials(message), code: errorCode,
        schema: REST_SCHEMA, ...extra });
    // Deadline/abort: fire once, answer 504 if unsent, and abort
    // cooperative work (batch rows check the signal). Client
    // disconnect aborts too. Health is exempt (no work to bound).
    const deadline = new AbortController();
    let deadlineTimer = null, deadlineFired = false;
    if (!isHealth) {
      deadlineTimer = setTimeout(() => {
        deadlineFired = true;
        deadline.abort(new Error("deadline_exceeded"));
        fail(504, "deadline_exceeded",
          `request exceeded the ${deadlineMs}ms deadline; retry with a smaller batch or later`,
          { correlationId });
      }, deadlineMs);
      deadlineTimer.unref?.();
      // Client disconnect: res closes before the response ended.
      // (req 'close' also fires when the body stream merely ends,
      // so it must not be used as a disconnect signal.)
      res.on("close", () => {
        if (!res.writableEnded) deadline.abort(new Error("client_disconnected"));
      });
      // Timer cleared when the handler finishes (finally below),
      // not on response finish: after a 504 the handler may still
      // be running and the (already fired) timer is inert.
    }
    try {
      const url = new URL(req.url, "http://localhost");
      // Bounded label set only: attacker-chosen paths never become
      // metric labels (cardinality) or log fields.
      routeLabel = ROUTE_PATHS.includes(url.pathname) ? url.pathname : "unknown";
      if (authToken && !(req.method === "GET" && url.pathname === "/health")
        && !tokenMatches(req.headers.authorization, authToken))
        return send(401, { error: "missing or invalid bearer token",
          code: "unauthorized", schema: REST_SCHEMA },
          { "www-authenticate": "Bearer" });
      // GET routes are rate-limited too: /health and /v1/schema are
      // cheap but not free, and an unauthenticated flood must not be
      // able to pin the process through them.
      if (req.method === "GET" && (url.pathname === "/health" || url.pathname === "/v1/schema")) {
        const getRate = limiter.check(req.socket?.remoteAddress || "unknown");
        if (!getRate.allowed) return send(429,
          { error: "rate limit exceeded", code: "rate_limited", schema: REST_SCHEMA,
            retryAfterMs: getRate.retryAfterMs },
          { "retry-after": String(Math.ceil(getRate.retryAfterMs / 1000)) });
      }
      if (req.method === "GET" && url.pathname === "/health") {
        let observability = null;
        if (obs) {
          try {
            observability = {
              status: obs.health?.status?.().status ?? "ok",
              metricsSeries: obs.metrics?.snapshot?.().seriesCount ?? null,
              auditSize: obs.audit?.stats?.().size ?? null,
            };
          } catch { observability = { status: "degraded" }; }
        }
        return send(200, { ok: true, service: "stellar-gatecheck",
          version, schema: REST_SCHEMA, host,
          provider: providerKindOf(injected, defaultKind),
          providers: REST_PROVIDER_KINDS,
          ...(observability ? { observability } : {}) });
      }
      if (req.method === "GET" && url.pathname === "/v1/schema")
        return send(200, { schema: REST_SCHEMA, version, routes: REST_ROUTES,
          limits: { maxPaymentsPerBatch: 500, maxBodyBytes: maxBody,
            rateLimitPerMinutePerIp: opts.maxPerMinute ?? 120,
            upstreamBudgetPerMinutePerIp: opts.maxUpstreamPerMinute ?? 2000,
            upstreamBudgetNote: "batch routes charged per payment row, single ledger checks per request; bounds upstream amplification per IP",
            maxConcurrentRequests: maxConcurrent,
            healthOutsideConcurrencyCap: true,
            requestTimeoutMs, headersTimeoutMs, deadlineMs,
            deadlineNote: "work exceeding deadlineMs answers 504 deadline_exceeded and aborts cooperative batch work; the concurrency slot is held until the handler actually finishes, not released by the 504 response",
            getRateLimitNote: "GET /health and /v1/schema share the per-IP rate limit; /health is outside the concurrency cap" },
          auth: { required: Boolean(authToken),
            scheme: authToken ? "Authorization: Bearer <token> (all routes except GET /health)" : null,
            nonLoopback: "bind refused without a token unless allowUnauthenticatedNonLoopback is set explicitly" },
          bind: { host, defaultHost: REST_DEFAULT_HOST,
            note: "Loopback by default; opts.host explicitly overrides." },
          providers: { supported: REST_PROVIDER_KINDS, default: defaultKind,
            selection: "body.provider (\"horizon\"|\"rpc\") per request; opts.provider / opts.providerFactory(network, requestedKind) inject a LedgerProvider",
            capabilities: PROVIDER_CAPABILITIES,
            routeCapabilities: ROUTE_CAPABILITIES,
            capabilityUnavailable: { status: 501, code: "capability_unavailable",
              note: "Returned instead of partial data when the selected provider cannot serve a route (e.g. asset holder stats on rpc)." } },
          observability: { enabled: Boolean(obs),
            correlationIdHeader: "x-correlation-id",
            note: "When opts.observability is supplied, requests are logged/counted by route+status class only (no bodies/addresses/memos) and /health gains an observability summary." },
          note: "Read-only; never signs. Success bodies are stable within rest@1; additive fields may appear." });
      if (req.method !== "POST" || !ROUTE_PATHS.includes(url.pathname))
        return fail(404, "not_found", "not found", { routes: ROUTE_PATHS });
      const rate = limiter.check(req.socket?.remoteAddress || "unknown");
      if (!rate.allowed) return send(429,
        { error: "rate limit exceeded", code: "rate_limited", schema: REST_SCHEMA,
          retryAfterMs: rate.retryAfterMs },
        { "retry-after": String(Math.ceil(rate.retryAfterMs / 1000)) });
      // Body cap counts BYTES, not UTF-16 code units: multibyte
      // characters must not smuggle an over-cap body past the limit.
      const chunks = [];
      let bodyBytes = 0;
      for await (const c of req) {
        const buf = Buffer.isBuffer(c) ? c : Buffer.from(c);
        bodyBytes += buf.length;
        if (bodyBytes > maxBody) return fail(413, "body_too_large",
          `body exceeds ${maxBody} bytes`);
        chunks.push(buf);
      }
      if (deadlineFired) return; // 504 already sent
      const body = Buffer.concat(chunks).toString("utf8");
      let a;
      try { a = body ? JSON.parse(body) : {}; }
      catch { return fail(400, "invalid_json", "request body is not valid JSON"); }
      if (!a || typeof a !== "object" || Array.isArray(a))
        return fail(400, "invalid_body", "request body must be a JSON object");
      if (a.network && !["mainnet", "testnet"].includes(a.network))
        return fail(400, "invalid_network", "network must be mainnet or testnet");
      if (a.provider !== undefined && !REST_PROVIDER_KINDS.includes(a.provider))
        return fail(400, "invalid_provider", "provider must be horizon or rpc");
      const toolForRoute = { "/v1/check": "gatecheck_check", "/v1/repair": "gatecheck_repair",
        "/v1/batch": "gatecheck_batch", "/v1/batch-optimize": "batch_optimize",
        "/v1/asset": "asset_verify", "/v1/failure-classify": "failure_risk",
        "/v1/validate-xdr": "validate_xdr", "/v1/verify-receipt": "verify_receipt" };
      // `provider` is a REST-level selector validated above, not a tool
      // argument; the guardian refuses it as a host-only parameter.
      const { provider: _providerSelector, ...toolArgs } = a;
      const validation = validateToolArguments(toolForRoute[url.pathname], toolArgs);
      if (!validation.valid) return fail(400, "invalid_arguments",
        validation.problems.join("; "), { problems: validation.problems });
      // Field validation precedes provider resolution/capability checks.
      if ((url.pathname === "/v1/check" || url.pathname === "/v1/repair")
        && (!a.destination || a.amount === undefined))
        return fail(400, "missing_fields", "destination and amount required");
      if ((url.pathname === "/v1/batch" || url.pathname === "/v1/batch-optimize")
        && !Array.isArray(a.payments))
        return fail(400, "missing_fields", "payments array required");
      if (url.pathname === "/v1/asset" && !a.assetCode)
        return fail(400, "missing_fields", "assetCode required");
      // Charge upstream amplification before touching a provider.
      const upstreamCost = (url.pathname === "/v1/batch"
          || url.pathname === "/v1/batch-optimize")
        ? a.payments.length
        : url.pathname in ROUTE_CAPABILITIES ? 1 : 0;
      if (upstreamCost > 0) {
        const budget = upstreamLimiter.check(
          req.socket?.remoteAddress || "unknown", upstreamCost);
        if (!budget.allowed) return send(429,
          { error: "upstream budget exceeded for this minute; split the batch or retry later",
            code: "upstream_budget_exceeded", schema: REST_SCHEMA,
            retryAfterMs: budget.retryAfterMs, cost: upstreamCost,
            limit: budget.limit },
          { "retry-after": String(Math.ceil(budget.retryAfterMs / 1000)) });
      }
      // Non-ledger routes never resolve (or fail on) a provider.
      const needsProvider = url.pathname in ROUTE_CAPABILITIES;
      const client = needsProvider ? await resolveProvider(a, url.pathname) : null;
      if (url.pathname === "/v1/check") {
        return send(200, await gatecheckOne(a, client));
      }
      if (url.pathname === "/v1/repair") {
        const result = await gatecheckOne(a, client, { includeContext: true });
        const { context, ...pub } = result;
        return send(200, { result: pub, plan: buildRepairPlan(result, a) });
      }
      if (url.pathname === "/v1/batch" || url.pathname === "/v1/batch-optimize") {
        const results = await gatecheckBatch(a.payments, client,
          { includeContext: true, signal: deadline.signal });
        const batch = buildBatchRepairPlan(results, a);
        if (url.pathname === "/v1/batch-optimize")
          return send(200, optimizeBatch(results, batch.plans));
        return send(200, { summary: summarize(results),
          results: results.map(({ context, ...r }) => r), repair: batch,
          intelligence: analyzeBatch(results, batch.plans) });
      }
      if (url.pathname === "/v1/asset") {
        // Dynamic SEP-1 verification is explicit opt-in on REST:
        // it fetches a URL derived from the issuer's home_domain,
        // an extra upstream a network-facing caller must ask for.
        // (CLI/MCP asset_verify default it on; see asset.js.)
        return send(200, await assetIntelligence(client, a.assetCode,
          a.assetIssuer, { dynamicIssuerVerification: a.verifyIssuer === true }));
      }
      if (url.pathname === "/v1/failure-classify") {
        if (a.extras || a.result_codes) return send(200, { classifications: parseResultCodes(a) });
        return send(200, classifyFailure(String(a.code || "")));
      }
      if (url.pathname === "/v1/validate-xdr") {
        const SDK = await import("@stellar/stellar-sdk");
        // Whitelist: only expectedSource may come from the request body.
        // now/clockSkewSeconds/allowedOpSources/networkPassphrase from an
        // untrusted caller would bypass timebound/op-source checks.
        return send(200, validateUnsignedXdr(a.xdr, SDK, a.network || "mainnet",
          { expectedSource: a.expectedSource }));
      }
      if (url.pathname === "/v1/verify-receipt") return send(200, await verifyReceipt(a.receipt));
      return fail(404, "not_found", "not found", { routes: ROUTE_PATHS });
    } catch (e) {
      if (e instanceof RestProviderError)
        return fail(e.status, e.code, e.message, e.extra);
      if (e instanceof ProviderError && e.code === "CAPABILITY_UNAVAILABLE")
        return fail(501, "capability_unavailable", e.message,
          { route: (() => { try { return new URL(req.url, "http://localhost").pathname; }
            catch { return null; } })() });
      if (e instanceof ProviderError && e.code === "INVALID_NETWORK")
        return fail(400, "invalid_network", e.message);
      // Generic on purpose: upstream/internal messages can embed
      // credentialed provider URLs or host details. The correlation
      // id is the join key for server-side logs.
      return fail(400, "request_failed",
        "request failed; retry later or check server logs by correlation id",
        { correlationId });
    } finally {
      if (deadlineTimer) clearTimeout(deadlineTimer);
      release();
    }
  });
  // Default loopback bind even for server.listen(port, cb) callers.
  const originalListen = server.listen.bind(server);
  server.listen = (...args) => {
    const explicitHost = typeof args[1] === "string" ? args[1]
      : (args[0] && typeof args[0] === "object" ? args[0].host : null);
    if (explicitHost && !isLoopbackHost(explicitHost) && !authToken
      && !opts.allowUnauthenticatedNonLoopback)
      throw new Error(`refusing non-loopback bind "${explicitHost}" without an auth token: pass opts.authToken or explicitly allowUnauthenticatedNonLoopback: true`);
    if (typeof args[0] === "number") {
      if (typeof args[1] === "function" || args[1] === undefined)
        return originalListen(args[0], host, args[1]);
      return originalListen(...args); // explicit host/path wins
    }
    if (args[0] && typeof args[0] === "object" && !args[0].host && !args[0].path)
      return originalListen({ ...args[0], host }, ...args.slice(1));
    return originalListen(...args);
  };
  server.requestTimeout = requestTimeoutMs;
  server.headersTimeout = headersTimeoutMs;
  server.gatecheckMaxConcurrent = maxConcurrent;
  server.gatecheckDeadlineMs = deadlineMs;
  server.gatecheckHost = host;
  server.gatecheckVersion = version;
  server.gatecheckObservability = obs;
  return server;
}
if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.argv[2] || 8787);
  const host = process.env.HOST || REST_DEFAULT_HOST;
  try {
    createRestServer({ host, authToken: process.env.GATECHECK_AUTH_TOKEN || null })
      .listen(port, host,
        () => console.log(`stellar-gatecheck REST on ${host}:${port}`));
  } catch (e) { console.error(String(e.message || e)); process.exit(1); }
}
