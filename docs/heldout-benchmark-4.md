# Stellar Gatecheck — held-out benchmark #4 (blind)

Run 2026-12-16T11:53:57.598Z by `node scripts/heldout4-benchmark.mjs` (package 2.1.1, Node v24.22.1).
Dataset: [`data/heldout4-scenarios.json`](../data/heldout4-scenarios.json), sha256 `f00dc40814a983fa3fe5526631ddb0703720ed19037d5d07da845ab4e6f4d7bc`, locked 2026-12-16T11:53:07Z before the first run; the runner refuses to run if the hash differs.
Raw rows, inputs, rationales, verdicts and finding codes: [`data/heldout4-benchmark.json`](../data/heldout4-benchmark.json).

## Why a fourth held-out set

Held-out #1 (93 rows), #2 (198 rows) and #3 (208 rows) are published
and their misses analysed, and #3 already motivated the v2.1.1 fixes,
so current accuracy must be measured on a fresh set authored and
hash-locked BEFORE any row was run and before any further product
change. This set has 192 rows across signer/threshold readiness,
batch chain state (funding chains, capacity freeing, duplicate terms),
impossible ledger states, input type/encoding, fee/reserve edges,
SEP-29 encoding, provider format strictness, role/existence variants,
and int64 overflow. Scenario names have zero overlap with the public
benchmark and held-out #1/#2/#3 (checked by the runner), expected
verdicts were written from protocol semantics and locked by hash
before any row was run, and misses below are published, not tuned
away. Policy-disputed areas (impossible states, non-string input,
non-canonical provider decimals, SEP-29 garbage values, fee estimates
above spendable, signer readiness, sequential batch semantics) are
labelled consistently with the declared fail-closed policy in the
dataset lockNote. Once a miss here motivates a rule change, this set
stops being held-out for that change.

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
- Expected mix: GO 64, RISKY 62, WILL_FAIL 66 (192 rows).

## Results

| rows | TP | FP | TN | FN | accuracy | precision | recall | F1 | FPR | FNR | exact verdict match |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 192 | 91 | 9 | 55 | 37 | 76.0% | 91.0% | 71.1% | 79.8% | 14.1% | 28.9% | 73.4% (141/192) |

### Confusion matrix (rows = expected, columns = verdict)

| expected \ verdict | GO | RISKY | WILL_FAIL | support | precision | recall | F1 |
|---|---:|---:|---:|---:|---:|---:|---:|
| GO | 55 | 1 | 8 | 64 | 59.8% | 85.9% | 70.5% |
| RISKY | 28 | 30 | 4 | 62 | 93.8% | 48.4% | 63.8% |
| WILL_FAIL | 9 | 1 | 56 | 66 | 82.3% | 84.9% | 83.6% |

### By category

| category | rows | TP | FP | TN | FN | precision | recall | F1 | exact match |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| signer-threshold-readiness | 18 | 0 | 0 | 8 | 10 | n/a | 0.0% | n/a | 44.4% |
| batch-chain-state | 37 | 9 | 8 | 19 | 1 | 52.9% | 90.0% | 66.7% | 75.7% |
| impossible-ledger-state | 18 | 11 | 0 | 1 | 6 | 100.0% | 64.7% | 78.6% | 50.0% |
| input-type-encoding | 26 | 16 | 0 | 6 | 4 | 100.0% | 80.0% | 88.9% | 84.6% |
| fee-reserve-edges-4 | 20 | 11 | 1 | 4 | 4 | 91.7% | 73.3% | 81.5% | 75.0% |
| sep29-encoding-4 | 16 | 12 | 0 | 4 | 0 | 100.0% | 100.0% | 100.0% | 100.0% |
| provider-format-4 | 23 | 9 | 0 | 2 | 12 | 100.0% | 42.9% | 60.0% | 43.5% |
| role-existence-4 | 18 | 12 | 0 | 6 | 0 | 100.0% | 100.0% | 100.0% | 100.0% |
| int64-overflow-4 | 16 | 11 | 0 | 5 | 0 | 100.0% | 100.0% | 100.0% | 93.8% |

## Misses (published, not hidden)

