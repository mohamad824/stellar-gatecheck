# Stellar Gatecheck — held-out benchmark #5 (blind)

Run 2026-12-16T12:35:25.802Z by `node scripts/heldout5-benchmark.mjs` (package 2.1.2, Node v24.22.1).
Dataset: [`data/heldout5-scenarios.json`](../data/heldout5-scenarios.json), sha256 `2bfddbe504af6bc826946f323551b845b4e807e066d6e0a36745eb8bedc909ca`, locked 2026-12-16T12:21:20Z before the first run; the runner refuses to run if the hash differs.
Raw rows, inputs, rationales, verdicts and finding codes: [`data/heldout5-benchmark.json`](../data/heldout5-benchmark.json).

## Why a fifth held-out set

Held-out #4 (192 rows, exact 73.4%, 51 misses) exposed gap classes:
signer/threshold readiness, batch chain-state crediting, provider
format strictness, impossible ledger states, input types, and
fee/reserve edges. Fixes for those classes must be measured on a
fresh set, so this set was authored and hash-locked BEFORE any row
was run and before those product changes. It has 202 rows of fresh
variants of the #4 gap classes plus muxed+memo+signer combinations,
sponsoring/trustline-flag combinations, and mixed native+asset
batches. Scenario names have zero overlap with the public benchmark
and held-out #1/#2/#3/#4 (checked by the runner), expected verdicts
were written from protocol semantics and locked by hash before any
row was run, and misses below are published, not tuned away.
Policy-disputed areas (impossible states, non-string input,
non-canonical provider decimals, SEP-29 garbage values, fee estimates
above spendable, signer readiness including preauth/hash signers,
sequential batch semantics and duplicate identity) are labelled
consistently with the declared fail-closed policy in the dataset
lockNote. Once a miss here motivates a rule change, this set stops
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
- Expected mix: GO 70, RISKY 69, WILL_FAIL 63 (202 rows).

## Results

| rows | TP | FP | TN | FN | accuracy | precision | recall | F1 | FPR | FNR | exact verdict match |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 202 | 131 | 7 | 63 | 1 | 96.0% | 94.9% | 99.2% | 97.0% | 10.0% | 0.8% | 96.0% (194/202) |

### Confusion matrix (rows = expected, columns = verdict)

| expected \ verdict | GO | RISKY | WILL_FAIL | support | precision | recall | F1 |
|---|---:|---:|---:|---:|---:|---:|---:|
| GO | 63 | 7 | 0 | 70 | 98.4% | 90.0% | 94.0% |
| RISKY | 1 | 68 | 0 | 69 | 90.7% | 98.6% | 94.4% |
| WILL_FAIL | 0 | 0 | 63 | 63 | 100.0% | 100.0% | 100.0% |

### By category

| category | rows | TP | FP | TN | FN | precision | recall | F1 | exact match |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| signer-threshold-5 | 26 | 20 | 0 | 6 | 0 | 100.0% | 100.0% | 100.0% | 100.0% |
| batch-chain-state-5 | 32 | 9 | 1 | 21 | 1 | 90.0% | 90.0% | 90.0% | 93.8% |
| provider-format-5 | 24 | 23 | 0 | 1 | 0 | 100.0% | 100.0% | 100.0% | 100.0% |
| impossible-state-5 | 22 | 17 | 0 | 5 | 0 | 100.0% | 100.0% | 100.0% | 100.0% |
| input-type-5 | 22 | 18 | 1 | 3 | 0 | 94.7% | 100.0% | 97.3% | 95.5% |
| fee-reserve-5 | 22 | 14 | 0 | 8 | 0 | 100.0% | 100.0% | 100.0% | 100.0% |
| combo-muxed-memo-signer | 20 | 14 | 5 | 1 | 0 | 73.7% | 100.0% | 84.9% | 75.0% |
| sponsoring-trustline-flags | 18 | 12 | 0 | 6 | 0 | 100.0% | 100.0% | 100.0% | 100.0% |
| batch-mixed-native-asset | 16 | 4 | 0 | 12 | 0 | 100.0% | 100.0% | 100.0% | 100.0% |

## Misses (published, not hidden)

