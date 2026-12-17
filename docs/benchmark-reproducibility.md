# Benchmark reproducibility

`scripts/verify-benchmarks.mjs` verifies that every stored benchmark and
held-out number in `data/*.json` still recomputes exactly from the raw rows
stored beside it. It is read-only, offline, and has no dependencies beyond
Node itself (the one SDK check below degrades to a warning if
`@stellar/stellar-sdk` is not installed).

```sh
node scripts/verify-benchmarks.mjs           # human report
node scripts/verify-benchmarks.mjs --json    # machine-readable report
node scripts/verify-benchmarks.mjs --root DIR  # verify a copy (tamper testing)
```

Exit code is `0` when everything recomputes, `1` on any mismatch, missing
file, or unparseable JSON. Each mismatch is reported with its exact path,
e.g. `benchmark.summary.gatecheck.accuracy: stored=0.9999 recomputed=0.961`.

Wired in `package.json` as `npm run verify:benchmarks`.

It is safe to run in CI on every commit: it never writes, never touches the
network, and does not re-run any benchmark producer (several producers hit
live testnet/mainnet and would overwrite the recorded evidence).

## What is verified

Positive class throughout: expected `RISKY`/`WILL_FAIL`; predicted positive:
verdict ≠ `GO` (the convention documented in `docs/benchmark.md`).

- **`data/benchmark.json`** (154 raw rows: 128 mock + 26 preserved testnet).
  Row ids unique; expected/verdict/evidence/category/latency/finding codes
  well-formed; mock rows claim no live attempt (`attempt: null`); every
  testnet row's `groundTruthConfirmed` matches its recorded attempt outcome
  (expected `WILL_FAIL` confirms iff the attempt failed). The whole
  `summary` block is recomputed from the rows: expected counts, Gatecheck /
  SDK-build / SDK+memo-guard confusion (TP/FP/TN/FN, accuracy, precision,
  recall, FPR, FNR, exact-verdict match), latency stats, and the
  per-evidence and per-category breakdowns.
- **`data/benchmark-v2.json`** (derived, no raw rows of its own). Both tiers
  are recomputed from `benchmark.json` rows, including the published
  false-positive/false-negative row lists and `providerRequestCounts`
  (`null` where the source run did not record them — never estimated).
  Provenance fields must match the source file. The mainnet observational
  section must match `data/failure-intelligence.json`, whose `byCode`
  counts, `sharePct` values, and gatecheck-detectable share are themselves
  recomputed. `rpcPreflightBaseline.available` must match whether the
  installed SDK actually exports `rpc.preflightPayment`.
- **`data/metrics.json`** (derived). Overall and per-evidence confusion and
  latency (including serial-equivalent throughput) recomputed from
  `benchmark.json`; `requestCount` must be `null`/unrecorded unless raw rows
  carry counts; repair/claimable correctness must match
  `data/repair-validation.json` / `data/claimable-validation.json`.
- **Held-out #1–#6** (`data/heldout-benchmark.json`,
  `data/heldout2-benchmark.json`, `data/heldout3-benchmark.json`,
  `data/heldout4-benchmark.json`, `data/heldout5-benchmark.json`,
  `data/heldout6-benchmark.json`). The dataset hash lock is verified four
  ways: sha256 of the scenario file bytes must equal
  `LOCKED_DATASET_SHA256` in the runner script, the
  `reproducibility.datasetSha256` stored in the result file, and the hash
  printed in `docs/heldout-benchmark.md` / `docs/heldout-benchmark-2.md` /
  `docs/heldout-benchmark-3.md` / `docs/heldout-benchmark-4.md` /
  `docs/heldout-benchmark-5.md` / `docs/heldout-benchmark-6.md`
  (#3 locked 2026-12-16T11:37:26Z, before the v2.1.1 fixes; #4 locked
  2026-12-16T11:53:07Z and committed before its single run; #5 locked
  2026-12-16T12:21:20Z before the v2.1.2 fixes; #6 locked
  2026-12-17T00:28:12Z before the v2.1.6 fixes; #1/#2 are
  now in-sample regression sets for the fixed mechanisms).
  Stored rows must be exactly the locked scenarios expanded in order
  (id/group/category/name/rationale/expected), scenario names must be
  disjoint from all prior suites, and `expectedCounts`, binary metrics
  (incl. F1), the multiclass matrix/per-class metrics, per-category metrics,
  and the published `misses` list are all recomputed from the raw rows.

### Rounding is producer-faithful

The verifier reproduces each producer's own rounding instead of imposing
one convention: `scripts/benchmark.mjs` and the held-out runners use
`Math.round(x * 10^k) / 10^k`, while `src/benchmark-v2.js` and
`src/metrics.js` use `+(x).toFixed(k)`. These genuinely differ — the overall
median latency of 0.6675 ms is stored as `0.668` in `benchmark.json` and
`0.667` in `metrics.json`, and both are correct under their producer.
Undefined ratios (e.g. FPR for a category with no expected-`GO` rows) are
stored as `null`, not `0`, and the verifier expects exactly that.

## What this does not prove

- **Verdict or ground-truth correctness.** The verifier checks internal
  consistency of the recorded evidence. Whether a stored verdict was right
  against a live chain, or a designed mock expectation matches protocol
  semantics, is the producers' and reviewers' job (see the limitations in
  `docs/benchmark.md` and the held-out docs).
- **Latency honesty.** Latencies are recomputed into medians/p95s, but a
  fabricated per-row latency would still aggregate consistently.
