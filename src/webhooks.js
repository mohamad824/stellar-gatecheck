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
//   cap, response body drained up to a cap and discarded.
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

export const WEBHOOK_SCHEMA = "stellar-preflight/webhook@1";
export const WEBHOOK_SIGNATURE_HEADER = "x-preflight-signature";
export const WEBHOOK_TIMESTAMP_HEADER = "x-preflight-timestamp";
export const WEBHOOK_EVENT_ID_HEADER = "x-preflight-event-id";
export const WEBHOOK_EVENT_TYPE_HEADER = "x-preflight-event-type";

const HARD_MAX_ATTEMPTS = 5;
const HARD_MAX_PAYLOAD_BYTES = 256 * 1024;
const HARD_MAX_TIMEOUT_MS = 30_000;
const HARD_MAX_DELAY_MS = 60_000;
const MAX_RESPONSE_BYTES = 64 * 1024;
const STELLAR_SECRET_RE = /\bS[A-Z2-7]{55}\b/;
const EVENT_TYPE_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

// ---------------------------------------------------------------------
// IP classification: public unicast only.
// ---------------------------------------------------------------------
function ipv4Octets(ip) {
  const parts = String(ip).split(".");
  if (parts.length !== 4) return null;
  const octets = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : NaN));
  return octets.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)
    ? octets : null;
}
function isPublicIpv4(o) {
  const [a, b, c] = o;
  if (a === 0 || a === 10 || a === 127) return false;      // this-host, RFC1918, loopback
  if (a === 169 && b === 254) return false;                // link-local + cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return false;       // RFC1918
  if (a === 192 && b === 168) return false;                // RFC1918
  if (a === 100 && b >= 64 && b <= 127) return false;      // CGNAT 100.64/10
  if (a === 192 && b === 0 && c === 0) return false;       // 192.0.0/24 special
  if (a === 192 && b === 0 && c === 2) return false;       // TEST-NET-1
  if (a === 198 && b === 51 && c === 100) return false;    // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return false;     // TEST-NET-3
  if (a === 198 && (b === 18 || b === 19)) return false;   // benchmarking 198.18/15
  if (a === 192 && b === 88 && c === 99) return false;     // 6to4 relay anycast (deprecated)
  if (a >= 224) return false;                              // multicast + reserved + broadcast
  return true;
}
// Expand an IPv6 literal to 8 hextets, or null. Handles "::" and a
// trailing embedded IPv4 (already normalized away by URL parsing for
// URL hosts, but DNS answers / direct calls may carry it).
function ipv6Hextets(ip) {
  let s = String(ip).toLowerCase().split("%")[0]; // zone id: stripped, link-local still caught below
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (v4) {
    const o = ipv4Octets(v4[1]);
    if (!o) return null;
    s = s.slice(0, -v4[1].length) +
      ((o[0] << 8) | o[1]).toString(16) + ":" + ((o[2] << 8) | o[3]).toString(16);
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const parse = (part) => part === "" ? []
    : part.split(":").map((h) => (/^[0-9a-f]{1,4}$/.test(h) ? parseInt(h, 16) : NaN));
  let groups;
  if (halves.length === 2) {
    const left = parse(halves[0]), right = parse(halves[1]);
    if (left.length + right.length > 7) return null;
    groups = [...left, ...Array(8 - left.length - right.length).fill(0), ...right];
  } else groups = parse(s);
  return groups.length === 8 && groups.every((n) => Number.isInteger(n))
    ? groups : null;
}
const embeddedV4 = (hi, lo) => [hi >> 8, hi & 0xff, lo >> 8, lo & 0xff];
function isPublicIpv6(g) {
  const [a, b, c, d, e, f, h, i] = g;
  if (g.every((n) => n === 0)) return false;                       // :: unspecified
  if (g.slice(0, 7).every((n) => n === 0) && i === 1) return false; // ::1 loopback
  if ((a & 0xffc0) === 0xfe80) return false;                       // fe80::/10 link-local
  if ((a & 0xfe00) === 0xfc00) return false;                       // fc00::/7 unique-local
  if ((a & 0xff00) === 0xff00) return false;                       // ff00::/8 multicast
  if (a === 0x2001 && b === 0x0db8) return false;                  // documentation
  if (a === 0x0100 && (b & 0xffc0) === 0) return false;            // 100::/64 discard-only
  if (a === 0x2001 && b === 0x0000) return false;                  // Teredo (embeds IPv4)
  if (a === 0x2001 && b === 0x0002) return false;                  // benchmarking
  if (a === 0x2001 && (b & 0xfff0) === 0x0010) return false;       // ORCHID
  // IPv4-mapped ::ffff:a.b.c.d and IPv4-compatible ::a.b.c.d
  if (a === 0 && b === 0 && c === 0 && d === 0 && e === 0 &&
      (f === 0xffff || f === 0))
    return isPublicIpv4(embeddedV4(h, i));
  if (a === 0x0064 && b === 0xff9b)                                // NAT64 well-known/local-use
    return b === 0xff9b && c === 0 && d === 0 && e === 0 && f === 0
      ? isPublicIpv4(embeddedV4(h, i)) : false;
  if (a === 0x2002) return isPublicIpv4(embeddedV4(b, c));         // 6to4 embeds relay IPv4
  return true;
}
/** True only for a public unicast IP literal (v4 or v6). */
export function isPublicIp(ip) {
  const kind = isIP(String(ip ?? ""));
  if (kind === 4) { const o = ipv4Octets(ip); return o !== null && isPublicIpv4(o); }
  if (kind === 6) { const g = ipv6Hextets(ip); return g !== null && isPublicIpv6(g); }
  return false;
}

// ---------------------------------------------------------------------
// URL validation (synchronous part; DNS is checked at send time).
// ---------------------------------------------------------------------
const BLOCKED_HOST_SUFFIXES = [".local", ".internal", ".intranet",
  ".corp", ".home", ".lan", ".localhost", ".invalid", ".test",
  ".example", ".onion"];
/**
 * Validate a webhook endpoint URL. Returns { ok, problems, url, host,
 * port, ipLiteral }. `allowedHosts` (exact hostnames, host config)
 * and `allowedPorts` (default [443]) further restrict endpoints.
 * Note: the URL parser normalizes exotic IPv4 spellings
 * (0x7f.1, 2130706433, 0177.0.0.1) to dotted-quad before we see
 * them, so those cannot smuggle a private address past the check.
 */
export function validateWebhookUrl(raw, { allowedHosts = null,
    allowedPorts = [443] } = {}) {
  const problems = [];
  let url = null;
  try { url = new URL(String(raw ?? "")); }
  catch { return { ok: false, problems: ["url is not a valid URL"], url: null }; }
  if (url.protocol !== "https:") problems.push("webhook url must use https");
  if (url.username || url.password)
    problems.push("webhook url must not embed credentials");
  if (url.hash) problems.push("webhook url must not carry a fragment");
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const port = url.port === "" ? 443 : Number(url.port);
  if (!allowedPorts.includes(port))
    problems.push(`webhook port ${port} is not allowed (host allowlist: ${allowedPorts.join(", ")})`);
  const ipKind = isIP(host);
  if (ipKind) {
    if (!isPublicIp(host))
      problems.push("webhook host is a non-public IP address (loopback/private/link-local/metadata/reserved refused)");
  } else {
    if (!host || host === "localhost" || host.endsWith(".localhost") ||
        !host.includes(".") ||
        BLOCKED_HOST_SUFFIXES.some((s) => host.endsWith(s)))
      problems.push("webhook host is not a public DNS name");
    if (/[^a-z0-9.-]/.test(host) || host.includes("..") ||
        host.startsWith(".") || host.startsWith("-"))
      problems.push("webhook host contains invalid characters");
  }
  if (allowedHosts !== null) {
    const allowed = allowedHosts.map((h) => String(h).toLowerCase());
    if (!allowed.includes(host))
      problems.push("webhook host is not on the host-configured allowlist");
  }
  return { ok: problems.length === 0, problems,
    url: problems.length === 0 ? url : null, host, port,
    ipLiteral: ipKind !== 0 };
}

// ---------------------------------------------------------------------
// Signing (HMAC-SHA256 over "<unixSeconds>.<body>").
// ---------------------------------------------------------------------
function requireSecret(secret) {
  const ok = (typeof secret === "string" && secret.length >= 16) ||
    (secret instanceof Uint8Array && secret.length >= 16);
  if (!ok)
    throw new TypeError("webhook secret must be a string/bytes of at least 16 characters (host-generated, e.g. 32 random bytes hex)");
  return secret;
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
  if (!Number.isInteger(ts) || Math.abs(nowSeconds - ts) > toleranceSeconds)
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
  "timeoutMs", "maxAttempts", "baseDelayMs", "maxDelayMs",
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
    const req = httpsRequest({
      host: pinnedAddress, port, method: "POST",
      path: url.pathname + url.search,
      servername: isIP(host) ? undefined : host,
      rejectUnauthorized: true, timeout: timeoutMs,
      headers: { ...headers, host: url.host },
    }, (res) => {
      let drained = 0;
      res.on("data", (chunk) => {
        drained += chunk.length;
        if (drained > MAX_RESPONSE_BYTES) res.destroy();
      });
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers }));
      res.on("error", () => resolve({ status: res.statusCode, headers: res.headers }));
    });
    req.on("timeout", () => req.destroy(new Error("webhook request timed out")));
    req.on("error", reject);
    req.end(body);
  });
}

