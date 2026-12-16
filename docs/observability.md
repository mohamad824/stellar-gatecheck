# Observability

Structured logging, metrics counters, health checks and an audit
trail for hosts running Stellar Pre-Flight (`src/observability.js`,
export `stellar-preflight/observability`). Dependency-free, in-memory,
Node + browser. Persistence/shipping/alerting stay with the host:
pass a sink and forward lines to your log pipeline.

## Privacy defaults (fail-safe, not opt-in)

- **Secrets are always redacted and cannot be un-redacted.**
  Secret-shaped fields (`secret`, `password`, `private_key`,
  `mnemonic`, `seed`, `api_key`, `access_token`, `authorization`,
  `cookie`, `credential`, … in any casing/separator style), Stellar
  secret seeds (`S` + 55 base32 chars) anywhere in strings, Bearer
  tokens, JWT-shaped strings and bare mnemonic phrases become
  `"[REDACTED]"`. Passing `{ redact: false }` /
  `{ disableRedaction: true }` throws.
- **Memos are omitted entirely** — never logged, never audited
  (personal data + prompt-injection surface).
- **Full addresses are masked** to `GABC...WXYZ` everywhere,
  including inside free-text strings and metric label values, unless
  the host explicitly passes `includeFullAddresses: true`. Secrets
  stay redacted even then.
- **Reserved fields cannot be spoofed**: caller fields named
  `timestamp`/`level`/`event`/`correlationId`/… never override the
  record's own values.
- Hostile values (cycles, throwing getters, BigInt, deep nesting,
  overlong strings) are capped/placeholdered, never thrown through
  the logging path. Sink failures are counted (`logger.stats()`)
  and swallowed: observability must never break the payment path.

## Logger + correlation IDs

```js
import { createObservability } from "stellar-preflight/observability";

const obs = createObservability({
  sink: (line) => process.stdout.write(line + "\n"), // JSON per line
  service: "preflight-host", version: "1.2.3",
  auditMaxEntries: 5000, auditRetentionMs: 7 * 24 * 3600 * 1000,
});

const log = obs.logger.child({ correlationId: obs.generateCorrelationId() });
log.info("payment_checked", { status: "GO", destination: "G..." });
// {"schema":"stellar-preflight/observability@1","timestamp":"…",
//  "level":"info","event":"payment_checked","service":"preflight-host",
//  "correlationId":"…","status":"GO","destination":"GABC...WXYZ"}
```

`sanitizeCorrelationId(id)` accepts only
`[A-Za-z0-9][A-Za-z0-9._-]{7,127}` (no whitespace/control characters,
so IDs are safe to echo in headers and logs); anything else returns
`null` and callers mint a fresh ID. Levels: `debug < info < warn <
error`, filtered below the configured minimum.

## Metrics counters

```js
obs.metrics.inc("policy_decisions_total", { decision: "DENY" });
obs.metrics.observe("rest_request_duration_ms", 12.4);
obs.metrics.snapshot(); // { counters: [{name, labels, value}], summaries, … }
```

Counters only increase (negative/NaN increments throw). Label keys
are validated, values capped at 64 chars and address-masked;
secret/memo label keys throw. Series cardinality is capped
(`maxSeries`, default 1000): new series beyond the cap are dropped
and counted in `snapshot().droppedSeries` instead of growing memory
without bound. `observe()` keeps count/sum/min/max/mean summaries
(e.g. latency). All state is in-memory and resets on restart —
export `snapshot()` to your metrics system if you need history.

## Health checks

```js
const health = createHealthChecker({
  checks: {
    horizon: async () => { /* return true / throw */ },
    cache: { critical: false, run: async () => "degraded" },
  },
  timeoutMs: 1000,
});
await health.check();
// { status: "ok"|"degraded"|"down", uptimeMs, checks: { name:
//   { status, critical, latencyMs, error? } } }
```

Critical failure ⇒ `down`; non-critical failure/degradation ⇒
`degraded`. Each check is timeout-bounded and error text is
redacted/masked before it leaves the process. `health.status()` is
the synchronous liveness shape (no dependency checks run).

## Audit trail + retention

```js
obs.audit.record({ type: "policy_decision", decision: "DENY",
  destination: "G...", reasonCodes: ["daily_limit_exceeded"] });
obs.audit.list({ type: "policy_decision", limit: 50 });
obs.audit.exportJsonLines();          // ship to durable storage
obs.audit.setRetention({ maxEntries: 10000, retentionMs: 86400000 });
obs.audit.stats(); // { size, maxEntries, retentionMs, prunedExpired,
                   //   prunedOverflow, oldestAt, newestAt }
```

Append-only in-memory trail with configurable retention: entries
older than `retentionMs` expire, and the trail never holds more
than `maxEntries` (oldest pruned first; pruning is counted, not
silent). Entries get the same redaction/masking as logs and are
frozen on record; `list()` returns copies. This is **not** durable
or tamper-evident storage — hosts that need that must ship
`exportJsonLines()` output to their own append-only store.

`obs.logPolicyDecision(decision)` records a policy decision
(`src/policy.js`) into metrics (`policy_decisions_total`,
`policy_reason_total`), the audit trail and the log in one call,
reading only the decision's masked `auditEvent`. A malformed
decision records as `DENY`, never `ALLOW`.

## REST integration

```js
import { createRestServer } from "stellar-preflight/rest";
const server = createRestServer({ observability: obs });
```

With `opts.observability` supplied (a `createObservability()` bundle
or a partial `{ logger, metrics, health, audit }`):

- every response carries `x-correlation-id` (echoing a valid inbound
  header, otherwise freshly minted);
- requests are logged/counted by bounded route label + status class
  only (`rest_requests_total{route,status}`,
  `rest_request_duration_ms`) — never bodies, addresses, memos or
  attacker-chosen paths;
- `GET /health` gains an additive `observability` summary
  (`status`, `metricsSeries`, `auditSize`);
- `GET /v1/schema` reports `observability.enabled`.

Without the option, REST behaviour is unchanged apart from the
additive correlation header. Observability failures never fail a
request.
