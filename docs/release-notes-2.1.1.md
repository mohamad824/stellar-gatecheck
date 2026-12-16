# Stellar Gatecheck 2.1.1 — accuracy fixes (2026-12-16)

Accuracy-fix release on top of the v2.1.0 rename release, measured
on a fresh hash-locked held-out set authored before the fixes.

- Clawback: only a trustline-level clawback flag flags the payment;
  issuer-level clawback enablement alone no longer risks every
  payment to a non-clawback trustline.
- Muxed source: an M... source is decoded to its base G... account
  for sender checks.
- Self-payment netting + batch fee pool: self-payments net against
  the sender pool, and batch aggregation charges only the protocol
  minimum fee as certain overflow (WILL_FAIL); a p90 fee estimate
  above spendable is aggregate RISKY uncertainty, not proven
  failure.
- Held-out #3 ([heldout-benchmark-3.md](heldout-benchmark-3.md)):
  208 rows, dataset hash-locked `eaa8ea7a…` at
  2026-12-16T11:37:26Z before these fixes; exact verdict match
  93.8%, binary accuracy 95.2%, precision 96.4%, recall 94.7%,
  F1 95.5%, 13 misses published. Held-out #1 (93 rows, 90.3%) and
  #2 (198 rows, 89.9%) stay historical and are now in-sample
  regression sets for the fixed mechanisms.
- Package: npm still serves `stellar-gatecheck@2.1.0` (published
  2026-12-16, maintainer mzul7734). **v2.1.1 is not published to
  npm yet** — publish waits for explicit maintainer go-ahead;
  install v2.1.1 from source.
- 501/501 unit tests (479 at the v2.0.1 tag, 494 at v2.0.2, 495 at
  v2.0.3/v2.1.0, +4 accuracy regressions in
  `test/accuracy-fixes-v211.test.mjs`), benchmark verification
  87/87 (incl. held-out #3), CI green.

Gates unchanged: A–E conditional, F Adoption not ready (pilot zero,
npm v2.1.0 published 2026-12-16, external review zero).
