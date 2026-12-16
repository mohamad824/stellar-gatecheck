# Wild-account measurement — Stellar Pre-Flight

Read-only measurement on **real mainnet accounts**, kept strictly
separate from seeded testnet ground truth and from the benchmark
tiers. Reproduce: `npm run wild-accounts` (default cap 500 rows,
max 1000; `--cap/--pages/--chunk/--per-source/--out` options, a bare
positional number is still accepted as the cap). Raw output:
`data/wild-accounts.json` (schema
`stellar-preflight/wild-accounts@1`, additive fields). No keys, no
signing, no submission — public Horizon reads only.

## Methodology

1. **Sampling frame**: the most recent successful classic `payment`
   operations from public Horizon (`GET /payments?order=desc&limit=200`,
   paged sequentially with bounded 429/5xx retry, Retry-After
   honoured to a 30 s cap; a page that still fails aborts the run
   rather than silently truncating the frame). Path payments and
   `create_account` are excluded (different shape). At most **3 rows
   per source account**, so one dust bot spraying 1-stroop payments
   cannot become the whole sample; exact duplicate shapes are
   deduped. Paging stops at the row cap or the page cap (default
   budget ~1 page per 4 wanted rows: after the per-source cap a
   200-record page yielded only ~5 usable rows in the recorded run,
   because a few bot sources dominate recent payments).
2. **Re-check**: each sampled source/destination/asset/amount is
   re-checked against **current** mainnet state, memo-less (the
   payments endpoint does not carry the transaction memo), as an
   **independent payment**: `preflightBatch` with
   `aggregateCapacity: false`, so no sequential capacity pools or
   duplicate flagging are applied across the sample — the sampled
   payments were never one batch, and cross-row findings would be
   sampling artefacts. The data file records
   `aggregateOrDuplicateFindings` as an artefact guard (must be 0).
   Snapshot windows chunk by 5 rows (each chunk its own
   opening/closing ledger), so a slow re-check cannot silently span
   many ledgers and still read GO.
3. **Measures**: verdict mix overall and by asset class (native /
   known-issuer registry match / other issuer), finding mix, unique
   accounts/assets, source/destination concentration
   (`topSourceRows`/`topDestinationRows`), sampled time span,
   re-check ledger range, wall-clock and provider request count when
   the checker faces real accounts instead of seeded fixtures.

## What this does not measure

This is **not ground truth and not an accuracy measurement**. No
payment is attempted and no outcome is observed.

- **Survivorship bias**: the frame is successful payments only;
  failed payments never appear.
- **State drift**: verdicts describe ledger state at re-check time,
  not at the original payment. A non-GO verdict now does not mean
  the original payment was wrong (senders get drained, accounts get
  merged), and GO now does not prove the checker would have been
  right then. A larger sample pages deeper into the past, so its
  oldest rows have drifted more; the sampled span is recorded.
- **Memo unknown**: memo-required destinations flag on the missing
  input, not on the original payment.
- **Original transaction context absent**: other operations in the
  transaction, the fee payer, sequence and time bounds are not
  reconstructed; only the payment shape is re-checked.
- **Bot/exchange dominated**: recent mainnet payments
  over-represent automated and pooled accounts versus disbursement
  recipients.
- **Per-source cap distorts the source mix by design**: high-volume
  senders are under-weighted relative to their payment count.
- **Destinations are not capped**: a pooled/exchange destination
  can be a large share of the sample (108/500 rows in the recorded
  run), so destination-side findings may describe one account
  repeatedly.
- **Exact duplicate shapes are deduped**, so recurring identical
  payments are under-weighted.
- **Convenience sample, not a random sample**: the verdict mix
  describes this time-boxed slice from one Horizon instance only.
  No population rate or confidence interval is claimed; counts are
  reported, not extrapolated.
- **Provider load is part of the measurement**: rate limiting or a
  lagging Horizon replica can add ERROR/`snapshot_inconsistent`
  findings that describe the read path at that moment, not the
  accounts (see the chunk-size note below).

Seeded ground truth (verdict before a real testnet attempt:
25/25 recipient, 5/5 sender, 12/12 repair, 12/12 claimable) lives in
`data/validation.json` and siblings and is referenced inside the
wild data file under `seededGroundTruthSeparate` — **never merged**
with these numbers.

## Recorded run (2026-12-16, 500 rows)

Sampled payments created 2026-12-16T02:34:51Z–02:41:56Z (span
425 s); 124 Horizon pages, 24,800 records scanned, 21,677 payment
ops extracted, **500 unique rows re-checked** (282 unique
destinations, 393 unique sources, top destination 108 rows;
assets: XLM 224, USDC 191, 49 other asset kinds 85). Re-check took
40,940 ms wall-clock (12.2 rows/s), 838 provider requests, 432 cache
hits, 0 provider errors/retries, re-check ledgers
66,019,525–66,019,533, `aggregateOrDuplicateFindings` 0.

| Verdict now | Rows | native (224) | known issuer (197) | other issuer (79) |
|---|---:|---:|---:|---:|
| GO | 295 | 163 | 83 | 49 |
| RISKY | 37 | 0 | 22 | 15 |
| WILL_FAIL | 168 | 61 | 92 | 15 |
| ERROR | 0 | 0 | 0 | 0 |

Non-info findings: `op_underfunded` 107, `sender_fee_underfunded`
49, `source_not_found` 43, `fee_headroom_below_p90` 40,
`issuer_clawback` 17, `memo_required_missing` 7, `op_src_no_trust`
5, `op_line_full` 3, `lookalike_native` 1. The WILL_FAIL rows are
dominated by sender-side state drift (balances spent since the
sampled payment; 43 source accounts no longer exist), which is the
expected signature of re-checking history against current state —
it says the checker reads real accounts and classifies what it
finds, not that those payments should have failed. These counts
describe this sample only; they are not an accuracy rate.

### Earlier runs and the chunk-size lesson

- First recorded run (2026-12-16, 50 rows, chunk 10, batch
  aggregation still on): GO 39 / RISKY 2 / WILL_FAIL 9, 84 provider
  requests, 7,257 ms. Superseded by the 500-row run above.
- An intermediate 500-cap run the same day reached only 308 rows
  (63-page budget exhausted; that is why the page budget is now
  ~1 page per 4 wanted rows) and, at a moment when public Horizon
  answered ~2.2 req/s from this environment, its 10-row chunks
  spanned >2 ledgers often enough to add `snapshot_inconsistent`
  to 45/308 rows. That artefact is why the default chunk is now 5.
  The recorded 500-row run had no `snapshot_inconsistent` findings.
- An even earlier run without the per-source cap and chunking
  (50 rows, 2 sources, one batch) returned 50/50 RISKY
  `snapshot_inconsistent` in 25 s: a single slow batch spanning many
  ledgers is correctly refused GO.
