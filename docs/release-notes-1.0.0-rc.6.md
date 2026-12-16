# Stellar Pre-Flight v1.0.0-rc.6 (prerelease)

Pre-transaction security and intelligence layer for Stellar payments
and AI agents. Release candidate — not production-ready as a hosted
service; conditionally ready as a self-hosted library/prototype.

## Highlights
- Batch throughput (mock, interleaved vs rc.5): unique 500 rows
  199.1→145.6 ms, unique 1000 385.1→287.1 ms, duplicate 500/50
  193.9→101.1 ms; identical verdicts and upstream request counts.
- Dynamic issuer verification (SEP-1 stellar.toml): two-way
  home_domain binding, fail-closed UNKNOWN, provenance+confidence,
  `safetyLabel: null` always — identity verified is not "safe".
- Cross-call spending reservations for MCP policy gate: splitting
  payments across calls can no longer bypass the daily limit;
  read-only `policy_status` / `policy_reserve_preview` (18 tools).
- Wild mainnet sample enlarged to 500 rows: GO 295 / RISKY 37 /
  WILL_FAIL 168 / ERROR 0 — sender-drift dominated, explicitly not
  an accuracy claim.

## Verification
405/405 tests. Benchmark per-tier unchanged (mock 93.75% acc /
6.7% FPR after rc.4 fixes, testnet ground truth 96.15%).

## Known limitations
Pilot: none. npm: not published (unscoped name belongs to another
project; scoped `@mohamad824/stellar-preflight` prepared, publish
not authorized). CI workflow not tracked. SEP-41 on-chain not
verified. Approval human-identity proof remains the host's job.

Demo: https://mohamad824.github.io/stellar-preflight/
