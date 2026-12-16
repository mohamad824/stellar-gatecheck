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
- Tests: 71/71 unit/integration (incl. defensibility suite), ground truth
  54/54, benchmark 154 rows with published misses.
- Known risks: Horizon public rate limits and EOL direction (RPC migration
  planned); registry of 7 issuers; no SAC/SEP-41/federation checks yet;
  CI badge pending workflow-scope authorization; npm publish pending account.
- Master Upgrade P0/P1: provider retry = exponential backoff + full
  jitter + Retry-After floor (capped 30s); circuit breaker (5 final
  failures → 30s fail-fast, half-open probe); LRU-bounded cache;
  REST bearer auth fail-closed on non-loopback + per-row upstream
  budget; batch cancellation via AbortSignal. Audit + measured
  numbers: docs/master-upgrade-audit.md, data/perf-batch.json.
