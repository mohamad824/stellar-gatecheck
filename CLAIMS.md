# Verify every claim — Stellar Gatecheck v2.1.7

Do not trust this page. Every row gives the evidence and the exact way to
check it yourself: repository, transaction hash, or live demo. First
checked 2026-12-17; judge-surface update 2026-12-23 (who/pain/
closed-loop rows added — each row keeps its own evidence date).
Anything that cannot be verified this way is stated as a limitation at
the bottom, not claimed.

Live demo: https://mohamad824.github.io/stellar-gatecheck/ ·
Evidence: https://mohamad824.github.io/stellar-gatecheck/evidence.html ·
Repo: https://github.com/mohamad824/stellar-gatecheck

**Who it is for:** primary user — builders of AI agents that pay on Stellar (x402/MPP-style flows)
(MCP/CLI/SDK in the agent payment path); second user, explicitly —
disbursement/batch operators gating a CSV before approve/start.
**Pilot users: zero** — no external user, integration, or human audit
exists yet, and nothing in this repo proves demand. That status is
stated once here, beside the pain evidence below, and is not repeated
per row.

## On-chain proof (Stellar testnet)

| Claim | Evidence | Verify it yourself |
|---|---|---|
| Receipt Anchor contract runs on Stellar testnet | Contract `CDOVYVW55L2LN2CGDDLBKI2YMK34R7ASFLHDPANUGSD7PCLIFUYGG2KC`, recorded in [`data/anchor.json`](data/anchor.json) | Explorer: https://stellar.expert/explorer/testnet/contract/CDOVYVW55L2LN2CGDDLBKI2YMK34R7ASFLHDPANUGSD7PCLIFUYGG2KC |
| Contract was uploaded and deployed on-chain | Upload tx `4518117cb887f65b36d7ade56463aa4b3be0ffeafbedd0f3b308d7a8d5290458` (ledger 6273579), deploy tx `3e1a8e3775eb69c5d58c19bb1cea31b39e29e928f344eebf84e4eb4eba31d11b` (ledger 6273580), both `successful: true` | `curl https://horizon-testnet.stellar.org/transactions/3e1a8e3775eb69c5d58c19bb1cea31b39e29e928f344eebf84e4eb4eba31d11b` or https://stellar.expert/explorer/testnet/tx/3e1a8e3775eb69c5d58c19bb1cea31b39e29e928f344eebf84e4eb4eba31d11b |
| A real verdict receipt digest was anchored | Anchor tx `f3c79f0e3338d797d9fa239480c5c84dca0cb2e5606ad99f379199e41edb1dbb` (ledger 6273581, 2026-12-16T03:25:58Z), digest `e018c026742f5559c470a41c7be5aba9a4a1f70a98b405a89bc240ba15460cc5` of a mainnet WILL_FAIL receipt | `curl https://horizon-testnet.stellar.org/transactions/f3c79f0e3338d797d9fa239480c5c84dca0cb2e5606ad99f379199e41edb1dbb` — anchoring proves the digest existed by that ledger, not that the verdict was correct |