| id | category | scenario | expected | verdict | type | findings |
|---|---|---|---|---|---|---|
| M001 | signer-threshold-readiness | sender medium threshold two master weight one alone | WILL_FAIL | GO | FN | trustline_ok, known_issuer, sender_funded |
| M004 | signer-threshold-readiness | sender medium threshold three only two unit signers | WILL_FAIL | GO | FN | trustline_ok, known_issuer, sender_funded |
| M008 | signer-threshold-readiness | issuer medium threshold two minting alone | WILL_FAIL | GO | FN | trustline_ok, known_issuer, issuer_mint |
| M010 | signer-threshold-readiness | sender signer weight above 255 in provider record | RISKY | GO | FN | trustline_ok, known_issuer, sender_funded |
| M011 | signer-threshold-readiness | sender signer weight negative in provider record | RISKY | GO | FN | trustline_ok, known_issuer, sender_funded |
| M012 | signer-threshold-readiness | sender signer weight fractional in provider record | RISKY | GO | FN | trustline_ok, known_issuer, sender_funded |
| M013 | signer-threshold-readiness | sender medium threshold reported as text | RISKY | GO | FN | trustline_ok, known_issuer, sender_funded |
| M014 | signer-threshold-readiness | sender signer list empty in provider record | RISKY | GO | FN | trustline_ok, known_issuer, sender_funded |
| M015 | signer-threshold-readiness | sender zero weight co-signer does not reach threshold | WILL_FAIL | GO | FN | trustline_ok, known_issuer, sender_funded |
| M016 | signer-threshold-readiness | muxed source base account below medium threshold | WILL_FAIL | GO | FN | muxed_source, trustline_ok, known_issuer, sender_funded |
| M019.2 | batch-chain-state | batch chain second sender funded by first row | GO | WILL_FAIL | FP | trustline_ok, known_issuer, op_underfunded |
| M021.2 | batch-chain-state | batch circular payment out and back same amount | GO | WILL_FAIL | FP | trustline_ok, known_issuer, op_underfunded |
| M022.2 | batch-chain-state | batch outgoing row frees destination capacity first | GO | WILL_FAIL | FP | op_line_full, known_issuer, sender_funded |
| M024.2 | batch-chain-state | batch mint fill burn all mint fill again | GO | WILL_FAIL | FP | issuer_burn, known_issuer, op_underfunded |
| M024.3 | batch-chain-state | batch mint fill burn all mint fill again | GO | WILL_FAIL | FP | trustline_ok, known_issuer, issuer_mint, aggregate_op_line_full, duplicate_payment |
| M026.2 | batch-chain-state | batch same payment plain and muxed source same base | RISKY | GO | FN | muxed_source, trustline_ok, known_issuer, sender_funded |
| M029.2 | batch-chain-state | batch native chain destination spends received xlm | GO | WILL_FAIL | FP | native_payment, op_underfunded |
| M033.2 | batch-chain-state | batch mint then recipient forwards most of it | GO | WILL_FAIL | FP | trustline_ok, known_issuer, op_underfunded |
| M034.3 | batch-chain-state | batch failed fill burn frees retry succeeds | GO | WILL_FAIL | FP | op_line_full, known_issuer, sender_funded, duplicate_payment |
| M035 | impossible-ledger-state | destination buying liabilities exceed limit minus balance | RISKY | WILL_FAIL | severity-mismatch | op_line_full, known_issuer, sender_funded |
| M036 | impossible-ledger-state | sender selling liabilities exceed asset balance | RISKY | WILL_FAIL | severity-mismatch | trustline_ok, known_issuer, op_underfunded |
| M037 | impossible-ledger-state | sender native selling liabilities exceed native balance | RISKY | WILL_FAIL | severity-mismatch | trustline_ok, known_issuer, sender_funded, sender_fee_underfunded |
| M038 | impossible-ledger-state | destination selling liabilities exceed its balance | RISKY | GO | FN | trustline_ok, known_issuer, sender_funded |
| M039 | impossible-ledger-state | sender buying liabilities exceed limit minus balance | RISKY | GO | FN | trustline_ok, known_issuer, sender_funded |
| M047 | impossible-ledger-state | issuer clawback flag without revocable flag plain trustline | RISKY | GO | FN | trustline_ok, known_issuer, issuer_clawback_not_on_trustline, sender_funded |
| M048 | impossible-ledger-state | destination data entries exceed reported subentry count | RISKY | GO | FN | trustline_ok, known_issuer, sender_funded |
| M049 | impossible-ledger-state | sender extra signers exceed reported subentry count | RISKY | GO | FN | trustline_ok, known_issuer, sender_funded |
| M050 | impossible-ledger-state | destination three trustlines one reported subentry | RISKY | GO | FN | trustline_ok, known_issuer, sender_funded |
| M053 | input-type-encoding | amount supplied as json number not text | WILL_FAIL | GO | FN | trustline_ok, known_issuer, sender_funded |
| M057 | input-type-encoding | memo supplied as json number | WILL_FAIL | GO | FN | trustline_ok, known_issuer, sender_funded |
| M059 | input-type-encoding | memo supplied as boolean false | WILL_FAIL | GO | FN | trustline_ok, known_issuer, sender_funded |
| M074 | input-type-encoding | memo containing lone surrogate code unit | WILL_FAIL | GO | FN | trustline_ok, known_issuer, sender_funded |
| M081 | fee-reserve-edges-4 | fee estimate 99 sender spendable 100 stroops | GO | RISKY | FP | trustline_ok, known_issuer, fee_estimate_unavailable, sender_funded, provider_data_malformed |
| M083 | fee-reserve-edges-4 | fee estimate reported as text value | RISKY | GO | FN | trustline_ok, known_issuer, sender_funded |
| M084 | fee-reserve-edges-4 | fee estimate reported as null value | RISKY | GO | FN | trustline_ok, known_issuer, sender_funded |
| M088 | fee-reserve-edges-4 | base reserve reported as text value | RISKY | GO | FN | trustline_ok, known_issuer, sender_funded |
| M089 | fee-reserve-edges-4 | base reserve eight decimal places reported | RISKY | GO | FN | trustline_ok, known_issuer, sender_funded |
| M115 | provider-format-4 | destination trustline balance reported as number | RISKY | GO | FN | trustline_ok, known_issuer, sender_funded |
| M116 | provider-format-4 | destination trustline limit reported as number | RISKY | GO | FN | trustline_ok, known_issuer, sender_funded |
| M117 | provider-format-4 | sender trustline balance reported as number | RISKY | GO | FN | trustline_ok, known_issuer, sender_funded |
| M118 | provider-format-4 | destination native balance reported as number | RISKY | GO | FN | trustline_ok, known_issuer, sender_funded |
| M120 | provider-format-4 | destination buying liabilities reported as number | RISKY | GO | FN | trustline_ok, known_issuer, sender_funded |
| M123 | provider-format-4 | sender maintain liabilities flag reported as text | RISKY | GO | FN | trustline_ok, known_issuer, sender_funded |
| M125 | provider-format-4 | destination balance two decimal places only | RISKY | GO | FN | trustline_ok, known_issuer, sender_funded |
| M126 | provider-format-4 | destination balance padded with leading space | RISKY | GO | FN | trustline_ok, known_issuer, sender_funded |
| M127 | provider-format-4 | destination balance padded with trailing space | RISKY | GO | FN | trustline_ok, known_issuer, sender_funded |
| M128 | provider-format-4 | destination limit integer text no decimals | RISKY | GO | FN | trustline_ok, known_issuer, sender_funded |
| M129 | provider-format-4 | sender native balance integer text no decimals | RISKY | GO | FN | trustline_ok, known_issuer, sender_funded |
| M130 | provider-format-4 | destination trustline issuer is muxed address | RISKY | WILL_FAIL | severity-mismatch | op_no_trust, known_issuer, sender_funded |
| M137 | provider-format-4 | sender sponsoring count reported as text | RISKY | GO | FN | trustline_ok, known_issuer, sender_funded |
| M170 | int64-overflow-4 | base reserve trillion xlm sender balance below | WILL_FAIL | RISKY | severity-mismatch | base_reserve_unavailable, trustline_ok, known_issuer, sender_funded, provider_data_malformed |

