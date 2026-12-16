# Stellar Gatecheck 1.0.0-rc.3 (prerelease draft)

> Draft for the GitHub prerelease. Not published to npm; install from
> source (`git clone` + `npm install`). The unscoped npm name
> name at the time belonged to a different project — do not install
> it. (Historical note; renamed in v2.1.0.) A scoped publish (`@mohamad824/stellar-gatecheck`) is prepared
> in `docs/npm-publishing.md` but not performed.

The check a Stellar payment should pass before it is sent: per-row
GO / RISKY / WILL FAIL verdicts with exact reasons, ordered Repair
Plans with unsigned XDR per signer, batch aggregation, claimable
stranded audit, and agent surfaces (MCP + approval flow, REST, SDK).
No keys, no custody, no execution. GO describes ledger state at the
checked ledger — re-run gatecheck immediately before signing.

## Highlights since rc.2

- **Outbound webhooks, host-only** (`./webhooks`): HMAC-SHA256 +
  timestamp signing, anti-SSRF (https only, public-unicast DNS only,
  DNS pinning, no redirects), bounded retry (cap 5), secret never
  logged. No MCP/REST trigger; durability is the host's queue.
- **MCP server-side policy gate** (`GATECHECK_POLICY_PATH`): host
  policy enforced before any ledger read; `DENY` refuses,
  `REQUIRE_APPROVAL` refuses direct unsigned-XDR repair, batch spend
  accumulates against the daily limit, broken policy/state fails
  closed.
- **Anomaly heuristic scan** (`./anomaly`): labelled-assumption
  thresholds, no calibrated probability claimed.
- **Fee advisory** (`./fee-advice`): mode/p90 range with surge
  labelling; advisory only, the wallet owns the final fee.
- **Signer/multisig readiness** (`./signer-readiness`): fail-closed
  `unknown` on missing data; testnet 2-of-2 ground truth 3/3.
- **Provider/registry hardening**: explicit pagination truncation,
  cached-404 provenance, Horizon/RPC error parity, SAC derivation via
  injected SDK only, SEP-2 federation read-only, known-issuer
  registry expanded to 19 verified codes.
- **UX/load bounds**: web batch cap 500 rows / 1 MB with explicit
  warning (rows never silently dropped), debounced CSV preview,
  GO/RISKY badges age into STALE after 60 s, repair/optimizer
  computed for the displayed window only (exports cover all rows),
  batch-intelligence sibling edges de-quadratized (one edge per
  destination+asset group).
- **REST hardening within `rest@1`**: `GET /health` outside the
  concurrency cap, body cap counted in bytes, generic
  `request_failed` errors (no upstream/credentialed-URL echo,
  correlation id included), per-request deadline with
  `504 deadline_exceeded` + abort of cooperative batch work.
- **Docs/evidence**: README trimmed to problem/demo/one flow
  (history in `CHANGELOG.md`), benchmark quoted per tier only,
  wild-account measurement added (`npm run wild-accounts`,
  `docs/wild-accounts.md`) — real mainnet accounts re-checked
  read-only, explicitly not ground truth and kept separate from
  seeded numbers.

## Evidence

- Seeded testnet ground truth 54/54 (25 recipient + 5 sender +
  12 repair + 12 claimable), signer readiness 3/3 separate.
- Benchmark per tier, never combined: mock 128 rows accuracy 93.8%,
  recall 98.5%, FPR 11.7%; preserved testnet 26 rows accuracy 96.2%,
  recall 94.4%, FPR 0/8 (small n). Misses published in
  `docs/benchmark.md`.
- Wild accounts (2026-12-16): 50 recent mainnet payments re-checked,
  GO 39 / RISKY 2 / WILL_FAIL 9 / ERROR 0 — a measurement of verdict
  mix on real accounts, not accuracy (`docs/wild-accounts.md`).
- Claimable scan: 2,780 of the 5,000 oldest mainnet balances
  provably dead, 1,889.5 XLM reserve locked, mostly low-value legacy
  airdrop assets.

## Honest status

Release candidate, not stable 1.0. Adoption is not ready: zero
pilots, npm not published, CI not tracked. Quality gates and
limitations: `docs/quality-gates.md`, `docs/security-model.md`.
