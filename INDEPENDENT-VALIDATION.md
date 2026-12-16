# Independent validation — automated package (2026-12-16)

Free automated validation run on 2026-12-16 against master (v2.1.1,
501 tests). **This is automated validation, not an independent human
audit.** No external reviewer has audited this code; pilot users are
still zero. Every number below is from a dated run; failures and
limits are stated as found.

| # | Method | Result (2026-12-16 UTC) | Evidence |
|---|---|---|---|
| 1a | GitHub CodeQL (`security-extended`, javascript-typescript) | First run: 12 high alerts — 6 polynomial-ReDoS in product code, 6 in test files. Product regexes bounded/rewritten + regression tests; latest run: **0 product alerts, 6 test-file alerts remain open** (file-system-race ×3, incomplete-sanitization ×3, test code only) | `.github/workflows/codeql.yml`, run 49793224957 success; alerts via GitHub code-scanning |
| 1b | npm audit (official registry) | **0 vulnerabilities** in GitHub Actions (run 49793224720). Local run blocked: registry audit endpoint returned 403 policy_denied from the build VM egress — stated, not hidden | `.github/workflows/npm-audit.yml` |
| 2 | OpenSSF Scorecard | **3.7 / 10** (2026-12-16T12:07:33Z). 10/10: Dangerous-Workflow, Binary-Artifacts, SAST, License. 9 Token-Permissions, 4 Security-Policy, 4 Pinned-Dependencies. 0: Maintained (repo <90 days), Code-Review, Dependency-Update-Tool, CII-Best-Practices, Contributors, Fuzzing, Signed-Releases, Branch-Protection, Vulnerabilities (OSV counts 16 — the axios advisories the SDK pin carries; `overrides` forces axios 1.22.0 and npm audit reports 0, the two tools disagree and both numbers are shown). -1: Packaging, CI-Tests (no PRs) | `.github/workflows/scorecard.yml`, api.scorecard.dev |
| 3 | GitHub Actions, clean environment | CI success on master `6ee4cf4`: typecheck + 501/501 tests + verify:benchmarks 106 checks, run 49793224743 (43s). Clean-clone `npm ci` + test also verified locally the same day | `.github/workflows/ci.yml` |
| 4 | Blind benchmark, new dataset (held-out #4) | 192 rows hash-locked **before** the run (SHA-256 `f00dc408…`, 2026-12-16T11:53:07Z, commit `e5d9fb6`), measured once: **exact 73.4%, binary 76.0%, precision 91.0%, recall 71.1%, F1 79.8%, 51 misses published**. Fresh mechanisms (signer/threshold readiness, batch chain-state, provider format strictness) exposed real gaps the earlier held-out sets did not cover. No tuning after the run; fixing these misses would make set #4 in-sample | `docs/heldout-benchmark-4.md`, `data/heldout4-benchmark.json` |
| 5 | OWASP ZAP baseline (demo, own site) | ZAP 2.17.1, 49 URLs, **High 0**, Medium 5 rules/21 instances, Low 3/11, Informational 4/17. Mediums are GitHub Pages hosting headers (CSP header not set, anti-clickjacking, CORS `*`) plus CSP findings on Pages' default 404s — the static demo cannot set response headers on GitHub Pages; stated as a hosting limit, not fixed by code | zap-baseline against https://mohamad824.github.io/stellar-gatecheck/ 12:06–12:10Z |
| 6 | Reproducible build | Two clean clones of master `6ee4cf4`, `npm pack` in each: tarballs **byte-identical**, 335,959 bytes, SHA-256 `0eb16f1f…`. Limit: same machine/toolchain minutes apart; no build script runs at pack time (files packed as-is), so this proves tarball reproducibility, not cross-machine bit-for-bit builds | `npm pack` + `cmp` + `sha256sum` |

## What this does and does not prove

- Proves: tests pass in a clean CI environment, no known-vulnerable
  dependencies per npm audit, no CodeQL product-code alerts remain,
  the demo has no high-risk ZAP findings, the npm tarball is
  reproducible, and verdict accuracy on a fresh blind set is 73.4%
  exact with the misses published.
- Does not prove: correctness against a human auditor, adoption,
  production readiness as a hosted service, or accuracy on mechanisms
  outside the benchmark sets. Held-out #3 measured 93.8% exact on its
  mechanisms; held-out #4's 73.4% on fresher mechanisms is the more
  conservative number and the gaps it names (signer readiness, batch
  chain-state crediting, provider format strictness) are open work.
