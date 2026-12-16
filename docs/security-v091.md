# Stellar Pre-Flight v0.9.1 — Independent Security Hardening Report

Audit date: 2026-12-16. Baseline audited: **v0.9.0** (commit `0b1ab6a`,
tag `v0.9.0` preserved; the brief's stated v0.8.1 baseline was already
superseded). Method: source + tests + runtime verified directly; README
claims not trusted. Self-audit by the project agent with independent
read-only audit passes — **not** an external audit, no absolute-security
or production-ready claim.

## 1. Executive security report

Baseline: 212/212 tests passing, Node v24.22.1, one direct dependency
(`@stellar/stellar-sdk ^17.5.0`, 41 transitive packages, lockfile v3,
41/41 registry+integrity). No secret material found in tree or recent
history. One High fail-open approval bug confirmed and fixed; the rest
are Medium/Low correctness, presentation, and supply-chain hygiene.
Verdict engine, XDR validator, guardian, and nonce store held up under
the adversarial checks already in the suite plus the new regressions.

## 2. Confirmed vulnerabilities (all fixed in v0.9.1)

| # | Severity | Finding | File |
|---|---|---|---|
| F1 | High | `trustedVerifier` returning `undefined` passed approval verification (fail-open): a host verifier that forgets to return a value silently approves | `src/approval.js` `verifyApproval` |
| F2 | Medium | Headline benchmark combined 154 mock+testnet rows across provenance/dates/prevalence (94.2%) in README/evidence | `README.md`, `evidence.html` |
| F3 | Medium | Memo-guard baseline definition differed between `data/benchmark.json` (sdkBuild OR memo guard, 46.15%) and benchmark v2 (memo guard only, 34.62%) under the same label | `src/benchmark-v2.js` |
| F4 | Medium-Low | "Median" latency was the upper order statistic, not the median (testnet 1,023.9 ms published vs true 664.7 ms) | `src/benchmark-v2.js`, `src/metrics.js`, `scripts/benchmark.mjs` |
| F5 | Low | Provider query parameters unencoded (`sponsor`/`claimant`/tx hash interpolated raw; query/path injection for SDK consumers), claimable limit unclamped | `src/provider.js` |
| F6 | Low | Mainnet observational section lost provenance (dates, ledger range, denominator) and `preflightDetectableSharePct` was null from a wrong field path (true value 39.6%) | `src/benchmark-v2.js` |
| F7 | Medium-Low | `engines.node >=20` contradicted SDK requirement `>=22.12.0` | `package.json` |
| F8 | Low | `.gitignore` missed `.env.*`, `*.pem`, `*.key`, nonce-store files | `.gitignore` |

Reproduction F1 (pre-fix): `verifyApproval(proposal, approval,
{trustedVerifier: async () => undefined})` returned `{ok: true}`.
Regression: `test/v091-hardening.test.mjs` covers F1–F8.

## 3. Fixed list

All F1–F8 fixed in v0.9.1 with regression tests; benchmark v2 and
metrics regenerated (testnet median now 664.684 ms; memo-guard baseline
aligned to sdkBuild OR memo guard; mainnet provenance + 39.6% restored);
README/evidence headline is per-tier. Version synchronized at 0.9.1 on
all surfaces with the consistency test extended.

## 4. Remaining risk register

- Host identity boundary unchanged: stdio MCP cannot prove a human
  approved; host must gate approval (documented, not solvable in-module).
- `npm audit` could not run in this environment (registry audit
  endpoint 403 policy) — CVE status **not verified**, not "clean".
- CI workflow `.github/workflows/ci.yml` is untracked (needs owner's
  `workflow` scope); actions pinned by mutable tag, no `permissions:`
  block yet. No CI is actually running from that file today.
- Nonce store single-writer; multi-host needs host-provided store.
- Benchmark fixture/expected authored by the same author as the
  detector (circularity risk); testnet n=26, FPR 0/8 CI 0–32.4%.
- Perf absolute times vary ~2× across sessions; only intra-session
  interleaved comparisons are meaningful.
- Registry 7 issuers; Horizon dependency; pilot count zero.

## 5. XDR integrity report

Guardian `validateUnsignedXdr` rejects signed envelopes (outer/inner),
expired/not-yet-valid timebounds (skew capped 300 s), foreign op
sources, non-allowlisted ops, oversized memo/op count; REST/MCP
whitelist only `expectedSource`. Built repair XDR round-trip validated
(source, op types, payment destination/amount/asset/memo); custom
network without explicit passphrase refused. Envelope does not encode
passphrase — wallet must confirm at signing (stated in output).
No new XDR finding confirmed this audit.

