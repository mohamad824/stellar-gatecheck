# Live Horizon throughput — Stellar Pre-Flight

Read-only measurement against **public mainnet Horizon**
(`https://horizon.stellar.org`), run 2026-12-16T03:52:42.057Z by
`node scripts/perf-live.mjs` (package 1.0.0-rc.7,
Node v24.22.1). Raw output: [`data/perf-live.json`](../data/perf-live.json)
(schema `stellar-preflight/perf-live@1`). No keys, no signing, no submission, no
payment attempted — public Horizon reads only.

**One run, from this machine's network, under self-imposed politeness
caps. This is not an SLA** and not a claim about Horizon's maximum
throughput; see Limitations.

## Results (batch wall time includes all provider reads for the batch)

| rows | wall (s) | rows/s | HTTP attempts | req/s | req latency median (ms) | req latency p95 (ms) | HTTP error rate | 429s | ledger range (verdict provenance) | verdicts GO/RISKY/WILL_FAIL/ERROR |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---|
| 50 | 4.83 | 10.3 | 54 | 11.2 | 80.5 | 2417.4 | 0 | 0 | 66020371–66020371 | 9/0/41/0 |
| 100 | 5.27 | 19 | 104 | 19.7 | 75.6 | 126.5 | 0 | 0 | 66020372–66020372 | 11/0/89/0 |
| 500 | 27.31 | 18.3 | 517 | 18.9 | 76.7 | 134.5 | 0 | 0 | 66020373–66020377 | 134/0/366/0 |

HTTP error rate excludes 404 (a valid "account does not exist"
answer, counted separately in the JSON). Request latency is
fetch-start to full body read, per HTTP attempt including retries.
Sampling (4 requests,
1356 ms) and source-selection/ledger overhead
(7 requests) are excluded from the
per-size rows above and recorded separately in the JSON; total HTTP
attempts for the whole run: 686.

## Methodology

1. **Destinations**: 500 distinct
   real mainnet accounts sampled from the most recent successful
   classic `payment` operations
   (`GET /payments?order=desc&limit=200`, 4
   pages fetched sequentially, 800
   records scanned, sampled payments
   2026-12-16T03:52:21Z to
   2026-12-16T03:52:36Z).
2. **Batch shape**: one sampled source account
   (`GAUA7XL5K54CC2DDGP77FJ2YBHRJLT36CPZDXWPM6MP7MANOGG77PNJU`, selected by: first sampled USDC source with USDC >= 600 and native >= 10 XLM)
   paying exactly 1 USDC (Circle issuer
   `GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN`) per row — the disbursement-file shape,
   with normal batch semantics (snapshot windows of
   100 rows, sequential capacity aggregation,
   duplicate flagging). Sizes 50/100/500 are nested
   prefixes of the destination list, run sequentially in ascending
   order, each with a fresh provider (cold cache) and a
   2000 ms cooldown between sizes.
3. **Rate-limit manners**: row concurrency 8,
   pacing gate max 20 request starts/second for every
   HTTP attempt (sampling included), sequential sampling pages, and
   on 429 the gate pauses for Retry-After (cap 30 s, longer aborts
   the run) and halves the pacing rate for the rest of the run.
   429 events this run: 0.
   Provider retry/backoff/circuit-breaker are product defaults;
   provider timeout is 30000 ms for this
   measurement (see Limitations).
4. **Measures per size**: wall time, rows/second, HTTP attempts and
   achieved requests/second vs the pacing cap, request-latency
   median/p95/mean/min/max, HTTP error rate (429/5xx/other-4xx/
   network; 404 separate), provider stats (cache hits, retries,
   errors), verdict mix, and ledger range from verdict provenance
   plus explicit before/after ledger reads.

Reproduce: `node scripts/perf-live.mjs` (options
`--sizes/--concurrency/--max-rps/--page-cap/--out/--doc-out`).
Re-running overwrites both outputs with the new run; numbers will
differ — that variance is part of the point.

## Limitations

- Single run: each batch size was measured once, in ascending order, at one time of day. No repeat, no confidence interval, and no SLA is claimed or implied.
- Network-bound: numbers describe this machine's network path (VM egress) to the public SDF Horizon instance (horizon.stellar.org, no API key, shared with every other public client) at that moment. A different region, a private Horizon, or a busier hour will differ.
- Self-imposed caps may bind: row concurrency and the request-start pacing cap are deliberate politeness limits, so measured throughput is a floor under those caps, not Horizon's maximum. The achieved request rate vs the cap is recorded per size so a pacing-bound run is visible.
- Nested subsets: the 50- and 100-row batches are prefixes of the 500 destinations and run first, so the 500-row run re-reads accounts already read minutes earlier. The provider cache is cold per size; the TCP/TLS connection and any upstream caching are warm.
- Convenience destinations: destinations are distinct accounts seen receiving recent successful payments (bot- and pooled-account-heavy, survivorship-biased). They are real accounts with real trustline state, not a representative disbursement list.
- Synthetic amount and borrowed source: every row pays exactly 1 USDC from one sampled public source account (selected for a sufficient USDC balance, read-only; no payment is attempted). A real file with varied amounts/assets/sources changes the request pattern: unique sources or issuers per row multiply upstream reads (see the wild-account measurement for that shape).
- Verdict mix is context, not accuracy: no payment is attempted and no outcome is observed. Memo-required destinations flag on missing memo input, and a chunk whose ledger span exceeds the snapshot limit is downgraded by design, so slow batches can show fewer GO verdicts for timing reasons alone.
- Provider timeout is raised to 30 s for this measurement (product default 10 s) so pacing-gate queueing after a 429 does not manufacture timeouts; retry/backoff behaviour is otherwise the product default.

## Relation to other measurements

- `data/perf-batch.json`: deterministic mock Horizon (fixed
  per-request latency, no network) — isolates checker-side scaling
  from network variance; not comparable as a live number.
- `data/wild-accounts.json`: independent-row shape (unique
  source/destination/asset, aggregation off, snapshot chunk 5) —
  more upstream reads per row than the disbursement shape here.
- Seeded testnet ground truth and benchmark tiers measure verdict
  correctness, not throughput, and are never merged with this file.
