# Stellar Gatecheck — held-out #6 plan and miss decisions

Stage 1 of 2 (2026-12-17): analyse the remaining misses, decide per
class whether a general fix is safe or the fail-closed policy stays,
and hash-lock a fresh held-out #6 dataset **before** any product
code changes. This stage does not run benchmark #6 and does not
change product code. Stage 2 implements only the general fixes
recommended below, then runs #6 once and publishes misses as-is.

## Where the numbers stand

- Held-out #4 (192 rows): exact 73.4%, binary 76.0%, recall 71.1%,
  51 misses. Six gap classes were fixed generally in v2.1.2
  (signer/threshold readiness, sequential batch chain-state,
  provider format strictness, impossible ledger states, input
  types, fee/reserve edges).
- Held-out #5 (202 rows, hash-locked before those fixes): exact
  96.0%, binary 96.0%, precision 94.9%, recall 99.2%, F1 97.0%,
  8 misses. The remaining misses are three classes, decided below.

## The 8 misses of held-out #5

| id(s) | class | expected → verdict | decision |
|---|---|---|---|
| N030.3 | duplicate reset after opposite-direction round trip | RISKY → GO (FN) | **Fix generally** (class 1) |
| N037.2, N105, N130, N139 | subentry-consistency: destination fixture has trustline + `config.memo_required` data entry but `subentry_count` 1, a state that cannot exist on-chain | GO → RISKY (FP) | **Keep policy** (class 3); the #5 labels/fixtures were wrong, not the check |
| N142.1, N143.1, N143.2 | muxed destination + memo flagged `muxed_plus_memo` | GO → RISKY (FP) | **Keep policy** (class 2) |

## Decisions per remaining policy class (#1–#5)

### 1. Duplicate reset on opposite-direction rows — FIX generally

The reset added for the #4 mint-burn-mint cycle also clears an
ordinary round trip: pay A→B, B pays back, repeat A→B identical is
no longer flagged duplicate (N030.3, the only FN of #5). That is a
real logic gap, not a policy dispute: Stellar has no idempotency,
and a repeated identical disbursement after funds return is
exactly the duplicate hazard. Safe general fix: narrow the reset
to issuer supply cycles (intervening opposite row is a burn back
to the issuer / mint from the issuer), where re-issuance is the
intended semantics; ordinary opposite-direction or third-party
rows do not reset duplicate identity. Held-out #6 probes fresh
variants (partial return, different amount, third-party row,
native round trip, W row in between, and the mint-burn-mint cycle
that must stay GO).

### 2. Muxed address + memo — KEEP fail-closed RISKY

A muxed id (SEP-23) and a memo are two reconciliation identifiers;
receivers and exchanges are known to honour one and ignore the
other, so carrying both can mis-credit a sub-account. The warning
is a product feature for disbursement operators; removing it to
match a GO label trades a real reconciliation hazard for benchmark
points. Cost accepted: precision. #6 labels muxed+memo RISKY
consistently, including fresh source-side and batch variants.

### 3. Subentry consistency — KEEP fail-closed RISKY

`subentry_count` counts trustlines + data entries + extra signers
(+ offers). A record below that sum cannot exist on-chain; it is
unreadable provider data, the same impossible-state policy #4
labelled RISKY (M048–M050) and #5 declared in its lockNote. The
four #5 misses are fixture/label errors in #5 (subentry count not
incremented for the memo-required data entry), not a detector
gap. Loosening the check would re-open the impossible-state class
#4 exposed. #6 fixtures count subentries consistently except
deliberate impossible-state rows labelled RISKY.

### 4. SEP-29 garbage values — KEEP fail-closed RISKY

Only `'1'`/`'0'` are canonical `config.memo_required` values.
`'true'`, `'01'`, `'2'`, `' 1'`, `''` (and fresh #6 variants
`'yes'`, `'TRUE'`, `'00'`, `'maybe'`) signal an operator who
intended *something* about memos; reading garbage as "no memo
needed" is precisely the exchange-crediting failure the product
exists to prevent. RISKY (not WILL_FAIL: the payment itself
succeeds on-chain) stays, even when a memo is supplied, because
the data entry itself is malformed.

### 5. Exponent-notation amounts — FIX generally, exact BigInt only

