// Opt-in outbound webhooks for HOST applications (Node only).
//
// Nothing in this package sends a webhook by default, and no MCP tool
// or REST route can trigger one: a webhook exists only when the host
// explicitly constructs a sender with its own endpoint secret. The
// model/agent never supplies the URL, the secret, or the retry policy.
//
// Security model (outbound webhooks are an SSRF surface):
// - https only; embedded credentials, fragments and non-443 ports are
//   refused (host may allowlist extra ports / exact hostnames).
// - IP-literal hosts and every DNS answer must be a public unicast
//   address: loopback, RFC1918, link-local (incl. the cloud metadata
//   address 169.254.169.254), CGNAT, documentation/benchmark ranges,
//   multicast, reserved space, and IPv6 loopback/ULA/link-local/
//   multicast plus IPv4-mapped/6to4/NAT64 embeddings of any of those
//   are refused. One private answer among public ones refuses the
//   whole delivery (mixed answers are a rebinding signal).
// - The default transport connects to the validated IP itself (TLS
//   SNI + certificate verification still use the hostname), so a DNS
//   answer cannot change between validation and connect (TOCTOU /
//   DNS-rebinding). Redirects are never followed: a 3xx is a failed
//   delivery, so a public endpoint cannot bounce us to a private one.
// - Payloads are signed HMAC-SHA256 over "<timestamp>.<body>" with a
//   per-attempt timestamp; receivers must verify the signature AND
//   reject stale timestamps (verifyWebhookSignature does both) and
//   dedupe on the event id, which is stable across retries.
// - Bounded everything: payload bytes, per-attempt timeout, attempts
//   (hard cap 5), backoff with jitter, Retry-After honoured up to a
//   cap, response body drained up to a cap and discarded, and a TOTAL
//   deadline (totalTimeoutMs, default 60s) covering DNS + every
//   attempt + every sleep, enforced even when a host-supplied
//   transport/resolver/sleep ignores its timeout argument.
// - The secret never appears in results, errors or logs: log events
//   carry event type, hostname, status and attempt only (no path or
//   query, which may carry tokens; no headers; no body). A payload
//   that contains the secret itself, or a Stellar secret-seed-shaped
//   string, is refused before anything is sent.
//
// Delivery semantics: at-least-once within the retry budget, then the
// result reports delivered:false with a stable code. There is no
// persistent outbox here; hosts that need durability must queue the
// event in their own storage and call send() from their worker.