Each miss's locked rationale is in `data/heldout4-scenarios.json` and repeated
per row in `data/heldout4-benchmark.json`, so a reader can adjudicate whether
it is a detector gap, a scope boundary, or a disputed expectation. FP =
expected GO but flagged; FN = expected hazard/failure but verdict GO;
severity-mismatch = flagged, but at the wrong severity (RISKY vs WILL_FAIL),
which binary metrics count as a true positive while exact match does not.

## Limitations

- Designed mock scenarios, not wild-account sampling and not live attempts: rates describe this held-out suite only.
- Ground truth encodes the dataset author's reading of Stellar protocol semantics; a miss can be a detector gap, a scope boundary (e.g. signer-threshold readiness, sequential chain funding), or a disputed expectation (policy-labelled areas are declared in the dataset lockNote) — each miss is published with its rationale for adjudication.
- Held-out means not in the public benchmark or held-out #1/#2/#3 and never used for tuning; the author had read product documentation and prior held-out results, so this is not a blinded evaluation. Mechanisms are fresh: signer/threshold readiness, batch chain state, impossible ledger states, input type/encoding, fee/reserve edges, SEP-29 encoding, provider format strictness, role/existence variants, int64 overflow.
- The seeded registry (USDC/EURC fixture issuers) mirrors the public benchmark setup; issuer-identity detection is only as good as the registry supplied.
- Once a miss here motivates a rule change, this set is no longer held-out for that change; a fresh set must be authored and locked before re-measuring.

