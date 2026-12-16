# Stellar Gatecheck — held-out benchmark #2

Run 2026-12-16T03:53:00.082Z by `node scripts/heldout2-benchmark.mjs` (package 1.0.0-rc.7, Node v24.22.1).
Dataset: [`data/heldout2-scenarios.json`](../data/heldout2-scenarios.json), sha256 `4c2b88de82580ee72c02c9d2acc8c8cc94b5b9d8945582db841b82dcbe4a1712`, locked 2026-12-16T03:52:35Z before the first run; the runner refuses to run if the hash differs.
Raw rows, inputs, rationales, verdicts and finding codes: [`data/heldout2-benchmark.json`](../data/heldout2-benchmark.json).

## Why a second held-out set

Held-out #1 (`docs/heldout-benchmark.md`, 93 rows) is now published, so a
larger fresh set is needed to keep measuring without tuning on it. This
set has 198 rows across combined hazards, boundary sweeps, mixed-asset /
multi-sender / multi-destination batches, SEP-29 data-value variants,
issuer-flag combinations, malformed provider records, issuer-identity
variants, amount representations, and self/issuer-role payments. Scenario
names have zero overlap with the public benchmark and held-out #1
(checked by the runner), expected verdicts were written from protocol
semantics and locked by hash before any row was run, no verdict rule was
changed for this dataset, and misses below are published, not tuned away.
Known held-out-#1 miss mechanisms were deliberately not re-probed as
tuning targets. Once a miss motivates a rule change, this set stops
being held-out for that change.

## Methodology

- Unit: one payment row; batch groups share one `gatecheckBatch` call and
  expected values assume sequential submission in row order (public-benchmark
  convention). Materialization and metric math are shared with held-out #1
  (`scripts/heldout-benchmark.mjs`).
- Positive class: expected `RISKY`/`WILL_FAIL`; negative: expected `GO`.
  Predicted positive: verdict != `GO`. Precision = TP/(TP+FP),
  recall = TP/(TP+FN), F1 = harmonic mean.
- Evidence tier: mock Horizon-shaped fixtures through the real
  `gatecheckOne`/`gatecheckBatch` path, seeded USDC/EURC registry like the
  public benchmark. No live attempt is made or claimed.
- Expected mix: GO 101, RISKY 37, WILL_FAIL 60 (198 rows).

## Results

| rows | TP | FP | TN | FN | accuracy | precision | recall | F1 | FPR | FNR | exact verdict match |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 198 | 89 | 12 | 89 | 8 | 89.9% | 88.1% | 91.8% | 89.9% | 11.9% | 8.3% | 89.4% (177/198) |

### Confusion matrix (rows = expected, columns = verdict)

| expected \ verdict | GO | RISKY | WILL_FAIL | support | precision | recall | F1 |
|---|---:|---:|---:|---:|---:|---:|---:|
| GO | 89 | 7 | 5 | 101 | 91.8% | 88.1% | 89.9% |
| RISKY | 7 | 30 | 0 | 37 | 79.0% | 81.1% | 80.0% |
| WILL_FAIL | 1 | 1 | 58 | 60 | 92.1% | 96.7% | 94.3% |

### By category

| category | rows | TP | FP | TN | FN | precision | recall | F1 | exact match |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| combined-hazards | 24 | 16 | 0 | 6 | 2 | 100.0% | 88.9% | 94.1% | 87.5% |
| boundary-sweeps | 28 | 11 | 0 | 17 | 0 | 100.0% | 100.0% | 100.0% | 100.0% |
| batch-mixed | 52 | 13 | 3 | 33 | 3 | 81.3% | 81.3% | 81.3% | 88.5% |
| memo-data-variants | 16 | 2 | 5 | 9 | 0 | 28.6% | 100.0% | 44.4% | 68.8% |
| issuer-flag-combos | 12 | 5 | 0 | 5 | 2 | 100.0% | 71.4% | 83.3% | 83.3% |
| provider-malformed-2 | 20 | 18 | 0 | 2 | 0 | 100.0% | 100.0% | 100.0% | 100.0% |
| identity-variants | 16 | 8 | 0 | 8 | 0 | 100.0% | 100.0% | 100.0% | 100.0% |
| amount-representations | 16 | 9 | 3 | 4 | 0 | 75.0% | 100.0% | 85.7% | 81.3% |
| self-and-role | 14 | 7 | 1 | 5 | 1 | 87.5% | 87.5% | 87.5% | 85.7% |

## Misses (published, not hidden)

