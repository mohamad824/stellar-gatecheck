// Observability for Stellar Pre-Flight hosts: structured JSON logging
// with non-disableable secret redaction, correlation IDs, in-memory
// metrics counters, health checks, and a privacy-conscious audit trail.
//
// Privacy defaults (fail-safe, not opt-in):
// - Secret-shaped fields (secret/password/private key/mnemonic/seed/
//   api key/token/authorization/cookie/credential, any casing or
//   separator style), Stellar secret seeds (S + 55 base32 chars),
//   Bearer tokens and JWT-shaped strings are ALWAYS replaced with
//   "[REDACTED]". There is no option to turn this off: passing
//   { redact: false } / { disableRedaction: true } throws.
// - Memo fields are omitted entirely (memos can carry personal data
//   and prompt-injection text; they never belong in logs/audit).
// - Full Stellar account/muxed addresses (G.../M...) are masked to
//   first4...last4 everywhere, including inside free-text strings and
//   metric label values, unless the host explicitly opts in with
//   includeFullAddresses: true. Secrets stay redacted even then.
// - Reserved record fields (timestamp/level/event/correlationId/...)
//   cannot be spoofed through caller-supplied fields.
//
// Everything here is in-memory and dependency-free (Node + browser).
// Persistence, shipping and alerting are the host's job: pass a sink.

import { REDACTED, isSecretFieldName, isMemoFieldName,
  redactSecretString } from "./redact.js";
export { REDACTED };
export const OBSERVABILITY_SCHEMA = "stellar-preflight/observability@1";

const STELLAR_ADDRESS_RE = /\b(?:M[A-Z2-7]{68}|G[A-Z2-7]{55})\b/g;
const normKey = (k) => String(k).toLowerCase().replace(/[^a-z0-9]/g, "");
// Shared vocabulary (src/redact.js): same secret/memo field rules as
// core and guardian, so no surface leaks what another redacts.
const isSecretField = isSecretFieldName;
const isMemoField = isMemoFieldName;

/** Mask a Stellar G.../M... address to first4...last4. Non-address
 *  strings are returned unchanged; non-strings become null. */
export function maskAddress(value) {
  if (typeof value !== "string") return null;
  const v = value.trim();
  if (/^(?:M[A-Z2-7]{68}|G[A-Z2-7]{55})$/.test(v))
    return `${v.slice(0, 4)}...${v.slice(-4)}`;
  return value;
}

function redactString(s, { includeFullAddresses, maxStringLength }) {
  let out = redactSecretString(s);
  if (!includeFullAddresses)
    out = out.replace(STELLAR_ADDRESS_RE, (m) => maskAddress(m));
  if (out.length > maxStringLength)
    out = `${out.slice(0, maxStringLength)}...[truncated]`;
  return out;
}

function assertRedactionNotDisabled(opts) {
  if (opts && (opts.redact === false || opts.disableRedaction === true ||
      opts.redactSecrets === false))
    throw new TypeError(
      "secret redaction cannot be disabled; remove redact/disableRedaction options");
}

/**
 * Deep-clone `value` into a log/audit-safe shape. Never mutates input,
 * never throws on hostile input (cycles/depth capped, getters that
 * throw become "[UNREADABLE]", BigInt becomes string).
 * opts: { includeFullAddresses = false, maxStringLength = 512,
 *         maxDepth = 8, maxKeys = 100 }
 */
