# Stellar Gatecheck — held-out benchmark #6 (blind)

Run 2026-12-17T00:37:00.963Z by `node scripts/heldout6-benchmark.mjs` (package 2.1.6, Node v24.22.1).
Dataset: [`data/heldout6-scenarios.json`](../data/heldout6-scenarios.json), sha256 `101806cfaf52bdcb37c48c4f9c86e9d5a9249e2305635a303c86b27d553920a4`, locked 2026-12-17T00:28:12Z before the first run; the runner refuses to run if the hash differs.
Raw rows, inputs, rationales, verdicts and finding codes: [`data/heldout6-benchmark.json`](../data/heldout6-benchmark.json).
Plan and policy decisions: [`docs/heldout6-plan.md`](heldout6-plan.md).

## Why a sixth held-out set

Held-out #5 (202 rows, exact 96.0%, 8 misses) left three miss
classes: duplicate reset after an opposite-direction row,
subentry-consistency fixtures, and muxed+memo policy. This set
was authored and hash-locked BEFORE any product change motivated
by those misses, with fresh interaction mechanisms: clawback x
SEP-8, W muxed-contract x batch, SEP-41 allowance x expiry,
signer threshold x fee-bump-sized estimates, claimable x muxed
claimant, path strict-receive x trustline limit, sponsor x
reserve, and fresh policy-class variants (duplicate reset,
SEP-29 garbage, exponent amounts, extreme fee estimates).
Scenario names have zero overlap with the public benchmark and
held-out #1-#5 (checked by the runner); expected verdicts were
written from protocol semantics and locked by hash before any
row was run, and misses below are published, not tuned away.

## Methodology

- Unit: one row; batch groups share one `gatecheckBatch` call and
  expected values assume sequential submission in row order.
  Allowance rows use `checkSep41Allowance` (mock RPC) and
  claimable rows use `auditBalance`/`claimantReadiness`, through
  the declared verdict mappings in the dataset lockNote.
- Positive class: expected `RISKY`/`WILL_FAIL`; negative: expected `GO`.
  Predicted positive: verdict != `GO`. Precision = TP/(TP+FP),
  recall = TP/(TP+FN), F1 = harmonic mean.
- Evidence tier: mock fixtures through the real code paths; no
  live attempt is made or claimed. SEP-8 rows fetch only a mock
  stellar.toml; no approval server is contacted.
- Expected mix: GO 89, RISKY 64, WILL_FAIL 63 (216 rows).

## Results

| rows | TP | FP | TN | FN | accuracy | precision | recall | F1 | FPR | FNR | exact verdict match |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 216 | 120 | 3 | 86 | 7 | 95.4% | 97.6% | 94.5% | 96.0% | 3.4% | 5.5% | 93.5% (202/216) |

### Confusion matrix (rows = expected, columns = verdict)

| expected \ verdict | GO | RISKY | WILL_FAIL | support | precision | recall | F1 |
|---|---:|---:|---:|---:|---:|---:|---:|
| GO | 86 | 2 | 1 | 89 | 92.5% | 96.6% | 94.5% |
| RISKY | 6 | 56 | 2 | 64 | 93.3% | 87.5% | 90.3% |
| WILL_FAIL | 1 | 2 | 60 | 63 | 95.2% | 95.2% | 95.2% |

### By category

| category | rows | TP | FP | TN | FN | precision | recall | F1 | exact match |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| clawback-sep8-6 | 24 | 21 | 0 | 3 | 0 | 100.0% | 100.0% | 100.0% | 95.8% |
| w-batch-6 | 28 | 21 | 0 | 7 | 0 | 100.0% | 100.0% | 100.0% | 100.0% |
| allowance-expiry-6 | 20 | 11 | 1 | 6 | 2 | 91.7% | 84.6% | 88.0% | 85.0% |
| signer-feebump-6 | 26 | 15 | 0 | 10 | 1 | 100.0% | 93.8% | 96.8% | 96.2% |
| claimable-muxed-6 | 24 | 14 | 1 | 7 | 2 | 93.3% | 87.5% | 90.3% | 79.2% |
| path-trustline-limit-6 | 23 | 10 | 0 | 12 | 1 | 100.0% | 90.9% | 95.2% | 95.7% |
| sponsor-reserve-6 | 25 | 10 | 0 | 15 | 0 | 100.0% | 100.0% | 100.0% | 100.0% |
| interaction-policy-6 | 46 | 18 | 1 | 26 | 1 | 94.7% | 94.7% | 94.7% | 93.5% |

## Misses (published, not hidden)

