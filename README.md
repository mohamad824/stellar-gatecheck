# Stellar Gatecheck

[![CI](https://github.com/mohamad824/stellar-gatecheck/actions/workflows/ci.yml/badge.svg)](https://github.com/mohamad824/stellar-gatecheck/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/mohamad824/stellar-gatecheck)](https://github.com/mohamad824/stellar-gatecheck/releases/tag/v2.1.7)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node >=22.12](https://img.shields.io/badge/node-%3E%3D22.12-brightgreen.svg)](package.json)
[![Tests 613](https://img.shields.io/badge/tests-613%2F613-brightgreen.svg)](https://mohamad824.github.io/stellar-gatecheck/evidence.html)

## For judges — Stellar Hacks Full Orbit

**60-second judge path:** [60-second closed-loop demo](https://mohamad824.github.io/stellar-gatecheck/demo60.html)
(one click, no install: look-alike WILL FAIL → repair unsigned XDR per signer
→ corrected GO → recorded testnet loop re-verified live)
→ [video (104 s)](https://youtu.be/Q1wrjvLM3ss) → [CLAIMS.md](CLAIMS.md)
→ `npx stellar-gatecheck demo`

- **Built during Stellar Hacks Full Orbit** — repo created 2026-12-15,
  first commit is the Full Orbit rules research; proof in
  [CLAIMS.md](CLAIMS.md).
- **Focus:** Most agent guardrails cap how much an agent may spend.
  Gatecheck checks whether the recipient can actually receive it —
  recipient-readiness infrastructure for AI agent payments on Stellar,
  **not a spending cap**.
- **Who it is for:** primary user — builders of AI agents that pay on Stellar (x402/MPP-style flows),
  via MCP/CLI/SDK in the agent's payment path; second user, explicitly —
  disbursement/batch operators (SDP/payroll/NGO batches) gating a CSV
  before approve/start. Same engine, that order, on every surface.
- **Why — pain evidence, with limits:** SDP's own backend
  [PR #1002](https://github.com/stellar/stellar-disbursement-platform-backend/pull/1002)
  (2026-01-09) added account + trustline validation before registration
  completes because raw Horizon errors were "confusing and not
  actionable" and the top problems were missing accounts and missing
  trustlines — pre-send checking is a platform-acknowledged need
  ([docs/mainnet-case-study.md](docs/mainnet-case-study.md)). Our
  2026-12-20 mainnet scan: **210 of 1,615 classified operation failures
  (13.0%)** were in classes Gatecheck checks before submission
  (`op_underfunded` 115, `op_no_trust` 32, `op_src_no_trust` 19,
  `op_invalid_limit` 20, `op_line_full` 14, `op_low_reserve` 8,
  `op_no_destination` 1, `op_cannot_claim` 1); bot/DEX-heavy sample, the
  majority was path-payment slippage we do **not** claim to prevent —
  descriptive, not a market-size claim ([CLAIMS.md](CLAIMS.md)). One
  documented mainnet case (2026-12-16): a real **2,674.81 USDC** payment
  failed `paymentUnderfunded` one ledger (~5 s) before its funding
  arrived; fee burned, funds unmoved — one case proves the failure
  class, not its frequency or anyone's willingness to pay.
  **Pilot users today: zero** — no external user, integration, or human
  audit yet. The pain above is platform- and ledger-documented;
  adoption is not claimed. (Stated once here, beside the pain evidence,
  not repeated through this README.)
- **Closed loop, proven on testnet:** repair is not advice-only —
  **12/12** seeded testnet repair scenarios ran fail → repair executed
  → re-verdict → payment succeeded, tx hashes in
  [`data/repair-validation.json`](data/repair-validation.json)
  (e.g. missing trustline: WILL_FAIL → recipient `changeTrust`
  `1e70021cf933c37ce03acdc3cb0caa951ead101c72c54467bc2e3be8fce1dde3` →
  re-verdict GO → payment
  `5fc8b27279a127a7f2d420be0841d44b143815c035d786f9ff35e5a5192cd8ff`).
  Operator-run seeded scenarios — mechanism evidence, not user traction.
- **Core:** **GO / RISKY / WILL FAIL** verdicts with exact reasons +
  **Repair Plan** — ordered steps with unsigned XDR per signer, human
  approval before anything is signed.
- **Surfaces:** [live demo](https://mohamad824.github.io/stellar-gatecheck/)
  (no install), CLI, **MCP 19 tools**, REST, SDK, batch CSV.
- **Runs daily on live state:** an operator-run GitHub Action scans
  mainnet payment failures every day and commits the result
  ([latest scan](https://github.com/mohamad824/stellar-gatecheck/blob/daily-scan/docs/daily-scan.md)) — mechanism evidence the
  checker stays live, **not** user traction.
- **No keys, no custody, no execution.**
- **On-chain proof:** testnet contract
  `CDOVYVW55L2LN2CGDDLBKI2YMK34R7ASFLHDPANUGSD7PCLIFUYGG2KC` —
  verify, don't trust: [CLAIMS.md](CLAIMS.md).

**Security Infrastructure for AI-Powered Stellar Payments.**

**Try it now, no install:** https://mohamad824.github.io/stellar-gatecheck/ — one click runs a live mainnet demo (genuine USDC → GO, look-alike USDC → WILL FAIL with repair plan).
Or from any empty folder: `npx stellar-gatecheck demo` (v2.1.7, verified
2026-12-23; exits 1 by design because one demo row WILL_FAILs).

**The check a Stellar payment should pass before it is sent.** Paste a
destination + asset + amount, or upload a disbursement CSV, and get a
per-row verdict — **GO / RISKY / WILL FAIL** — with the exact reason,
before anything is signed. Built first for builders of AI agents that pay on Stellar (x402/MPP-style flows)
(MCP/CLI/SDK in the agent payment path); second, explicitly, for
disbursement/batch operators gating a CSV before approve/start. Non-GO rows get a **Repair Plan**: ordered,
signer-labelled steps with unsigned XDR per signer. No keys, no custody,
no execution. Current version: **v2.1.7** (ranked repair
suggestions with a stated recommendation, batch intelligence+
(failure groups, per-asset value at risk, salvageability, safe
execution phases, CSV summary), plain-language explain mode
EN/ID; v2.1.6 duplicate-reset narrowed to issuer mint/burn
cycles, exact-BigInt exponent amount parsing, held-out #6
measured; v2.1.5 muxed
contract W... CAP-84 validation, SEP-8 regulated-asset detection,
SEP-41 allowance check; v2.1.4 tech hardening; v2.1.3 Scorecard
hardening; v2.1.2 held-out #4 gap fixes; published on npm as
`stellar-gatecheck@2.1.7` on 2026-12-17, maintainer mzul7734,
registry-verified — see below). Release history lives in
[CHANGELOG.md](CHANGELOG.md), not in this README.

Live demo: https://mohamad824.github.io/stellar-gatecheck/ ·
Evidence: https://mohamad824.github.io/stellar-gatecheck/evidence.html ·
Release: https://github.com/mohamad824/stellar-gatecheck/releases/tag/v2.1.7

## Verify every claim

Don't trust the claims — check them. [CLAIMS.md](CLAIMS.md) maps every
headline claim to its evidence and the exact verification: testnet
contract `CDOVYVW55L2LN2CGDDLBKI2YMK34R7ASFLHDPANUGSD7PCLIFUYGG2KC`
with deploy/anchor transaction hashes, repo creation date (built during
the hackathon), held-out dataset hashes, CodeQL/Scorecard, SLSA signed
release, and the honest limitations (adoption status is stated once in
the judge block above; demo video shows v2.1.7 (104 s, uploaded 2026-12-21): https://youtu.be/Q1wrjvLM3ss).

## The problem (30 seconds)

Every non-XLM Stellar payment must pass recipient-readiness checks, and
failures surface only when money should move: no trustline
(`op_no_trust`), amount over remaining trustline capacity
(`op_line_full`), account does not exist (`op_no_destination`), a pooled
account requires a memo (SEP-29) so funds arrive uncredited, or a
look-alike asset — anyone can issue "USDC" (Horizon listed **584 issuers
using the code USDC** on 15 Dec 2026; the payment succeeds with the
wrong asset). Batch executors validate CSV format, not recipients.
Gatecheck is the missing layer: batch recipient + sender gatecheck
with ordered repair plans, independent of any wallet or executor, and
it never touches keys.

## How this differs from the alternatives judges already know

Full sourced comparison: [docs/competitor-comparison.md](docs/competitor-comparison.md).
Short version, honestly:

| Alternative | What it already does well | What it does not do (Gatecheck does) | Where Gatecheck honestly loses |
|---|---|---|---|
| SDP validation + Retry (incl. PR #1002 pre-registration checks) | Executes disbursements end-to-end: recipient registration, payment states, manual Retry of `FAILED` rows; PR #1002 validates account/trustline before registration completes | Readiness verdict at send time per payment **and per batch** (remaining capacity, memo-required, look-alike issuer, sender funding/fee), ordered repair plan with unsigned XDR per signer, executor-agnostic (non-SDP executors too) | SDP is SDF-maintained production software with real volume; Gatecheck executes nothing and is not an official SDP plugin |
| Blockaid (in LOBSTR / Varial wallets) | In-wallet transaction/token scam screening in the signing path, threat intelligence | Batch/agent recipient-readiness: aggregate capacity across rows, SEP-29 memo, repair coordination across signers, claimable audit | Distribution and threat intel; Gatecheck's RISKY is known-issuer registry evidence, not anti-scam protection |
| SDK `rpc.preflightPayment` | Official advisory single-payment preflight (documented; not exported by SDK 17.5.0 at the 2026-12-16 audit) | Batch verdicts, RISKY hazards (memo, look-alike), repair plans, verdict receipts/provenance, claimable stranded audit, MCP agent surface | Official and simpler for one payment; our published benchmark baseline predates it and must add it next run (stated limitation below) |
| Spending-cap guardrails, incl. [Stellar Agent Guard](https://github.com/wuliwaji-dev/stellar-agent-guard) | Cap the agent's authority: per-transaction and rolling limits, destination allowlists, human-approval thresholds, audit log (Agent Guard demo settled on testnet) | Whether the **recipient can receive it**: trustline, remaining capacity, memo, look-alike issuer, sender readiness — plus the repair when the answer is no | Caps can be enforced in the signing path (in some designs on-chain); Gatecheck is advisory pre-sign and **complements** caps, it does not replace them |

**Absorption risk, stated by us:** SDF could absorb readiness checks
into SDP or the SDK, wallets already screen in-path, and payout
platforms embed trustline pre-checks in-house
([docs/competitor-comparison.md](docs/competitor-comparison.md) §7).
If that happens, Gatecheck's standalone value narrows to the
executor-agnostic library other tools embed, the repair/audit depth
none of them report, and the no-account public checker. The claim is
not "the only checker" — it is verdict + repair + evidence, for agent
builders first and batch operators second, today.

## Quickstart (60 seconds)

Requires Node.js **>= 22.12.0**. Fastest, no clone — one line from any
empty folder (published v2.1.7):

```bash
npx stellar-gatecheck demo
```

Or from source, clone to first verdicts:

```bash
git clone https://github.com/mohamad824/stellar-gatecheck && cd stellar-gatecheck && npm ci && npm run demo
```

Measured clean run 2026-12-17: **12.8 s** total (clone + `npm ci` + demo,
this network). The demo checks 3 live mainnet payments read-only —
genuine Circle USDC **GO**, look-alike USDC **WILL_FAIL** with the exact
reason, native XLM **GO** — and exits 1 by design because one row
WILL_FAILs; that exit code is the gate working, not an error.

## Try it (full flow)

```bash
git clone https://github.com/mohamad824/stellar-gatecheck
cd stellar-gatecheck
npm install
npm run demo   # live mainnet read-only demo rows; exits 1 by design (demo includes a WILL_FAIL look-alike row)
DEST=GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH  # sample holder; replace with your destination
SENDER=YOUR_SENDER_G_ADDRESS  # replace with your sender G address
node cli.mjs check "$DEST" 25 USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN --from "$SENDER"
node cli.mjs batch sample-payments.csv --json   # columns: destination,asset_code,asset_issuer,amount,memo,source; exit 1 if any WILL FAIL
node cli.mjs batch sample-payments.csv --repair --manifest repair.csv  # sample rows are GO; use your disbursement CSV for a real gate
npm test
```

That is the main flow: check → verdict → repair plan → sign the unsigned
XDR in your own wallet → re-run gatecheck immediately before sending
(**GO is not a guarantee**; it describes ledger state at the checked
ledger, and every verdict carries provenance: ledger sequence, close
time, checked-at, source, 60 s re-check validity, SHA-256 receipt).

Other surfaces, same engines: web UI (static `index.html` + `app.js`,
browser talks to Horizon directly, batch cap 500 rows / 1 MB per run),
MCP server for agents (`npm run mcp`, 19 tools: `gatecheck_check`,
`gatecheck_batch`, `gatecheck_repair`, `gatecheck_batch_repair`,
`gatecheck_propose`, `gatecheck_signing_handoff`, `gatecheck_confirm`,
`savings_simulation`, `claimable_audit`, `asset_verify`, `failure_risk`,
`batch_intelligence`, `validate_xdr`, `verify_receipt`,
`batch_optimize`, `diagnose_payment`, `policy_status`,
`policy_reserve_preview`, `receipt_anchor_status`), REST (`node cli.mjs rest`,
`stellar-gatecheck/rest@1`, loopback by default), and SDK subpath
imports from the clone (`src/core.js` dependency-free, `src/repair.js`,
`src/claimable.js`, …; full list in [docs/api.md](docs/api.md)).

Published on npm: [`stellar-gatecheck@2.1.7`](https://www.npmjs.com/package/stellar-gatecheck)
(maintainer mzul7734, published 2026-12-17, registry-verified;
`npm install stellar-gatecheck` installs v2.1.7, the `latest`
dist-tag. v2.1.0 was the first npm publish, 2026-12-16; the demo video shows v2.1.7 (104 s, uploaded 2026-12-21): https://youtu.be/Q1wrjvLM3ss).
Install from source as above also works and tracks master. Developer path: [docs/developer-quickstart.md](docs/developer-quickstart.md);
pilot program: [docs/pilot-program.md](docs/pilot-program.md);
video script: [docs/video-demo-script.md](docs/video-demo-script.md).

## What it checks

Destination/amount/asset/issuer/memo format (locally, no network),
account existence, trustline for the exact `CODE:ISSUER`, issuer
authorization, amount vs remaining capacity (limit − balance − buying
liabilities, exact stroop arithmetic, aggregated across batch rows
sharing a destination or sender), SEP-29 memo-required, look-alike
issuer against a 19-code verified registry (unregistered codes get no
look-alike verdict either way), issuer clawback/freeze flags, and —
when `source` is given — sender existence, trustline, authorization,
spendable balance and fee headroom above reserve. Unreadable or stale
(>60 s) reserve/fee/ledger/flag data downgrades to RISKY, never a
silent GO. Every finding carries severity, reason, fix, source and
timestamp; GO rows get a SEP-7 pay link and unsigned XDR.

Repair kinds: recipient `changeTrust` (or sender claimable-balance
fallback), raise limit / split tranches, sponsored create account +
trustline, create account + payment, issuer authorize, corrected memo
(the engine never invents one), replace look-alike issuer, fee-bump.
Conditional status: **GO AFTER REPAIR / BLOCKED ON RECIPIENT / BLOCKED
ON ISSUER / WILL FAIL — NO REPAIR**; blocked is not GO. Identical batch
steps dedupe by idempotency key, steps group by signer, execution is
tracked unsigned → submitted → confirmed.

The claimable-balance stranded audit (`SPONSOR=YOUR_SPONSOR_G_ADDRESS node cli.mjs audit-claimable "$SPONSOR"`) classifies balances per sponsor/claimant and labels
**PROVABLY_DEAD** only when every claimant predicate is proven
unsatisfiable at any future ledger time and clawback is disabled —
anything unprovable is UNKNOWN, never "stranded". Measured on mainnet:
of the 5,000 oldest claimable balances, 2,780 (55.6%) are provably
dead, locking 1,889.5 XLM of sponsor reserve, dominated by old
low-value airdrop tokens — proof the problem is real, not that it is a
large market (`data/claimable-scan.json`, `npm run scan-claimable`).

Two advisory layers sit beside the verdict, never inside it: dynamic
issuer verification (SEP-1 `stellar.toml` two-way binding, fail-closed
UNKNOWN, identity is never a safety label) and a path-payment quote
option in repair plans (Horizon `/paths`, exact slippage bound, 30 s
TTL, advisory only — re-quote and re-gatecheck before signing).
Receipt digests can be anchored on testnet in the Receipt Anchor
Soroban contract
`CDOVYVW55L2LN2CGDDLBKI2YMK34R7ASFLHDPANUGSD7PCLIFUYGG2KC`
(first-anchor-wins; anchoring proves the digest existed by that
ledger, not that the verdict was correct;
[docs/receipt-anchor.md](docs/receipt-anchor.md), `data/anchor.json`).

## Evidence (per tier, never combined)

- **Seeded testnet ground truth 54/54**: 25/25 recipient + 5/5 sender +
  12/12 repair + 12/12 claimable scenarios, verdict computed before each
  real attempt (`data/validation.json`, `data/sender-validation.json`,
  `data/repair-validation.json`, `data/claimable-validation.json`;
  reproduce with `npm run seed`, `npm run validate-repair`,
  `npm run validate-claimable`). Signer readiness ground truth is a
  separate 3/3 (`data/signer-validation.json`); SEP-41 transfer/admin
  ground truth on testnet is a separate 23/23
  (`data/sep41-testnet-validation.json`; generic Wasm SEP-41 tokens are
  mock-tested only). 613/613 declared unit tests pass (`npm test`; runner total 642 including 29 subtests) on master
  (v2.1.7; 601 at v2.1.6; 583 at v2.1.5; 568 at v2.1.4; 519 at v2.1.3; v2.1.2 held-out #4
  gap fixes: signer/threshold readiness wired into the verdict,
  sequential batch chain-state simulation, provider format
  strictness, impossible-ledger-state detection, input-type and
  fee/reserve edges; 501 at v2.1.1, 495 at the v2.1.0 rename release —
  product, repo, package, MCP tools, and env vars renamed to Stellar
  Gatecheck to avoid a namesake collision with a separately funded
  Instawards project; the v2.0.3 tag was the 495-test CLI `--xdr --json`
  fix, v2.0.2 the 494-test evaluation fixes, v2.0.1 the 479-test
  state).
- **Benchmark, per tier** ([docs/benchmark.md](docs/benchmark.md)):
  mock 128 rows accuracy 92.2%, recall 100.0%, FPR 16.7% (re-run
  2026-12-17; the mock tier had not been re-measured since before
  the v2.1.2 strictness fixes, so this drop is mostly earlier
  fail-closed policy meeting older mock labels — exponent row F04
  now passes, subentry/asset-code strictness flags 7 formerly-GO
  rows; see docs/benchmark.md misses); preserved testnet 26 rows
  accuracy 96.2%, recall 94.4%,
  FPR 0/8 (small n, run 2026-12-15, not re-run). The two tiers are
  never combined into one headline — they differ in provenance and
  date. Misses are published, not hidden. Hash-locked held-out sets the
  rules were not tuned on: #1 93 rows accuracy 90.3% (9 misses,
  [docs/heldout-benchmark.md](docs/heldout-benchmark.md)) and #2 198 rows
  accuracy 89.9%, exact verdict match 89.4% (21 misses,
  [docs/heldout-benchmark-2.md](docs/heldout-benchmark-2.md)) and
  #3 208 rows accuracy 95.2%, precision 96.4%, recall 94.7%, F1 95.5%, exact verdict match 93.8% (13 misses,
  [docs/heldout-benchmark-3.md](docs/heldout-benchmark-3.md); dataset
  hash-locked 2026-12-16T11:37:26Z before the v2.1.1 fixes; #1/#2 are
  now in-sample regression sets for the fixed mechanisms) and
  #4 (blind) 192 rows accuracy 76.0%, precision 91.0%, recall 71.1%,
  F1 79.8%, exact verdict match 73.4% (51 misses,
  [docs/heldout-benchmark-4.md](docs/heldout-benchmark-4.md); dataset
  hash-locked 2026-12-16T11:53:07Z and committed before its single run;
  signer-readiness, batch chain-state and provider-format strictness
  were the measured gaps) and #5 202 rows accuracy 96.0%, precision
  94.9%, recall 99.2%, F1 97.0%, exact verdict match 96.0% (8 misses,
  [docs/heldout-benchmark-5.md](docs/heldout-benchmark-5.md); dataset
  hash-locked 2026-12-16T12:21:20Z before the v2.1.2 gap fixes;
  first run 94.1% exact with three implementation bugs fixed
  transparently, remaining misses are policy/fixture adjudications
  published in the doc; #4 is now in-sample for the fixed mechanisms)
  and #6 216 rows accuracy 95.4%, precision 97.6%, recall 94.5%,
  F1 96.0%, exact verdict match 93.5% (14 misses,
  [docs/heldout-benchmark-6.md](docs/heldout-benchmark-6.md); dataset
  hash-locked 2026-12-17T00:28:12Z before the v2.1.6 general fixes;
  first run exact 92.1% with one runner bug — milliseconds passed
  where `auditBalance` contracts unix seconds — fixed
  transparently, no label tuning; plan and policy decisions in
  [docs/heldout6-plan.md](docs/heldout6-plan.md)).
  `npm run verify:benchmarks` recomputes every stored benchmark /
  held-out number from the raw rows offline (144 checks, 0 failures;
  [docs/benchmark-reproducibility.md](docs/benchmark-reproducibility.md)).
- **Wild-account measurement** ([docs/wild-accounts.md](docs/wild-accounts.md),
  `npm run wild-accounts`): recent real mainnet payments sampled from
  public Horizon and re-checked read-only. This measures verdict mix
  and provider load on real accounts; it is **not** ground truth and
  not an accuracy claim, and it is kept separate from the seeded
  numbers above. Recorded run (2026-12-16): 500 rows re-checked,
  GO 295 / RISKY 37 / WILL_FAIL 168 / ERROR 0 in 40.94 s (12.2 rows/s)
  — verdict mix on drifted current state, not an accuracy rate. One
  live-Horizon throughput run (disbursement shape, self-imposed
  20 req/s pacing cap, not an SLA): 500 rows in 27.31 s (18.3 rows/s,
  zero HTTP errors; [docs/perf-live.md](docs/perf-live.md)).
- **Ranked repair + batch intelligence+ + explain EN/ID
  (v2.1.7)**: `buildRepairPlan` returns `rankedOptions` and a
  `recommendation` — the primary path and each exclusive
  alternative (claimable fallback, split tranches) scored
  transparently on external signers, steps/estimated fee, XLM
  reserve locked (`null`, never assumed, when unreadable), and
  risk penalties, with `recommendation.why` stating the concrete
  factors; alternatives stay exclusive (sign the primary path
  **or** one alternative, never both) and the repair receipt
  digest-binds the ranked summary. `analyzeBatch` additionally
  returns `failureGroups` (distinct rows, responsible party,
  affected value per asset), `valueAtRiskByAsset` (never summed
  across assets), `salvageability`, a phased `executionPlan`,
  and prioritized `topActions`; `batchIntelligenceCsv` exports
  the summary (formula-injection defended). `explainVerdict`
  (`{ lang: "en" | "id" }`) turns a verdict into a headline,
  plain-language paragraphs, and a next action for the human
  approver — GO is explicitly not a guarantee and always
  carries the re-check instruction. CLI: `--explain en|id` on
  `check`/`intelligence`, `--export-csv` on `intelligence`;
  offline example `examples/batch-intelligence.mjs`; details
  [docs/small-impactful-features.md](docs/small-impactful-features.md).
  No verdict semantics change; nothing is signed or executed.
  12 new tests (613 declared).
- **Duplicate reset + exponent amounts (v2.1.6)**: the batch
  duplicate reset is narrowed to issuer mint/burn supply cycles —
  an ordinary opposite-direction round trip, partial return,
  third-party row, native round trip, or failed intervening row no
  longer clears duplicate identity (held-out #5's only FN), while
  mint→burn→mint through the issuer stays clean. User-input amounts
  accept exact exponent notation (`1e2`, `3.21e2`, `1E-7`) parsed
  with BigInt only — whole stroops within int64, sub-stroop /
  over-int64 / negative rejected, length/digit/|exponent| ≤ 40
  caps checked before any power (no exponent DoS) — canonicalized
  to plain decimal so duplicate identity and receipts are
  representation-independent (`1e1` duplicates `10`). Provider-data
  parsing stays strict plain-decimal; policy/reservation host
  surfaces and SEP-7 keep refusing exponent form. Muxed+memo,
  subentry-consistency, SEP-29 garbage, and extreme-fee-estimate
  RISKY policy unchanged. 18 new tests (601 declared at v2.1.6).
- **Muxed W / SEP-8 / allowance (v2.1.5)**: W... muxed contract
  addresses (Protocol 30/CAP-84) are validated dependency-free
  (StrKey version byte 0xb0, verified against
  `@stellar/stellar-sdk` 17.5.0); a classic payment to W is
  WILL_FAIL `muxed_contract_destination_not_classic_payment` with
  the muxed id preserved on verdict + receipt, while the SEP-41
  path accepts W as balance/from/to/spender (this also fixed an
  `isMuxedAddress` raw-length bug that rejected every valid M...
  address). SEP-8 regulated-asset detection: the SEP-1 parser
  reads `regulated`/`approval_server`/`approval_criteria`
  (strict types); a regulated asset verdicts RISKY
  `sep8_approval_required` with the approval server + criteria —
  nothing is sent to the approval server, and the check is opt-in
  via `dynamicIssuerVerification` (proven non-regulated
  unchanged, unproven fail-closed RISKY). SEP-41
  `checkSep41Allowance` is read-only (amount + sufficiency;
  expiration judged only from a caller-supplied ledger, since
  SEP-41 exposes no expiration getter), mock-RPC tested.
  15 new tests (583 declared at v2.1.5).
- **Tech hardening (v2.1.4)**: property-based invariants over 5,276
  generated evaluations (insufficient spendable/capacity is never GO,
  verdict monotonicity, amount roundtrip within int64, receipt
  determinism, repair preserves amount + destination;
  `test/property-invariants.test.mjs`, fixed seed); Horizon resilience
  scenarios (timeout/abort, 429 with capped Retry-After, transient vs
  permanent 500, broken JSON, 404 semantics, partial data, circuit
  breaker, failover) all fail closed — a failed read downgrades to
  RISKY/ERROR, never GO (`test/horizon-resilience.test.mjs`); and an
  honest SEP coverage matrix ([docs/sep-coverage.md](docs/sep-coverage.md):
  SEP-29 supported reader-side, SEP-1/2/7/8/23/41 partial — SEP-8
  detection landed in v2.1.5, approval flow not run — SEP-10/24/31/45
  not supported by design) with a new fail-closed SEP-7 pay-URI
  parser/validator (`stellar-gatecheck/sep7`; `web+stellar:tx`
  rejected as out of scope, callback/origin_domain reported, never
  trusted). The new tests found and fixed three bugs: a thrown fee
  read no longer lets recipient-only verdicts reach GO
  (`fee_estimate_unavailable`); a truncated full-envelope Horizon
  account record (with `account_id` but missing verdict-feeding
  fields) is now `provider_data_malformed` RISKY instead of being
  defaulted — records without `account_id` keep the documented
  legacy/mock tolerance; and the split-payment repair alternative is
  withheld when the 100-tranche cap would underpay the amount.
- Full claim → evidence mapping, testnet tx hashes, limitations and
  reproduction commands: [evidence.html](evidence.html) and
  [docs/quality-gates.md](docs/quality-gates.md). Automated validation
  package (CodeQL, npm audit, OpenSSF Scorecard, blind benchmark,
  OWASP ZAP, reproducible tarball — explicitly not a human audit):
  [INDEPENDENT-VALIDATION.md](INDEPENDENT-VALIDATION.md). Adoption is honestly
  not ready (status stated once in the judge block above; npm v2.1.7 published 2026-12-17). CI runs on GitHub Actions
  (badge above; `npm ci` + `npm test` + `npm run verify:benchmarks`), and
  all 36 exports (root + 35 subpaths) carry TypeScript declarations.

## Honest limitations

Memo **content** correctness cannot be proven on-chain. RISKY is
evidence, not proof a destination is wrong. Public Horizon throughput
varies by network and hour: one measured run checked a 500-row
disbursement-shaped batch in 27.31 s under a self-imposed 20 req/s
pacing cap (docs/perf-live.md), while an earlier wild-account run saw
~2.2 req/s from the same environment — neither is an SLA, and large
unique batches can still take minutes (dedupe helps real disbursement
files). Horizon is nearing
end-of-life upstream; all reads go through the `LedgerProvider`
abstraction (`src/provider.js`: Horizon full capability, Stellar RPC
via injected SDK with typed capability gaps, never partial data). The
official SDK documents `rpc.preflightPayment` (advisory single-payment
check, not exported by SDK 17.5.0 at the 2026-12-16 audit); the
published benchmark baseline predates it and must add it next run.
Repair XDR goes stale when the source sequence moves — rebuild before
signing. The cost-saving calculator (`simulate-savings`) is a labelled
simulation, not proven savings; measure your own failure rate first.

## Docs map

- Start: [developer onboarding](docs/developer-onboarding.md) ·
  [integration guide](docs/integration-guide.md) · [examples](examples/README.md)
- Reference: [API + subpaths](docs/api.md) · [MCP](docs/mcp.md) ·
  [error codes](docs/error-codes.md) ·
  [version compatibility](docs/version-compatibility.md) ·
  [troubleshooting](docs/troubleshooting.md)
- Trust: [security model](docs/security-model.md) ·
  [threat model](docs/threat-model.md) · [SECURITY.md](SECURITY.md) ·
  [provider matrix](docs/provider-matrix.md)
- Evidence & market: [benchmark](docs/benchmark.md) ·
  [wild accounts](docs/wild-accounts.md) ·
  [market validation](docs/market-validation-report.md) ·
  [pilot program](docs/pilot-program.md) (targets + intake) ·
  [receipt anchor](docs/receipt-anchor.md) ·
  [SEP-41/SAC verification](docs/sep41-sac-verification.md) ·
  [SEP coverage matrix](docs/sep-coverage.md) ·
  [mainnet case study](docs/mainnet-case-study.md) ·
  [npm publishing](docs/npm-publishing.md) ·
  [release notes v2.1.7](docs/release-notes-2.1.7.md) ·
  [v2.1.6](docs/release-notes-2.1.6.md) ·
  [v2.1.5](docs/release-notes-2.1.5.md) · [v2.1.4](docs/release-notes-2.1.4.md) ·
  [v2.1.3](docs/release-notes-2.1.3.md) · [v2.1.1](docs/release-notes-2.1.1.md) · [v2.1.0](docs/release-notes-2.1.0.md) · [v2.0.3](docs/release-notes-2.0.3.md) · [v2.0.2](docs/release-notes-2.0.2.md) · [v2.0.1](docs/release-notes-2.0.1.md) ·
  [held-out #1](docs/heldout-benchmark.md) ·
  [held-out #2](docs/heldout-benchmark-2.md) ·
  [held-out #3](docs/heldout-benchmark-3.md) ·
  [held-out #4 (blind)](docs/heldout-benchmark-4.md) ·
  [held-out #5](docs/heldout-benchmark-5.md) ·
  [held-out #6](docs/heldout-benchmark-6.md) ·
  [benchmark reproducibility](docs/benchmark-reproducibility.md) ·
  [live throughput](docs/perf-live.md)
- History: [CHANGELOG.md](CHANGELOG.md)

MIT licensed. Built during Stellar Hacks: Full Orbit (Dec 2026).
