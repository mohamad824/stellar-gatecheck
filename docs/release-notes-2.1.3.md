# Stellar Gatecheck 2.1.3 — Scorecard hardening (2026-12-17)

Security-process release, no verdict-behaviour change. **v2.1.3 is
not published to npm yet** — npm still serves 2.1.0 (published
2026-12-16, maintainer mzul7734); publish waits for explicit
maintainer go-ahead.

- Fuzzing: ClusterFuzzLite target `fuzz/fuzz_parsers.js` (amount,
  CSV batch, stellar.toml, asset spec, federation, address parsers
  with roundtrip/shape invariants), corpus seeds in `fuzz/corpus/`,
  scheduled mutation fuzzing in CI (`scripts/fuzz.mjs`), corpus
  regression test (519 tests). First ClusterFuzzLite run found a real bug: amounts above int64 stroops were accepted by the parser and broke format/reparse roundtrip; `toStroops` now rejects them and the crash input is a corpus seed.
- Signed releases: tag-triggered workflow packs the tarball, runs
  the full test suite, and attaches SLSA provenance
  (slsa-github-generator) plus the tarball to the GitHub Release.
- Rust receipt-anchor dependencies: soroban-sdk 25 → 26
  (stellar-xdr 26.0.1, soroban-env-host 26.1.4), clearing the two
  Dependabot alerts; `cargo test` passes. The deployed testnet
  contract is unchanged (not redeployed).
- Branch protection tightened: linear history, conversation
  resolution, dismiss stale reviews, CODEOWNERS; still no required
  approving review (solo maintainer, stated honestly).
- Dependabot now also covers cargo; TypeScript major updates are
  ignored after 7.0.2 broke typecheck (PR #2).
- CII Best Practices: answers prepared in
  `docs/cii-best-practices-checklist.md`; badge registration needs
  the maintainer's own account and is not done yet.

Test-count reconciliation: 479 at v2.0.1, 516 at v2.1.2, 518 on
master after CodeQL test-alert split, 519 at v2.1.3.