import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { lookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { isPublicIp, validatePublicHttpsUrl } from "./ssrf.js";
export { isPublicIp } from "./ssrf.js";

export const WEBHOOK_SCHEMA = "stellar-preflight/webhook@1";
export const WEBHOOK_SIGNATURE_HEADER = "x-preflight-signature";
export const WEBHOOK_TIMESTAMP_HEADER = "x-preflight-timestamp";
export const WEBHOOK_EVENT_ID_HEADER = "x-preflight-event-id";
export const WEBHOOK_EVENT_TYPE_HEADER = "x-preflight-event-type";

const HARD_MAX_ATTEMPTS = 5;
const HARD_MAX_PAYLOAD_BYTES = 256 * 1024;
const HARD_MAX_TIMEOUT_MS = 30_000;
const HARD_MAX_DELAY_MS = 60_000;
const HARD_MAX_TOTAL_TIMEOUT_MS = 300_000;
export const WEBHOOK_MAX_TOLERANCE_SECONDS = 3600;
const MAX_RESPONSE_BYTES = 64 * 1024;
const STELLAR_SECRET_RE = /\bS[A-Z2-7]{55}\b/;
const EVENT_TYPE_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

// ---------------------------------------------------------------------
// IP classification + URL validation live in src/ssrf.js (shared with
// federation SEP-2 lookups in src/provider.js, which must stay
// browser-safe). Re-exported here for the webhook public surface.
// ---------------------------------------------------------------------
/**
 * Validate a webhook endpoint URL. Returns { ok, problems, url, host,
 * port, ipLiteral }. `allowedHosts` (exact hostnames, host config)
 * and `allowedPorts` (default [443]) further restrict endpoints.
 */
export function validateWebhookUrl(raw, { allowedHosts = null,
    allowedPorts = [443] } = {}) {
  return validatePublicHttpsUrl(raw,
    { allowedHosts, allowedPorts, label: "webhook url" });
}

// ---------------------------------------------------------------------
// Signing (HMAC-SHA256 over "<unixSeconds>.<body>").
// ---------------------------------------------------------------------
function requireSecret(secret) {
  const ok = (typeof secret === "string" &&
      Buffer.byteLength(secret, "utf8") >= 16) ||
    (secret instanceof Uint8Array && secret.length >= 16);
  if (!ok)
    throw new TypeError("webhook secret must be a string/bytes of at least 16 bytes (host-generated, e.g. 32 random bytes hex)");
  // Copy byte secrets: later mutation of the caller's buffer must not
  // silently change (or zero) the signing key.
  return secret instanceof Uint8Array ? Buffer.from(secret) : secret;
}
// Every textual form a byte secret could leak in: raw utf8 (when the
// bytes are printable text), hex, base64 and base64url. Payload and
// log scrubbing check all of them; a string secret is its own form.
function secretForms(secret) {
  if (typeof secret === "string") return [secret];
  const buf = Buffer.from(secret);
  const forms = [buf.toString("hex"), buf.toString("base64"),
    buf.toString("base64url")];
  const utf8 = buf.toString("utf8");
  if (!utf8.includes("\uFFFD") && /^[\x20-\x7e]+$/.test(utf8))
    forms.push(utf8);
  return [...new Set(forms.filter((f) => f.length >= 16))];
}
export function signWebhookPayload(secret, timestampSeconds, body) {
  requireSecret(secret);
  return "v1=" + createHmac("sha256", secret)
    .update(`${timestampSeconds}.${body}`, "utf8").digest("hex");
}
/**
 * Receiver-side check: constant-time signature comparison plus a
 * freshness window (default 300s) so a captured delivery cannot be
 * replayed later. Receivers must ALSO dedupe on the event id.
 */
export function verifyWebhookSignature(secret, timestampSeconds, body,
    signature, { nowSeconds = Math.floor(Date.now() / 1000),
      toleranceSeconds = 300 } = {}) {
  try { requireSecret(secret); } catch { return false; }
  const ts = Number(timestampSeconds);
  // Non-finite now/tolerance must fail closed: Math.abs(x) > NaN is
  // false, which would have accepted any replayed timestamp forever.
  if (!Number.isSafeInteger(ts) || !Number.isFinite(nowSeconds) ||
      !Number.isFinite(toleranceSeconds) || toleranceSeconds < 0 ||
      toleranceSeconds > WEBHOOK_MAX_TOLERANCE_SECONDS ||
      Math.abs(nowSeconds - ts) > toleranceSeconds)
    return false;
  if (typeof body !== "string" || typeof signature !== "string") return false;
  const expected = Buffer.from(signWebhookPayload(secret, ts, body));
  const given = Buffer.from(signature.trim());
  return expected.length === given.length && timingSafeEqual(expected, given);
}

// ---------------------------------------------------------------------
// Sender.
// ---------------------------------------------------------------------
const SENDER_KEYS = new Set(["secret", "allowedHosts", "allowedPorts",
  "timeoutMs", "totalTimeoutMs", "maxAttempts", "baseDelayMs", "maxDelayMs",
  "maxPayloadBytes", "userAgent", "transport", "resolveHost",
  "sleep", "now", "random", "logger"]);
const clampInt = (v, lo, hi, fallback) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.floor(n))) : fallback;
};
const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function defaultResolveHost(hostname) {
  const answers = await lookup(hostname, { all: true, verbatim: true });
  return answers.map((a) => a.address);
}
// Default transport: connect to the pre-validated IP (pinning), TLS
// servername/certificate checked against the real hostname, no
// redirect following, capped response drain, hard timeout.
function pinnedHttpsTransport({ url, host, port, pinnedAddress,
    headers, body, timeoutMs }) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const settle = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadlineTimer);
      fn(value);
    };
    // Hard wall-clock deadline for the whole request. The socket
    // `timeout` option alone is an inactivity timeout: a server
    // trickling one byte at a time (or a response body past the
    // drain cap, destroyed without 'end'/'error') could otherwise
    // hang the delivery indefinitely.
    const deadlineTimer = setTimeout(() => {
      req.destroy(new Error("webhook request timed out"));
      settle(reject, new Error("webhook request timed out"));
    }, timeoutMs);
    const req = httpsRequest({
      host: pinnedAddress, port, method: "POST",
      path: url.pathname + url.search,
      servername: isIP(host) ? undefined : host,
      rejectUnauthorized: true, timeout: timeoutMs,
      headers: { ...headers, host: url.host },
    }, (res) => {
      const done = () => settle(resolve,
        { status: res.statusCode, headers: res.headers });
      const declared = Number(res.headers["content-length"]);
      if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) {
        // Status is already known; do not drain an oversize body.
        done();
        res.destroy();
        req.destroy();
        return;
      }
      let drained = 0;
      res.on("data", (chunk) => {
        drained += chunk.length;
        if (drained > MAX_RESPONSE_BYTES) {
          // Settle BEFORE destroying: destroy() may emit neither
          // 'end' nor 'error', which previously hung send() here.
          done();
          res.destroy();
          req.destroy();
        }
      });
      res.on("end", done);
      res.on("error", done);
      res.on("close", done);
      res.on("aborted", done);
    });
    req.on("timeout", () => {
      req.destroy(new Error("webhook request timed out"));
      settle(reject, new Error("webhook request timed out"));
    });
    req.on("error", (e) => settle(reject, e));
    req.end(body);
  });
}