| A fresh v2.1.7 verdict receipt was anchored on 2026-12-20 | Anchor tx `f022569e99ca3deeaf6655ed9ce72f6c9b88c20ce4fd61ecfb4e71f9b6688fa6` (testnet ledger 6341777, 2026-12-20T02:09:01Z, `successful: true`), digest `216582e466f5b8d7f183277ded92f4a35b4df8d78d33e99e130e7319ecc4bc40` of a mainnet WILL_FAIL receipt checked 2026-12-20T02:08:50Z at mainnet ledger 66088231 (codes op_no_trust + lookalike_issuer), recorded as `latestAnchor` in [`data/anchor.json`](data/anchor.json), reproducible with `node scripts/fresh-anchor.mjs` | `curl https://horizon-testnet.stellar.org/transactions/f022569e99ca3deeaf6655ed9ce72f6c9b88c20ce4fd61ecfb4e71f9b6688fa6` |
| Fresh mainnet failure scan, 2026-12-20 | Most recent 5,000 mainnet transactions at 2026-12-20T02:08:02Z (ledgers 66088202–66088220): 1,519 failed, 1,615 classified operation failures; 210 (13.0%) in classes Gatecheck checks before submission (op_underfunded 115, op_no_trust 32, op_src_no_trust 19, op_line_full 14, op_low_reserve 8, op_invalid_limit 20, others); majority were path-payment slippage (op_under_destmin 890 + op_over_sendmax 362), which Gatecheck does not claim to prevent. Bot/DEX-heavy sample, not a market-size claim | `node scripts/collect-failures.mjs 25` re-runs the scan; recorded sample in [`data/failure-scan-20261220.json`](data/failure-scan-20261220.json) (historical sample kept in `data/failure-intelligence.json`) |
| Daily operator-run mainnet scan | GitHub Action runs a read-only scan of the most recent 5,000 mainnet transactions daily and commits the classified result; labelled operator-run, not user traction or adoption. First local run 2026-12-22T22:15Z: 1,645 failed, 1,996 classified operation failures, 578 (29.0%) in classes Gatecheck checks (bot/DEX-heavy sample, descriptive, majority slippage not claimed prevented) | [latest scan on the daily-scan branch](https://github.com/mohamad824/stellar-gatecheck/blob/daily-scan/docs/daily-scan.md), [`data/daily-scan.json`](https://github.com/mohamad824/stellar-gatecheck/blob/daily-scan/data/daily-scan.json), workflow `.github/workflows/daily-scan.yml`; re-run `node scripts/daily-scan.mjs 25` |

## Pain evidence (why this exists — and its limits)

| Claim | Evidence | Verify it yourself |
|---|---|---|
| The SDP platform itself added pre-send validation | SDP backend PR #1002 (SDP-1371, 2026-01-09): raw Horizon errors were "confusing and not actionable"; the two most common problems were (1) wallet address not on the network, (2) required trustline missing; the PR adds account-existence + trustline validation before registration completes, "avoiding payment failures later". Limit: this proves the platform needed the check class, not that operators will use Gatecheck for it | https://github.com/stellar/stellar-disbursement-platform-backend/pull/1002 and [docs/mainnet-case-study.md](docs/mainnet-case-study.md) §3 |
| A real mainnet payment failed this way, documented | 2026-12-16T03:13:11Z, ledger 66019897: 2,674.81 USDC payment failed `paymentUnderfunded` one ledger (~5 s) before the funding credit arrived; 200-stroop fee burned, funds unmoved; Gatecheck's same check at amount-above-balance returns WILL_FAIL `op_underfunded` (counterfactual method and limits in the case study). Limit: one case; documented loss is fee + delay only; proves the failure class, not frequency or willingness to pay | Failed tx https://horizon.stellar.org/transactions/e20471837476d48d6171f26fea6a1b70311922800717b07df7e0897b50217b7c and [docs/mainnet-case-study.md](docs/mainnet-case-study.md) §1–2 |
| Failure classes Gatecheck checks are a material slice of real failures | 2026-12-20 scan (row in the on-chain table above): 210 of 1,615 classified operation failures (13.0%) in pre-checkable classes; majority path-payment slippage, which Gatecheck does not claim to prevent; bot/DEX-heavy sample, descriptive only, not market size | [`data/failure-scan-20261220.json`](data/failure-scan-20261220.json); re-run `node scripts/collect-failures.mjs 25` |

## Built during the hackathon

| Claim | Evidence | Verify it yourself |
|---|---|---|
| The project was built during Stellar Hacks Full Orbit, not submitted from an old repo | GitHub repo created 2026-12-15T13:20:30Z; first commit `4a7e482` 2026-12-15 "Stellar Hacks Full Orbit: verified rules, stack research, concept plan" | `gh api repos/mohamad824/stellar-gatecheck --jq .created_at` and `git log --reverse --format='%ad %h %s' --date=iso \| head` in a clone |

## Working product

| Claim | Evidence | Verify it yourself |
|---|---|---|
| Live demo checks real mainnet payments, no install, no keys | Demo runs genuine USDC → GO, look-alike USDC → WILL_FAIL with repair plan, XLM → GO, reading Horizon mainnet in your browser | Open https://mohamad824.github.io/stellar-gatecheck/ and click the demo; verdicts show ledger sequence + checked-at provenance |
| 60-second closed-loop demo runs verdict → repair XDR → corrected GO in one click | https://mohamad824.github.io/stellar-gatecheck/demo60.html (added 2026-12-23): look-alike USDC verdicts WILL_FAIL on live mainnet, ordered repair plan builds unsigned XDR per signer in your browser (exclusive alternative withheld), corrected genuine-USDC payment re-checks GO, and the recorded operator-run testnet loop hashes are re-fetched live from Horizon testnet — labelled testnet/operator-run, not traction, nothing signed or sent | Open the page and click "Run the 60-second demo"; each step shows its live evidence, testnet hashes link to the explorer |
| Repair closed loop executed end-to-end on testnet, 12/12 | [`data/repair-validation.json`](data/repair-validation.json) (run 2026-12-15T19:57:59Z, operator-run seeded scenarios — mechanism evidence, not user traction): every scenario ran fail → repair executed → re-verdict → payment succeeded, hashes recorded per scenario. Example `no_trustline_change_trust`: verdict WILL_FAIL, plan BLOCKED_ON_RECIPIENT → recipient `changeTrust` tx `1e70021cf933c37ce03acdc3cb0caa951ead101c72c54467bc2e3be8fce1dde3` → re-verdict GO → payment tx `5fc8b27279a127a7f2d420be0841d44b143815c035d786f9ff35e5a5192cd8ff` | `curl https://horizon-testnet.stellar.org/transactions/5fc8b27279a127a7f2d420be0841d44b143815c035d786f9ff35e5a5192cd8ff`, or re-run `npm run validate-repair` (executes fresh testnet scenarios, writes new hashes) |
| Clone to first verdicts in about a minute | Measured clean run 2026-12-17: 12.8 s (clone + `npm ci` + demo, that network; your network will differ) | `git clone https://github.com/mohamad824/stellar-gatecheck && cd stellar-gatecheck && npm ci && npm run demo` — exits 1 by design because one demo row WILL_FAILs |
| 613 declared tests, 642 runner tests incl. subtests, all passing | CI on master (typecheck + test + verify:benchmarks) | `npm ci && npm test` in a clone (expect `tests 642 / pass 642 / fail 0`), or the CI badge/runs: https://github.com/mohamad824/stellar-gatecheck/actions/workflows/ci.yml |
| MCP server exposes 19 tools | `tools/list` over stdio returns 19 | `npm run mcp` and send a JSON-RPC `tools/list`, or read `examples/mcp-agent/README.md` |
| npm package is in sync with this repo | `stellar-gatecheck@2.1.7` published 2026-12-17 (maintainer mzul7734, `latest` dist-tag, tarball shasum `37d994b13651132022643a5a9e646fe0aeb8fffb`; first publish was v2.1.0 on 2026-12-16) | `npm view stellar-gatecheck version` → `2.1.7`; `npm view stellar-gatecheck dist.shasum`; https://www.npmjs.com/package/stellar-gatecheck |
| Demo video shows the current release (v2.1.7, 104 s) | "Stellar Gatecheck v2.1.7 — Can the Recipient Actually Receive It? (104s Demo)", uploaded 2026-12-21, superseding the 2026-12-17 cut | Watch https://youtu.be/Q1wrjvLM3ss — spending-cap vs recipient-readiness contrast, live GO vs look-alike-issuer WILL FAIL, ranked repair unsigned XDR, batch CSV verdicts, MCP 19 tools behind a policy gate (over-limit attempt DENIED), CLAIMS verify-don't-trust |

## Accuracy (held-out, hash-locked before each run)

Each dataset was hash-locked before its first run; the runner refuses to
run if the hash differs. Misses are published in each doc, not tuned away.
Once a miss motivates a fix, that set stops being held-out for the change —
later sets are the honest measure. Verify all of them:
`npm run verify:benchmarks` (144 checks, 0 failures) and
`sha256sum data/heldout*-scenarios.json` against the hashes below.

| Set | Rows | Exact | Binary acc. | Precision | Recall | F1 | Dataset sha256 (prefix) | Doc |
|---|---:|---:|---:|---:|---:|---:|---|---|
| #1 | 93 | 90.3% | 90.3% | 85.7% | 95.5% | 90.3% | `d4c5b0c6…` | [docs/heldout-benchmark.md](docs/heldout-benchmark.md) |
| #2 | 198 | 89.4% | 89.9% | 88.1% | 91.8% | 89.9% | `4c2b88de…` | [docs/heldout-benchmark-2.md](docs/heldout-benchmark-2.md) |
| #3 | 208 | 93.8% | 95.2% | 96.4% | 94.7% | 95.5% | `eaa8ea7a…` | [docs/heldout-benchmark-3.md](docs/heldout-benchmark-3.md) |
| #4 (blind, fresh mechanisms) | 192 | 73.4% | 76.0% | 91.0% | 71.1% | 79.8% | `f00dc408…` | [docs/heldout-benchmark-4.md](docs/heldout-benchmark-4.md) |
| #5 | 202 | 96.0% | 96.0% | 94.9% | 99.2% | 97.0% | `2bfddbe5…` | [docs/heldout-benchmark-5.md](docs/heldout-benchmark-5.md) |
| #6 (fresh mechanisms) | 216 | 93.5% | 95.4% | 97.6% | 94.5% | 96.0% | `101806cf…` | [docs/heldout-benchmark-6.md](docs/heldout-benchmark-6.md) |

Set #4 is the honest low point: fresh mechanisms exposed real gaps
(recall 71.1%). The fixes were then measured on fresh sets #5/#6, never
re-scored on #4.

## Security validation (automated, not a human audit)

Full dated report: [INDEPENDENT-VALIDATION.md](INDEPENDENT-VALIDATION.md).
It states its own limits: automated validation is not an independent
human audit.

| Claim | Evidence | Verify it yourself |
|---|---|---|
| CodeQL: 0 open `js/*` alerts | CodeQL workflow (`security-extended`) green on master; first run found 12 high alerts, product ones fixed with regression tests, test-file ones fixed in code, not dismissed | https://github.com/mohamad824/stellar-gatecheck/security/code-scanning and `.github/workflows/codeql.yml`. Note: 7 open Scorecard-tool alerts (Maintained, Code-Review, CII, Vulnerabilities, Token-Permissions ×2, Pinned-Dependencies) are separate from CodeQL and listed in the validation report |
| OpenSSF Scorecard 6.9/10 | Scorecard API, commit `7a2defb`, 2026-12-17 | `curl https://api.scorecard.dev/projects/github.com/mohamad824/stellar-gatecheck` — zeros that remain (Maintained: repo <90 days; Code-Review/Contributors: solo maintainer) are explained in the report, not hidden |
| Signed releases (SLSA provenance) | Release v2.1.7 carries `stellar-gatecheck-2.1.7.tgz` + `.intoto.jsonl`; provenance subject sha256 `c69e0d5f78b8d8aee5e1a782a726f62236083898d109fe9d33920e229955aaa2` matches the tarball | `gh release download v2.1.7` then `sha256sum stellar-gatecheck-2.1.7.tgz`, and `slsa-verifier verify-artifact stellar-gatecheck-2.1.7.tgz --provenance-path stellar-gatecheck-2.1.7.tgz.intoto.jsonl --source-uri github.com/mohamad824/stellar-gatecheck --source-tag v2.1.7` |
| Reproducible tarball | Two `npm pack` runs from the same tree produce byte-identical tarballs (checked 2026-12-17) | `npm pack --pack-destination /tmp/a && npm pack --pack-destination /tmp/b && cmp /tmp/a/*.tgz /tmp/b/*.tgz` — same-machine reproducibility; no build script runs at pack time |

## Limitations (not claims)

- **Demand is unproven.** Adoption gate F is "not ready" in
  [docs/quality-gates.md](docs/quality-gates.md); the adoption status
  itself is stated once at the top of this page.
- **GO is not a guarantee.** A verdict describes ledger state at the
  checked ledger; re-run immediately before signing.
- Accuracy numbers are mock-fixture held-out sets through the real
  verdict path, plus seeded testnet ground truth — not a mainnet
  accuracy claim. The wild-mainnet scan is observational, not accuracy.
