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
e.g. `benchmark.summary.preflight.accuracy: stored=0.9999 recomputed=0.961`.

Suggested wiring (not yet in `package.json`):

```json
"verify:benchmarks": "node scripts/verify-benchmarks.mjs"
```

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
  `summary` block is recomputed from the rows: expected counts, Pre-Flight /
  SDK-build / SDK+memo-guard confusion (TP/FP/TN/FN, accuracy, precision,
  recall, FPR, FNR, exact-verdict match), latency stats, and the
  per-evidence and per-category breakdowns.
- **`data/benchmark-v2.json`** (derived, no raw rows of its own). Both tiers
  are recomputed from `benchmark.json` rows, including the published
  false-positive/false-negative row lists and `providerRequestCounts`
  (`null` where the source run did not record them — never estimated).
  Provenance fields must match the source file. The mainnet observational
  section must match `data/failure-intelligence.json`, whose `byCode`
  counts, `sharePct` values, and preflight-detectable share are themselves
  recomputed. `rpcPreflightBaseline.available` must match whether the
  installed SDK actually exports `rpc.preflightPayment`.
- **`data/metrics.json`** (derived). Overall and per-evidence confusion and
  latency (including serial-equivalent throughput) recomputed from
  `benchmark.json`; `requestCount` must be `null`/unrecorded unless raw rows
  carry counts; repair/claimable correctness must match
  `data/repair-validation.json` / `data/claimable-validation.json`.
- **Held-out #1 and #2** (`data/heldout-benchmark.json`,
  `data/heldout2-benchmark.json`). The dataset hash lock is verified four
  ways: sha256 of the scenario file bytes must equal
  `LOCKED_DATASET_SHA256` in the runner script, the
  `reproducibility.datasetSha256` stored in the result file, and the hash
  printed in `docs/heldout-benchmark.md` / `docs/heldout-benchmark-2.md`.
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
  `1.0.0-rc.7`, testnet rows preserved from 2026-12-15). The verifier checks
  consistency, not that the numbers reflect the current code. Re-running a
  producer is a separate, deliberate act that replaces recorded evidence.

## Recorded artifacts (verified 2026-12-16, package `2.0.0`)

68 checks, 0 failures. Headline metrics below are the recomputed values.

| artifact | rows | headline (recomputed) | sha256 |
|---|---|---|---|
| `data/benchmark.json` | 154 (128 mock + 26 testnet) | overall accuracy 0.961, precision 0.9545, recall 0.9767, FPR 0.0588; mock 0.9609 / testnet 0.9615 | `5b409fecf21a821c0afe4eb24a06d6b2f2f3106a9985eb9e57c20e48fff70af2` |
| `data/benchmark-v2.json` | derived | mock recall 0.9853, testnet recall 0.9444, mainnet detectable share 39.6% of 1,292 | `2d41da18ba783c11fb814f4c6f917c114e065c665246c479b08db1f1efcdbec2` |
| `data/metrics.json` | derived | accuracy 0.961, exact match 0.961, median latency 0.667 ms | `551e9f5be37a074e469668bf7d11ac8e7a098282d5e82778985f442689e08b42` |
| `data/heldout-benchmark.json` | 93 (78 scenarios) | accuracy 0.9032, precision 0.8571, recall 0.9545, F1 0.9032, 9 misses | `247512c24006b148c205ef8883164c8b5559f8b39ffa6a3f6516b77db35d6510` |
| `data/heldout-scenarios.json` | locked dataset | locked 2026-12-16T03:14:14Z | `d4c5b0c60330db79a2217f0def9756c77a39b5f6fd4a666041b10d5c9f230618` |
| `data/heldout2-benchmark.json` | 198 (168 scenarios) | accuracy 0.899, precision 0.8812, recall 0.9175, F1 0.899, exact 0.8939, 21 misses | `5bf9ced728db986914dda483e0e60108daa3f166ca9bd78ba0306882fee27fc4` |
| `data/heldout2-scenarios.json` | locked dataset | locked 2026-12-16T03:52:35Z | `4c2b88de82580ee72c02c9d2acc8c8cc94b5b9d8945582db841b82dcbe4a1712` |
| `data/failure-intelligence.json` | 1,292 sampled failures | byCode sums and shares recompute | `3531d65b1171b0b1a9f6b1bfb156a95617b21cdce604153a797ee4f94b46e7e4` |

Tamper behaviour was exercised on a scratch copy (`--root`): flipping one
held-out expected verdict, one stored summary accuracy, one held-out row
verdict, one metrics TP, and one benchmark-v2 recall each produced exit 1
with the exact mismatching paths; the untouched copy exits 0.