export function redactForLog(value, opts = {}) {
  assertRedactionNotDisabled(opts);
  const cfg = {
    includeFullAddresses: opts.includeFullAddresses === true,
    maxStringLength: Number.isFinite(opts.maxStringLength)
      ? Math.min(100000, Math.max(16, Math.floor(opts.maxStringLength))) : 512,
    maxDepth: Number.isFinite(opts.maxDepth)
      ? Math.min(32, Math.max(1, Math.floor(opts.maxDepth))) : 8,
    maxKeys: Number.isFinite(opts.maxKeys)
      ? Math.min(10000, Math.max(1, Math.floor(opts.maxKeys))) : 100,
  };
  const seen = new WeakSet();
  // Total node budget on top of per-object caps: a doubling DAG
  // (shared references, not a cycle) must not expand exponentially.
  const budget = { nodes: 10000 };
  const walk = (v, depth) => {
    if (typeof v === "string") return redactString(v, cfg);
    if (typeof v === "bigint") return v.toString();
    if (v === null || typeof v === "number" || typeof v === "boolean")
      return typeof v === "number" && !Number.isFinite(v) ? String(v) : v;
    if (v === undefined || typeof v === "function" || typeof v === "symbol")
      return undefined;
    if (v instanceof Date)
      return Number.isNaN(v.getTime()) ? null : v.toISOString();
    if (v instanceof Uint8Array) return REDACTED; // bytes may be a key
    if (depth > cfg.maxDepth) return "[TRUNCATED:depth]";
    if (--budget.nodes < 0) return "[TRUNCATED:budget]";
    if (seen.has(v)) return "[CIRCULAR]";
    seen.add(v);
    try {
      if (v instanceof Error)
        return { name: redactString(String(v.name || "Error"), cfg),
          message: redactString(String(v.message || ""), cfg) };
      if (Array.isArray(v) || v instanceof Set)
        return [...v].slice(0, cfg.maxKeys).map((x) => {
          const r = walk(x, depth + 1);
          return r === undefined ? null : r;
        });
      if (v instanceof Map) {
        const out = {};
        let count = 0;
        for (const [k, child] of v) {
          if (count++ >= cfg.maxKeys) { out["[TRUNCATED:keys]"] = true; break; }
          const key = String(k);
          if (isMemoField(key)) continue;
          const safeKey = redactString(key, cfg);
          out[safeKey] = isSecretField(key) ? REDACTED
            : walk(child, depth + 1);
        }
        return out;
      }
      const out = {};
      let count = 0;
      for (const k of Object.keys(v)) {
        if (count++ >= cfg.maxKeys) { out["[TRUNCATED:keys]"] = true; break; }
        if (isMemoField(k)) continue; // omitted, not even a placeholder
        const safeKey = redactString(String(k), cfg);
        if (isSecretField(k)) { out[safeKey] = REDACTED; continue; }
        let child;
        try { child = v[k]; } catch { out[safeKey] = "[UNREADABLE]"; continue; }
        const r = walk(child, depth + 1);
        if (r !== undefined) out[safeKey] = r;
      }
      return out;
    } finally { seen.delete(v); }
  };
  const result = walk(value, 0);
  return result === undefined ? null : result;
}

// --- Correlation IDs -------------------------------------------------
const CORRELATION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{7,127}$/;
/** Return the id if it is safe to log/echo, else null. Rejects
 *  whitespace/control characters (log/header injection), overlong and
 *  secret-shaped values. */
export function sanitizeCorrelationId(value) {
  if (typeof value !== "string" || !CORRELATION_ID_RE.test(value)) return null;
  if (/\bS[A-Z2-7]{55}\b/.test(value)) return null;
  return value;
}
export function generateCorrelationId() {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  if (c && typeof c.getRandomValues === "function") {
    const bytes = c.getRandomValues(new Uint8Array(16));
    return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  }
  // Last resort (no WebCrypto): time + counter. Not unguessable; hosts
  // on such runtimes should supply their own IDs.
  generateCorrelationId.counter = (generateCorrelationId.counter || 0) + 1;
  return `cid-${Date.now().toString(36)}-${generateCorrelationId.counter}`;
}

// --- Structured logger ----------------------------------------------
export const LOG_LEVELS = Object.freeze(
  { debug: 20, info: 30, warn: 40, error: 50 });
const RESERVED_FIELDS = new Set(["timestamp", "level", "event", "service",
  "version", "correlationid", "schema"]);

function normalizeSink(sink) {
  if (sink === undefined || sink === null)
    return (line) => { if (typeof console !== "undefined") console.log(line); };
  if (typeof sink === "function") return sink;
  if (Array.isArray(sink)) return (line) => { sink.push(line); };
  if (typeof sink.write === "function") return (line) => sink.write(`${line}\n`);
  throw new TypeError("logger sink must be a function, an array, or { write(line) }");
}

/**
 * createLogger({ sink, level = "info", service, version, now,
 *   includeFullAddresses, maxStringLength, base })
 * sink receives one JSON string per record (plus the record object as
 * second argument). Logging never throws: sink failures are counted
 * in logger.stats().dropped and swallowed so observability can never
 * break the payment path it observes.
 */
