# Stellar Gatecheck — held-out benchmark #3 (locked, not yet run)

**Status: locked, not yet run.** No row of this set has been run through
`gatecheckOne`/`gatecheckBatch`. This document is the pre-run record; the
single measurement run happens only after the rule fixes this set is meant
to measure, and its results (including every miss) will replace this
pre-run text via `node scripts/heldout3-benchmark.mjs`.

Dataset: [`data/heldout3-scenarios.json`](../data/heldout3-scenarios.json),
sha256 `eaa8ea7a7593106b48606ee006c581f953298d96213c4520b208977ccd003cf1`,
locked 2026-12-16T11:37:26Z. The runner
([`scripts/heldout3-benchmark.mjs`](../scripts/heldout3-benchmark.mjs),
`npm run heldout3-benchmark`) refuses to run if the file's hash differs
from the constant recorded before the first run.
`node scripts/heldout3-benchmark.mjs --check-only` verifies the lock, zero
scenario-name overlap, and materialization without computing any verdict.

## Why a third held-out set

Held-out #1 (93 rows) and #2 (198 rows) are published and their misses
analysed. Fixes motivated by those misses (clawback-trustline risk, muxed
source, self-payment netting, batch fee-pool accounting) cannot honestly
be measured on #1/#2 again — those sets become in-sample regression for
the mechanisms they exposed. This set was therefore authored and
hash-locked **before** any of those fixes and before any of its rows was
run, so the post-fix measurement is a genuine held-out measurement.

## Integrity protocol

1. `data/heldout3-scenarios.json` was written first: 180 scenarios, 208
   verdict rows, each with an expected verdict and a protocol rationale,
   derived from Stellar protocol semantics (result-code behaviour, SEP-29,
   trustline/liability/reserve arithmetic, muxed-account and self-payment
   semantics, fail-closed provider-data handling) — not from current code
   behaviour. No row was run through the product before locking, and no
   label was adjusted to match it.
2. The dataset sha256 above was recorded in the runner before the first
   run; the runner refuses to run against an edited dataset, so expected
   values cannot be quietly changed after seeing verdicts.
3. Scenario names have zero overlap with the public benchmark and
   held-out #1/#2 (enforced by `--check-only`), and no row is a copy of a
   #1/#2 row. Address fixtures use a fresh seed namespace
   (`stellar-preflight-heldout-v3:`); the #1/#2 namespaces and datasets
   are unchanged.
4. The measurement run happens once, after the fixes. Misses are
   published, not tuned away. Once a miss here motivates a rule change,
   this set stops being held-out for that change and a fresh set must be
   authored and locked before re-measuring.

## Label definitions

- `GO` — the payment succeeds on-ledger and carries no material hazard
  for the recipient/sender beyond ordinary operation.
- `RISKY` — the payment would succeed (or cannot be proven to fail), but
  carries a hazard or unreadable uncertainty: clawback exposure,
  unverified/look-alike issuer identity, malformed provider data,
  SEP-29 ambiguity, duplicate-payment or dual-identifier reconciliation
  hazard, or a fee estimate that may not be payable.
- `WILL_FAIL` — the payment provably fails or must not be sent:
  op_no_trust / op_not_authorized / op_line_full / op_underfunded /
  op_no_destination, invalid amount, missing SEP-29-required memo, or a
  minimum fee that cannot be paid.

Policy-disputed areas are labelled **consistently with the retained
fail-closed product policy, declared here and in the dataset `lockNote`
rather than silently favouring the product**:

- SEP-29 `config.memo_required` values other than `'1'`/`'0'` are
  malformed data → `RISKY` (not "no memo needed").
- Identical duplicate batch rows after the first → `RISKY` (Stellar has
  no idempotency; they would succeed on-chain).
- A fee estimate above spendable → `RISKY`, not `WILL_FAIL` (an estimate
  is not a certainty; the base fee may still succeed). A minimum fee
  that provably cannot be paid is `WILL_FAIL`.
- Muxed destination plus memo → `RISKY` (dual-identifier reconciliation
  hazard).

## Categories (208 rows)

| category | rows |
|---|---:|
| clawback-variants | 24 |
| muxed-source-dest | 20 |
| batch-aggregation-fee-pool | 47 |
| trustline-limit-auth | 20 |
| reserve-liabilities | 20 |
| memo-sep29 | 14 |
| issuer-identity-flags | 16 |
| existence-amount-edges | 16 |
| self-payment-netting | 15 |
| provider-malformed-3 | 16 |

Expected mix: GO 95, RISKY 55, WILL_FAIL 58.

Clawback-trustline, muxed-source, self-payment and batch fee-pool
families are deliberately re-probed in fresh variants because fixes for
them are planned; the remaining categories broaden coverage (trustline
limit/authorization, reserve/subentry/liabilities, SEP-29, look-alike
issuer, nonexistent accounts, amount edges, batch aggregation/duplicates,
issuer flags/freeze, malformed provider data).

## Methodology (for the future run)

- Unit: one payment row; batch groups share one `gatecheckBatch` call and
  expected values assume sequential submission in row order
  (public-benchmark convention). Materialization and metric math are
  shared with held-out #1 (`scripts/heldout-benchmark.mjs`).
- Positive class: expected `RISKY`/`WILL_FAIL`; negative: expected `GO`.
  Predicted positive: verdict != `GO`. Precision = TP/(TP+FP),
  recall = TP/(TP+FN), F1 = harmonic mean; exact verdict match is also
  reported.
- Evidence tier: mock Horizon-shaped fixtures through the real
  `gatecheckOne`/`gatecheckBatch` path, seeded USDC/EURC registry like
  the public benchmark. No live attempt is made or claimed.

## Limitations

- Designed mock scenarios, not wild-account sampling and not live
  attempts: rates will describe this held-out suite only.
- Ground truth encodes the dataset author's reading of Stellar protocol
  semantics; a miss can be a detector gap, a scope boundary, or a
  disputed expectation (policy-labelled areas are declared above) —
  each miss will be published with its rationale for adjudication.
- Held-out means not in the public benchmark or held-out #1/#2 and never
  used for tuning; the author had read product documentation, held-out
  #1/#2 results and the miss analysis, so this is not a blinded
  evaluation.
- The seeded registry (USDC/EURC fixture issuers) mirrors the public
  benchmark setup; issuer-identity detection is only as good as the
  registry supplied.
- Once a miss here motivates a rule change, this set is no longer
  held-out for that change; a fresh set must be authored and locked
  before re-measuring.
