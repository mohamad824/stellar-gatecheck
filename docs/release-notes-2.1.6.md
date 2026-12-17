# Stellar Gatecheck 2.1.6 — Duplicate-reset narrowing, exact exponent amounts, held-out #6 (2026-12-17)

Behaviour-changing release implementing exactly the two general
fixes decided in `docs/heldout6-plan.md` before held-out #6 was
run, then measuring that set once. **v2.1.6 is not published to
npm yet** — npm still serves 2.1.0 (published 2026-12-16,
maintainer mzul7734); publish waits for explicit maintainer
go-ahead.

- Duplicate reset narrowed to issuer supply cycles
  (`src/core.js` `flagDuplicatePayments`): an intervening
  submitted opposite-direction row clears duplicate identity only
  when one side is the asset issuer (mint→burn→mint /
  burn→mint→burn through the issuer). An ordinary round trip,
  partial return, third-party row, native round trip, or failed
  intervening row no longer resets — a repeated identical
  disbursement after funds return is flagged `duplicate_payment`
  RISKY again (held-out #5's only FN, N030.3). Plain repeats and
  retry-after-failure semantics unchanged.
- Exact-BigInt exponent amount parsing for user input
  (`parseInputAmountStroops`): `1e2`, `3.21e2`, `1E-7` parse with
  mantissa digits as one BigInt and an integer power-of-ten
  shift — no `Number`/`parseFloat` in the path. The result must
  be whole stroops within int64; sub-stroop (`1e-8`), over-int64
  (`1e100`), negative, and malformed forms are rejected. Work is
  bounded before any BigInt power: total length ≤ 40, mantissa
  digits ≤ 32, exponent digits ≤ 4, |exponent| ≤ 40, so
  `1e1000000` is rejected by inspection (no exponent DoS).
  Canonicalization output is plain decimal, so duplicate identity
  and receipts are representation-independent (`1e1` duplicates
  `10`; approval digest of `5e0` equals `5`). Provider-data
  parsing (`toStroops` / canonical provider decimals) stays
  strict plain-decimal; the agent-policy and spending-reservation
  host surfaces and the SEP-7 parser keep refusing exponent form.
- Policy classes deliberately unchanged: muxed+memo RISKY,
  subentry-consistency RISKY, SEP-29 garbage values RISKY,
  extreme fee estimates RISKY (never WILL_FAIL on an estimate).
- Held-out #6 (216 rows, GO 89 / RISKY 64 / WILL_FAIL 63;
  dataset hash-locked 2026-12-17T00:28:12Z, sha256
  `101806cfaf52bdcb37c48c4f9c86e9d5a9249e2305635a303c86b27d553920a4`,
  before these fixes): exact verdict match **93.5%** (202/216),
  binary accuracy 95.4%, precision 97.6%, recall 94.5%, F1 96.0%,
  **14 misses published** in `docs/heldout-benchmark-6.md`.
  First run scored exact 92.1% (17 misses); five claimable misses
  traced to a clear runner bug — milliseconds passed where
  `auditBalance` contracts unix seconds — fixed transparently
  and re-run once, no product rule or label changed. Remaining
  misses include the mint-burn-mint row whose burn leg comes from
  a third account (not the mint recipient), so the exact-opposite
  supply-cycle reset does not clear it; published as-is.
- Public benchmark mock tier re-run 2026-12-17
  (`--mock-only --preserve-testnet`): mock 128 rows accuracy
  **92.2%**, recall 100.0%, FPR 16.7% (10 FP, 0 FN), down from
  96.1% / 98.5% / 6.7% on 2026-12-16. The mock tier had not been
  re-measured since before the v2.1.2 fail-closed strictness
  fixes, so the drop is mostly earlier policy meeting older mock
  labels: exponent row F04 now passes; subentry-consistency and
  asset-code strictness flag 7 formerly-GO rows; two memo rows
  changed severity. Preserved testnet tier unchanged: 26 rows
  accuracy 96.2%, recall 94.4%, FPR 0.0% (run 2026-12-15, not
  re-run). `npm run verify:benchmarks` now recomputes held-out
  #1–#6 as well: **144 checks, 0 failures**.
- Exports unchanged: root + 35 subpaths (36 exports, all with
  TypeScript declarations; `npm run typecheck` green).

Test-count reconciliation: 479 at v2.0.1, 516 at v2.1.2, 519 at
v2.1.3, 568 at v2.1.4, 583 at v2.1.5, 601 at v2.1.6 (630 in the
`node --test` runner total including subtests; 18 new tests in
`test/v216-heldout6-fixes.test.mjs`, including a property test
proving exponent spellings equal the plain-decimal parser).
