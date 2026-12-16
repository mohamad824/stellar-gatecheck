# Stellar Pre-Flight — publication metrics

Recomputed 2026-12-16T02:17:02.650Z by `node scripts/metrics.mjs` from recorded
data only (`data/benchmark.json`, `data/repair-validation.json`,
`data/claimable-validation.json`); raw output in `data/metrics.json`.
Mock run 2026-12-16T02:16:38.618Z; testnet rows preserved from
2026-12-15T21:58:54.866Z (not re-run). SDK 17.5.0.

> **rpc.preflightPayment:** official SDK docs document
> `rpc.preflightPayment(server, request)`, an advisory classic-payment
> check. It is **not** exported by `@stellar/stellar-sdk` 17.5.0, so it is
> not yet a benchmark baseline. Any claim that the SDK has no
> classic-payment preflight would be wrong; the next benchmark must add it
> as a baseline when an SDK exporting it is available.

## Detector quality (positive = WILL_FAIL/RISKY hazard)

| tier | rows | accuracy | FPR | FNR | latency median ms | p95 ms | throughput rows/s (serial-equiv.) |
|---|---:|---:|---:|---:|---:|---:|---:|
| overall (combined tiers/dates — do not headline) | 154 | 96.10% | 5.88% | 2.33% | 0.667 | 2016.065 | 5.51 |
| mock | 128 | 96.09% | 6.67% | 1.47% | 0.635 | 1.726 | 992.79 |
| testnet | 26 | 96.15% | 0.00% | 5.56% | 664.684 | 2784.72 | 0.93 |

Overall confusion: TP 84, FP 4, TN 64, FN 2;
precision 95.45%, recall 97.67%,
exact verdict match 96.10%.

## Repair / claimable correctness (recorded testnet validation)

- Repair validation: 12/12
  passed (100.00%), ran 2026-12-15T19:57:59.566Z.
- Claimable validation: 12/12
  passed, ran 2026-12-15T21:36:25.120Z.

## Request count

Per-row provider request counts were not recorded in this benchmark run; HorizonProvider.statsSnapshot() now records requests/cacheHits/retries/errors for future runs. No count is invented here.

## Limitations

- Mock rows are designed fixtures; testnet rows preserved from their run date (see source).
- Latency is single-run wall clock on the benchmark machine, not a guarantee.
- Throughput is serial-equivalent from summed per-row latency.
- Designed scenarios, not wild-account sampling; see docs/benchmark.md.
