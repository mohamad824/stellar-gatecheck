# Wild-account measurement — Stellar Pre-Flight

Read-only measurement on **real mainnet accounts**, kept strictly
separate from seeded testnet ground truth and from the benchmark
tiers. Reproduce: `npm run wild-accounts` (optional row cap argument,
default 50, max 200). Raw output: `data/wild-accounts.json`
(schema `stellar-preflight/wild-accounts@1`). No keys, no signing, no
submission — public Horizon reads only.

## Methodology

1. **Sampling frame**: the most recent successful classic `payment`
   operations from public Horizon (`GET /payments?order=desc&limit=200`,
   paged). Path payments and `create_account` are excluded (different
   shape). At most **3 rows per source account**, so one dust bot
   spraying 1-stroop payments cannot become the whole sample; exact
   duplicate shapes are deduped.
2. **Re-check**: each sampled source/destination/asset/amount is
   re-checked with `preflightBatch` (chunks of 10, each chunk one
   snapshot window) against **current** mainnet state. Rows are
   checked memo-less: the payments endpoint does not carry the
   transaction memo.
3. **Measures**: verdict mix, finding mix, unique accounts/assets,
   wall-clock and provider request count when the checker faces real
   accounts instead of seeded fixtures.

## What this does not measure

This is **not ground truth and not an accuracy measurement**. No
payment is attempted and no outcome is observed.

- **Survivorship bias**: the frame is successful payments only;
  failed payments never appear.
- **State drift**: verdicts describe ledger state at re-check time,
  not at the original payment. A non-GO verdict now does not mean
  the original payment was wrong (senders get drained, accounts get
  merged), and GO now does not prove the checker would have been
  right then.
- **Memo unknown**: memo-required destinations flag on the missing
  input, not on the original payment.
- **Bot/exchange dominated**: recent mainnet payments over-represent
  automated and pooled accounts versus disbursement recipients.
- **Small, time-boxed sample** from one Horizon instance; report
  counts, not rates with implied precision.

Seeded ground truth (verdict before a real testnet attempt:
25/25 recipient, 5/5 sender, 12/12 repair, 12/12 claimable) lives in
`data/validation.json` and siblings and is referenced inside the
wild data file under `seededGroundTruthSeparate` — **never merged**
with these numbers.

## Recorded run (2026-12-16)

Sampled payments created 2026-12-16T02:07:06Z–02:07:16Z; 4 Horizon
pages, 800 records scanned, 719 payment ops extracted, **50 unique
rows re-checked** (40 unique destinations, 29 unique sources;
assets: USDC 18, XLM 18, Silver 3, LFI 3, others 8). Re-check took
7,257 ms wall-clock and 84 provider requests, 0 provider errors.

| Verdict now | Rows |
|---|---:|
| GO | 39 |
| RISKY | 2 |
| WILL_FAIL | 9 |
| ERROR | 0 |

Non-info findings: `op_underfunded` 6, `sender_fee_underfunded` 5,
`source_not_found` 3, `fee_headroom_below_p90` 1, `lookalike_native`
1 (an issued asset named XLM, 780,000 units — flagged RISKY exactly
as designed). The WILL_FAIL rows are dominated by sender-side state
drift (balances spent since the sampled payment; three source
accounts no longer exist), which is the expected signature of
re-checking history against current state — it says the checker
reads real accounts and classifies what it finds, not that those
payments should have failed.

An earlier same-day run without the per-source cap and chunking
(50 rows, 2 sources, one batch) returned 50/50 RISKY
`snapshot_inconsistent` in 25 s: a single slow batch spanning many
ledgers is correctly refused GO. That failure mode is why the
script chunks by 10 and caps per source; the recorded run above is
the current script's output.