/**
 * Create an opt-in webhook sender. Host config only — never build
 * this from model/tool arguments.
 *   createWebhookSender({ secret, allowedHosts?, allowedPorts?,
 *     timeoutMs?, totalTimeoutMs?, maxAttempts?, baseDelayMs?,
 *     maxDelayMs?, maxPayloadBytes?, userAgent?, logger? })
 * Test seams (host-supplied): transport, resolveHost, sleep, now,
 * random. A custom transport receives the already-validated URL and
 * the pinned public address; it must not follow redirects to
 * unvalidated targets (the default transport never follows any).
 * send({ url, type, data, id? }) resolves (never rejects for
 * delivery/validation failures) to
 *   { delivered, code, eventId, type, host, attempts, status }
 * with code "delivered" | "invalid_url" | "ssrf_refused" |
 * "payload_refused" | "redirect_refused" | "http_error" |
 * "network_error" | "dns_error" | "deadline_exceeded".
 */
export function createWebhookSender(config = {}) {
  if (!config || typeof config !== "object" || Array.isArray(config))
    throw new TypeError("webhook sender config must be an object");
  for (const k of Object.keys(config))
    if (!SENDER_KEYS.has(k))
      throw new TypeError(`unknown webhook sender config key "${k}" (refusing to guess its meaning)`);
  const secret = requireSecret(config.secret);
  const secretNeedles = secretForms(secret);
  const allowedHosts = config.allowedHosts === undefined ? null
    : Array.isArray(config.allowedHosts) && config.allowedHosts.length
      ? config.allowedHosts : (() => {
          throw new TypeError("allowedHosts must be a non-empty array of exact hostnames"); })();
  const allowedPorts = config.allowedPorts === undefined ? [443]
    : Array.isArray(config.allowedPorts) && config.allowedPorts.length &&
        config.allowedPorts.every((p) => Number.isInteger(p) && p > 0 && p < 65536)
      ? [...new Set(config.allowedPorts)] : (() => {
          throw new TypeError("allowedPorts must be a non-empty array of port numbers"); })();
  const timeoutMs = clampInt(config.timeoutMs, 100, HARD_MAX_TIMEOUT_MS, 5000);
  const totalTimeoutMs = clampInt(config.totalTimeoutMs, 100,
    HARD_MAX_TOTAL_TIMEOUT_MS, 60_000);
  const maxAttempts = clampInt(config.maxAttempts, 1, HARD_MAX_ATTEMPTS, 3);
  const baseDelayMs = clampInt(config.baseDelayMs, 0, HARD_MAX_DELAY_MS, 500);
  const maxDelayMs = clampInt(config.maxDelayMs, baseDelayMs, HARD_MAX_DELAY_MS, 8000);
  const maxPayloadBytes = clampInt(config.maxPayloadBytes, 256,
    HARD_MAX_PAYLOAD_BYTES, 64 * 1024);
  const transport = config.transport ?? pinnedHttpsTransport;
  const resolveHost = config.resolveHost ?? defaultResolveHost;
  const sleep = config.sleep ?? defaultSleep;
  const now = config.now ?? (() => Date.now());
  const random = config.random ?? Math.random;
  const logger = typeof config.logger === "function" ? config.logger : null;
  const userAgent = typeof config.userAgent === "string" &&
    /^[\x20-\x7e]{1,80}$/.test(config.userAgent)
    ? config.userAgent : "stellar-preflight-webhooks";
  // Log lines are built from scratch (never from the URL/error/body),
  // so the secret, path, query and payload cannot leak through them.
  const log = (fields) => { try { logger?.(Object.freeze({ ...fields })); } catch {} };
  const scrub = (text) => {
    let out = String(text ?? "").slice(0, 200);
    for (const needle of secretNeedles)
      if (out.includes(needle)) out = out.split(needle).join("[REDACTED]");
    return out.replace(/\bS[A-Z2-7]{55}\b/g, "[REDACTED]");
  };

  const nowMs = () => {
    const t = Number(now());
    return Number.isFinite(t) ? t : Date.now();
  };
  // Race a host-supplied async seam against a real timer: a resolver,
  // transport or sleep that ignores its timeout argument (or hangs
  // forever) cannot stretch send() past the total deadline.
  const DEADLINE = Symbol("webhook-deadline");
  function withDeadline(promise, ms) {
    if (!(ms > 0)) return Promise.resolve(DEADLINE);
    let timer;
    return Promise.race([
      Promise.resolve(promise),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(DEADLINE), ms);
      }),
    ]).finally(() => clearTimeout(timer));
  }

  async function send(event = {}) {
    const startedAt = performance.now();
    const remainingMs = () =>
      totalTimeoutMs - (performance.now() - startedAt);
    const type = typeof event?.type === "string" ? event.type : "";
    const eventId = typeof event?.id === "string" &&
      /^[A-Za-z0-9._-]{1,128}$/.test(event.id) ? event.id : randomUUID();
    const done = (delivered, code, attempts, status, host) => {
      const result = Object.freeze({ delivered, code, eventId,
        type: type || null, host: host ?? null, attempts, status: status ?? null });
      log({ event: "webhook_delivery", code, type: result.type,
        host: result.host, attempts, status: result.status, eventId });
      return result;
    };
    if (!EVENT_TYPE_RE.test(type))
      return done(false, "payload_refused", 0, null, null);
    const check = validateWebhookUrl(event.url, { allowedHosts, allowedPorts });
    if (!check.ok)
      return done(false,
        check.problems.some((p) => p.includes("non-public") ||
          p.includes("not a public") || p.includes("allowlist"))
          ? "ssrf_refused" : "invalid_url", 0, null, check.host || null);
    const { url, host, port } = check;

    let body;
    try {
      body = JSON.stringify({ schema: WEBHOOK_SCHEMA, id: eventId, type,
        createdAt: new Date(nowMs()).toISOString(), data: event.data ?? null });
    } catch { return done(false, "payload_refused", 0, null, host); }
    if (Buffer.byteLength(body, "utf8") > maxPayloadBytes)
      return done(false, "payload_refused", 0, null, host);
    if (secretNeedles.some((n) => body.includes(n)) ||
        STELLAR_SECRET_RE.test(body))
      return done(false, "payload_refused", 0, null, host);

    // Resolve + validate EVERY answer before any connection; pin the
    // first. IP-literal hosts were already validated synchronously.
    let pinnedAddress = check.ipLiteral ? host : null;
    if (!pinnedAddress) {
      let answers;
      try {
        answers = await withDeadline(
          Promise.resolve().then(() => resolveHost(host)), remainingMs());
      } catch { return done(false, "dns_error", 0, null, host); }
      if (answers === DEADLINE)
        return done(false, "deadline_exceeded", 0, null, host);
      if (!Array.isArray(answers) || answers.length === 0 ||
          answers.length > 64)
        return done(false, "dns_error", 0, null, host);
      if (!answers.every((a) => isPublicIp(a)))
        return done(false, "ssrf_refused", 0, null, host);
      pinnedAddress = answers[0];
    }

    let lastStatus = null, lastCode = "network_error", retryAfterMs;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (remainingMs() <= 0)
        return done(false, "deadline_exceeded", attempt - 1,
          lastStatus, host);
      const timestamp = Math.floor(nowMs() / 1000);
      const headers = {
        "content-type": "application/json",
        "content-length": String(Buffer.byteLength(body, "utf8")),
        "user-agent": userAgent,
        [WEBHOOK_EVENT_ID_HEADER]: eventId,
        [WEBHOOK_EVENT_TYPE_HEADER]: type,
        [WEBHOOK_TIMESTAMP_HEADER]: String(timestamp),
        [WEBHOOK_SIGNATURE_HEADER]: signWebhookPayload(secret, timestamp, body),
      };
      let response = null;
      try {
        response = await withDeadline(
          Promise.resolve().then(() => transport({ url, host, port,
            pinnedAddress, method: "POST", headers, body,
            timeoutMs: Math.max(1, Math.min(timeoutMs, remainingMs())),
            attempt })),
          Math.min(timeoutMs, remainingMs()));
      } catch (e) {
        lastCode = "network_error";
        log({ event: "webhook_attempt_failed", code: lastCode, type,
          host, attempt, error: scrub(e?.message) });
      }
      if (response === DEADLINE) {
        // Per-attempt timeout with total budget left: retryable
        // network error. Total budget exhausted: stop here.
        log({ event: "webhook_attempt_failed", code: "deadline_exceeded",
          type, host, attempt, error: "attempt exceeded its deadline" });
        if (remainingMs() <= 0)
          return done(false, "deadline_exceeded", attempt,
            lastStatus, host);
        lastCode = "network_error";
        response = null;
      }
      if (response) {
        const status = Number(response.status);
        lastStatus = Number.isInteger(status) && status >= 100 &&
          status <= 599 ? status : null;
        if (lastStatus === null) {
          lastCode = "network_error";
        } else if (lastStatus >= 200 && lastStatus < 300) {
          return done(true, "delivered", attempt, lastStatus, host);
        } else if (lastStatus >= 300 && lastStatus < 400) {
          // Never follow: the Location could point anywhere,
          // including private space. The host must fix the endpoint.
          return done(false, "redirect_refused", attempt, lastStatus, host);
        } else {
          lastCode = "http_error";
          const retryable = lastStatus === 429 || lastStatus >= 500;
          if (!retryable)
            return done(false, lastCode, attempt, lastStatus, host);
          retryAfterMs = parseRetryAfter(response.headers, nowMs);
        }
      }
      if (attempt < maxAttempts) {
        const backoff = Math.min(maxDelayMs,
          baseDelayMs * 2 ** (attempt - 1));
        const r = Number(random());
        const jittered = backoff *
          (0.5 + (Number.isFinite(r) ? Math.min(1, Math.max(0, r)) : 0.5) * 0.5);
        const wait = Math.min(HARD_MAX_DELAY_MS,
          Math.max(jittered, retryAfterMs ?? 0));
        retryAfterMs = undefined;
        if (wait > 0) {
          if (wait >= remainingMs())
            return done(false, "deadline_exceeded", attempt,
              lastStatus, host);
          const slept = await withDeadline(
            Promise.resolve().then(() => sleep(wait)), remainingMs());
          if (slept === DEADLINE)
            return done(false, "deadline_exceeded", attempt,
              lastStatus, host);
        }
      }
    }
    return done(false, lastCode, maxAttempts, lastStatus, host);
  }
  return Object.freeze({ send });
}
function parseRetryAfter(headers, now) {
  const raw = headers?.["retry-after"] ?? headers?.["Retry-After"];
  if (raw === undefined) return undefined;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0)
    return Math.min(HARD_MAX_DELAY_MS, seconds * 1000);
  const at = Date.parse(String(raw));
  return Number.isFinite(at)
    ? Math.min(HARD_MAX_DELAY_MS, Math.max(0, at - now())) : undefined;
}