export function createLogger(opts = {}) {
  assertRedactionNotDisabled(opts);
  const sink = normalizeSink(opts.sink);
  const minLevel = LOG_LEVELS[opts.level] ?? LOG_LEVELS.info;
  const now = typeof opts.now === "function" ? opts.now : () => Date.now();
  const service = typeof opts.service === "string" && opts.service
    ? opts.service.slice(0, 64) : "stellar-preflight";
  const version = typeof opts.version === "string" ? opts.version.slice(0, 32) : null;
  const redactOpts = { includeFullAddresses: opts.includeFullAddresses === true,
    maxStringLength: opts.maxStringLength };
  const base = (opts.base && typeof opts.base === "object" && !Array.isArray(opts.base))
    ? opts.base : {};
  const stats = { written: 0, dropped: 0, filtered: 0 };

  function make(bindings) {
    const boundCorrelationId = sanitizeCorrelationId(bindings.correlationId);
    const logger = {
      stats: () => ({ ...stats }),
      child(extra = {}) {
        const merged = { ...bindings,
          ...(extra && typeof extra === "object" ? extra : {}) };
        // An invalid child correlation id must not silently inherit a
        // spoofed one, nor lose tracing: mint a fresh id.
        if (extra && "correlationId" in extra &&
            !sanitizeCorrelationId(extra.correlationId))
          merged.correlationId = generateCorrelationId();
        return make(merged);
      },
      log(level, event, fields = {}) {
        const lvl = LOG_LEVELS[level] ? level : "info";
        if (LOG_LEVELS[lvl] < minLevel) { stats.filtered++; return null; }
        const safeEvent = typeof event === "string" && event.trim()
          ? event.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 128)
          : "invalid_event";
        const rawFields = (fields && typeof fields === "object" && !Array.isArray(fields))
          ? fields : { value: fields };
        const merged = {};
        for (const src of [bindings, rawFields])
          for (const [k, v] of Object.entries(src))
            if (!RESERVED_FIELDS.has(normKey(k)) && normKey(k) !== "correlationid")
              merged[k] = v;
        const correlationId = sanitizeCorrelationId(rawFields.correlationId) ||
          boundCorrelationId || generateCorrelationId();
        const t = now();
        const record = {
          schema: OBSERVABILITY_SCHEMA,
          timestamp: new Date(Number.isFinite(t) ? t : Date.now()).toISOString(),
          level: lvl, event: safeEvent, service,
          ...(version ? { version } : {}),
          correlationId,
          ...redactForLog(merged, redactOpts),
        };
        try {
          sink(JSON.stringify(record), record);
          stats.written++;
        } catch { stats.dropped++; }
        return record;
      },
    };
    for (const lvl of Object.keys(LOG_LEVELS))
      logger[lvl] = (event, fields) => logger.log(lvl, event, fields);
    return logger;
  }
  return make({ ...base,
    correlationId: sanitizeCorrelationId(opts.correlationId) || undefined });
}

// --- Metrics counters (in-memory) ------------------------------------
const METRIC_NAME_RE = /^[a-z][a-z0-9_]{0,63}$/;
const LABEL_KEY_RE = /^[a-zA-Z_][a-zA-Z0-9_]{0,31}$/;

/**
 * createMetricsRegistry({ maxSeries = 1000, now, includeFullAddresses })
 * Counters only increase (negative/NaN increments throw). Label values
 * are capped, address-masked and secret-redacted; series cardinality
 * is capped — new series beyond maxSeries are dropped and counted in
 * snapshot().droppedSeries instead of growing memory without bound.
 */
