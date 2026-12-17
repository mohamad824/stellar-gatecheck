# Release history — Stellar Gatecheck

Built during Stellar Hacks: Full Orbit (Dec 2026); current release
v2.1.7 ranked repair suggestions / batch intelligence+ /
explain EN/ID (v2.1.6 duplicate-reset narrowing / exact exponent
amounts / held-out #6; v2.1.5 muxed W / SEP-8 detection /
SEP-41 allowance;
v2.1.4 tech
hardening; v2.1.3 Scorecard hardening; v2.1.2 held-out #4 gap
fixes) (adoption gate still not ready — see
docs/quality-gates.md). Entries are
grouped from the public git history; package version is in
`package.json` (2.1.7 currently; npm serves 2.1.7, published
2026-12-17 — first npm publish was 2.1.0 on 2026-12-16). Metrics below are
the verified figures recorded in `data/*.json` at each milestone.
Test-count reconciliation: 479 at the v2.0.1 tag, 494 at v2.0.2,
495 at v2.0.3/v2.1.0, 499 at v2.1.1 accuracy fixes, 501 on master after CodeQL ReDoS regressions, 516 at v2.1.2, 517 on master after the ZAP REST security-header regression, 518 on master after the CodeQL test-alert split, 519 at v2.1.3 after the fuzz-corpus regression, 568 at v2.1.4 after the tech-hardening tests, 583 at v2.1.5 after the muxed-W/SEP-8/allowance tests, 601 at v2.1.6 after the duplicate-reset/exponent tests, 613 at v2.1.7 after the ranked-repair/batch-intelligence tests (642 in the runner total including subtests).

## 2.1.7 — Ranked repair suggestions, batch intelligence+, explain EN/ID (2026-12-17)

Operator-facing features on top of the existing verdict/repair
core. No verdict semantics change; nothing is signed or
executed. **Published to npm 2026-12-17** as
`stellar-gatecheck@2.1.7` (`latest` dist-tag, maintainer
mzul7734, registry-verified).
613 tests. See `docs/release-notes-2.1.7.md` and
`docs/small-impactful-features.md`.

- Ranked auto-repair suggestions: `buildRepairPlan` returns
  `rankedOptions` and `recommendation`. The primary path and
  each exclusive alternative (claimable fallback, split
  tranches) are scored transparently on external signers
  required, steps and estimated network fee (100 stroops per
  transaction-like step), XLM reserve locked (`null` — never
  assumed — when the base reserve could not be read), and risk
  penalties (warnings, conditional tranches, claimable window
  and public balance, blocked-on-other-party steps). Rank 1 is
  `recommended` with `recommendation.why` stating the concrete
  factors; alternatives stay exclusive — sign the primary path
  or one alternative, never both. The CLI prints the
  recommendation and ranked list; the repair receipt
  digest-binds the ranked summary.
- Batch intelligence+: `analyzeBatch` additionally returns,
  backwards-compatibly, `failureGroups` (per finding code:
  distinct rows, responsible party, affected value per asset,
  no double counting), `valueAtRiskByAsset` (total / ready /
  not-ready / salvageable / unrepairable per asset; amounts
  never summed across assets as a headline), `salvageability`
  counts and rows, a phased `executionPlan` (ready rows with
  final re-check first, sender repairs then re-check,
  recipient/issuer hold, unknown/risk review,
  duplicates/unrepairable hold), and prioritized `topActions`.
  `batchIntelligenceCsv(analysis)` exports the summary as CSV
  (formula-injection defended). CLI:
  `node cli.mjs intelligence payments.csv --export-csv summary.csv --explain id`.
  Offline example: `node examples/batch-intelligence.mjs`.
- Explain mode (EN/ID): `explainVerdict(result, { lang: "en" | "id" })`
  turns a verdict into a headline, one plain-language paragraph
  per finding, and a next action for the human approver. GO is
  explicitly not a guarantee and always carries the re-check
  instruction. CLI: `node cli.mjs check <dest> <amount> [CODE:ISSUER] --explain id`.
- 12 new tests (613 declared; 642 in the runner total
  including subtests): `test/repair-ranking.test.mjs` (7) and
  `test/batch-intelligence-plus.test.mjs` (5). Held-out #6 and
  benchmark figures are unchanged from v2.1.6.

## 2.1.6 — Duplicate-reset narrowing, exact exponent amounts, held-out #6 (2026-12-17)

Behaviour changes implementing exactly the two general fixes
decided in `docs/heldout6-plan.md` (stage 1) before held-out #6
was run. **v2.1.6 is not published to npm yet** — npm still
serves 2.1.0; publish waits for explicit maintainer go-ahead.
601 tests. See `docs/release-notes-2.1.6.md`.

- Duplicate reset narrowed to issuer mint/burn supply cycles:
  ordinary round trip / partial return / third-party / native /
  failed intervening rows no longer clear duplicate identity
  (held-out #5 N030.3, its only FN); mint→burn→mint through the
  issuer stays clean.
- Exact-BigInt exponent amount parsing for user input (`1e2`,
  `3.21e2`, `1E-7`): whole stroops within int64, sub-stroop /
  over-int64 / negative rejected, length ≤ 40 / mantissa digits
  ≤ 32 / |exponent| ≤ 40 caps before any power (anti-DoS),
  canonicalized to plain decimal for duplicate identity and
  receipts. Provider-data parsing stays strict plain-decimal;
  policy/reservation host surfaces and SEP-7 keep refusing
  exponent form. Property test vs the plain parser.
- Unchanged policy: muxed+memo, subentry consistency, SEP-29
  garbage, extreme fee estimates stay RISKY.
- Held-out #6 (216 rows, hash-locked 2026-12-17T00:28:12Z
  before these fixes): exact 93.5% (202/216), binary accuracy
  95.4%, precision 97.6%, recall 94.5%, F1 96.0%, 14 misses
  published (`docs/heldout-benchmark-6.md`). First run exact
  92.1% (17 misses); one clear runner bug (milliseconds passed
  where `auditBalance` contracts unix seconds) fixed
  transparently, re-run once, no label tuning.