/**
 * Host env opt-in: returns a sender only when BOTH
 * PREFLIGHT_WEBHOOK_URL and PREFLIGHT_WEBHOOK_SECRET are set (plus
 * optional PREFLIGHT_WEBHOOK_ALLOWED_HOSTS, comma-separated; the URL
 * host is always added). Partial config throws instead of silently
 * running without the webhook the operator asked for. The returned
 * `url` is the configured endpoint; nothing is sent until the host
 * calls sender.send({ url, type, data }).
 */
export function webhookSenderFromEnv(env = process.env, overrides = {}) {
  const url = env?.PREFLIGHT_WEBHOOK_URL;
  const secret = env?.PREFLIGHT_WEBHOOK_SECRET;
  if (!url && !secret) return null;
  if (!url || !secret)
    throw new TypeError("PREFLIGHT_WEBHOOK_URL and PREFLIGHT_WEBHOOK_SECRET must be set together (partial webhook config refused)");
  const check = validateWebhookUrl(url);
  if (!check.ok)
    throw new TypeError(`PREFLIGHT_WEBHOOK_URL refused: ${check.problems.join("; ")}`);
  const extra = String(env.PREFLIGHT_WEBHOOK_ALLOWED_HOSTS || "")
    .split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  const sender = createWebhookSender({ ...overrides, secret,
    allowedHosts: [...new Set([check.host, ...extra])] });
  return Object.freeze({ sender, url: check.url.toString(), host: check.host });
}
