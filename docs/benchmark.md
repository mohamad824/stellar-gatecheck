# Stellar Gatecheck — public benchmark

Mock rows re-run 2026-12-17T00:35:47.859Z by `node scripts/benchmark.mjs --mock-only --preserve-testnet`.
Testnet rows were NOT re-run: they are preserved verbatim from the
2026-12-15T21:58:54.866Z run (verdicts, finding codes, latencies, hashes and
attempt outcomes exactly as recorded then). Combined totals below therefore
mix the two run dates; per-evidence rows are labelled so each tier can be
read on its own date.
Raw rows, inputs, fixtures, finding codes, latencies and (for testnet) tx
hashes / result codes: [`data/benchmark.json`](../data/benchmark.json).
Reproduce: `npm run benchmark` (mock + live testnet subset, needs friendbot),
`npm run benchmark:mock` (offline mock suite only; overwrites the data
file without testnet rows), or `node scripts/benchmark.mjs --mock-only
--preserve-testnet` (fresh mock rows + previous testnet rows verbatim).

## What is compared

**Stellar Gatecheck** — this repo's verdict (GO / RISKY / WILL_FAIL) computed
before any submission, from Horizon account state (or a mock fixture).

**Native Stellar SDK baseline** — defined honestly. Classic payments have no
Horizon dry-run endpoint, and Soroban RPC `simulateTransaction` does not
simulate classic payment operations (probed live in the preserved testnet run: `transaction contains unsupported operation type: OperationTypePayment`).

> **Correction (P0 audit, 2026-12-16):** current official SDK docs
> document `rpc.preflightPayment(server, request)` — an advisory
> classic-payment check against current ledger state. It is **not**
> exported by `@stellar/stellar-sdk` 17.5.0 (installed/latest on npm at
> audit time, verified directly), so it could not be part of this
> baseline. Any statement that the SDK has no classic-payment gatecheck
> is withdrawn; the next benchmark must include it when available.
> See `docs/p0-audit.md` P0-9.

What the SDK (`@stellar/stellar-sdk` 17.5.0) can check before submit is:

1. **sdkBuild** — local construction only (`Asset`, `Operation.payment`,
   `Memo.text`, `TransactionBuilder`). Catches syntax: bad checksum, bad
   amount format, bad asset code/issuer, memo over 28 bytes. It reads no
   account state, so it cannot see trustlines, balances, authorization,
   reserves, batch capacity or duplicates.
2. **sdkMemoGuard** — sdkBuild + `Horizon.Server.checkMemoRequired(tx)`, the
   SEP-29 guard `submitTransaction` runs before sending. Measured on the
   testnet rows only (it needs a real Horizon); it adds exactly one check:
   memo-required destination without memo/muxed id.

Submitting to see the result code is **not** a gatecheck: a failed classic
transaction still consumes fee and sequence. In this benchmark submission is
the ground-truth attempt, made only after both detectors have spoken.

## Design

- Unit of analysis: one payment row. Batch/duplicate groups contribute one
  row per payment, charged in order.
- Positive class: designed hazard/failure (expected `WILL_FAIL` or
  `RISKY` — RISKY payments succeed on-chain with the flagged hazard, e.g.
  look-alike issuer, clawback, exact duplicate). Negative: expected `GO`.
  A detector predicts positive when it flags the row before submit.
  FPR = FP/(FP+TN), FNR = FN/(FN+TP), detection rate = recall = TP/(TP+FN).
- **Mock rows (128)**: designed fixtures shaped like Horizon account
  JSON, run through the real `gatecheckOne`/`gatecheckBatch` code path with
  an in-memory client (mock fee estimate 100 stroops unless a row states
  otherwise, base reserve 0.5 XLM). Ground truth is the designed protocol
  outcome. No live attempt is made or claimed for these rows.
- **Testnet rows (26, preserved)**: representative live rows from the
  2026-12-15T21:58:54.866Z run, carried over verbatim and NOT re-run for this
  document. In that run: fresh friendbot-funded throwaway accounts (secret
  keys in memory only, never written), verdict and SDK baseline computed
  before each real attempt, attempt outcome recorded per row
  (`groundTruthConfirmed`). A verdict recorded then does not reflect
  detector changes made since — see the L21.2 duplicate note below.
- Latency is wall-clock per row on the machine that ran this benchmark:
  mock Gatecheck latency is local compute over fixtures (no network);
  testnet Gatecheck latency includes Horizon reads; sdkBuild is local
  construction; the memo guard includes its Horizon account read. Batch rows
  share the group time divided by row count. These are single-run figures,
  not a latency guarantee.

## Results (mock re-run 2026-12-17T00:35:47.859Z + preserved testnet 2026-12-15T21:58:54.866Z)

