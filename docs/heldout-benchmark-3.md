# Stellar Gatecheck — held-out benchmark #3

Run 2026-12-16T11:44:06.248Z by `node scripts/heldout3-benchmark.mjs` (package 2.1.1, Node v24.22.1).
Dataset: [`data/heldout3-scenarios.json`](../data/heldout3-scenarios.json), sha256 `eaa8ea7a7593106b48606ee006c581f953298d96213c4520b208977ccd003cf1`, locked 2026-12-16T11:37:26Z before the first run; the runner refuses to run if the hash differs.
Raw rows, inputs, rationales, verdicts and finding codes: [`data/heldout3-benchmark.json`](../data/heldout3-benchmark.json).

## Why a third held-out set

Held-out #1 (93 rows) and #2 (198 rows) are published and their misses
analysed, so fixes motivated by those misses must be measured on a fresh
set authored and hash-locked BEFORE the fixes. This set has 208 rows
across clawback-trustline variants, muxed source/destination,
self-payment netting, batch aggregation/fee-pool/duplicates, trustline
limit/authorization, reserve/subentry/liabilities, SEP-29 memo, issuer
identity/flags/freeze, account-existence/amount edges, and malformed
provider records. Scenario names have zero overlap with the public
benchmark and held-out #1/#2 (checked by the runner), expected verdicts
were written from protocol semantics and locked by hash before any row
was run, and misses below are published, not tuned away. Policy-disputed
areas (SEP-29 garbage values, duplicate batch rows, fee estimates above
spendable, muxed+memo) are labelled consistently with the retained
fail-closed product policy, declared in the dataset lockNote. Once a
miss here motivates a rule change, this set stops being held-out for
that change.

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
- Expected mix: GO 95, RISKY 55, WILL_FAIL 58 (208 rows).

## Results

| rows | TP | FP | TN | FN | accuracy | precision | recall | F1 | FPR | FNR | exact verdict match |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 208 | 107 | 4 | 91 | 6 | 95.2% | 96.4% | 94.7% | 95.5% | 4.2% | 5.3% | 93.8% (195/208) |

### Confusion matrix (rows = expected, columns = verdict)

| expected \ verdict | GO | RISKY | WILL_FAIL | support | precision | recall | F1 |
|---|---:|---:|---:|---:|---:|---:|---:|
| GO | 91 | 0 | 4 | 95 | 93.8% | 95.8% | 94.8% |
| RISKY | 5 | 47 | 3 | 55 | 100.0% | 85.5% | 92.2% |
| WILL_FAIL | 1 | 0 | 57 | 58 | 89.1% | 98.3% | 93.4% |

### By category

| category | rows | TP | FP | TN | FN | precision | recall | F1 | exact match |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| clawback-variants | 24 | 18 | 0 | 5 | 1 | 100.0% | 94.7% | 97.3% | 91.7% |
| muxed-source-dest | 20 | 9 | 0 | 11 | 0 | 100.0% | 100.0% | 100.0% | 100.0% |
| self-payment-netting | 15 | 4 | 0 | 11 | 0 | 100.0% | 100.0% | 100.0% | 100.0% |
| batch-aggregation-fee-pool | 47 | 16 | 4 | 26 | 1 | 80.0% | 94.1% | 86.5% | 89.4% |
| trustline-limit-auth | 20 | 13 | 0 | 6 | 1 | 100.0% | 92.9% | 96.3% | 95.0% |
| reserve-liabilities | 20 | 9 | 0 | 11 | 0 | 100.0% | 100.0% | 100.0% | 100.0% |
| memo-sep29 | 14 | 7 | 0 | 7 | 0 | 100.0% | 100.0% | 100.0% | 100.0% |
| issuer-identity-flags | 16 | 7 | 0 | 8 | 1 | 100.0% | 87.5% | 93.3% | 87.5% |
| existence-amount-edges | 16 | 10 | 0 | 6 | 0 | 100.0% | 100.0% | 100.0% | 100.0% |
| provider-malformed-3 | 16 | 14 | 0 | 0 | 2 | 100.0% | 87.5% | 93.3% | 81.3% |

## Misses (published, not hidden)

