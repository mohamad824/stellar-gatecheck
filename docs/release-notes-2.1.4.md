# Stellar Gatecheck 2.1.4 — Tech hardening (2026-12-17)

Behaviour-changing release: three fail-closed bug fixes, new
generated/resilience evidence, an honest SEP coverage matrix, and a
new SEP-7 parser subpath. **v2.1.4 is not published to npm yet** —
npm still serves 2.1.0 (published 2026-12-16, maintainer mzul7734);
publish waits for explicit maintainer go-ahead.

- Property-based invariants (`test/property-invariants.test.mjs`,
  deterministic mulberry32 seed `20261217`, overridable via
  `GATECHECK_PROPERTY_SEED`): 5,276 generated evaluations across
  five invariants — insufficient spendable/capacity is never GO,
  decreasing balance/limit never raises the verdict (possible
  ledger states only; impossible states are malformed provider
  data by design), amount parse/format roundtrip within int64,
  receipt + canonicalJson determinism, repair steps preserve
  amount and destination. Zero violations at the fixed seed;
  generated-case evidence, not a proof.
- Horizon resilience (`test/horizon-resilience.test.mjs`):
  timeout/abort (including a response body that never settles),
  429 with Retry-After as backoff floor and hostile Retry-After
  capped, transient vs permanent 500 per role
  (destination/ledger/issuer/source/fee), network throw, broken
  JSON, 400 not retried, 404 semantics per role, partial/truncated
  data, circuit breaker open/half-open, failover to a secondary
  endpoint. Every failure mode fails closed — RISKY or ERROR,
  never GO — with bounded retries.
- Three bugs the new tests found, fixed: (1) a fee read that threw
  (500/timeout/broken JSON) could still let a recipient-only
  verdict reach GO; it now downgrades to RISKY
  `fee_estimate_unavailable`, while a provider returning no
  estimate keeps the legacy fee-absent behaviour. (2) A truncated
  full-envelope Horizon account record (`account_id` present but
  verdict-feeding fields missing) was silently defaulted
  (liabilities 0, counts 0, signers unflagged); it is now marked
  `provider_data_malformed` and downgrades to RISKY for
  destination/issuer/source alike. Bound: records without
  `account_id` keep the documented legacy/mock tolerance
  unchanged. (3) The split-payment repair alternative could
  underpay when `ceil(amount/remaining)` exceeded the 100-tranche
  cap; it is now withheld in that case (primary raise-limit +
  full-payment path unchanged).
- SEP coverage matrix (`docs/sep-coverage.md`, guarded by
  `test/sep-coverage.test.mjs`): SEP-29 supported reader-side;
  SEP-1/2/7/41 partial with the exact side and bound stated;
  SEP-10/24/31/45 not supported by design (signed auth / anchor
  flows are outside the keyless, non-custodial scope).
- New subpath `stellar-gatecheck/sep7` (`parseSep7PayUri`,
  `validateSep7Payment`): fail-closed SEP-7 pay-URI
  parsing/validation — G/M checksum, positive decimal amount
  (≤7 fraction digits, int64), asset_code/asset_issuer pairing,
  per-type memo rules, unknown parameters flagged. Only
  `web+stellar:pay`; `web+stellar:tx` is rejected explicitly as
  out of scope. `callback`/`origin_domain`/`signature` are
  reported, never executed, trusted, or verified. A structurally
  valid URI is not a safe payment: the gatecheck verdict is still
  required before signing.
- Exports: root + 35 subpaths (36 exports, all with TypeScript
  declarations; `npm run typecheck` green, consumer project
  imports every subpath).

Test-count reconciliation: 479 at v2.0.1, 516 at v2.1.2, 518 on
master after CodeQL test-alert split, 519 at v2.1.3, 568 at
v2.1.4 (597 in the `node --test` runner total including 29
subtests).
