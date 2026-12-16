# Stellar Gatecheck — held-out benchmark #4 (blind, locked, not yet run)

**Status: locked, not yet run.** No row of this set has been run through
`gatecheckOne`/`gatecheckBatch`. This document is the pre-run record; the
single measurement run happens only after this lock is committed and
pushed, and its results (including every miss) will replace this pre-run
text via `node scripts/heldout4-benchmark.mjs`. No product code is changed
for this dataset; if the run exposes a clear implementation bug it will be
reported, not fixed, in the results commit.

Dataset: [`data/heldout4-scenarios.json`](../data/heldout4-scenarios.json),
sha256 `f00dc40814a983fa3fe5526631ddb0703720ed19037d5d07da845ab4e6f4d7bc`,
locked 2026-12-16T11:53:07Z. The runner
([`scripts/heldout4-benchmark.mjs`](../scripts/heldout4-benchmark.mjs),
`npm run heldout4-benchmark`) refuses to run if the file's hash differs
from the constant recorded before the first run.
`node scripts/heldout4-benchmark.mjs --check-only` verifies the lock, zero
scenario-name overlap, and materialization without computing any verdict.

## Why a fourth held-out set

Held-out #1 (93 rows), #2 (198 rows) and #3 (208 rows) are published and
their misses analysed, and #3 already motivated the v2.1.1 fixes, so
current accuracy must be measured on a fresh set authored and hash-locked
before any row was run and before any further product change. This set has
170 scenarios / 192 verdict rows across signer/threshold readiness, batch
chain state (funding chains, capacity freeing, duplicate terms),
impossible ledger states, input type/encoding, fee/reserve edges, SEP-29
encoding, provider format strictness, role/existence variants, and int64
overflow — mechanisms not copied from the public benchmark or held-out
#1/#2/#3 (zero scenario-name overlap, enforced by the runner).

## Integrity protocol

1. `data/heldout4-scenarios.json` was written first: 170 scenarios, 192
   verdict rows, each with an expected verdict and a protocol rationale,
   derived from Stellar protocol semantics (result-code behaviour,
   medium-threshold signer authorization, SEP-29, trustline/liability/
   reserve arithmetic, sequential batch state, int64 stroop bounds,
   fail-closed provider-data handling) — not from current code behaviour.
   No row was run through the product before locking, and no label was
   adjusted to match it.
2. The dataset sha256 above was recorded in the runner before the first
   run; the runner refuses to run against an edited dataset, so expected
   values cannot be quietly changed after seeing verdicts.
3. Scenario names have zero overlap with the public benchmark and
   held-out #1/#2/#3, checked by the runner before any verdict.
4. Policy-disputed areas are declared in the dataset `lockNote`:
   impossible/inconsistent ledger states are RISKY (unreadable), not
   proven failure; non-string amount/assetCode/memo input (except memo
   null = absent) is WILL_FAIL local validation; non-canonical provider
   decimal strings are RISKY; SEP-29 values other than `1`/`0` are RISKY;
   a fee estimate above spendable is RISKY while the 100-stroop protocol
   minimum fee is certain; signer readiness is labelled from protocol
   authorization semantics even though it may be a scope boundary; batch
   rows assume sequential submission in row order.
5. The author had read held-out #1/#2/#3 results and product
   documentation, so this is not a blinded evaluation. Once a miss here
   motivates a rule change, this set stops being held-out for that change.