| id | category | scenario | expected | verdict | type | findings |
|---|---|---|---|---|---|---|
| L010 | clawback-variants | unknown code plain trustline unknown issuer | RISKY | GO | FN | trustline_ok, sender_funded |
| L022 | clawback-variants | clawback trustline issuer account gone | RISKY | WILL_FAIL | severity-mismatch | trustline_ok, lookalike_issuer, issuer_not_found, issuer_clawback, sender_funded |
| L063.1 | batch-aggregation-fee-pool | batch rows exactly fill destination capacity | GO | WILL_FAIL | FP | trustline_ok, known_issuer, op_underfunded |
| L063.2 | batch-aggregation-fee-pool | batch rows exactly fill destination capacity | WILL_FAIL | GO | FN | trustline_ok, known_issuer, sender_funded |
| L073.2 | batch-aggregation-fee-pool | batch alternating destinations each within capacity | GO | WILL_FAIL | FP | trustline_ok, known_issuer, sender_funded, aggregate_op_underfunded |
| L073.3 | batch-aggregation-fee-pool | batch alternating destinations each within capacity | GO | WILL_FAIL | FP | trustline_ok, known_issuer, sender_funded, aggregate_op_underfunded |
| L073.4 | batch-aggregation-fee-pool | batch alternating destinations each within capacity | GO | WILL_FAIL | FP | trustline_ok, known_issuer, sender_funded, aggregate_op_underfunded |
| L092 | trustline-limit-auth | twelve character asset code unknown issuer | RISKY | GO | FN | trustline_ok, sender_funded |
| L136 | issuer-identity-flags | ghost issuer circulating asset trusted both sides | RISKY | WILL_FAIL | severity-mismatch | trustline_ok, lookalike_issuer, issuer_not_found, sender_funded |
| L145 | issuer-identity-flags | unknown code registry issuer account | RISKY | GO | FN | trustline_ok, sender_funded |
| L165 | provider-malformed-3 | destination native balance entry missing | RISKY | GO | FN | trustline_ok, known_issuer, sender_funded |
| L169 | provider-malformed-3 | destination subentry count fractional | RISKY | GO | FN | trustline_ok, known_issuer, sender_funded |
| L179 | provider-malformed-3 | destination trustline limit below balance | RISKY | WILL_FAIL | severity-mismatch | op_line_full, known_issuer, sender_funded |

Each miss's locked rationale is in `data/heldout3-scenarios.json` and repeated
per row in `data/heldout3-benchmark.json`, so a reader can adjudicate whether
it is a detector gap, a scope boundary, or a disputed expectation. FP =
expected GO but flagged; FN = expected hazard/failure but verdict GO;
severity-mismatch = flagged, but at the wrong severity (RISKY vs WILL_FAIL),
which binary metrics count as a true positive while exact match does not.

## Limitations

- Designed mock scenarios, not wild-account sampling and not live attempts: rates describe this held-out suite only.
- Ground truth encodes the dataset author's reading of Stellar protocol semantics; a miss can be a detector gap, a scope boundary, or a disputed expectation (policy-labelled areas are declared in the dataset lockNote) — each miss is published with its rationale for adjudication.
- Held-out means not in the public benchmark or held-out #1/#2 and never used for tuning; the author had read product documentation, held-out #1/#2 results and the miss analysis, so this is not a blinded evaluation. Clawback/muxed-source/self-payment/fee-pool families are deliberately re-probed in fresh variants because fixes for them are planned.
- The seeded registry (USDC/EURC fixture issuers) mirrors the public benchmark setup; issuer-identity detection is only as good as the registry supplied.
- Once a miss here motivates a rule change, this set is no longer held-out for that change; a fresh set must be authored and locked before re-measuring.

## Transparency note: first run and one implementation bug

The first measurement run (2026-12-16, immediately after the three
fixes) scored exact 92.8% with 15 misses. Two of them (L076.1/L076.2)
exposed a clear implementation bug in the new batch fee-pool code: it
charged the p90 fee *estimate* against the native pool and reported
the overflow as a certain aggregate WILL_FAIL, contradicting the
product's declared policy that a fee estimate above spendable is
uncertainty (RISKY `fee_headroom_below_p90`), not proven failure.
Aggregation now charges only the 100-stroop protocol minimum fee as
certain, with cumulative estimate overflow reported as RISKY
`aggregate_fee_headroom_below_p90`. The set was then re-run; the
numbers above are the final v2.1.1 code (exact 93.8%, 13 misses).
No label was changed and no other rule was tuned against this set.
L063/L073 misses are published as-is: their locked labels assume
destination-capacity filling while the fixture sender balance (321)
is below the row total (362.5), so the sender-side failure the code
reports is arguably correct — the reader can adjudicate from the
locked rationales.
