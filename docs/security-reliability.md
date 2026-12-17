# Security & Reliability Report
- No secret keys in product code; seeding keys in-memory only (testnet).
- No signing, custody, or automatic execution anywhere; unsigned XDR only,
  structurally validated before presentation (allowlist, source, memo bounds).
- Human approval is digest-bound and expiring; the host must gate approval to an authenticated human — the default stdio server alone does not prevent an agent from fabricating an approval record.
- Untrusted strings sanitized/labelled; injection patterns flagged.
- Horizon failures surface as explicit ERROR verdicts, never silent GO;
  timeouts, bounded retries, cache does not poison on failure.
- Conservative claimable classification: PROVABLY_DEAD only when proven for
  every predicate anchor and clawback disabled; otherwise weaker labels.
- Provenance on every verdict; GO explicitly not a guarantee.
- rc.3: host-only signed webhooks (anti-SSRF, no MCP/REST trigger),
  MCP server-side policy gate fail-closed, explicit pagination
  truncation, cached-404 provenance, Horizon/RPC error parity.
- Tests: 613/613 unit/integration (master v2.1.7; v2.1.6 duplicate-reset/exponent + held-out #6, v2.1.2 held-out #4 gap fixes), ground truth
  54/54 + signer readiness 3/3 + SEP-41 transfer/admin 23/23
  (separate), benchmark per-tier with published misses (mock 128 rows
  92.19% re-run 2026-12-17 on v2.1.6, recall 100%, FPR 16.67% —
  down from 96.09% because the mock tier had not been re-measured
  since before the v2.1.2 fail-closed strictness; testnet 26 rows
  96.15% preserved),
  held-out #1 93 rows 90.32%, #2 198 rows 89.9%, #3 208 rows
  exact 93.8% / binary 95.2% (hash-locked before the v2.1.1 fixes),
  #4 blind 192 rows exact 73.4% (51 misses; fresh mechanisms exposed
  real gaps), #5 202 rows exact 96.0% / F1 97.0% (8 misses;
  hash-locked before the v2.1.2 gap fixes), #6 216 rows exact
  93.5% / precision 97.6% / recall 94.5% / F1 96.0% (14 misses;
  hash-locked before the v2.1.6 general fixes), all misses published,
  `npm run verify:benchmarks` 144 offline checks 0 failures.
- Known risks: Horizon public rate limits and EOL direction (RPC migration
  planned); registry of 19 verified codes, still incomplete; SAC
  derivation only via injected SDK, SEP-41 minimal verification +
  transfer/admin testnet ground truth 23/23 (generic Wasm tokens
  mock-tested only, not wired into core verdicts), SEP-2
  federation read-only (domain-server claim); webhook has no persistent
  outbox; anomaly thresholds are labelled assumptions; pilot zero;
  CI live on GitHub Actions (typecheck + tests + verify:benchmarks); npm v2.1.7 published 2026-12-17 (first publish v2.1.0 2026-12-16).
- Master Upgrade P0/P1: provider retry = exponential backoff + full
  jitter + Retry-After floor (capped 30s); circuit breaker (5 final
  failures → 30s fail-fast, half-open probe); LRU-bounded cache;
  REST bearer auth fail-closed on non-loopback + per-row upstream
  budget; batch cancellation via AbortSignal. Audit + measured
  numbers: docs/master-upgrade-audit.md, data/perf-batch.json.
