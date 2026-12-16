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
- Tests: 317/317 unit/integration (RC 1.0.0-rc.3), ground truth
  54/54 + signer readiness 3/3 (separate), benchmark per-tier with
  published misses (mock re-run on rc.3 unchanged; testnet preserved).
- Known risks: Horizon public rate limits and EOL direction (RPC migration
  planned); registry of 19 verified codes, still incomplete; SAC
  derivation only via injected SDK (SEP-41 on-chain unverified), SEP-2
  federation read-only (domain-server claim); webhook has no persistent
  outbox; anomaly thresholds are labelled assumptions; pilot zero;
  CI untracked pending workflow-scope authorization; npm not published.
- Master Upgrade P0/P1: provider retry = exponential backoff + full
  jitter + Retry-After floor (capped 30s); circuit breaker (5 final
  failures → 30s fail-fast, half-open probe); LRU-bounded cache;
  REST bearer auth fail-closed on non-loopback + per-row upstream
  budget; batch cancellation via AbortSignal. Audit + measured
  numbers: docs/master-upgrade-audit.md, data/perf-batch.json.