- Public benchmark mock tier re-run 2026-12-17: accuracy 92.2%,
  recall 100.0%, FPR 16.7% (was 96.1%/98.5%/6.7% on 2026-12-16;
  the mock tier had not been re-measured since before the
  v2.1.2 strictness fixes — exponent row F04 now passes,
  subentry/asset-code strictness flags 7 formerly-GO rows).
  Testnet tier preserved verbatim (96.2%/94.4%/0.0%).
  `verify:benchmarks` extended to held-out #6: 144 checks.

## 2.1.5 — Muxed W, SEP-8 detection, SEP-41 allowance (2026-12-17)

Behaviour changes plus new detection surface.
**v2.1.5 is not published to npm yet** — npm still serves 2.1.0;
publish waits for explicit maintainer go-ahead.
583 tests. See `docs/release-notes-2.1.5.md`.

- W... muxed contract addresses (Protocol 30/CAP-84):
  dependency-free StrKey decode/encode (version byte 0xb0,
  verified vs `@stellar/stellar-sdk` 17.5.0); classic verdict
  rejects W explicitly, WILL_FAIL
  `muxed_contract_destination_not_classic_payment` (was
  `invalid_destination`), muxed id preserved on verdict+receipt;
  SEP-41 path accepts W as balance/from/to/spender. Fixes an
  `isMuxedAddress` raw-length bug (41 → 43) that rejected every
  valid M... address.
- SEP-8 regulated-asset detection: SEP-1 parser reads
  `regulated`/`approval_server`/`approval_criteria` (strict
  types, uppercase aliases); regulated asset verdicts RISKY
  `sep8_approval_required` with approval server + criteria,
  nothing sent to the approval server; opt-in
  `dynamicIssuerVerification`, proven non-regulated unchanged,
  unproven fail-closed RISKY. Detection only — the approval
  flow itself is not run (`docs/sep-coverage.md`).
- SEP-41 `checkSep41Allowance` read-only (amount + sufficiency;
  expiration judged only from caller-supplied ledger, SEP-41
  exposes no expiration getter), mock-RPC tested.
- Also in this tag, landed on master first: SEP coverage matrix
  expansion (SEP-8/11/14/18/23/43/46/48/53), agentic-payments
  x402/MPP preflight example (offline fixture, not an official
  integration), mixed G/M/C/W SDP example, `llms.txt`, `SKILL.md`.


## 2.1.4 — Tech hardening (2026-12-17)

Behaviour changes (fail-closed fixes) plus new evidence and surface.
**v2.1.4 is not published to npm yet** — npm still serves 2.1.0;
publish waits for explicit maintainer go-ahead.
568 tests. See `docs/release-notes-2.1.4.md`.

- Property-based invariants (`test/property-invariants.test.mjs`,
  fixed seed): 5,276 generated evaluations, five invariants
  (insufficient spendable/capacity never GO, verdict monotonicity,
  amount roundtrip within int64, receipt determinism, repair
  preserves amount + destination), zero violations.
- Horizon resilience (`test/horizon-resilience.test.mjs`):
  timeout/abort, 429 + capped Retry-After, transient/permanent 500
  per role, broken JSON, 404 semantics, partial data, circuit
  breaker, failover — every failure fails closed (RISKY/ERROR,
  never GO) with bounded retries.
- Three bugs found by the new tests and fixed: (1) a thrown fee
  read downgrades recipient-only verdicts to RISKY
  `fee_estimate_unavailable` (no-estimate providers keep legacy
  fee-absent behaviour); (2) a truncated full-envelope Horizon
  account record (`account_id` present, verdict-feeding fields
  missing) is `provider_data_malformed` RISKY instead of defaulted
  — records without `account_id` keep the documented legacy/mock
  tolerance; (3) the split-payment repair alternative is withheld
  when the 100-tranche cap would underpay.
- SEP coverage matrix (`docs/sep-coverage.md`): SEP-29 supported
  reader-side, SEP-1/2/7/41 partial, SEP-10/24/31/45 not supported
  by design. New `stellar-gatecheck/sep7` subpath: fail-closed
  SEP-7 pay-URI parser/validator (`parseSep7PayUri`,
  `validateSep7Payment`); `web+stellar:tx` rejected as out of
  scope, callback/origin_domain/signature reported, never trusted.
- Exports: root + 35 subpaths (36 exports, all TypeScript
  declarations, typecheck green).

## 2.1.3 — Scorecard hardening (2026-12-17)

Fuzzing (ClusterFuzzLite target + scheduled mutation fuzzing),
SLSA-signed release workflow, soroban-sdk 26 dependency upgrade
clearing both Rust Dependabot alerts, tighter branch protection,
cargo Dependabot coverage, CII Best Practices answers prepared
(badge registration still needs the maintainer account). No
verdict-behaviour change. **v2.1.3 is not published to npm yet.**
519 tests. See `docs/release-notes-2.1.3.md`.

## 2.1.2 — held-out #4 gap fixes, held-out #5 (2026-12-16)

General fixes for the six gap classes held-out #4 exposed (exact
73.4%, 51 misses, numbers unchanged in `docs/heldout-benchmark-4.md`;
#4 is now in-sample for these mechanisms). **v2.1.2 is not published
to npm yet** — publish waits for explicit maintainer go-ahead.

- Signer/threshold readiness wired into the verdict: medium-threshold
  evaluation over Horizon/RPC signer records (ed25519 weight certain,
  preauth/hash/signed-payload weight RISKY unverified, total below
  threshold WILL_FAIL, malformed signer/threshold records RISKY
  fail-closed). New finding codes `signer_threshold_met`,
  `signer_threshold_unmet`, `signer_preauth_unverified`.
- Batch chain-state simulation: sequential per-row state — incoming
  rows credit receivers, outgoing/burn rows free capacity, failed
  rows change nothing, per-row source fees; duplicate identity is
  (base source, destination incl. muxed id, asset, amount, memo),
  repeat after a failed first copy is a retry.
- Provider format strictness: canonical 7-decimal Horizon strings
  only for binding balances/limits/liabilities, strict count/flag
  types, non-canonical records RISKY fail-closed.