export function createMetricsRegistry(opts = {}) {
  assertRedactionNotDisabled(opts);
  const maxSeries = Number.isFinite(opts.maxSeries)
    ? Math.min(100000, Math.max(1, Math.floor(opts.maxSeries))) : 1000;
  const now = typeof opts.now === "function" ? opts.now : () => Date.now();
  const includeFullAddresses = opts.includeFullAddresses === true;
  const series = new Map(); // key -> { name, labels, value }
  const summaries = new Map(); // name -> { count, sum, min, max }
  let droppedSeries = 0;

  function cleanLabels(labels) {
    if (labels === undefined || labels === null) return {};
    if (typeof labels !== "object" || Array.isArray(labels))
      throw new TypeError("metric labels must be a plain object");
    const entries = Object.entries(labels);
    if (entries.length > 8) throw new TypeError("at most 8 metric labels");
    const out = {};
    for (const [k, v] of entries) {
      if (!LABEL_KEY_RE.test(k)) throw new TypeError(`invalid metric label key: ${k}`);
      if (isSecretField(k) || isMemoField(k))
        throw new TypeError(`metric label ${k} must not carry secret/memo data`);
      let s = String(v).slice(0, 64);
      s = redactString(s, { includeFullAddresses, maxStringLength: 64 });
      out[k] = s;
    }
    return out;
  }
  const keyOf = (name, labels) =>
    `${name}|${Object.keys(labels).sort().map((k) => `${k}=${labels[k]}`).join(",")}`;

  return {
    inc(name, labels = {}, by = 1) {
      if (typeof name !== "string" || !METRIC_NAME_RE.test(name))
        throw new TypeError(`invalid metric name: ${String(name)}`);
      if (typeof by !== "number" || !Number.isFinite(by) || by <= 0)
        throw new TypeError("counter increment must be a positive finite number");
      const clean = cleanLabels(labels);
      const key = keyOf(name, clean);
      let entry = series.get(key);
      if (!entry) {
        if (series.size >= maxSeries) { droppedSeries++; return null; }
        entry = { name, labels: clean, value: 0 };
        series.set(key, entry);
      }
      entry.value += by;
      return entry.value;
    },
    get(name, labels = {}) {
      const entry = series.get(keyOf(name, cleanLabels(labels)));
      return entry ? entry.value : 0;
    },
    /** Duration/value summary (count/sum/min/max/mean), e.g. latency. */
    observe(name, value) {
      if (typeof name !== "string" || !METRIC_NAME_RE.test(name))
        throw new TypeError(`invalid metric name: ${String(name)}`);
      if (typeof value !== "number" || !Number.isFinite(value) || value < 0)
        throw new TypeError("observed value must be a non-negative finite number");
      let s = summaries.get(name);
      if (!s) { s = { count: 0, sum: 0, min: value, max: value }; summaries.set(name, s); }
      s.count++; s.sum += value;
      s.min = Math.min(s.min, value); s.max = Math.max(s.max, value);
      return s.count;
    },
    snapshot() {
      return {
        schema: OBSERVABILITY_SCHEMA,
        generatedAt: new Date(now()).toISOString(),
        counters: [...series.values()]
          .map((e) => ({ name: e.name, labels: { ...e.labels }, value: e.value }))
          .sort((a, b) => a.name.localeCompare(b.name) ||
            JSON.stringify(a.labels).localeCompare(JSON.stringify(b.labels))),
        summaries: Object.fromEntries([...summaries.entries()].map(([k, s]) =>
          [k, { count: s.count, sum: s.sum, min: s.min, max: s.max,
            mean: s.count ? s.sum / s.count : null }])),
        seriesCount: series.size, maxSeries, droppedSeries,
      };
    },
    reset() { series.clear(); summaries.clear(); droppedSeries = 0; },
  };
}

// --- Health checks ----------------------------------------------------
/**
 * createHealthChecker({ checks, timeoutMs = 1000, service, version,
 *   startedAt, now })
 * checks: { name: fn | { run: fn, critical = true } }. A check passes
 * by returning true/undefined/"ok"/{status:"ok"}; false, a thrown
 * error, {status:"down"|"degraded"} or a timeout fails it. Overall:
 * critical failure -> "down", other failure -> "degraded", else "ok".
 * Error text is redacted/masked before it leaves the process.
 */
export function createHealthChecker(opts = {}) {
  const checks = (opts.checks && typeof opts.checks === "object") ? opts.checks : {};
  const timeoutMs = Number.isFinite(opts.timeoutMs)
    ? Math.min(60000, Math.max(1, Math.floor(opts.timeoutMs))) : 1000;
  const now = typeof opts.now === "function" ? opts.now : () => Date.now();
  const startedAt = Number.isFinite(opts.startedAt) ? opts.startedAt : now();
  const service = typeof opts.service === "string" && opts.service
    ? opts.service.slice(0, 64) : "stellar-preflight";
  const version = typeof opts.version === "string" ? opts.version.slice(0, 32) : null;

  async function runOne(name, def) {
    const run = typeof def === "function" ? def : def && def.run;
    const critical = !(def && typeof def === "object" && def.critical === false);
    const t0 = Date.now();
    if (typeof run !== "function")
      return { status: "down", critical, latencyMs: 0,
        error: "check is not a function" };
    let timer;
    try {
      const result = await Promise.race([
        Promise.resolve().then(run),
        new Promise((_, reject) => {
          // No unref(): if the check hangs and nothing else holds the
          // event loop, an unref'd timer lets the process/test runner
          // exit with this promise still pending (CI Node 22 cancelled
          // 5 tests). The timer is always cleared in finally below.
          timer = setTimeout(() => reject(new Error(`timed out after ${timeoutMs}ms`)),
            timeoutMs);
        }),
      ]);
      const latencyMs = Date.now() - t0;
      if (result === false || result === "down" || result?.status === "down")
        return { status: "down", critical, latencyMs };
      if (result === "degraded" || result?.status === "degraded")
        return { status: "degraded", critical, latencyMs };
      return { status: "ok", critical, latencyMs };
    } catch (e) {
      return { status: "down", critical, latencyMs: Date.now() - t0,
        error: redactString(String(e?.message || e),
          { includeFullAddresses: false, maxStringLength: 256 }) };
    } finally { clearTimeout(timer); }
  }

  return {
    async check() {
      const names = Object.keys(checks).slice(0, 64);
      const results = {};
      for (const name of names)
        results[name.slice(0, 64)] = await runOne(name, checks[name]);
      const values = Object.values(results);
      const status = values.some((r) => r.critical && r.status === "down") ? "down"
        : values.some((r) => r.status !== "ok") ? "degraded" : "ok";
      return {
        schema: OBSERVABILITY_SCHEMA, status, service,
        ...(version ? { version } : {}),
        timestamp: new Date(now()).toISOString(),
        uptimeMs: Math.max(0, now() - startedAt),
        checks: results,
      };
    },
    /** Synchronous liveness shape (no dependency checks run). */
    status() {
      return { schema: OBSERVABILITY_SCHEMA, status: "ok", service,
        ...(version ? { version } : {}),
        timestamp: new Date(now()).toISOString(),
        uptimeMs: Math.max(0, now() - startedAt) };
    },
  };
}