| detector | rows | TP | FP | TN | FN | accuracy | detection (recall) | FPR | FNR |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Gatecheck (mock rows) | 128 | 68 | 10 | 50 | 0 | 92.2% | 100.0% | 16.7% | 0.0% |
| Gatecheck (testnet rows, preserved) | 26 | 17 | 0 | 8 | 1 | 96.2% | 94.4% | 0.0% | 5.6% |
| SDK build-only (testnet rows) | 26 | 3 | 0 | 8 | 15 | 42.3% | 16.7% | 0.0% | 83.3% |
| SDK build + memo guard (testnet rows only) | 26 | 4 | 0 | 8 | 14 | 46.2% | 22.2% | 0.0% | 77.8% |
| Gatecheck (all rows combined — do not headline; mixes tiers/dates) | 154 | 85 | 10 | 58 | 1 | 92.9% | 98.8% | 14.7% | 1.2% |
| SDK build-only (all rows combined — do not headline) | 154 | 16 | 1 | 67 | 70 | 53.9% | 18.6% | 1.5% | 81.4% |

Per-tier figures above are the headline. Combined rows mix mock and
preserved testnet evidence from different dates and must not be quoted as
a single accuracy figure.
Expected mix: GO 68, WILL_FAIL 68, RISKY 18.
Testnet ground truth confirmed by the real attempt on 26/26 rows (preserved 2026-12-15T21:58:54.866Z run).

Latency (median / p95, ms): Gatecheck mock
0.469 / 0.752,
Gatecheck testnet
664.684 / 2784.72,
SDK build all rows 0.38 / 0.761, SDK memo guard (testnet) 125.063 / 168.352.
Full latency distributions are in the JSON summary.

### By category

| category | rows | Gatecheck accuracy | SDK build detection |
|---|---:|---:|---:|
| trustline | 18 | 100.0% (18/18) | 0.0% |
| insufficient-balance | 17 | 100.0% (17/17) | 0.0% |
| memo | 17 | 76.5% (13/17) | 33.3% |
| authorization | 17 | 100.0% (17/17) | 0.0% |
| issuer-identity | 17 | 94.1% (16/17) | 40.0% |
| reserve-fee | 15 | 93.3% (14/15) | 0.0% |
| batch-capacity | 19 | 79.0% (15/19) | 0.0% |
| duplicate | 19 | 94.7% (18/19) | 0.0% |
| input-format | 15 | 100.0% (15/15) | 100.0% |

### Gatecheck misses (fresh mock rows + preserved testnet rows, published, not hidden)

| id | evidence | category | scenario | expected | verdict | type |
|---|---|---|---|---|---|---|
| M02 | mock | memo | memo-required with memo | GO | RISKY | FP |
| M03 | mock | memo | muxed destination to memo-required account | GO | RISKY | FP |
| M05 | mock | memo | memo exactly 28 bytes | GO | RISKY | FP |
| M07 | mock | memo | unicode memo exactly 28 bytes | GO | RISKY | FP |
| S08 | mock | issuer-identity | asset code with trailing space | GO | WILL_FAIL | FP |
| R12 | mock | reserve-fee | conservative p90 fee estimate vs base fee | GO | RISKY | FP |
| B02.2 | mock | batch-capacity | two rows exactly dest capacity | GO | RISKY | FP |
| B03.2 | mock | batch-capacity | third row crosses dest capacity | GO | RISKY | FP |
| B07.1 | mock | batch-capacity | same dest, different assets | GO | RISKY | FP |
| B07.2 | mock | batch-capacity | same dest, different assets | GO | RISKY | FP |
| L21.2 | testnet | duplicate | exact duplicate payment submitted twice | RISKY | GO | FN |

Known gaps behind the remaining misses: wrong memo *content* cannot be
proven on-chain; aggregate batch charging counts a row that would itself
fail, so a following small row can be over-flagged; strict amount-format
rejection (`1e3`, `5.`, `+5` — all buildable by the SDK) and a
conservative p90 fee estimate produce fail-safe false positives. The
B02.2/B03.2 false positives are the duplicate detector's deliberate
trade-off: equal tranches to the same destination with the same (empty)
memo are indistinguishable from an accidental exact duplicate, so they are
flagged RISKY; distinct memos per tranche avoid the flag.
The preserved L21.2 testnet miss predates the exact-duplicate
detector: exact duplicates inside a batch are now flagged RISKY
(`duplicate_payment`, mock rows D01/D02/D05), lowercase look-alike codes
are matched case-insensitively against the known-issuer registry with a
casing warning (`usdc` from a fake issuer, S07), and a non-native asset
named `XLM` is flagged as a look-alike native (S11) — all verified in the
fresh mock rows above, not re-run on testnet.

### Live testnet rows (preserved verbatim from 2026-12-15T21:58:54.866Z, not re-run)