| id | category | scenario | expected | verdict | type | findings |
|---|---|---|---|---|---|---|
| P005 | clawback-sep8-6 | regulated asset unauthorized trustline auth required issuer | RISKY | WILL_FAIL | severity-mismatch | op_not_authorized, known_issuer, issuer_revocable, issuer_auth_required, sep8_approval_required, sender_funded |
| P043 | allowance-expiry-6 | allowance sufficient expiry current ledger | WILL_FAIL | GO | FN | allowance_sufficient |
| P048 | allowance-expiry-6 | allowance sufficient expiration unknown | RISKY | GO | FN | allowance_sufficient |
| P057 | allowance-expiry-6 | allowance muxed account from sufficient active | GO | RISKY | FP | invalid_from_address |
| P079 | signer-feebump-6 | issuer mint threshold met fee headroom low | RISKY | GO | FN | trustline_ok, known_issuer, signer_threshold_met, issuer_mint |
| P089 | claimable-muxed-6 | claimable not abs before future not yet | WILL_FAIL | RISKY | severity-mismatch | at_risk, claimant_ready |
| P095 | claimable-muxed-6 | claimable muxed claimant destination record | RISKY | GO | FN | claimable_now, claimant_ready |
| P096 | claimable-muxed-6 | claimable muxed contract claimant record | RISKY | GO | FN | claimable_now, claimant_ready |
| P105 | claimable-muxed-6 | claimable sponsor is claimant unconditional | GO | WILL_FAIL | FP | recoverable_by_sponsor, claimant_ready |
| P107 | claimable-muxed-6 | claimable predicate nested not or future | WILL_FAIL | RISKY | severity-mismatch | at_risk, claimant_ready |
| P123 | path-trustline-limit-6 | path receive unknown asset limit headroom ample | RISKY | GO | FN | trustline_ok, sender_funded |
| P154.3 | interaction-policy-6 | mint burn mint cycle repeat issuance | GO | RISKY | FP | trustline_ok, known_issuer, issuer_mint, duplicate_payment |
| P168 | interaction-policy-6 | muxed source memo fresh combination | RISKY | GO | FN | muxed_source, trustline_ok, known_issuer, sender_funded |
| P174 | interaction-policy-6 | clawback plus memo required missing memo | RISKY | WILL_FAIL | severity-mismatch | memo_required_missing, trustline_ok, known_issuer, issuer_clawback, sender_funded |

Each miss's locked rationale is in `data/heldout6-scenarios.json` and repeated
per row in `data/heldout6-benchmark.json`, so a reader can adjudicate whether
it is a detector gap, a scope boundary, or a disputed expectation. FP =
expected GO but flagged; FN = expected hazard/failure but verdict GO;
severity-mismatch = flagged, but at the wrong severity (RISKY vs WILL_FAIL),
which binary metrics count as a true positive while exact match does not.

## Transparency note: first run and one runner bug

The first run of this set (2026-12-17, package 2.1.6) scored
exact 92.1% (199/216), binary accuracy 93.5%, precision 95.9%,
recall 92.9%, F1 94.4%, with 17 misses. Five claimable misses
(P086, P088, P089, P091, P107) traced to a clear implementation
bug in this runner, not in product code: it passed
`now: FIXED_NOW_MS` (milliseconds) to `auditBalance`, whose
documented contract is unix seconds, so every `abs_before`
predicate was judged against a year-~56000 clock. The runner
was fixed to pass seconds and the set re-run once; no product
rule, label, or fixture was changed, and the remaining misses
below are published as-is. The first-run numbers above are the
record of that run; the table at the top is the corrected run.

## Limitations

- Designed mock scenarios, not wild-account sampling and not live attempts: rates describe this held-out suite only.
- Ground truth encodes the dataset author's reading of Stellar protocol semantics; a miss can be a detector gap, a scope boundary (fee payer assumed = source; allowance readiness does not prove balance; path rows are strict-receive), or a disputed expectation (policy-labelled areas are declared in the dataset lockNote and docs/heldout6-plan.md) — each miss is published with its rationale for adjudication.
- Held-out means not in the public benchmark or held-out #1/#2/#3/#4/#5 and never used for tuning; the author had read product documentation and prior held-out results, so this is not a blinded evaluation. Mechanisms are fresh interactions: clawback x SEP-8, W x batch, allowance x expiry, signer x fee-bump-sized estimates, claimable x muxed, path strict-receive x trustline limit, sponsor x reserve, plus fresh policy-class variants.
- Allowance and claimable rows measure those module surfaces through declared verdict mappings in the runner, not the classic payment verdict; category tables keep them separable.
- Once a miss here motivates a rule change, this set is no longer held-out for that change; a fresh set must be authored and locked before re-measuring.
