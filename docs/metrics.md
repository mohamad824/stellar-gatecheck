# Stellar Gatecheck — publication metrics

Recomputed 2026-12-17T00:37:06.041Z by `node scripts/metrics.mjs` from recorded
data only (`data/benchmark.json`, `data/repair-validation.json`,
`data/claimable-validation.json`); raw output in `data/metrics.json`.
Mock run 2026-12-17T00:35:47.859Z; testnet rows preserved from
2026-12-15T21:58:54.866Z (not re-run). SDK 17.5.0.

> **rpc.preflightPayment:** official SDK docs document
> `rpc.preflightPayment(server, request)`, an advisory classic-payment
> check. It is **not** exported by `@stellar/stellar-sdk` 17.5.0, so it is
> not yet a benchmark baseline. Any claim that the SDK has no
> classic-payment gatecheck would be wrong; the next benchmark must add it
> as a baseline when an SDK exporting it is available.

## Detector quality (positive = WILL_FAIL/RISKY hazard)

| tier | rows | accuracy | FPR | FNR | latency median ms | p95 ms | throughput rows/s (serial-equiv.) |
|---|---:|---:|---:|---:|---:|---:|---:|
| overall | 154 | 92.86% | 14.71% | 1.16% | 0.484 | 2016.065 | 5.52 |
| mock | 128 | 92.19% | 16.67% | 0.00% | 0.469 | 0.752 | 2023.78 |
| testnet | 26 | 96.15% | 0.00% | 5.56% | 664.684 | 2784.72 | 0.93 |

Overall confusion: TP 85, FP 10, TN 58, FN 1;
precision 89.47%, recall 98.84%,
exact verdict match 92.21%.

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