// --- Audit trail ------------------------------------------------------
/**
 * createAuditTrail({ maxEntries = 1000, retentionMs = null, now,
 *   includeFullAddresses = false })
 * Append-only in-memory trail with configurable retention: entries
 * older than retentionMs expire and the trail never holds more than
 * maxEntries (oldest pruned first). Entries are redacted/masked with
 * the same privacy defaults as the logger and frozen on record;
 * list() returns copies. This is NOT durable storage — hosts that
 * need a tamper-evident record must ship exportJsonLines() output to
 * their own append-only store.
 */
export function createAuditTrail(opts = {}) {
  assertRedactionNotDisabled(opts);
  const now = typeof opts.now === "function" ? opts.now : () => Date.now();
  const redactOpts = { includeFullAddresses: opts.includeFullAddresses === true,
    maxStringLength: opts.maxStringLength };
  let maxEntries = 1000, retentionMs = null;
  const entries = [];
  let seq = 0, prunedExpired = 0, prunedOverflow = 0;

  function setRetention(cfg = {}) {
    if (cfg.maxEntries !== undefined) {
      if (!Number.isFinite(cfg.maxEntries) || cfg.maxEntries < 1)
        throw new TypeError("audit maxEntries must be a positive number");
      maxEntries = Math.min(1000000, Math.floor(cfg.maxEntries));
    }
    if (cfg.retentionMs !== undefined) {
      if (cfg.retentionMs !== null &&
          (!Number.isFinite(cfg.retentionMs) || cfg.retentionMs < 0))
        throw new TypeError("audit retentionMs must be null or a non-negative number");
      retentionMs = cfg.retentionMs;
    }
    prune();
    return { maxEntries, retentionMs };
  }
  function prune() {
    if (retentionMs !== null) {
      const cutoff = now() - retentionMs;
      while (entries.length && entries[0]._t < cutoff) {
        entries.shift(); prunedExpired++;
      }
    }
    while (entries.length > maxEntries) { entries.shift(); prunedOverflow++; }
  }
  setRetention({ maxEntries: opts.maxEntries ?? 1000,
    retentionMs: opts.retentionMs ?? null });

  return {
    record(event) {
      if (!event || typeof event !== "object" || Array.isArray(event))
        throw new TypeError("audit event must be an object with a type");
      const typeRaw = event.type ?? event.event;
      if (typeof typeRaw !== "string" || !typeRaw.trim())
        throw new TypeError("audit event requires a non-empty string type");
      const { type: _t, event: _e, timestamp: _ts, seq: _s,
        correlationId: rawCid, ...rest } = event;
      const t = now();
      const entry = Object.freeze({
        seq: ++seq,
        timestamp: new Date(t).toISOString(),
        type: typeRaw.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 128),
        correlationId: sanitizeCorrelationId(rawCid) || generateCorrelationId(),
        ...redactForLog(rest, redactOpts),
        _t: t,
      });
      entries.push(entry);
      prune();
      const { _t: _drop, ...pub } = entry;
      return Object.freeze({ ...pub });
    },
    list({ type, since, limit = 100 } = {}) {
      prune();
      const sinceMs = since instanceof Date ? since.getTime()
        : typeof since === "string" ? Date.parse(since)
        : Number.isFinite(since) ? since : null;
      const cap = Number.isFinite(limit)
        ? Math.min(10000, Math.max(0, Math.floor(limit))) : 100;
      return entries
        .filter((e) => (type === undefined || e.type === type) &&
          (sinceMs === null || e._t >= sinceMs))
        .slice(-cap)
        .map(({ _t, ...pub }) => JSON.parse(JSON.stringify(pub)));
    },
    exportJsonLines() {
      prune();
      return entries.map(({ _t, ...pub }) => JSON.stringify(pub)).join("\n");
    },
    setRetention,
    prune,
    stats() {
      prune();
      return { size: entries.length, maxEntries, retentionMs,
        prunedExpired, prunedOverflow,
        oldestAt: entries.length ? entries[0].timestamp : null,
        newestAt: entries.length ? entries[entries.length - 1].timestamp : null };
    },
    clear() { entries.length = 0; },
  };
}

