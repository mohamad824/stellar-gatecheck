# Stellar Gatecheck — held-out benchmark

Run 2026-12-16T03:15:33.055Z by `node scripts/heldout-benchmark.mjs` (package 1.0.0-rc.6, Node v24.22.1).
Dataset: [`data/heldout-scenarios.json`](../data/heldout-scenarios.json), sha256 `d4c5b0c60330db79a2217f0def9756c77a39b5f6fd4a666041b10d5c9f230618`, locked 2026-12-16T03:14:14Z before the first run; the runner refuses to run if the hash differs.
Raw rows, inputs, rationales, verdicts and finding codes: [`data/heldout-benchmark.json`](../data/heldout-benchmark.json).

## Why held-out

The public benchmark (`docs/benchmark.md`, 128 mock + 26 preserved testnet rows)
is the suite the verdict rules were developed against, so its accuracy is an
in-sample figure. This set is separate: scenario mechanisms that do not appear
in that benchmark (issuer mint/burn and ghost-issuer circulation, partial
authorization, liabilities on the opposite side, reserve combinations, SEP-29
value variants, sequential batch recovery after a failed middle row, duplicate
detection across amount representations and muxed ids, malformed provider
records), with expected verdicts written from protocol semantics and locked by
hash before any row was run. No verdict rule was changed for this dataset, and
misses below are published, not tuned away. Once a miss motivates a rule
change, this set stops being held-out for that change.

## Methodology

- Unit: one payment row; batch groups share one `gatecheckBatch` call and
  expected values assume sequential submission in row order (public-benchmark
  convention).
- Positive class: expected `RISKY`/`WILL_FAIL`; negative: expected `GO`.
  Predicted positive: verdict != `GO`. Precision = TP/(TP+FP),
  recall = TP/(TP+FN), F1 = harmonic mean.
- Evidence tier: mock Horizon-shaped fixtures through the real
  `gatecheckOne`/`gatecheckBatch` path, seeded USDC/EURC registry like the
  public benchmark. No live attempt is made or claimed.
- Expected mix: GO 49, RISKY 16, WILL_FAIL 28 (93 rows).

## Results

| rows | TP | FP | TN | FN | accuracy | precision | recall | F1 | FPR | FNR | exact verdict match |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 93 | 42 | 7 | 42 | 2 | 90.3% | 85.7% | 95.5% | 90.3% | 14.3% | 4.5% | 90.3% (84/93) |

### Confusion matrix (rows = expected, columns = verdict)

| expected \ verdict | GO | RISKY | WILL_FAIL | support | precision | recall | F1 |
|---|---:|---:|---:|---:|---:|---:|---:|
| GO | 42 | 4 | 3 | 49 | 95.5% | 85.7% | 90.3% |
| RISKY | 1 | 15 | 0 | 16 | 79.0% | 93.8% | 85.7% |
| WILL_FAIL | 1 | 0 | 27 | 28 | 90.0% | 96.4% | 93.1% |

### By category

| category | rows | TP | FP | TN | FN | precision | recall | F1 | exact match |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| issuer-role | 10 | 4 | 2 | 4 | 0 | 66.7% | 100.0% | 80.0% | 80.0% |
| trustline-state | 16 | 9 | 0 | 7 | 0 | 100.0% | 100.0% | 100.0% | 100.0% |
| sender-reserve | 13 | 3 | 2 | 7 | 1 | 60.0% | 75.0% | 66.7% | 76.9% |
| memo | 9 | 3 | 0 | 6 | 0 | 100.0% | 100.0% | 100.0% | 100.0% |
| batch-sequential | 26 | 9 | 3 | 14 | 0 | 75.0% | 100.0% | 85.7% | 88.5% |
| input-format | 10 | 7 | 0 | 3 | 0 | 100.0% | 100.0% | 100.0% | 100.0% |
| authorization-flags | 6 | 5 | 0 | 1 | 0 | 100.0% | 100.0% | 100.0% | 100.0% |
| provider-data | 3 | 2 | 0 | 0 | 1 | 100.0% | 66.7% | 80.0% | 66.7% |

## Misses (published, not hidden)

| id | category | scenario | expected | verdict | type | findings |
|---|---|---|---|---|---|---|
| H05 | issuer-role | issuer account gone, trustlines and balance remain | GO | WILL_FAIL | FP | trustline_ok, known_issuer, issuer_not_found, sender_funded |
| H08 | issuer-role | mint from muxed issuer source | GO | WILL_FAIL | FP | invalid_source |
| H31 | sender-reserve | sender master key weight zero, no other signer | WILL_FAIL | GO | FN | trustline_ok, known_issuer, sender_funded |
| H33 | sender-reserve | muxed source normal payment | GO | WILL_FAIL | FP | invalid_source |
| H39 | sender-reserve | extreme fee estimate versus small spendable | GO | RISKY | FP | trustline_ok, known_issuer, sender_funded, fee_headroom_below_p90 |
| H53.1 | batch-sequential | same payment to different muxed ids | GO | RISKY | FP | muxed_destination, muxed_plus_memo, trustline_ok, known_issuer, sender_funded |
| H53.2 | batch-sequential | same payment to different muxed ids | GO | RISKY | FP | muxed_destination, muxed_plus_memo, trustline_ok, known_issuer, sender_funded |
| H54.1 | batch-sequential | same payment to same muxed id twice | GO | RISKY | FP | muxed_destination, muxed_plus_memo, trustline_ok, known_issuer, sender_funded |
| H76 | provider-data | destination account without native balance entry | RISKY | GO | FN | trustline_ok, known_issuer, sender_funded |

Each miss's locked rationale is in `data/heldout-scenarios.json` and repeated
per row in `data/heldout-benchmark.json`, so a reader can adjudicate whether
it is a detector gap, a scope boundary, or a disputed expectation. FP =
expected GO but flagged; FN = expected hazard/failure but verdict GO;
severity-mismatch = flagged, but at the wrong severity (RISKY vs WILL_FAIL),
which binary metrics count as a true positive while exact match does not.

## Limitations

- Designed mock scenarios, not wild-account sampling and not live attempts: rates describe this held-out suite only.
- Ground truth encodes the dataset author's reading of Stellar protocol semantics; a miss can be a detector gap, a scope boundary (e.g. signer readiness), or a disputed expectation — each miss is published with its rationale for adjudication.
- Held-out means not in the public benchmark and never used for tuning; the author had read product documentation, so this is not a blinded evaluation.
- The seeded registry (USDC/EURC fixture issuers) mirrors the public benchmark setup; issuer-identity detection is only as good as the registry supplied.
- Once a miss here motivates a rule change, this set is no longer held-out for that change; a fresh set must be authored and locked before re-measuring.

> **Status update (v2.1.1, 2026-12-16):** the numbers above are
> historical and unchanged. Because v2.1.1 fixes mechanisms this
> set's misses exposed, this set is now an in-sample regression
> set for those mechanisms, not held-out evidence for them.
> Fresh held-out evidence is held-out #3
> (`docs/heldout-benchmark-3.md`, 208 rows, hash-locked before
> the fixes).