| id | category | scenario | expected | verdict | type | findings |
|---|---|---|---|---|---|---|
| K002 | combined-hazards | clawback destination with memo-required satisfied | RISKY | GO | FN | memo_required_satisfied, trustline_ok, known_issuer, sender_funded |
| K008 | combined-hazards | unknown code clawback destination | RISKY | GO | FN | trustline_ok, sender_funded |
| K024 | combined-hazards | fee estimate exceeds sender spendable xlm | WILL_FAIL | RISKY | severity-mismatch | trustline_ok, known_issuer, sender_funded, fee_headroom_below_p90 |
| K057.2 | batch-mixed | batch native row then asset fee short | WILL_FAIL | GO | FN | trustline_ok, known_issuer, sender_funded |
| K066.1 | batch-mixed | batch clawback rows different amounts | RISKY | GO | FN | trustline_ok, known_issuer, sender_funded |
| K066.2 | batch-mixed | batch clawback rows different amounts | RISKY | GO | FN | trustline_ok, known_issuer, sender_funded |
| K070.2 | batch-mixed | batch self payment then full balance out | GO | WILL_FAIL | FP | trustline_ok, known_issuer, sender_funded, aggregate_op_underfunded |
| K073.3 | batch-mixed | batch alternating destinations capacity each | GO | RISKY | FP | trustline_ok, known_issuer, sender_funded, duplicate_payment |
| K073.4 | batch-mixed | batch alternating destinations capacity each | GO | RISKY | FP | trustline_ok, known_issuer, sender_funded, duplicate_payment |
| K075 | memo-data-variants | memo-required data value 'true' no memo | GO | RISKY | FP | trustline_ok, known_issuer, sender_funded, provider_data_malformed |
| K076 | memo-data-variants | memo-required data value '01' no memo | GO | RISKY | FP | trustline_ok, known_issuer, sender_funded, provider_data_malformed |
| K077 | memo-data-variants | memo-required data value '2' no memo | GO | RISKY | FP | trustline_ok, known_issuer, sender_funded, provider_data_malformed |
| K078 | memo-data-variants | memo-required data value ' 1' no memo | GO | RISKY | FP | trustline_ok, known_issuer, sender_funded, provider_data_malformed |
| K079 | memo-data-variants | memo-required data value '' no memo | GO | RISKY | FP | trustline_ok, known_issuer, sender_funded, provider_data_malformed |
| K093 | issuer-flag-combos | revocable only issuer clawback trustline destination | RISKY | GO | FN | trustline_ok, known_issuer, issuer_revocable, sender_funded |
| K102 | issuer-flag-combos | no issuer flags destination clawback sender clawback | RISKY | GO | FN | trustline_ok, known_issuer, sender_funded |
| K141 | amount-representations | amount representation '1e2' | GO | WILL_FAIL | FP | invalid_amount |
| K142 | amount-representations | amount representation '1E-7' | GO | WILL_FAIL | FP | invalid_amount |
| K152 | amount-representations | amount representation '3.21e2' | GO | WILL_FAIL | FP | invalid_amount |
| K157 | self-and-role | native self payment near full balance | GO | WILL_FAIL | FP | native_payment, op_underfunded |
| K166 | self-and-role | recipient-only clawback destination | RISKY | GO | FN | trustline_ok, known_issuer |

Each miss's locked rationale is in `data/heldout2-scenarios.json` and repeated
per row in `data/heldout2-benchmark.json`, so a reader can adjudicate whether
it is a detector gap, a scope boundary, or a disputed expectation. FP =
expected GO but flagged; FN = expected hazard/failure but verdict GO;
severity-mismatch = flagged, but at the wrong severity (RISKY vs WILL_FAIL),
which binary metrics count as a true positive while exact match does not.

## Limitations

- Designed mock scenarios, not wild-account sampling and not live attempts: rates describe this held-out suite only.
- Ground truth encodes the dataset author's reading of Stellar protocol semantics; a miss can be a detector gap, a scope boundary, or a disputed expectation (e.g. SEP-29 data values other than '1', unreadable-but-irrelevant provider fields, native self-payment) — each miss is published with its rationale for adjudication.
- Held-out means not in the public benchmark or held-out #1 and never used for tuning; the author had read product documentation and held-out #1 results, so this is not a blinded evaluation, and known held-out-#1 miss mechanisms were deliberately not re-probed as tuning targets.
- The seeded registry (USDC/EURC fixture issuers) mirrors the public benchmark setup; issuer-identity detection is only as good as the registry supplied.
- Once a miss here motivates a rule change, this set is no longer held-out for that change; a fresh set must be authored and locked before re-measuring.

> **Status update (v2.1.1, 2026-12-16):** the numbers above are
> historical and unchanged. Because v2.1.1 fixes mechanisms this
> set's misses exposed, this set is now an in-sample regression
> set for those mechanisms, not held-out evidence for them.
> Fresh held-out evidence is held-out #3
> (`docs/heldout-benchmark-3.md`, 208 rows, hash-locked before
> the fixes).
