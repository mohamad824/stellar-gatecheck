# Outbound Webhooks (opt-in, host-only)

`src/webhooks.js` (export `./webhooks`) lets a **host application**
deliver signed event notifications to its own HTTPS endpoint — for
example "proposal created", "policy denied", or "payment confirmed"
from the host's own workflow. Nothing sends webhooks by default, and
no MCP tool or REST route can trigger one: a sender exists only when
the host explicitly constructs it with its endpoint secret. The
model/agent never supplies the URL, the secret, or the retry policy
(webhook-shaped tool arguments are refused by the guardian).

## Usage

```js
import { createWebhookSender } from "../src/webhooks.js";

const sender = createWebhookSender({
  secret: process.env.MY_WEBHOOK_SECRET, // >= 16 chars, host-generated
  allowedHosts: ["hooks.example.com"],   // optional exact-host allowlist
  // timeoutMs, maxAttempts (hard cap 5), baseDelayMs, maxDelayMs,
  // maxPayloadBytes, allowedPorts (default [443]), logger
});

const result = await sender.send({
  url: "https://hooks.example.com/preflight",
  type: "proposal.created",
  data: { proposalDigest, verdictStatus }, // host-chosen, no secrets
});
// result: { delivered, code, eventId, type, host, attempts, status }
```

Or from the environment (both variables required together; partial
config throws instead of silently disabling the webhook):

```js
import { webhookSenderFromEnv } from "../src/webhooks.js";
const cfg = webhookSenderFromEnv(); // null when unset
// PREFLIGHT_WEBHOOK_URL + PREFLIGHT_WEBHOOK_SECRET
// (+ optional PREFLIGHT_WEBHOOK_ALLOWED_HOSTS, comma-separated)
if (cfg) await cfg.sender.send({ url: cfg.url, type, data });
```

## Wire format

POST `application/json`, envelope
`{ schema: "stellar-preflight/webhook@1", id, type, createdAt, data }`
with headers:

- `x-preflight-event-id` — stable across retries (dedupe on this)
- `x-preflight-event-type`
- `x-preflight-timestamp` — unix seconds, fresh per attempt
- `x-preflight-signature` — `v1=<hex HMAC-SHA256(secret,
  "<timestamp>.<body>")>`

Receivers must verify the signature **and** reject stale timestamps
(replay window), then dedupe on the event id:

```js
import { verifyWebhookSignature } from "../src/webhooks.js";
const ok = verifyWebhookSignature(secret, req.headers["x-preflight-timestamp"],
  rawBody, req.headers["x-preflight-signature"]); // 300s tolerance
```

## SSRF defenses

Outbound webhooks are an SSRF surface, so delivery is refused unless
every check passes:

- **https only**; embedded credentials, fragments, and ports other
  than 443 (unless the host allowlists more) are refused. Exotic IPv4
  spellings (`0x7f.1`, `2130706433`, `0177.0.0.1`) are normalized by
  the URL parser before classification and cannot smuggle loopback.
- **Public unicast only**: IP-literal hosts and *every* DNS answer
  must be public. Loopback, RFC1918, link-local (including the cloud
  metadata address `169.254.169.254`), CGNAT, documentation/
  benchmark ranges, multicast, reserved space, IPv6 loopback/ULA/
  link-local/multicast, ORCHIDv1/v2, and IPv4-mapped/translated/
6to4/NAT64 embeddings of
  non-public addresses are refused. One private answer among public
  ones refuses the delivery (mixed answers are a rebinding signal).
  `localhost`, `*.local`, `*.internal`, and single-label names are
  refused before DNS.
- **DNS pinning**: the default transport connects to the validated
  IP itself (TLS SNI and certificate verification still use the
  hostname), so the answer cannot change between validation and
  connect (rebinding/TOCTOU).
- **Redirects are never followed**: a 3xx is a failed delivery
  (`redirect_refused`), so a public endpoint cannot bounce delivery
  into private space. Fix the endpoint URL instead.
- **Bounded**: payload bytes (default 64 KiB, hard cap 256 KiB),
  per-attempt timeout (default 5s), attempts (default 3, hard cap
  5), exponential backoff with jitter, `Retry-After` honoured up to
  a 60s cap. Retries happen only on network errors, 429, and 5xx —
  never on other 4xx. Response bodies are drained up to 64 KiB and
  discarded.
- **Secret hygiene**: the secret never appears in results, errors,
  or logs (log entries carry event type, hostname, status, attempt
  only — no path/query, headers, or body). A payload containing the
  secret itself, or a Stellar secret-seed-shaped string, is refused
  before anything is sent.

Delivery is bounded end-to-end: `totalTimeoutMs` (default 60s) is a
wall-clock deadline covering DNS, every attempt and backoff sleep —
a hanging resolver/transport cannot extend `send()` past it
(`deadline_exceeded`). Response bodies are capped at 64 KiB and an
oversize body settles the attempt immediately instead of hanging.
Byte secrets (`Uint8Array`/`Buffer`) are copied at construction and
their utf8/hex/base64/base64url spellings are refused in payloads
and scrubbed from logs, same as string secrets. Signature
verification fails closed on non-finite `nowSeconds`/
`toleranceSeconds` and caps tolerance at 3600s.

## Semantics and limits

Delivery is at-least-once within the retry budget; `send()` resolves
(never rejects for delivery/validation failures) with a stable code:
`delivered`, `invalid_url`, `ssrf_refused`, `payload_refused`,
`redirect_refused`, `http_error`, `network_error`, `dns_error`.
There is no persistent outbox: hosts that need durability must queue
events in their own storage and call `send()` from their worker, and
must treat `delivered: false` as an operator-visible failure, not
silently drop it. A custom `transport`/`resolveHost` can be injected
by the host (tests do this); a custom transport receives the
already-validated URL and pinned public address and must not follow
redirects to unvalidated targets.