- Impossible ledger states: liabilities beyond balance/limit,
  subentry/sponsored inconsistency, duplicate/muxed signer keys,
  clawback without revocable, own-asset trustline on the issuer —
  RISKY unreadable data, certain conclusions from impossible numbers
  suppressed.
- Input types: non-string amount/assetCode/memo WILL_FAIL (memo
  `null` = absent), exact asset-code/memo text, lone-surrogate memo
  invalid.
- Fee/reserve edges: sub-100-stroop positive fee estimates floor at
  the 100-stroop minimum, zero/non-numeric estimate or reserve
  RISKY, huge reserves handled in BigInt.
- Held-out #5 (`docs/heldout-benchmark-5.md`): 202 rows, dataset
  hash-locked `2bfddbe5…` at 2026-12-16T12:21:20Z before these
  fixes. First run exact 94.1% (12 misses); three clear
  implementation bugs fixed transparently (see doc), final exact
  96.0%, binary 96.0%, precision 94.9%, recall 99.2%, F1 97.0%,
  8 misses published (policy/fixture adjudications).
- 516/516 tests (501 + 15 regressions in
  `test/accuracy-fixes-v212.test.mjs`);
  `npm run verify:benchmarks` 125 checks (incl. held-out #5).

## 2.1.1 — accuracy fixes, held-out #3 (2026-12-16)

Accuracy-fix release on top of v2.1.0 (rename, published on npm
2026-12-16 as `stellar-gatecheck@2.1.0`, maintainer mzul7734, under
the unscoped name chosen over `@mohamad824/stellar-gatecheck`).
**v2.1.1 is not published to npm yet** — publish waits for explicit
maintainer go-ahead; see `docs/npm-publishing.md`.

- Clawback: only a trustline-level clawback flag blocks/risks the
  payment; issuer-level clawback enablement alone no longer flags
  every payment to a non-clawback trustline.
- Muxed source: an M... source is decoded to its base G... account
  for sender checks instead of being treated as a distinct sender.
- Self-payment netting + batch fee pool: self-payments net against
  the sender pool instead of double-charging capacity, and batch
  aggregation charges only the protocol minimum fee as certain
  overflow (WILL_FAIL); a p90 fee estimate above spendable is
  aggregate RISKY uncertainty, not proven failure.
- Held-out #3 (`docs/heldout-benchmark-3.md`): 208 rows, dataset
  hash-locked `eaa8ea7a…` at 2026-12-16T11:37:26Z before these
  fixes; exact verdict match 93.8%, binary accuracy 95.2%,
  precision 96.4%, recall 94.7%, F1 95.5%, 13 misses published.
  Held-out #1 (90.3%) / #2 (89.9%) stay historical and are now
  in-sample regression sets for the fixed mechanisms.
- 499/499 tests at the accuracy-fix commit (495 + 4 regressions in
  `test/accuracy-fixes-v211.test.mjs`); 501/501 on master after the
  CodeQL ReDoS regression tests;
  `npm run verify:benchmarks` 87 checks (incl. held-out #3).

## 2.1.0 — Rename to Stellar Gatecheck (2026-12-16)

Rename release, no behaviour change: the product was renamed from
Stellar Pre-Flight to **Stellar Gatecheck** to avoid a namesake
collision with a separately funded Instawards project of the old name.
Repo renamed `mohamad824/stellar-preflight` →
`mohamad824/stellar-gatecheck` (GitHub redirects the old URL), package
`@mohamad824/stellar-gatecheck`, MCP tools `gatecheck_*`, env vars
`GATECHECK_*`, REST schema `stellar-gatecheck/rest@1`. Checked
2026-12-16: no exact-name collision on GitHub search, and both
`stellar-gatecheck` and `@mohamad824/stellar-gatecheck` return 404 on
the npm registry (not published yet). The official SDK's
`rpc.preflightPayment` keeps its upstream name. 495/495 tests.

## 2.0.3 — CLI XDR JSON fix (2026-12-16)

Fix release on top of v2.0.2 (tag preserved, 494 tests; v2.0.1 tag
carried 479): master, tag `v2.0.3`, GitHub Release, and package
metadata aligned at the 495-test state (1 new regression in
`test/cli-xdr-json.test.mjs`).

- CLI `check --repair --xdr --json` dropped the unsigned XDR (it was
  only built while printing text), so JSON integrations lost the
  signing material. XDR is now attached to each repair step before
  output via one shared helper (`attachUnsignedXdr` in `src/xdr.js`,
  also used by MCP): `step.unsignedXdr` on success, `step.xdrError`
  on build failure, exclusive alternatives withheld
  (`unsignedXdr: null` + `xdrWithheld`) in every surface. Batch
  `--repair --xdr` attaches the same way; `--xdr` implies `--repair`
  instead of being silently dropped.

Gates unchanged: A–E conditional, F Adoption not ready (pilot zero,
npm scoped integrated NOT published, no demo video published, no
external review; self-approval remains a host boundary).

## 2.0.2 — evaluation fixes (2026-12-16)

Fix release on top of v2.0.1 (tag preserved, 479 tests): master, tag
`v2.0.2`, GitHub Release, and package metadata aligned at the 494-test
state (15 new regressions in `test/v202-evaluation-fixes.test.mjs`).

- LICENSE: complete MIT text (GitHub now recognises the licence).
- Approval/handoff: TOTAL outflow across every payment/claimable/
  createAccount operation is capped at the approved amount (split
  10 + payment 25 and one XDR carrying 3x25 against a 25 approval are
  rejected); an explicit host-set `approvedTotalAmount` is the only
  way to approve a larger total, never derived from steps. Repair
  alternatives (claimable fallback, split tranches) are exclusive
  with the primary payment step — ambiguous material is refused and
  CLI/MCP/batch withhold alternative XDR unless chosen explicitly.
  Claimable claimant objects, createAccount `startingBalance`,
  sponsored co-signer exact sequence, and replace-issuer against
  digest-bound params validate; legacy proposals without params and
  path payments spending another asset fail closed. `preferClaimable`
  and other repair options are bound in `repairOptions` and reused on
  handoff rebuild.
- SDP gate: verdicts bind to their row (destination/amount/asset/
  source/network) and must be fresh (300 s); manifest carries
  asset/source/network, totals, hash, and expiry; middleware refuses
  expired/hash-mismatched manifests and, when any row holds, allows
  only a filtered disbursement of exactly `payableRows`
  (`HOLD_ROWS_NOT_FILTERED` otherwise, including balanced).
- REST: the concurrency slot is held until the handler finishes, not
  released by the 504 deadline response.
- Web/mobile: `WILL FAIL` label everywhere (was BLOCKED),
  scroll-padding-top, pill wrap at <=520px, XDR built on the verdict's
  network, run buttons locked during an active run.
- Developer/TS: batch docs use `sample-payments.csv`, shell-safe
  placeholders, pinned typescript 5.9.3 devDependency +
  `npm run typecheck` in CI, stale partial-types docs aligned to
  35/35, `Provenance.failover`/`notFoundReads` typed.
- Docs: market-validation CI claim corrected (CI live on GitHub
  Actions); master = tag claim restored by this release.

Gates unchanged: A–E conditional, F Adoption not ready (pilot zero,
npm scoped integrated NOT published, no demo video published, no
external review; self-approval remains a host boundary).

## 2.0.1 — version alignment (2026-12-16)

Alignment release on top of v2.0.0 (tag preserved): master, tag
`v2.0.1`, GitHub Release, and package metadata aligned at the
479-test state. Contents since the v2.0.0 tag: 5 docs-sync guard
tests, README/evidence/benchmark/documentation number sync, demo
60–90s judge flow, pilot issue templates. No product-code change.
Gates unchanged: A–E conditional, F Adoption not ready (pilot zero,
npm scoped integrated NOT published, CI untracked).

## 2.0.0 — final packaging: RC.9 security/reliability + RC.10 adoption/DX (2026-12-16)

Final release on top of rc.8; tag `v1.0.0-rc.8` preserved. Package name
integrated as scoped `@mohamad824/stellar-gatecheck`, ready to publish
but **NOT published** (maintainer npm account/scope + explicit go-ahead
pending). Pilot: none. CI workflow prepared locally, still untracked
(push needs `workflow` scope). 474 tests at the `v2.0.0` tag.
Post-release master added 5 docs-sync guard tests (479 total, no
product-code change); aligned and re-released as v2.0.1 above.

- RC.9 Security & Reliability: approval tamper + security regression
  suite (18 tests, `test/v2-security-regression.test.mjs`) found and
  fixed fail-open/throw paths — malformed/reforged proposals, circular
  receipts, hostile getters in redaction/guardian now fail closed.
  Benchmark reproducibility verifier (`npm run verify:benchmarks`, 68
  checks, offline) recomputes metrics from raw rows and verifies
  held-out hash locks; tamper cases exit 1. CI workflow adds the
  verifier step (prepared, not yet tracked).
- RC.10 Adoption & DX: developer quickstart (5-minute SDK/MCP/CLI),
  pilot program with honest 0-achieved funnel, final 85-second video
  demo script, scoped npm name integrated with publish checklist.
- Quality gates assessed honestly at 2.0.0: A–E conditional, F Adoption
  not ready (pilot zero, npm unpublished, CI untracked). "Final" means
  release packaging is complete, not that adoption/production gates pass.

## 1.0.0-rc.8 — path quote advisory, MCP anchor status, SEP-41 transfer/admin testnet, held-out #2, live throughput (2026-12-16)

Separate release candidate on top of rc.7; tag `v1.0.0-rc.7` preserved.
Not published to npm; pilot: none; CI workflow still untracked. 454 tests.

- Path payment quote (`src/path-quote.js`, CLI `path-quote`, MCP repair
  option): Horizon strict-send/strict-receive, exact BigInt slippage
  bound, TTL + staleness, fail-closed UNKNOWN, advisory only — never a
  repair step, never an execution guarantee; re-quote + re-gatecheck
  before signing.
- MCP 19 tools: read-only `receipt_anchor_status` (host-configured
  contract only, fail-closed) + optional `anchorInfo` on signing
  handoff. No automatic anchoring or signing anywhere.
- SEP-41 transfer/admin ground truth on testnet: 23/23 steps correct
  (deploy SAC, mint, transfer, approve, transfer_from, burn, clawback,
  freeze/unfreeze, set_admin; simulations correctly predicted two
  failures) — `data/sep41-testnet-validation.json`. Testnet only;
  generic Wasm SEP-41 tokens mock-tested only.
- Held-out benchmark #2: 198 rows hash-locked before first run, no rule
  tuning: accuracy 89.9%, precision 88.1%, recall 91.8%, F1 89.9%,
  21 misses published (`docs/heldout-benchmark-2.md`).
- Live Horizon throughput, one measured run: 500-row batch 27.31 s
  (18.3 rows/s) under a self-imposed 20 req/s pacing cap, zero errors
  (`docs/perf-live.md`) — a floor under that cap, not an SLA.

## 1.0.0-rc.7 — Soroban receipt anchor, SEP-41/SAC minimal, held-out benchmark, mainnet case study (2026-12-16)

Separate release candidate on top of rc.6; tag `v1.0.0-rc.6` preserved.
Not published to npm; pilot: none; CI workflow still untracked. 426 tests.

- Receipt Anchor Soroban contract (`contracts/receipt-anchor`, 3,017-byte
  Wasm) deployed on testnet: contract
  `CDOVYVW55L2LN2CGDDLBKI2YMK34R7ASFLHDPANUGSD7PCLIFUYGG2KC`, deploy tx
  `3e1a8e37…`, first anchored digest is the demo WILL_FAIL receipt
  (anchor tx `f3c79f0e…`). First anchor wins, digest-only storage, no
  payment details on-chain. `src/anchor.js` builds unsigned anchor XDR
  and verifies read-only fail-closed (`docs/receipt-anchor.md`,
  `data/anchor.json`). Anchoring proves existence by the anchor ledger,
  not verdict correctness. No mainnet contract claimed.
- Minimal SEP-41/SAC verification (`src/sep41.js`, exported
  `stellar-gatecheck/sep41`): RPC instance/executable/TTL checks plus
  simulated `decimals/name/symbol/balance`, fail-closed UNKNOWN on any
  evidence gap, `safetyLabel` always null. Live read-only evidence:
  mainnet native + USDC SAC and testnet native SAC
  `INTERFACE_VERIFIED_MINIMAL`; archived-TTL case correctly UNKNOWN
  (`docs/sep41-sac-verification.md`). Transfer/admin behaviour not
  tested and not claimed.
- Held-out benchmark (`docs/heldout-benchmark.md`): 93 rows, scenarios
  locked by hash before the first run, no verdict rule changed for it.
  Accuracy 90.3%, precision 85.7%, recall 95.5%, F1 90.3%, exact match
  84/93; all 9 misses published. Lower than the in-sample public
  benchmark, as expected — reported as-is, not tuned toward a target.
- Real mainnet case study (`docs/mainnet-case-study.md`): a 2,674.81
  USDC payment failed `paymentUnderfunded` one ledger before its
  funding credit arrived; Gatecheck verdicts on the identical payment
  documented read-only. External feedback on this project: none yet
  (0 stars/forks/issues, pilot zero) — stated explicitly, with a
  ready-to-send request draft that has not been sent.

## 1.0.0-rc.6 — throughput, dynamic issuer, spending reservations, wild 500 (2026-12-16)

Separate release candidate on top of rc.5; tag `v1.0.0-rc.5` preserved.
Not published to npm (scoped packaging prepared, publish not
authorized); pilot: none; CI workflow still untracked. 405 tests.

- Batch throughput (mock Horizon 2 ms/req, interleaved vs rc.5,
  median of 21 repeats, `data/perf-batch.json`): unique 500
  199.1→145.6 ms (1.37x), unique 1000 385.1→287.1 ms (1.34x),
  duplicate 500/50 193.9→101.1 ms (1.92x); verdicts and upstream
  request counts identical. Mock figures, not live Horizon.
- Wild mainnet sample enlarged 50→500 rows (124 pages, 24,800
  records): GO 295 / RISKY 37 / WILL_FAIL 168 / ERROR 0,
  sender-drift dominated, explicitly not an accuracy claim
  (`docs/wild-accounts.md`).
- Release packaging: version synced all surfaces, clean tarball
  verified, release notes `docs/release-notes-1.0.0-rc.6.md`,
  GitHub prerelease, npm scoped path prepared not published.

- SEP-1 dynamic issuer verification (`src/issuer-verification.js`):
  issuer account `home_domain` → `https://<domain>/.well-known/
  stellar.toml` `[[CURRENCIES]]` exact code+issuer match.
  `IDENTITY_VERIFIED | IDENTITY_MISMATCH | UNKNOWN`, fail-closed on
  every failure (no home_domain, SSRF-refused domain, HTTP/redirect/
  oversize/malformed toml, timeout, wrong-network toml), provenance
  + confidence + timestamp on every result, `safetyLabel: null`
  always (identity verified ≠ safe; registry classification
  unchanged). Anti-SSRF via `src/ssrf.js` before any fetch, redirects
  refused, 100 KiB streaming cap, strict-subset TOML parser
  (malformed = UNKNOWN, never mismatch), per-domain cache
  (300 s TTL, 404 ≤60 s, failures uncached).
- Surfaces: library opt-in (`dynamicIssuerVerification` / injected
  `fetchFn`; bare calls fetch nothing and report UNKNOWN
  `not_requested`), CLI `asset` and MCP `asset_verify` default-on
  (`--no-verify-issuer` / `verifyIssuer:false`), REST `/v1/asset`
  explicit `verifyIssuer:true` only. Package subpath
  `./issuer-verification` added.
- Tests: `test/issuer-verification.test.mjs` (mock fetch only:
  match, mismatch, malformed toml, SSRF refused with zero fetches,
  missing home_domain, cache TTL, asset.js integration).
- Cross-call spending reservations (`src/spending-reservations.js`,
  subpath `./spending-reservations`): host-side atomic reservation
  store (file temp+rename+fsync 0600 / in-memory / host DB
  interface) wired into the MCP policy gate — propose reserves
  against the daily limit, handoff requires+commits the bound
  reservation, expiry releases, direct repair XDR
  reserves+commits, store/audit failure fails closed. Splitting a
  payment across separate calls can no longer bypass the daily
  limit. Persistent via `GATECHECK_SPENDING_RESERVATION_PATH`
  (in-memory otherwise). New read-only MCP tools `policy_status`
  + `policy_reserve_preview` (18 tools total); no tool can loosen
  limits or release/commit reservations.
- Tests: `test/spending-reservations.test.mjs` (splitting two
  propose calls over the daily limit denied, concurrent proposes,
  commit/release/expire, mismatch/replay fail-closed, corrupt
  store, policy tools cannot loosen, MCP subprocess wiring).

## 1.0.0-rc.5 — MCP handoff provenance fix (2026-12-16)

Separate release candidate on top of rc.4; tag `v1.0.0-rc.4` preserved.
Not published to npm; pilot: none; CI workflow still untracked.

- Bug: `createProposal` embeds the verdict provenance verbatim in the
  digest-bound proposal body, including `provenance.provider`
  ("horizon"|"rpc"), but the guardian reserved-key scan refused a
  `provider` key at any depth — so every real MCP
  propose → approval → `gatecheck_signing_handoff` round-trip failed
  argument validation and could never complete.
- Fix: exact-path + exact-enum exemption in `scanArguments`
  (`args.proposal.provenance.provider` only when the value is the
  string "horizon" or "rpc"). The field is digest-bound data the
  handoff never reads as a knob; a `provider` key anywhere else, or
  any other value at that path, is still refused as host-only.
- Regression: `test/rc5-handoff.test.mjs` — validator acceptance for
  both provider labels, exemption narrowness (other values/paths/tools
  still refused), and a real MCP server end-to-end
  propose → host-attested approval → handoff
  (`READY_FOR_WALLET_SIGNING`). Tests 368 → 371.

## 1.0.0-rc.4 — 8-direction simulation fixes + README focus (2026-12-16)

Separate release candidate on top of rc.3; tag `v1.0.0-rc.3` preserved.
Not published to npm; pilot: none; CI workflow still untracked.

- Core/provider/SDP: fully-sponsored accounts (reserve units 0) no longer
  malformed; sequential batch aggregation (failed rows consume nothing);
  amount input canonicalisation (`5.`/`+5`, exponent still refused);
  fee severity split (protocol minimum vs p90 headroom RISKY); SDP
  ERROR/unknown gates hard-block, exact hold-share, duplicate
  wallet+amount detection, strict booleans; fee-envelope malformed =
  RISKY; pagination anti-traversal; structured HTTP status; honest
  failover provenance.
- Security: federation SEP-2 anti-SSRF (shared `src/ssrf.js`), webhook
  no-hang + total deadline + finite tolerance, XDR summary dangerous
  fields + fee-bump feeSource, unified redaction (`src/redact.js`),
  signer/fee/anomaly hardening, MCP line/unknown/reserved caps,
  claimable XDR gated, policy re-read fail-closed per call.
- UX/load/docs: optimizer de-quadratised, web batch cap 500/1 MB,
  badge ageing to STALE, REST health outside concurrency cap + byte
  body cap + deadline/abort; README trimmed 587 → ~164 lines (history
  stays here), PLAN.md removed from public repo, docs drift swept.
- Evidence: mock benchmark re-run — accuracy 93.8% → 96.1%, FPR
  11.7% → 6.7%, recall unchanged 98.5% (remaining FP are documented
  detection price: duplicate tranches, exponent refusal, fee-below-p90
  RISKY); testnet tier preserved. Wild-account mainnet measurement
  added separately (`npm run wild-accounts`, not ground truth).
  Tests 317 → 368.

## 1.0.0-rc.3 — webhooks + policy gate, anomaly/fee/signer, provider/registry (2026-12-16)

Separate release candidate on top of rc.2; tag `v1.0.0-rc.2` preserved
(as are `v1.0.0-rc.1` and `v0.9.3`). Not published to npm; pilot: none;
CI workflow still untracked.

- Webhooks opt-in, host-only (`src/webhooks.js`, `./webhooks`,
  `docs/webhooks.md`): HMAC-SHA256 + per-attempt timestamp, anti-SSRF
  (https only, public-unicast IP/DNS answers only, DNS pinning,
  redirects never followed), bounded retry (hard cap 5, `Retry-After`
  honoured to a cap), secret never in results/errors/logs, payloads
  carrying the secret or a secret-seed-shaped string refused unsent.
  No MCP tool or REST route can trigger a webhook; no persistent
  outbox (host queues).
- MCP server-side policy gate (`GATECHECK_POLICY_PATH`,
  `createMcpPolicyGate` in `src/guardian.js`): host policy enforced on
  every payment-bearing tool before dispatch — `DENY` refuses,
  `REQUIRE_APPROVAL` attached to the result and refuses direct
  unsigned-XDR repair, batch rows accumulate intra-batch spend against
  the daily limit, missing/broken policy or spending state fails
  closed, policy knobs in tool arguments refused as host-only. Without
  the env var behaviour is unchanged.
- Anomaly heuristic scan (`src/anomaly.js`, `./anomaly`): batch signals
  vs explicitly labelled assumption thresholds; no calibrated
  probability or fraud verdict claimed.
- Fee advisory (`src/fee-advice.js`, `./fee-advice`): fee_stats
  mode/p90 range + surge labelling (assumption thresholds stated);
  advisory only, wallet/signer owns the final fee; unreadable fee data
  is `unavailable`, never guessed.
- Signer/multisig readiness (`src/signer-readiness.js`,
  `./signer-readiness`): fail-closed threshold/weight assessment
  (`unknown` on missing/malformed signer data, incl. RPC accounts);
  testnet 2-of-2 ground truth 3/3 (`data/signer-validation.json`,
  `npm run validate-signer`), `op_bad_auth` classified in failure
  intelligence.
- Provider/registry: explicit pagination truncation on all list reads
  (malformed page = `PROVIDER_UNAVAILABLE`; legacy no-report =
  `truncated: null`), cached-404 provenance + negative TTL
  min(cache, 5s) with verdict labelling, Horizon/RPC error parity (one
  `ProviderError` taxonomy, deterministic 4xx `retryable: false`, no
  failover, raw SDK errors never escape), SAC `deriveSacContractId`
  only via injected SDK (SEP-41 on-chain unverified, stated), SEP-2
  federation read-only resolution (https, private/IP domains refused,
  result = domain server's claim), explicit `C...`/`name*domain`
  destination findings, known-issuer registry 7 → 19 verified codes
  with per-entry Horizon evidence (MGUSD/USDe/DAI/WBTC/XAUT/EURT
  deliberately unregistered).
- Benchmark before/after: mock tier re-run on rc.3 code
  (2026-12-16, `--mock-only --preserve-testnet`); per-tier results
  unchanged from recorded rc.2 figures (mock 128: accuracy 93.8%,
  recall 98.5%, FPR 11.7%, TP 67/FP 7/TN 53/FN 1; preserved testnet 26:
  96.2%/94.4%/0.0%), zero row-level verdict/finding differences, so
  recorded `data/benchmark.json`/`docs/benchmark.md` kept; testnet rows
  not re-run.
- Quality gates updated honestly: functionality/security/reliability/
  performance/experience remain conditional, adoption remains
  **not ready** (pilot zero, npm unpublished, CI untracked).
  Tests 270 → 317.

## 1.0.0-rc.2 — 8-direction simulation fixes (2026-12-16)

Docs snippets use relative clone imports (no bare `stellar-gatecheck`
specifier until a scoped publish), examples use `HorizonProvider`,
package author filled, one canonical REST command
(`node cli.mjs rest [port]`), evidence page static summary + benchmark
labels explained. SDP: decision label aligned with policy (never
`APPROVE_TO_SEND` with NEEDS_REGISTRATION/warning rows), duplicate
paymentID hard-blocks every policy including warn_only, RISKY
`provider_data_malformed` holds, balanced default everywhere, CLI
`check` without asset + `--testnet` parses correctly. Signing handoff
always validates XDR (unsigned/allowlist/destination-amount-asset vs
approved payment; `opts.sdk` required) and requires
`freshGatecheck.paymentDigest`. Verdict input redacts
apiKey/token/authorization/mnemonic and labels memo untrusted. Horizon
header wait races the timeout; loopback host check is strict 127/8.
REST concurrency cap + GET rate limit + request/headers timeouts; MCP
queue pending cap. Mobile UX: session pill wraps, compact empty
dashboard, change-only interval rendering, reachable mobile nav anchors.
Repository evolution: opt-in sticky `FailoverProvider`, seeded
fuzz/differential tests, offline REST load smoke
(`docs/repository-evolution.md`); webhooks/anomaly/fee-bidding/signer
threshold documented as roadmap. Tests 257 → 270. Tag `v1.0.0-rc.1`
preserved. Not published to npm.

## 1.0.0-rc.1 — V4 Final Product Transformation, release candidate (2026-12-16)

Consolidation, not speculative features. Honest session dashboard with empty
states (no fabricated statistics), payment inspection hierarchy, risk report
with GO/RISKY/BLOCKED/STALE display labels over the unchanged verdict schema,
repair center, batch preview + cooperative cancel + partial reporting.
New `src/policy.js` (AI-agent risk policies: per-transaction/daily spending
limits with explicit host state, recipient allowlist/blocklist, asset
code+issuer restrictions, approval thresholds, fail-closed, 20 reason codes)
and `src/observability.js` (structured JSON logging with non-disableable
secret redaction, correlation IDs, health checks, bounded metrics,
privacy-conscious audit trail); REST correlation-id/observability summary,
guardian reserved-parameter protection for policy keys. Docs: product
overview, threat model, security model, deployment, troubleshooting, quality
gates A–F, release-candidate readiness (conditionally ready as a
self-hosted library/prototype; not ready hosted/npm/SDP production; pilot:
none). Tests 223 → 257. Tag `v0.9.3` preserved. Not published/deployed.

## 0.9.3 — Dependency Security Patch (2026-12-16)

`overrides` pins transitive `axios` (via `@stellar/stellar-sdk` 17.5.0,
which pins 1.20.0) to **1.22.0**: 1.20.0 falls in the affected range
of 16 published advisories (7 High / 8 Medium / 1 Low; fixes from
1.21.0) found by manual advisory-database check after `npm audit`
was blocked by registry policy (403). Lockfile updated (axios 1.22.0,
`proxy-from-env` dropped upstream); no verdict/proposal/REST/MCP
schema changes. Docs aligned: provider examples use `HorizonProvider`
(LedgerProvider abstraction; `HorizonClient` remains a back-compat
alias export). Tag `v0.9.2` preserved.

## 0.9.2 — Verdict/Provider Hardening (2026-12-16)

Independent core/provider audit (H1–H5 + M1–M6): RPC native/trustline
liabilities from ext.v1, exact not-found semantics, body+RPC timeouts,
batch cumulative-fee + muxed-base aggregation, fail-closed
evaluatePayment context, mint/burn, fee floor, freshness clamp 600 s,
provider query encoding. Tag `v0.9.1` preserved.

## 0.9.1 — Security Hardening (2026-12-16)

Independent Phase 0–10 audit of v0.9.0 (preserved as tag `v0.9.0`);
report in `docs/security-v091.md`. Fixes: trustedVerifier fail-open on
undefined return (approval), true-median latency stats, memo-guard
baseline definition aligned across benchmark files, mainnet
observational provenance + detectable share restored in benchmark v2,
provider query parameters URL-encoded with claimable limit clamped,
engines raised to >=22.12.0 (SDK requirement), per-tier benchmark
headline (combined 154-row figure demoted), .gitignore hardened.
No verdict/proposal/REST/MCP schema changes.

## 0.9.0 — Master Upgrade (2026-12-16)

The v8 state is preserved exactly as git tag `v0.8.1` (commit
`de89fbd`, 193 tests); v9 is everything after that tag. Version
surfaces (package, lock, `src/version.js`, REST `/health`, MCP
serverInfo, CLI `--version`, README, evidence) are synchronized at
0.9.0 with an automated consistency test. No verdict, proposal,
approval-payload, REST `rest@1`, or MCP tool schema changes; see
`docs/version-compatibility.md` and `docs/migration-guide.md`.

- Performance/reliability (post-tag, pre-release): batch per-chunk
  dedupe, concurrency clamp 1..32 (default 16), cooperative
  cancellation; provider backoff+jitter+Retry-After, circuit breaker,
  bounded LRU cache, in-flight dedupe; REST shared providers,
  per-row upstream budget, bearer-token fail-closed non-loopback
  bind; MCP bounded tool queue + handoff mutex. Measured batch
  baseline-vs-after in `data/perf-batch.json` /
  `docs/master-upgrade-audit.md` (500 rows −45% median, mock).
- Security: persistent anti-replay nonce store
  (`src/nonce-store.js`, file or host-provided, atomic consume,
  fail-closed; MCP `GATECHECK_NONCE_STORE_PATH`) so consumed
  approvals stay consumed across restarts; Guardian bypass audit
  fixes (recursive secret scan, reserved host-only parameters
  refused, typed booleans/numerics, MCP per-row upstream budget).
  Report: `docs/security-audit.md`.
- UX: checker closer to the hero on mobile, freshness pill marks
  verdicts stale after 60 s, batch/audit rendering capped at 100
  cards with show-more (summary/exports cover all rows).
- Adoption: error code reference, version compatibility matrix,
  migration guide, npm scoped-name investigation (unscoped name is
  a different project; no publish performed), framing as security
  infrastructure for AI-powered Stellar payments.
- Tests 193 (v0.8.1 tag) → 212, all passing.

## 0.8.1 — final hardening (2026-12-16)

- Single version source (`src/version.js`) wired into REST /health, MCP
  serverInfo (was stale 0.7.0) and CLI `--version`, with an automated
  consistency test across package/lock/docs/evidence.
- Approval: exact-XDR digest binding (modified XDR refused at handoff),
  canonical approval payload + WebCrypto signature verifier
  (`createSignatureApprovalVerifier`, Ed25519/ECDSA; private key stays
  with the host). `approvedBy` alone still refused.
- REST/provider/security test coverage: Horizon+RPC injected-provider
  parity, capability 501, outage/timeout/stale never GO, malicious MCP
  arguments, oversized REST body (413) and CSV caps (maxBytes/maxRows).
  Tests 174 → 180, all passing.
- Audit 8-arah fixes (same version): npm unscoped-name collision warning
  (clone only; scoped publish name undecided), validate_xdr option
  whitelist + clock-skew cap, CSV formula-injection via shared csvEscape,
  SDP paymentID/payable/policy holds, provider account-id + complete
  issuer-flags verification, approval TTL/age/attestation tightening,
  docs alignment (16 MCP tools). Tests 180 → 193, all passing.

## 0.8.0 — hardening (2026-12-16)

- RFC4180 CSV, host-attested digest-bound approval + anti-replay + fresh
  gatecheck handoff, provider-injected REST with capability errors,
  sequential batch simulation, benchmark v2 provenance separation, SDP
  workflow demo, false-GO freshness/cache/malformed-data closure, XDR
  validator tightening, secret redaction. Tests 110 → 174, all passing.

## 0.7.0 — P1–P3 intelligence, guardian, metrics (2026-12-16)

- P1: failure-intelligence records/patterns/repair stats (observed vs
  prediction separated), Batch Payment Optimizer (CLI/MCP/REST +
  JSON/CSV/manifest export), asset registry VERIFIED/OBSERVED/UNKNOWN.
  Fixed a latent crash in batchDependencies (repair-unblocks-siblings).
- P2: MCP Guardian argument validation + resource/rate limits, 16 tools
  (batch_optimize, diagnose_payment), REST rest@1 schema + rate limit,
  SDP workflow prototype with review + revalidation.
- P3: publication metrics recomputed from recorded data (accuracy
  94.16%, FPR 10.14%, FNR 2.35% on the 154-row suite; repair 12/12),
  provider request stats, property-based + provider-consistency tests,
  UX freshness/responsibility/batch-summary/retry/mobile, docs
  api/mcp/architecture/provider-matrix/metrics.

## 0.6.0 — market validation + competitive defensibility (2026-12-15)

- 154-row public benchmark (94.2% accuracy vs 54.5% SDK build-only baseline),
  market/competitor/target-customer research, pilot program (zero pilots yet),
  payment/failure/asset intelligence, SDP middleware policies, AI Agent
  Payment Guardian (14 MCP tools), REST API, security/reliability report.

## Unreleased — P0 audit hardening (2026-12-16)

- LedgerProvider abstraction (`src/provider.js`): Horizon isolated in
  `HorizonProvider`, Stellar RPC via injected SDK in `RpcProvider`,
  capability gaps explicit/typed. `HorizonClient` kept as alias.
- GO only on readable, fresh data: unreadable base reserve/fee/ledger
  or stale ledger downgrades to RISKY with internal
  FRESH/STALE/INSUFFICIENT_DATA/PROVIDER_UNAVAILABLE uncertainty
  (public statuses unchanged). Provider cache TTL + snapshot window.
- Repair revalidation (`buildRepairPlanFresh`; stale verdicts refused),
  XDR round-trip validation + explicit passphrase for custom networks +
  split tranches keep the memo, claimable stroop-exact readiness over
  ALL claimant addresses, tracking operation-verified confirmation.
- Public types for core/provider/repair/claimable/tracking/xdr.
- Correction: official SDK docs document `rpc.preflightPayment`
  (absent from SDK 17.5.0 at audit time); benchmark/competitive claims
  corrected, next benchmark must include it. Full report:
  `docs/p0-audit.md`.

## Unreleased — adoption deliverables

- Cost-saving calculator completed against the brief: monthly volume,
  batch size, custom failure rate, cost per failed payment, recovery
  time, prevention rate → failures, loss, savings, recovery hours
  (monthly + yearly), every assumption labelled (`src/savings.js`, web
  calculator, CLI flags, MCP schema).
- Developer onboarding + integration guide (`docs/`), ethical pilot
  validation program with consent templates (`docs/pilot-validation.md`),
  JS/TS + CI-CD + MCP-agent examples, evidence dashboard expansion,
  `SECURITY.md`, this changelog.

## Integration milestone (`a9a1175`, 2026-12-15)

- Provenance on every verdict (ledger sequence/time, source, validity);
  honest cost-saving simulation; agent approval flow
  (propose → human approval → signing handoff → confirm); SDP gate
  adapter example; SDK subpath exports + gateway/wallet/SDP examples.

## Claimable stranded audit (`2666795`–`bda35c7`, 2026-12-15)

- Conservative predicate evaluator with anti-false-stranded classes and
  fuzz tests; CLI/MCP/web audit surfaces + reclaim XDR; mainnet scan:
  2,780/5,000 oldest claimable balances PROVABLY_DEAD, 1,889.5 XLM
  reserve locked; claimable ground truth 12/12 (**54/54 total**).

## Repair Plan Engine (`1a69053`–`9bd7327`, 2026-12-15)

- Planner with batch capacity aggregation, dedupe/manifest/receipt;
  unsigned XDR builder (real source + sequence), execution tracking,
  CLI + MCP repair tools, web repair UI; fee-bump signing order fix;
  repair ground truth 12/12 (42/42 total at that point).

## Sender readiness + evidence (`74acb33`, 2026-12-15)

- Sender-side checks, fee estimate, verdict receipts, evidence page,
  SDK packaging.

## Core verdict engine (`a816fd0`–`f735a3d`, 2026-12-15)

- Recipient-readiness verdicts, CLI, batch CSV, MCP server, web UI;
  repeated scenario testing to **25/25 seeded testnet ground truth**;
  mainnet stress; explicit non-claims.