`'1e2'`, `'1E-7'`, `'3.21e2'` (#2 K141/K142/K152) are currently
rejected. Spreadsheet/CSV exports genuinely produce this form, and
it can be parsed **exactly** without floating point: mantissa
digits as BigInt, decimal exponent applied as multiply/divide by
powers of ten in integer arithmetic, result must be a whole
number of stroops within int64. Security conditions for stage 2:

- No `Number`/`parseFloat` anywhere in the path; equivalence with
  the plain-decimal parser proven by property tests
  (`1e2` ≡ `100`, `2.5e1` ≡ `25`, `1E-7` ≡ 1 stroop).
- Reject sub-stroop results (`1e-8`), results above int64 stroops
  (`1e100`), negative amounts, and malformed exponents.
- Bound the work before any BigInt power: cap input length,
  mantissa digits, and |exponent| (e.g. ≤ 40) so `1e1000000`
  is rejected by inspection, never computed — no exponent DoS.
- Provider-data parsing stays strict plain-decimal; only user
  input amounts gain exponent form. Canonicalization output is
  the plain decimal form, so duplicate identity and receipts are
  representation-independent (`1e1` duplicates `10`).

#6 labels exponent amounts by exact decimal value, so stage 2 is
measured against semantics, not against current rejection.

### 6. Extreme fee estimates — KEEP RISKY, never WILL_FAIL on estimate

#1 H39 expected GO and #2 K024 expected WILL_FAIL for the same
shape (estimate above spendable); no estimate-based rule satisfies
both. Semantically the product position is right: a p90/mode
estimate is not certainty, a fee-bump or lower inclusion fee can
still land the transaction, so estimate-above-spendable is RISKY.
WILL_FAIL is reserved for certainty: spendable below the
100-stroop protocol minimum fee. A zero/non-numeric estimate is
unreadable data (RISKY), not a free transaction. #6 probes the
boundaries (spendable exactly at minimum, estimate below minimum,
one stroop below estimate, fee-pool drain across batch rows).

Plain duplicate rows (H54, K073) likewise stay RISKY: no
idempotency on Stellar, repeat disbursement is the hazard.

## Held-out #6 dataset lock

- File: [`data/heldout6-scenarios.json`](../data/heldout6-scenarios.json)
- SHA-256: `101806cfaf52bdcb37c48c4f9c86e9d5a9249e2305635a303c86b27d553920a4`
- Locked at: `2026-12-17T00:28:12Z` (recorded in the dataset;
  hash committed in the runner before any row was run and before
  any stage-2 product change)
- Runner: [`scripts/heldout6-benchmark.mjs`](../scripts/heldout6-benchmark.mjs)
  (`npm run heldout6-benchmark`; `--check-only` verifies lock,
  zero name overlap with the public benchmark and held-out #1–#5,
  and materialization without computing any verdict)
- Size: 178 scenarios, 216 rows
- Expected label distribution: GO 89, RISKY 64, WILL_FAIL 63

| category | rows | GO | RISKY | WILL_FAIL | fresh mechanism |
|---|---:|---:|---:|---:|---|
| clawback-sep8-6 | 24 | 3 | 18 | 3 | clawback trustline/flags × SEP-8 regulated asset (mock stellar.toml, approval server never contacted; regulated+unauthorized = RISKY because approval flow can authorize, non-regulated+unauthorized = WILL_FAIL) |
| w-batch-6 | 28 | 7 | 1 | 20 | W muxed-contract (CAP-84) destination/source/issuer inside sequential batches, duplicates, fund non-consumption by failed W rows |
| allowance-expiry-6 | 20 | 7 | 8 | 5 | SEP-41 allowance × caller-known expiry (mock RPC; active iff expiration > current ledger; unknown expiry = RISKY; W/M/C parties) |
| signer-feebump-6 | 26 | 10 | 8 | 8 | signer threshold × fee-bump-sized estimates and fee-pool drain (fee payer assumed = source, declared scope) |
| claimable-muxed-6 | 24 | 8 | 6 | 10 | claimable predicate/clawback/trustline readiness × impossible muxed/W claimant records |
| path-trustline-limit-6 | 23 | 12 | 3 | 8 | path-payment strict-receive amount × trustline limit, buying/selling liabilities, int64 edges |
| sponsor-reserve-6 | 25 | 15 | 5 | 5 | sponsoring/sponsored counts × reserve arithmetic, subentry consistency, base-reserve change |
| interaction-policy-6 | 46 | 27 | 15 | 4 | fresh variants of the six decided classes above |

Labels were written from Stellar protocol semantics and the
declared fail-closed policy (full text in the dataset `lockNote`),
not from current code behaviour. Allowance and claimable rows
measure those module surfaces through declared verdict mappings
in the runner; category tables keep them separable from classic
payment rows.

## Recommended stage-2 general fixes (only these)

1. Narrow duplicate reset to issuer mint/burn supply cycles;
   ordinary opposite-direction, partial-return, third-party, or
   failed-row intervening rows must not clear duplicate identity.
   Regression tests: round-trip repeat flagged, mint-burn-mint
   stays clean, duplicate identity representation-independent.
2. Exact-BigInt exponent amount parsing for user input under the
   security conditions in class 5, with property tests against
   the plain-decimal parser and int64/sub-stroop rejection.
3. Nothing else from the miss list: muxed+memo, subentry
   consistency, SEP-29 garbage, extreme fee estimates, and plain
   duplicates keep their fail-closed labels. Changing them to
   chase #5/#6 labels would convert policy into tuning and void
   the held-out claim.

Then: full test suite + public benchmark (state any shift), run
`npm run heldout6-benchmark` once, publish
`docs/heldout-benchmark-6.md` with misses whatever they are. Once
a #6 miss motivates a rule change, #6 stops being held-out for
that change.