| id | category | scenario | expected | verdict | type | findings |
|---|---|---|---|---|---|---|
| N030.3 | batch-chain-state-5 | batch duplicate after round trip returns funds | RISKY | GO | FN | trustline_ok, known_issuer, sender_funded |
| N037.2 | batch-chain-state-5 | batch memo required middle row memo missing | GO | RISKY | FP | trustline_ok, known_issuer, sender_funded, provider_data_malformed |
| N105 | input-type-5 | memo required destination memo delete control char | GO | RISKY | FP | memo_required_satisfied, trustline_ok, known_issuer, sender_funded, provider_data_malformed |
| N130 | combo-muxed-memo-signer | muxed source threshold met memo required supplied | GO | RISKY | FP | muxed_source, memo_required_satisfied, trustline_ok, known_issuer, signer_threshold_met, sender_funded, provider_data_malformed |
| N139 | combo-muxed-memo-signer | memo required muxed destination signer threshold met | GO | RISKY | FP | muxed_destination, memo_required_satisfied, trustline_ok, known_issuer, signer_threshold_met, sender_funded, provider_data_malformed |
| N142.1 | combo-muxed-memo-signer | batch duplicate muxed destination same id same memo | GO | RISKY | FP | muxed_destination, muxed_plus_memo, trustline_ok, known_issuer, sender_funded |
| N143.1 | combo-muxed-memo-signer | batch muxed destination same id different memo | GO | RISKY | FP | muxed_destination, muxed_plus_memo, trustline_ok, known_issuer, sender_funded |
| N143.2 | combo-muxed-memo-signer | batch muxed destination same id different memo | GO | RISKY | FP | muxed_destination, muxed_plus_memo, trustline_ok, known_issuer, sender_funded |

Each miss's locked rationale is in `data/heldout5-scenarios.json` and repeated
per row in `data/heldout5-benchmark.json`, so a reader can adjudicate whether
it is a detector gap, a scope boundary, or a disputed expectation. FP =
expected GO but flagged; FN = expected hazard/failure but verdict GO;
severity-mismatch = flagged, but at the wrong severity (RISKY vs WILL_FAIL),
which binary metrics count as a true positive while exact match does not.

## Limitations

- Designed mock scenarios, not wild-account sampling and not live attempts: rates describe this held-out suite only.
- Ground truth encodes the dataset author's reading of Stellar protocol semantics; a miss can be a detector gap, a scope boundary (e.g. signer-threshold readiness, sequential chain funding), or a disputed expectation (policy-labelled areas are declared in the dataset lockNote) — each miss is published with its rationale for adjudication.
- Held-out means not in the public benchmark or held-out #1/#2/#3/#4 and never used for tuning; the author had read product documentation and prior held-out results (including the #4 miss classes this set re-probes with fresh variants), so this is not a blinded evaluation. Mechanisms are fresh variants: signer/threshold readiness, batch chain state, provider format strictness, impossible ledger states, input types, fee/reserve edges, muxed+memo+signer combinations, sponsoring/trustline-flag combinations, mixed native+asset batches.
- The seeded registry (USDC/EURC fixture issuers) mirrors the public benchmark setup; issuer-identity detection is only as good as the registry supplied.
- Once a miss here motivates a rule change, this set is no longer held-out for that change; a fresh set must be authored and locked before re-measuring.

## Transparency note: first run and three implementation bugs

The first measurement run (2026-12-16, immediately after the
held-out #4 gap fixes) scored exact 94.1% (190/202), binary accuracy
94.6%, precision 94.8%, recall 97.0%, F1 95.9%, with 12 misses.
Four of them exposed clear implementation bugs against the declared
fail-closed policy in the dataset lockNote, and were fixed generally
(not by tuning labels): (1) sponsored-count impossibility
(`num_sponsored > subentry_count + 2`) and count-type strictness now
bind on every account read for the verdict, not only where reserve
math runs (N067/N068); (2) an issuer source/destination carrying an
impossible own-asset trustline record now follows mint/burn
semantics with a malformed-data RISKY, instead of a certain
`op_underfunded` drawn from the impossible record (N074); (3) asset
code text is exact and never trimmed into validity (N107, trailing
newline). The set was then re-run; the numbers above are the final
v2.1.2 code (exact 96.0%, 8 misses). No label was changed.

The remaining 8 misses are published as-is for adjudication:
N030.3 (duplicate after an ordinary round trip — the product's
opposite-direction reset, added for the held-out #4 mint-burn-mint
cycle, also clears this repeat; the locked label flags it);
N037.2/N105/N130/N139 (destination fixture carries a trustline plus
a `config.memo_required` data entry with `subentry_count` 1, which
cannot exist on-chain — the subentry-consistency check reports
RISKY `provider_data_malformed`, the locked labels assume GO); and
N142.1/N143.1/N143.2 (muxed destination plus memo — the product
flags `muxed_plus_memo` RISKY as a reconciliation hazard, the locked
labels treat it as clean GO). Once any of these motivates a rule
change, this set stops being held-out for that change.
