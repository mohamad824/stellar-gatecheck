# Master Upgrade — Phase Zero audit + P0/P1 performance & reliability

Scope of this phase: architecture/dependency/security audit, measured
batch performance, and the P0/P1 reliability fixes below. Version
stays 0.8.1 in this phase; the Master Upgrade release is 0.9.0 and
version synchronization happens in the final phase. The v0.8.1 state
is preserved as git tag `v0.8.1` on commit `de89fbd` (193 tests), so
v8 remains referenceable exactly as shipped.

## Architecture (as audited)

```
web (index.html/app.js) ─┐
CLI (cli.mjs)            │
MCP (mcp.mjs, Guardian)  ├─► verdict engines (pure, no network)
REST (src/rest.js)       │    core / repair / claimable /
SDK (package exports)   ─┘    intelligence / optimizer / asset /
                              failure / savings / sdp / approval
                                   │
                          LedgerProvider (src/provider.js)
                          ├─ HorizonProvider (full)
                          └─ RpcProvider (injected SDK, typed gaps)
```

- `src/core.js` (~1.2k lines): pure verdict logic, batch snapshot
  windows (100-row chunks, opening/closing ledger), capacity and
  duplicate aggregation, receipts. No Horizon paths.
- `src/provider.js`: the only ledger I/O. TTL + ledger-tagged cache,
  freshness gate (GO only on readable, fresh data), typed capability
  errors, request stats.
- Surfaces share engines: web, CLI, MCP (16 tools), REST (rest@1,
  loopback default), SDK exports. No signing code path anywhere;
  approval flow is propose → human approval → unsigned handoff.
- Tests: 193 at v0.8.1 → 207 after this phase (`npm test`).

## Dependencies

- Runtime: exactly one, `@stellar/stellar-sdk@17.5.0` (XDR building /
  RPC). Core/provider/guardian/rest are dependency-free (node:http,
  node:crypto, global fetch), which keeps the browser build and the
  audit surface small.
- `npm audit` could not be completed in this environment (registry
  policy blocked the audit endpoint); dependency vulnerability state
  is therefore **unverified here**, not claimed clean. Re-run in CI.
- Node >= 20 (`engines`). No install scripts of our own.

## Feature inventory (verified present)

Recipient + sender readiness, repair plans with unsigned XDR per
signer, batch manifest/optimizer/intelligence, claimable stranded
audit (conservative PROVABLY_DEAD), asset identity vs risk signals,
failure taxonomy + historical sample, savings simulation (labelled
model), SDP example adapter (not an official plugin), agent approval
with exact-XDR digest + signature verifier, verdict receipts,
benchmarks (mock + live-labelled), metrics from recorded data only.

## Security risk register

| # | Risk | State after this phase |
|---|------|------------------------|
| S1 | REST bound non-loopback without auth (HOST env) → open amplification proxy | **Fixed**: fail-closed. Non-loopback bind throws without `opts.authToken`/`GATECHECK_AUTH_TOKEN`, incl. explicit `listen(port, host)`; token enforced as Bearer (timing-safe compare) on all routes except `GET /health`; explicit `allowUnauthenticatedNonLoopback` opt-out for proxied deployments |
| S2 | REST amplification: 500-row batch cost the same rate budget as one check; cold provider per request defeated cache | **Fixed**: per-row upstream budget (default 2000 charged rows/min/IP, 429 `upstream_budget_exceeded`); providers shared per kind+network across requests so TTL/ledger-tagged cache + breaker persist |
| S3 | Provider retry: fixed delays, no jitter, Retry-After ignored → thundering herd against a rate-limiting Horizon | **Fixed**: exponential backoff + full jitter, Retry-After (seconds/HTTP-date) as floor capped at 30s, `maxRetries` clamped 0..5 |
| S4 | No circuit breaker: a down provider was hammered by every batch row | **Fixed**: 5 consecutive final failures → 30s open, fail-fast `PROVIDER_UNAVAILABLE`, single half-open probe; Horizon + RPC |
| S5 | Unbounded provider cache in long-lived REST/MCP processes | **Fixed**: LRU-bounded (default 2048 entries), in-flight dedupe for identical concurrent reads |
| S6 | Batch concurrency unvalidated (0/NaN → zero workers/holes; huge → unbounded burst) | **Fixed**: clamped 1..32, default 16 |
| S7 | MCP head-of-line blocking: one slow batch stalled every later tool call; new provider per call | **Fixed**: bounded tool queue (default 4, `GATECHECK_MCP_CONCURRENCY`), replies correlated by JSON-RPC id (may arrive out of order), signing handoff serialized on a mutex (anti-replay), shared client per network, drain on stdin close |
| S8 | Secrets in inputs echoed in verdicts/receipts | Already mitigated pre-phase: sanitization + scrubbing, secret-shaped tool args refused |
| S9 | False GO from stale/malformed provider data | Already mitigated pre-phase: freshness/uncertainty gate, snapshot span, malformed ≠ default; unchanged this phase |
| S10 | Dependency vulnerabilities | **Unverified** (audit endpoint blocked here); single runtime dep; re-run `npm audit` in CI |
| S11 | REST/MCP rate limits are per-process/per-IP only; distributed abuse needs a proxy/WAF | Accepted, documented; auth token + budgets bound single-source load |
| S12 | `toStroops` inputs >40 chars now return null (was huge BigInt) | Deliberate: beyond int64 stroops, invalid-amount verdict either way; bounds memo keys |