// --- Convenience bundle ------------------------------------------------
/**
 * createObservability({ logger, metrics, audit, health, ...loggerOpts })
 * Wires logger + metrics + audit trail + health checker sharing the
 * same clock/privacy options, plus logPolicyDecision() which records
 * a policy decision (src/policy.js shape) in all three without ever
 * logging a full address, memo or secret.
 */
export function createObservability(opts = {}) {
  assertRedactionNotDisabled(opts);
  const now = typeof opts.now === "function" ? opts.now : () => Date.now();
  const shared = { now, service: opts.service, version: opts.version,
    includeFullAddresses: opts.includeFullAddresses === true };
  const logger = opts.logger || createLogger({ ...shared, sink: opts.sink,
    level: opts.level, maxStringLength: opts.maxStringLength });
  const metrics = opts.metrics || createMetricsRegistry(shared);
  const audit = opts.audit || createAuditTrail({ ...shared,
    maxEntries: opts.auditMaxEntries, retentionMs: opts.auditRetentionMs });
  const health = opts.health || createHealthChecker({ ...shared,
    checks: opts.healthChecks, timeoutMs: opts.healthTimeoutMs,
    startedAt: opts.startedAt });

  return {
    logger, metrics, audit, health,
    generateCorrelationId, sanitizeCorrelationId,
    /** Record a policy decision in metrics + audit + log. Accepts the
     *  evaluateAgentPolicy() result; only its auditEvent/reasonCodes
     *  are read, never the raw intent. */
    logPolicyDecision(decision, fields = {}) {
      const d = (decision && typeof decision === "object") ? decision : {};
      const auditEvent = (d.auditEvent && typeof d.auditEvent === "object")
        ? d.auditEvent : {};
      const decisionName = ["ALLOW", "DENY", "REQUIRE_APPROVAL"].includes(d.decision)
        ? d.decision : "DENY";
      const reasonCodes = Array.isArray(d.reasonCodes)
        ? d.reasonCodes.filter((c) => typeof c === "string").slice(0, 16) : [];
      const correlationId = sanitizeCorrelationId(fields.correlationId) ||
        sanitizeCorrelationId(auditEvent.correlationId) ||
        generateCorrelationId();
      try {
        metrics.inc("policy_decisions_total", { decision: decisionName });
        for (const code of reasonCodes)
          metrics.inc("policy_reason_total",
            { decision: decisionName, reason: code.slice(0, 64) });
      } catch { /* metrics must never break enforcement */ }
      const entry = audit.record({ type: "policy_decision", correlationId,
        decision: decisionName, reasonCodes,
        policyId: auditEvent.policyId ?? d.policyId ?? null,
        assetCode: auditEvent.assetCode ?? null,
        assetIssuer: auditEvent.assetIssuer ?? null,
        destination: auditEvent.destination ?? null,
        amount: auditEvent.amount ?? null,
        network: auditEvent.network ?? null });
      const lvl = decisionName === "ALLOW" ? "info" : "warn";
      logger[lvl]("policy_decision", { correlationId, decision: decisionName,
        reasonCodes, policyId: entry.policyId, assetCode: entry.assetCode,
        amount: entry.amount, destination: entry.destination });
      return entry;
    },
    snapshot() {
      return { schema: OBSERVABILITY_SCHEMA,
        timestamp: new Date(now()).toISOString(),
        health: health.status(), metrics: metrics.snapshot(),
        audit: audit.stats(), logger: logger.stats() };
    },
  };
}
