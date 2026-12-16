# Stellar Gatecheck 2.1.2 — held-out #4 gap fixes (2026-12-16)

Gap-fix release on top of v2.1.1, measured on a fresh hash-locked
held-out set (#5) authored and locked before any code was touched.
Held-out #4 (192 rows, exact 73.4%, 51 misses) exposed six gap
classes; all six are fixed generally, and #4 is now in-sample for
those mechanisms (its published numbers are unchanged).

- Signer/threshold readiness wired into the verdict: medium
  threshold evaluated over Horizon/RPC signer records — ed25519
  weight is certain, preauth/hash/signed-payload weight is RISKY
  unverified, total weight below threshold is WILL_FAIL, malformed
  signer/threshold records are RISKY fail-closed. New codes:
  `signer_threshold_met`, `signer_threshold_unmet`,
  `signer_preauth_unverified`.
- Batch chain-state simulation: rows apply sequentially — incoming
  rows credit receivers (receive-then-spend), outgoing/burn rows
  free trustline capacity, failed rows change no state, every
  submitted row charges its source the fee. Duplicate identity is
  (base source, destination including muxed id, asset, amount,
  memo); a repeat after a failed first copy is a retry, not a
  duplicate.
- Provider format strictness: binding balances/limits/liabilities
  must be canonical 7-decimal Horizon strings; count and flag types
  are strict; non-canonical records are RISKY fail-closed, while
  malformed non-binding entries still do not block.
- Impossible ledger states (liabilities beyond balance/limit,
  subentry/sponsored inconsistency, duplicate or muxed signer keys,
  clawback without revocable, own-asset trustline on the issuer)
  are RISKY unreadable data; certain conclusions drawn from
  impossible numbers are suppressed.
- Input types: non-string amount/assetCode/memo is WILL_FAIL (memo
  `null` means absent), asset-code and memo text are exact,
  lone-surrogate memo is invalid.
- Fee/reserve edges: a positive fee estimate below the 100-stroop
  protocol minimum floors at the minimum; zero/non-numeric fee
  estimate or base reserve is RISKY; huge reserves are handled in
  BigInt.
- Held-out #5 ([heldout-benchmark-5.md](heldout-benchmark-5.md)):
  202 rows, dataset hash-locked `2bfddbe5…` at 2026-12-16T12:21:20Z
  before these fixes. First run exact 94.1% (12 misses); three clear
  implementation bugs were fixed transparently (sponsored-count
  consistency on every read account, own-asset trustline mint/burn
  semantics, exact asset-code text — full note in the doc), final
  exact verdict match 96.0%, binary accuracy 96.0%, precision
  94.9%, recall 99.2%, F1 97.0%, 8 misses published (duplicate
  after round trip, subentry-inconsistent fixtures, muxed+memo
  policy — adjudications in the doc).
- Package: npm still serves `stellar-gatecheck@2.1.0` (published
  2026-12-16, maintainer mzul7734). **v2.1.2 is not published to
  npm yet** — publish waits for explicit maintainer go-ahead;
  install v2.1.2 from source.
- 516/516 unit tests (479 at the v2.0.1 tag, 494 at v2.0.2, 495 at
  v2.0.3/v2.1.0, 501 at v2.1.1, +15 gap regressions in
  `test/accuracy-fixes-v212.test.mjs`), benchmark verification
  125 checks (incl. held-out #5).

Gates unchanged: A–E conditional, F Adoption not ready (pilot zero,
npm v2.1.0 published 2026-12-16, external review zero).

Post-tag master: 517 at the validation re-run, 518 on master after the CodeQL test-alert split tests (479 at v2.0.1, 516 at the v2.1.2 tag, +1 REST security-header regression from the OWASP ZAP baseline, 2026-12-16).