- **`benchmark.json` has no locked hash.** Only the held-out scenario files
  are protected by a pre-registered sha256. Editing benchmark rows *and*
  summary consistently would pass; the sha256 values printed by the verifier
  (and tabled below) are the reference to pin externally if that threat
  matters.
- **Freshness.** Stored artifacts record the version that produced them
  (benchmark-v2 at `1.0.0-rc.4`, held-out #1 at `1.0.0-rc.6`, held-out #2 at
  `1.0.0-rc.7`, held-out #3 run at package `2.1.0` before the v2.1.1
  version bump, testnet rows preserved from 2026-12-15). The verifier checks
  consistency, not that the numbers reflect the current code. Re-running a
  producer is a separate, deliberate act that replaces recorded evidence.

## Recorded artifacts (verified 2026-12-17, package `2.1.7`; artifacts unchanged from v2.1.6)

144 checks, 0 failures. Headline metrics below are the recomputed values.

| artifact | rows | headline (recomputed) | sha256 |
|---|---|---|---|
| `data/benchmark.json` | 154 (128 mock + 26 testnet) | overall accuracy 0.9286, precision 0.8947, recall 0.9884, FPR 0.1471; mock 0.9219 (re-run 2026-12-17) / testnet 0.9615 (preserved) | `d9f82b906fd1a8f2743273ea4774d2ccd15a3001cbfcf479a0f845e9e3f38fb1` |
| `data/benchmark-v2.json` | derived | mock recall 1.0, testnet recall 0.9444, mainnet detectable share 39.6% of 1,292 | `f21c14f9612dfbd1c9b5c831e7edae6fcf6fe58831f2883e2f6aa7db31888c5a` |
| `data/metrics.json` | derived | accuracy 0.9286, exact match 0.9221, median latency 0.484 ms | `25583d9ba990405df3308391f4de4531940f41537cd6aa07604d54e7246460dc` |
| `data/heldout-benchmark.json` | 93 (78 scenarios) | accuracy 0.9032, precision 0.8571, recall 0.9545, F1 0.9032, 9 misses | `668010d3ba2d1d8adc2921b6c003adf84191215e5560bff8e4b36ddd9bdd0fa2` |
| `data/heldout-scenarios.json` | locked dataset | locked 2026-12-16T03:14:14Z | `d4c5b0c60330db79a2217f0def9756c77a39b5f6fd4a666041b10d5c9f230618` |
| `data/heldout2-benchmark.json` | 198 (168 scenarios) | accuracy 0.899, precision 0.8812, recall 0.9175, F1 0.899, exact 0.8939, 21 misses | `67b917b4c8a638cdb4c8b1818a87d29df870cfb33095393d351fa6bb01ee9561` |
| `data/heldout2-scenarios.json` | locked dataset | locked 2026-12-16T03:52:35Z | `4c2b88de82580ee72c02c9d2acc8c8cc94b5b9d8945582db841b82dcbe4a1712` |
| `data/heldout3-benchmark.json` | 208 | accuracy 0.952, precision 0.964, recall 0.947, F1 0.955, exact 0.938, 13 misses | `faf4b431253a9029566ec217f2ee120c085e854d6d15cdd0fc95822123ce1e55` |
| `data/heldout3-scenarios.json` | locked dataset | locked 2026-12-16T11:37:26Z | `eaa8ea7a7593106b48606ee006c581f953298d96213c4520b208977ccd003cf1` |
| `data/heldout4-benchmark.json` | 192 (170 scenarios) | accuracy 0.7604, precision 0.91, recall 0.7109, F1 0.7982, exact 0.7344, 51 misses | `7135829db1b9f2a7bd89e0f9bef9ea537b65f70110cff6ea6848e9c2e3f7ffbd` |
| `data/heldout4-scenarios.json` | locked dataset | locked 2026-12-16T11:53:07Z | `f00dc40814a983fa3fe5526631ddb0703720ed19037d5d07da845ab4e6f4d7bc` |
| `data/heldout5-benchmark.json` | 202 (172 scenarios) | accuracy 0.9604, precision 0.9493, recall 0.9924, F1 0.9704, exact 0.9604, 8 misses | `af2ea92c513c44d34ae87f5185e2d8bb2c9d2adcc6ad83d73af08ecc093305e0` |
| `data/heldout5-scenarios.json` | locked dataset | locked 2026-12-16T12:21:20Z | `2bfddbe504af6bc826946f323551b845b4e807e066d6e0a36745eb8bedc909ca` |
| `data/heldout6-benchmark.json` | 216 (178 scenarios) | accuracy 0.9537, precision 0.9756, recall 0.9449, F1 0.96, exact 0.9352, 14 misses | `e1947a9b5d65ff6c650805a93c348cf323e062bba2139b8d9a2db94befcf6fdb` |
| `data/heldout6-scenarios.json` | locked dataset | locked 2026-12-17T00:28:12Z | `101806cfaf52bdcb37c48c4f9c86e9d5a9249e2305635a303c86b27d553920a4` |
| `data/failure-intelligence.json` | 1,292 sampled failures | byCode sums and shares recompute | `ed858d41556d38607f7b5311e3d04dacbf6b31fb83c8fd7d74790d15caeca7ee` |

Tamper behaviour was exercised on a scratch copy (`--root`): flipping one
held-out expected verdict, one stored summary accuracy, one held-out row
verdict, one metrics TP, and one benchmark-v2 recall each produced exit 1
with the exact mismatching paths; the untouched copy exits 0.
