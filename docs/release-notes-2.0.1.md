# Stellar Pre-Flight v2.0.1 — version alignment

Security infrastructure for AI-powered Stellar payments: check → verdict
(GO / RISKY / WILL FAIL) → repair plan with unsigned XDR per signer →
human approval → signing handoff. No keys, no custody, never signs.

Alignment release on top of v2.0.0 (tag preserved): master, tag
`v2.0.1`, GitHub Release, and package metadata are aligned at the
479-test state (the v2.0.0 tag carried 474 tests). Since the v2.0.0
tag: 5 docs-sync guard tests,
README/evidence/benchmark/documentation number-and-claim sync, demo
60–90s judge flow (benefit-first hero, Check → Verdict → Repair), and
pilot issue templates. No product-code change.

Evidence: 479/479 tests, `npm run verify:benchmarks` 68 offline checks
0 failures, ground truth 54/54 + signer 3/3 + SEP-41 transfer/admin
23/23 testnet, held-out 93 rows 90.3% and 198 rows 89.9% (misses
published), wild mainnet 500 rows (GO 295 / RISKY 37 / WILL_FAIL 168,
not an accuracy claim), Receipt Anchor Soroban contract on testnet
`CDOVYVW55L2LN2CGDDLBKI2YMK34R7ASFLHDPANUGSD7PCLIFUYGG2KC`.

Honest gates unchanged: A–E conditional, F Adoption **not ready**
(pilot zero, scoped npm `@mohamad824/stellar-preflight` integrated but
**not published**, CI workflow prepared but untracked — pushing it
needs the maintainer's `workflow` scope). "Final" = release packaging
complete, not a claim of adoption or hosted production readiness.

Demo: https://mohamad824.github.io/stellar-preflight/
Evidence: https://mohamad824.github.io/stellar-preflight/evidence.html