## Miss classes (post-run reading, no tuning)

51 misses: 37 FN, 9 FP, 5 severity-mismatch. By mechanism, published
as-is with no label or product-code change in this commit:

- **Signer/threshold readiness (10 FN):** the checker does not evaluate
  source signer weight against the medium threshold, nor malformed
  signer/threshold records. This is the known scope boundary first
  exposed by held-out #1 H31, here measured across fresh variants;
  `src/signer-readiness.js` exists separately but is not wired into
  `gatecheckOne` verdicts.
- **Batch chain state (8 FP, 1 FN):** batch aggregation charges
  outgoing rows against snapshot balances/capacity but does not credit
  incoming rows, so sequential chain funding (receive-then-spend,
  capacity freed by an outgoing/burn row, mint-burn-mint) is reported
  underfunded/line-full on the later row. Duplicate detection also
  misses the same payment repeated via a muxed source of the same base
  account (M026.2).
- **Provider format strictness (12 FN, 1 severity):** numeric (non-string)
  balances/limits/liabilities, non-canonical decimal strings (two
  decimals, padded, integer text), a text maintain-liabilities flag, and
  a text sponsoring count are coerced/ignored and still reach GO,
  against the declared strict-format fail-closed policy.
- **Impossible ledger states (6 FN, 3 severity):** liabilities beyond
  balance/limit on the non-binding side, clawback flag without
  revocable, and subentry counts below trustline/data/signer entries
  reach GO; binding-side violations are reported as certain failure
  (WILL_FAIL) rather than unreadable data (RISKY).
- **Input types (4 FN):** numeric amount, numeric/boolean memo, and a
  lone-surrogate memo are accepted/coerced to GO against the declared
  string input contract.
- **Fee/reserve edges (4 FN, 1 FP, 1 severity):** text/null fee
  estimates and text/8-decimal base reserves reach GO; a 99-stroop fee
  estimate with exactly-minimum spendable is RISKY
  (`provider_data_malformed`) rather than GO; a trillion-XLM base
  reserve degrades to RISKY (`base_reserve_unavailable`) rather than
  certain WILL_FAIL.
- **Clean families:** SEP-29 encoding (16/16 exact), role/existence
  (18/18 exact), and int64 overflow (15/16 exact, binary 16/16).

No clear single implementation bug was fixed here: per the blind
protocol, these are reported for adjudication. Any rule change
motivated by a miss above makes this set in-sample for that change; a
fresh set must be authored and hash-locked before re-measuring.