## 6. Guardian and approval report

Approval lifecycle: digest+network+payment+steps+exact-XDR+nonce
binding, TTL ≤30 min, approval age ≤5 min at handoff, fresh preflight
≤120 s, persistent nonce store fail-closed, signature verifier
(Ed25519/ECDSA, key stays with host). F1 was the one bypass-class bug:
non-affirmative verifier results now reject. MCP: 16 tools, read-only
except propose/handoff, reserved host-only params refused, recursive
secret scan, per-row upstream budget, bounded queue + handoff mutex.

## 7. Provider reliability report

Horizon full, RPC via injected SDK with typed capability gaps; retry
backoff+jitter+Retry-After, circuit breaker, bounded LRU cache,
in-flight dedupe. Missing/stale/malformed data degrades to
RISKY/ERROR, never silent GO (freshness two-directional, cache-tag,
account-id and issuer-flag completeness enforced in v0.8.1 audit).
F5 encoding/clamp fixed. Claimable pagination follows `_links.next`
with path-prefix guard.

## 8. Adversarial testing report

Existing suite covers fake assets, wrong issuers, missing trustlines,
frozen/unauthorized, reserve violations, malformed XDR, stale data,
provider outage/timeout, approval replay/tamper/expiry/wrong-network,
MCP argument manipulation, oversized REST/CSV, batch partial failure.
v0.9.1 adds verifier fail-closed, median, baseline-definition,
provenance, and query-encoding regressions.

## 9. Benchmark reproducibility report

Confusion matrices recompute exactly from raw rows; mock rerun
128/128 rows identical (non-latency). Per tier: mock 128 rows accuracy
93.75%, recall 98.53%, FPR 11.67%; testnet 26 rows accuracy 96.15%,
recall 94.44%, FPR 0/8; mainnet observational separate, not a
detection benchmark. Combined 154-row figure demoted everywhere.
`npm run benchmark:v2` rebuilds v2 from recorded JSON (does not rerun
mock/testnet — stated); request counts null where unrecorded.

## 10. Performance comparison

Batch mock request counts deterministic and reproduced exactly
(10/100/500/1000 rows → 15/105/513/1,023 upstream requests; duplicates
500/50 → 63). Absolute times vary across sessions (~2×); the v0.9.0
intra-session baseline-vs-after comparison stands, cross-session ms
must not be quoted. Heap delta at 1,000 rows ≈15 MB.

## 11. Dependency security report

1 direct dependency, 41 transitive, lockfile integrity 41/41, no
install scripts, licenses MIT/Apache-2.0/BSD-3. Secret scan clean.
`npm audit` blocked by environment egress policy (403) — run it from
an unrestricted network before any dependency-security claim.
Engines aligned to `>=22.12.0`. No Dependabot/Renovate yet.

## 12. Production readiness assessment

| Area | Status |
|---|---|
| Verdict correctness / no false GO | Conditionally ready (mock+testnet evidence, small testnet n) |
| Approval/guardian | Conditionally ready (host must gate human identity) |
| Provider reliability | Conditionally ready (Horizon primary, RPC partial) |
| Benchmark evidence | Ready as published per-tier; not a population estimate |
| Supply chain | Not verified (npm audit blocked, CI inactive) |
| Deployment/ops | Not ready (no hosted service, npm unpublished, pilot zero) |
| Overall | **Not production-ready as a hosted service; ready as a hackathon submission / library prototype** |


## Addendum v0.9.2 — verdict/provider audit (same day)

The independent core/provider audit landed after v0.9.1 with 5 HIGH
findings, all reproduced and fixed in v0.9.2 with regressions in
`test/v092-hardening.test.mjs`: H1 RPC native selling liabilities
hard-coded 0 (false GO sender) and H2 trustline liabilities read from
a field the SDK does not have (non-native RPC never GO) — both now
read `ext.v1.liabilities`; H3 transient RPC errors swallowed as
not-found (false WILL_FAIL) — exact SDK not-found shape only; H4
Horizon timeout did not cover body read and RPC had no timeout —
both bounded now; H5 batch aggregation ignored cumulative fees and
muxed base accounts — charged/grouped now. Also fixed: M1/M2
fail-closed partial context, M3 issuer mint/burn, M5 conflicting
account identity, M6 fee floor 100 stroops, freshness clamp 600 s.
Remaining from that audit (documented, not fixed): M4 balancesComplete
public-combination caveat, M7 pagination truncation flags, M8 cached
404 provenance tag, M9 full error-normalization parity, M10
signer/threshold readiness. Production-readiness assessment above is
unchanged.