| id | category | scenario | expected | verdict | SDK baseline | real attempt |
|---|---|---|---|---|---|---|
| L01 | trustline | normal trustline payment | GO | GO | — | succeeded `ec15c4985ae4…` |
| L02 | trustline | no trustline | WILL_FAIL | WILL_FAIL | — | failed `{"transaction":"tx_failed","operations":["op_no_trust"]}` |
| L03 | trustline | over remaining capacity by 1 stroop | WILL_FAIL | WILL_FAIL | — | failed `{"transaction":"tx_failed","operations":["op_line_full"]}` |
| L04 | trustline | exact remaining capacity | GO | GO | — | succeeded `8d2859be0597…` |
| L05 | insufficient-balance | sender asset balance too low | WILL_FAIL | WILL_FAIL | — | failed `{"transaction":"tx_failed","operations":["op_underfunded"]}` |
| L06 | insufficient-balance | sender has no trustline | WILL_FAIL | WILL_FAIL | — | failed `{"transaction":"tx_failed","operations":["op_src_no_trust"]}` |
| L07 | insufficient-balance | native amount over balance | WILL_FAIL | WILL_FAIL | — | failed `{"transaction":"tx_failed","operations":["op_underfunded"]}` |
| L08 | memo | memo-required, no memo | WILL_FAIL | WILL_FAIL | flagged | blocked/local: blocked pre-submit by SDK SEP-29 memo guard (AccountRequiresMemoError); not submitted |
| L09 | memo | memo-required with memo | GO | GO | — | succeeded `3b96ceb13ebb…` |
| L10 | memo | muxed destination to memo-required account | GO | GO | — | succeeded `01761c6c217f…` |
| L11 | authorization | destination trustline unauthorized | WILL_FAIL | WILL_FAIL | — | failed `{"transaction":"tx_failed","operations":["op_not_authorized"]}` |
| L12 | authorization | clawback-enabled trustline | RISKY | RISKY | — | succeeded `30a0be746f76…` |
| L13 | authorization | authorized after issuer approval | RISKY | RISKY | — | succeeded `2bbdff49f745…` |
| L14 | issuer-identity | look-alike USDC issuer | RISKY | RISKY | — | succeeded `17d46f6d25d3…` |
| L15 | issuer-identity | known (seeded registry) issuer | GO | GO | — | succeeded `2214119b3dc9…` |
| L16 | issuer-identity | issuer account does not exist | WILL_FAIL | WILL_FAIL | — | failed `{"transaction":"tx_failed","operations":["op_no_trust"]}` |
| L17 | reserve-fee | dest at min reserve receives XLM | GO | GO | — | succeeded `acdcc5d83da4…` |
| L18 | reserve-fee | sender at reserve cannot pay fee | WILL_FAIL | WILL_FAIL | — | failed `{"transaction":"tx_insufficient_balance"}` |
| L19 | reserve-fee | sender at reserve cannot send native | WILL_FAIL | WILL_FAIL | — | failed `{"transaction":"tx_insufficient_balance"}` |
| L20.1 | batch-capacity | two rows jointly over dest capacity | GO | GO | — | succeeded `b262a373b5b2…` |
| L20.2 | batch-capacity | two rows jointly over dest capacity | WILL_FAIL | WILL_FAIL | — | failed `{"transaction":"tx_failed","operations":["op_line_full"]}` |
| L21.1 | duplicate | exact duplicate payment submitted twice | GO | GO | — | succeeded `d69415f5b516…` |
| L21.2 | duplicate | exact duplicate payment submitted twice | RISKY | GO | — | succeeded `c376a3c40a04…` |
| L22 | input-format | amount zero | WILL_FAIL | WILL_FAIL | flagged | blocked/local: rejected locally at SDK construction: amount argument must be of type String, represent a positive number and have at most 7 digits after the decimal |
| L23 | input-format | destination bad checksum | WILL_FAIL | WILL_FAIL | flagged | blocked/local: rejected locally at SDK construction: destination is invalid |
| L24 | input-format | memo over 28 bytes | WILL_FAIL | WILL_FAIL | flagged | blocked/local: rejected locally at SDK construction: Expects string or Uint8Array, max 28 bytes |

## Limitations

- Designed scenarios, not wild-account sampling: accuracy here is accuracy
  on this published suite, whose fixtures and expectations are in
  `scripts/benchmark.mjs` for anyone to audit or extend. It does not claim
  the same rates on arbitrary mainnet traffic.
- Mock ground truth encodes protocol result-code semantics as designed by
  the authors; only the testnet subset is confirmed by real attempts, and
  testnet state (fees, friendbot balances) differs from mainnet.
- RISKY is a hazard label, not a failure prediction: look-alike, clawback
  and duplicate payments succeed on-chain. Binary metrics treat RISKY as
  positive; exact-match is reported separately.
- The known-issuer registry is a snapshot; issuer-identity detection is only
  as good as that registry (benchmark rows use a seeded registry entry).
- Verdicts describe ledger state at check time. Balances, trustlines,
  authorization and fees can change before submission; GO is not a
  guarantee. Re-run gatecheck immediately before signing.
- Mixed run dates: mock rows are from 2026-12-17T00:35:47.859Z, testnet rows from
  2026-12-15T21:58:54.866Z. Combined metrics average the two; testnet verdicts
  predate detector changes made after that run and were not recomputed.
- Latencies are from the machine/conditions of each tier's own run.