## Batch performance baseline vs after (measured)

Deterministic mock Horizon, 2 ms/request, median of 3 interleaved
A/B rounds on the same machine (`scripts/perf-batch.mjs`,
`data/perf-batch.json`; repeats kept in the data file). Scenario:
distinct destinations, shared source + issuer.

| Rows | Baseline v0.8.1 | After | Δ median | Upstream req | Heap Δ (after) |
|------|----------------:|------:|---------:|-------------:|---------------:|
| 10 | 38.2 ms | 34.6 ms | −9% | 15 → 15 | 1.3 MB |
| 100 | 66.0 ms | 48.2 ms | −27% | 105 → 105 | 1.5 MB |
| 500 | 359.8 ms | 196.6 ms | −45% | 513 → 513 | 5.9 MB |
| 1000 | 657.6 ms | 548.1 ms | −17% | 1023 → 1023 | 14.7 MB |
| 500 over 50 dests | 214.9 ms | 187.6 ms | −13% | 63 → 63 | 5.5 MB |

Notes, honestly: upstream count is unchanged against HorizonProvider
because its cache already deduped shared reads; the win there is CPU
(bounded pure-function memoization of address validation / decimal
parsing, per-chunk dedupe above the provider, concurrency 8→16 with
clamping). The dedupe win is upstream-visible for providers without
their own cache (unit-tested: 50 rows sharing source/issuer/fee =
1 read each) and across REST requests (shared provider; second
identical check = ≤2 fresh-ledger reads, was 6). Cache-hit ratio
against the provider drops after dedupe because lookups are
eliminated before reaching the cache — upstream requests, not hit
ratio, is the comparable load metric. Machine load variance is high;
absolute numbers are this-machine/mock-latency only.

Live-limited check (mainnet Horizon, single run): 10 identical USDC
rows → 4 upstream requests total (opening/closing ledger + account +
fee), 1691 ms, real-network latency dominates. No live 500/1000-row
run was done (would be load against a public provider for no extra
signal beyond the mock + dedupe counts).

## Reliability changes (this phase)

- Batch: per-chunk lookup dedupe (account/fee/reserve, failure
  eviction), concurrency clamp + default 16, cooperative
  cancellation via `opts.signal` (unstarted rows = explicit
  ERROR/`cancelled` with receipt, progress still completes, no
  network read for cancelled rows), partial failure per row kept.
- Provider: backoff+jitter+Retry-After, circuit breaker, bounded
  LRU cache, in-flight dedupe, richer `statsSnapshot()`
  (circuitOpenRejections, dedupedInFlight, cacheEntries, breaker).
- REST: shared providers, per-row upstream budget, bearer auth +
  fail-closed non-loopback (above), schema exposes limits/auth.
- MCP: bounded concurrent tool calls + handoff mutex + shared
  clients (above).
- CLI `rest`: honours `HOST`/`GATECHECK_AUTH_TOKEN` with the same
  fail-closed rule. Reproduce perf: `npm run perf:batch`.

## Plan / remaining

1. Final phase: bump to 0.9.0 everywhere (version.js is the single
   source; consistency test enforces), CHANGELOG/README documenting
   the v8 (tag `v0.8.1`) → v9 split.
2. Re-run `npm audit` where the registry allows; pin/upgrade SDK if
   findings appear.
3. Consider: adaptive concurrency from breaker/429 signals; RPC
   retry once SDK error shapes are classified; per-token REST
   budgets if multi-tenant use appears.
4. `.github/` was not touched in this phase (per instructions).