/**
 * Create an opt-in webhook sender. Host config only — never build
 * this from model/tool arguments.
 *   createWebhookSender({ secret, allowedHosts?, allowedPorts?,
 *     timeoutMs?, maxAttempts?, baseDelayMs?, maxDelayMs?,
 *     maxPayloadBytes?, userAgent?, logger? })
 * Test seams (host-supplied): transport, resolveHost, sleep, now,
 * random. A custom transport receives the already-validated URL and
 * the pinned public address; it must not follow redirects to
 * unvalidated targets (the default transport never follows any).
 * send({ url, type, data, id? }) resolves (never rejects for
 * delivery/validation failures) to
 *   { delivered, code, eventId, type, host, attempts, status }
 * with code "delivered" | "invalid_url" | "ssrf_refused" |
 * "payload_refused" | "redirect_refused" | "http_error" |
 * "network_error" | "dns_error".
 */
export function createWebhookSender(config = {}) {
  if (!config || typeof config !== "object" || Array.isArray(config))
    throw new TypeError("webhook sender config must be an object");
  for (const k of Object.keys(config))
    if (!SENDER_KEYS.has(k))
      throw new TypeError(`unknown webhook sender config key "${k}" (refusing to guess its meaning)`);
  const secret = requireSecret(config.secret);
  const secretText = typeof secret === "string" ? secret : null;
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
    if (secretText && out.includes(secretText))
      out = out.split(secretText).join("[REDACTED]");
    return out.replace(/\bS[A-Z2-7]{55}\b/g, "[REDACTED]");
  };

  async function send(event = {}) {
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
        createdAt: new Date(now()).toISOString(), data: event.data ?? null });
    } catch { return done(false, "payload_refused", 0, null, host); }
    if (Buffer.byteLength(body, "utf8") > maxPayloadBytes)
      return done(false, "payload_refused", 0, null, host);
    if ((secretText && body.includes(secretText)) || STELLAR_SECRET_RE.test(body))
      return done(false, "payload_refused", 0, null, host);

    // Resolve + validate EVERY answer before any connection; pin the
    // first. IP-literal hosts were already validated synchronously.
    let pinnedAddress = check.ipLiteral ? host : null;
    if (!pinnedAddress) {
      let answers;
      try { answers = await resolveHost(host); }
      catch { return done(false, "dns_error", 0, null, host); }
      if (!Array.isArray(answers) || answers.length === 0)
        return done(false, "dns_error", 0, null, host);
      if (!answers.every((a) => isPublicIp(a)))
        return done(false, "ssrf_refused", 0, null, host);
      pinnedAddress = answers[0];
    }

    let lastStatus = null, lastCode = "network_error", retryAfterMs;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const timestamp = Math.floor(now() / 1000);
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
        response = await transport({ url, host, port, pinnedAddress,
          method: "POST", headers, body, timeoutMs, attempt });
      } catch (e) {
        lastCode = "network_error";
        log({ event: "webhook_attempt_failed", code: lastCode, type,
          host, attempt, error: scrub(e?.message) });
      }
      if (response) {
        lastStatus = Number(response.status) || null;
        if (lastStatus >= 200 && lastStatus < 300)
          return done(true, "delivered", attempt, lastStatus, host);
        if (lastStatus >= 300 && lastStatus < 400)
          // Never follow: the Location could point anywhere,
          // including private space. The host must fix the endpoint.
          return done(false, "redirect_refused", attempt, lastStatus, host);
        lastCode = "http_error";
        const retryable = lastStatus === 429 || lastStatus >= 500;
        if (!retryable)
          return done(false, lastCode, attempt, lastStatus, host);
        retryAfterMs = parseRetryAfter(response.headers, now);
      }
      if (attempt < maxAttempts) {
        const backoff = Math.min(maxDelayMs,
          baseDelayMs * 2 ** (attempt - 1));
        const jittered = backoff * (0.5 + random() * 0.5);
        const wait = Math.min(HARD_MAX_DELAY_MS,
          Math.max(jittered, retryAfterMs ?? 0));
        retryAfterMs = undefined;
        if (wait > 0) await sleep(wait);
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
