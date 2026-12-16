# Stellar Pre-Flight

**Security Infrastructure for AI-Powered Stellar Payments.**

**The check a Stellar payment should pass before it is sent — a pre-flight layer for disbursements and agents that pay.**

Paste a destination + asset + amount, or upload a disbursement CSV, and get a
per-row verdict — **GO / RISKY / WILL FAIL** — with the exact reason, before
anything is signed. Non-GO rows get a **Repair Plan**: ordered,
signer-labelled steps with unsigned XDR per signer, conditional status
(**GO AFTER REPAIR / BLOCKED ON RECIPIENT / BLOCKED ON ISSUER /
WILL FAIL — NO REPAIR**), and execution tracking. Pre-Flight does not only
predict failure — it produces the minimum verified path to GO. No keys, no
custody, no execution. Built for disbursement teams, payroll, NGOs,
merchants, DAO treasuries, and agents that pay.

Live demo: https://mohamad824.github.io/stellar-preflight/ · Evidence: https://mohamad824.github.io/stellar-preflight/evidence.html

## v1.0.0-rc.3 — webhooks, policy gate, anomaly/fee/signer, provider/registry

Release candidate, not a stable 1.0 and not published to npm. rc.3 is a
separate release on top of rc.2 (tag `v1.0.0-rc.2` preserved, as are
`v1.0.0-rc.1` and `v0.9.3`) and adds, all opt-in or additive:

- **Outbound webhooks, host-only** (`src/webhooks.js`, `./webhooks`,
  `docs/webhooks.md`): HMAC-SHA256 + timestamp signing, anti-SSRF
  (https only, public-unicast DNS answers only, DNS pinning, redirects
  never followed), bounded retry (hard cap 5), secret never logged.
  No MCP tool or REST route can trigger one; there is no persistent
  outbox — durability is the host's queue.
- **MCP server-side policy gate** (`PREFLIGHT_POLICY_PATH`,
  `docs/mcp.md`, `docs/agent-risk-policies.md`): the host's agent risk
  policy is enforced before any ledger read — `DENY` refuses the call,
  `REQUIRE_APPROVAL` is attached to the result and refuses direct
  unsigned-XDR repair, batch rows accumulate intra-batch spend against
  the daily limit, and a missing/broken policy or spending state fails
  closed. Without the env var, behaviour is unchanged.
- **Anomaly heuristic scan** (`src/anomaly.js`, `./anomaly`): batch
  pattern signals against explicitly labelled assumption thresholds.
  No calibrated probability, fraud verdict, or failure forecast is
  claimed — no labelled outcome data exists to calibrate against.
- **Fee advisory** (`src/fee-advice.js`, `./fee-advice`): mode/p90
  fee_stats range with surge labelling (assumption thresholds stated
  in every result). Advisory only — it never bids, signs, or submits;
  the wallet/signer owns the final fee. Unreadable fee data yields
  `unavailable`, never an invented recommendation.
- **Signer/multisig readiness** (`src/signer-readiness.js`,
  `./signer-readiness`): threshold/weight assessment, fail-closed
  (`unknown`, never `ready`, on missing/malformed signer data; RPC
  accounts without signers/thresholds report `unknown`). Testnet
  ground truth 2-of-2: 3/3 (`data/signer-validation.json`,
  `npm run validate-signer`; master-only signature failed
  `op_bad_auth` as predicted, both signatures and the single-signer
  control succeeded). `op_bad_auth` is now classified in failure
  intelligence.
- **Provider/registry hardening** (`docs/provider-matrix.md`):
  explicit pagination truncation (`truncated`/`truncationReason` on
  every list read; malformed page = `PROVIDER_UNAVAILABLE`, legacy
  client without completeness reporting = `truncated: null`), cached
  404 provenance with a negative-cache TTL (min(cache, 5s); verdicts
  label cached not-found reads), Horizon/RPC error parity (one
  `ProviderError` taxonomy; deterministic 4xx carries
  `retryable: false` and does not trigger failover), SAC contract-id
  derivation only via an injected SDK (SEP-41 on-chain behaviour
  unverified, stated), SEP-2 federation resolution read-only (https,
  private/IP domains refused; the result is the domain server's claim,
  not on-chain proof; `C...` and `name*domain` destinations get
  explicit findings), and the known-issuer registry expanded 7 → 19
  verified codes with per-entry Horizon evidence in `src/core.js`
  (MGUSD/USDe/DAI/WBTC/XAUT/EURT deliberately unregistered).

Benchmark before/after: the mock tier was re-run on rc.3 code
(2026-12-16, `--mock-only --preserve-testnet`) and per-tier results are
unchanged from the recorded rc.2 figures — mock 128 rows accuracy
93.8%, recall 98.5%, FPR 11.7% (TP 67/FP 7/TN 53/FN 1); preserved
testnet 26 rows accuracy 96.2%, recall 94.4%, FPR 0.0% — with zero
verdict/finding-code differences row by row, so the recorded
`data/benchmark.json` / `docs/benchmark.md` are kept as-is (testnet
rows were not re-run). Quality gates stay conditional/not-ready where
evidence says so (adoption: pilot none, npm not published, CI not
tracked — `docs/quality-gates.md`). Tests: 317/317 (270 at rc.2).

rc.2 (preserved tag) fixed the 8-direction simulation defects of rc.1
and added opt-in provider failover, seeded fuzz/differential tests,
and an offline REST load smoke; rc.1 consolidated the honest session
dashboard, payment inspection/risk report, repair center, agent risk
policies, and observability. Threat model, security model, quality
gates A–F, and RC readiness: `docs/threat-model.md`,
`docs/security-model.md`, `docs/quality-gates.md`,
`docs/release-candidate.md`, `docs/repository-evolution.md`.

## The problem

Every non-XLM Stellar payment must pass recipient-readiness checks, and
failures surface only when money should move:

- no trustline → `op_no_trust`
- amount over remaining trustline capacity → `op_line_full`
- account does not exist → `op_no_destination`
- pooled account requires a memo (SEP-29) → funds arrive uncredited
- look-alike asset: anyone can issue "USDC". Horizon listed **584 issuers
  using the code USDC** on 15 Dec 2026; 113,590 trustlines sit on non-Circle
  USDC. The payment succeeds — with the wrong asset.

Batch executors validate CSV format, not recipients (Stellar Disbursement
Platform documents `op_no_trust`/`op_no_destination` failures retried
manually). Wallet anti-scam screening is single-transaction and in-wallet.
No public, no-account tool we found combined batch recipient pre-flight with
ordered repair plans (see docs/competitor-comparison.md). This is that layer — independent of any wallet or executor, and it never touches keys.

## What it checks

| Check | Verdict |
|---|---|
| Destination address checksum (G/M), plain-decimal amount (≤7 fraction digits, int64 stroops), asset code (1–12 alnum), issuer G-address, memo ≤28 bytes | WILL FAIL if invalid, locally, no network needed |
| Account exists on-chain | WILL FAIL `op_no_destination` |
| Trustline for exact CODE:ISSUER | WILL FAIL `op_no_trust` |
| Trustline authorized by issuer | WILL FAIL `op_not_authorized` |
| Amount vs remaining capacity (limit − balance − buying liabilities), exact stroop arithmetic | WILL FAIL `op_line_full` |
| SEP-29 `config.memo_required` without memo/muxed id | WILL FAIL (uncredited) |
| Look-alike issuer vs known-issuer registry (19 verified codes: USDC, EURC, PYUSD, AQUA, yXLM, BENJI, USDT0, yUSDC, yETH, yBTC, SHX, MOBI, ARST, NGNC, FRED, LSP, CETES, USTRY, USDGLO) | RISKY |
| Issuer clawback enabled **and** this trustline clawback-enabled | RISKY (info if trustline predates the flag) |
| Issuer account does not exist on this network | WILL FAIL `issuer_not_found` |
| Issuer flags unreadable (provider error) | RISKY — never a silent flag-unchecked GO |
| Base reserve / fee estimate / latest ledger unreadable, or ledger stale (>60s) | RISKY (`base_reserve_unavailable` / `fee_estimate_unavailable` / `ledger_unavailable` / `stale_ledger_data`) — GO only on readable, fresh data; no assumed 0.5 XLM / 100 stroops (P0, `docs/p0-audit.md`) |
| Issuer freeze (revocable) / auth-required flags | info |
| Muxed destination, muxed+memo conflict | info / RISKY |
| Native XLM reserve context | info |
| **Sender readiness (optional `source`)**: sender exists, holds the asset (`op_src_no_trust`), authorized (`op_src_not_authorized`), spendable balance − selling liabilities covers amount (`op_underfunded`), native spendable above reserve covers amount + fee | WILL FAIL with the predicted result code |
| Fee estimate from provider fee statistics (Horizon `/fee_stats` or RPC `getFeeStats`; mode + p90) | attached when readable; unreadable + `source` = RISKY |
| Verdict receipt: canonical-JSON SHA-256 digest of payment + verdict + finding codes + network + timestamp | attached to every verdict; tamper-evident log/attach proof of what was checked |

Every finding carries severity, reason, fix, source endpoint, and timestamp.
GO rows get a SEP-7 pay link and an unsigned XDR. Reports export as JSON/CSV;
batch repair manifests export as JSON/CSV.

## Repair Plan Engine

Eight repair kinds, each an unsigned XDR built from the real source account +
current provider sequence, round-trip validated before presentation (rebuild after any sequence change — stale XDR is
rejected `tx_bad_seq`, proven in ground truth):

| Failure | Repair | Signer |
|---|---|---|
| `op_no_trust` | recipient `changeTrust`, or sender claimable-balance fallback with recovery predicate (recipient claims within the window, sender reclaims after; 1 XLM reserve locked until claimed/reclaimed) | recipient / sender |
| `op_line_full` | raise limit to the exact needed amount, or split into tranches bounded by remaining capacity (later tranches conditional on balance reduction — splitting creates no capacity) | recipient / sender |
| `op_no_destination` (asset) | sponsored create account + trustline co-sign (account starts 0 XLM; sponsor reserve locked until revoke) | sponsor + recipient |
| `op_no_destination` (XLM) | create account + payment | sender |
| `op_not_authorized` | issuer `setTrustLineFlags` authorize XDR (instruction for regulated issuers) | issuer |
| memo-required missing | corrected payment with user-supplied memo/muxed id — the engine never invents a memo | sender |
| look-alike issuer | replace with known-issuer payment, before/after shown | sender |
| sender fee underfunded | fee-bump: sender signs inner payment first, sponsor wraps (`wrapFeeBump`) and pays fee | sender + sponsor |

Batch: rows to one destination share trustline capacity and rows from one
sender share spendable balance (aggregate verdicts before repair), identical
repair steps dedupe by idempotency key, steps group by signer, manifest
exports JSON/CSV. Execution tracking: unsigned → submitted → confirmed via
Horizon lookup, with open claimable/predicate and sponsor-reserve obligations.
Plan receipt: SHA-256 digest binding payment + steps.

## Claimable-balance stranded audit

Claimable balances that nobody can ever claim sit on the ledger forever,
locking sponsor reserve (0.5 XLM per claimant). The audit classifies every
balance for a sponsor or claimant address — and it is built to never cry
"stranded" falsely:

| Class | Meaning |
|---|---|
| **PROVABLY_DEAD** | Every claimant predicate is *proven* unsatisfiable at any future ledger time, and clawback is disabled. Funds + reserve locked forever. |
| CLAIMABLE_NOW | A claimant predicate is satisfied at the latest ledger (readiness blockers like `op_no_trust` are reported separately — fixable, not stranded). |
| RECOVERABLE_BY_SPONSOR | Sponsor is a claimant who can reclaim right now. |
| RECOVERABLE_BY_ISSUER | Predicates dead, but clawback is enabled: issuer can recover. |
| AT_RISK | Nobody can claim now, but a predicate becomes satisfiable later. |
| UNKNOWN | Outcome depends on data Horizon no longer exposes. Never labelled stranded. |

Anti-false-stranded method: predicates (AND/OR/NOT over unconditional,
`abs_before`, `rel_before`) are evaluated *exactly* over future ledger time —
the truth function only changes at atom thresholds, so sampling each
interval between sorted thresholds decides true-now / true-ever / true-always
with no approximation. Horizon renders `rel_before` as a computed `abs_before` (proven in ground
truth), but the evaluator also handles raw `rel_before`: its creation-time
anchor is bounded (`creation <= last_modified <= now`) and every
anchor region is evaluated; a label is asserted only when it holds for all
of them, otherwise UNKNOWN. Malformed or unrecognized predicates are
UNKNOWN, and a Horizon ISO/epoch disagreement is malformed, never guessed.
The evaluator is fuzz-tested against brute-force CAP-0023 semantics
(3,000 random predicates: a proven-dead verdict never has a satisfying
time/anchor), and ground-truthed on testnet (`npm run validate-claimable`:
audit before claim attempt, chain result must match, including the
OR-with-dead-branch and no-trustline traps).

Measured on mainnet (`npm run scan-claimable`, `data/claimable-scan.json`):
of the **5,000 oldest** claimable balances, **2,780 (55.6%) are
PROVABLY_DEAD**, locking **1,889.5 XLM** of sponsor reserve; 2,200 are still
claimable now. Honest context: the dead entries are dominated by old
airdrop tokens (PEPPA 1,399, DRDOGE 591, GDOGE 571) of small value — this
proves the stranded-reserve problem is real and measurable, not that it is
a large market. The 1,000 newest entries show claimable balances are still
actively used (837 claimable now, 96 sponsor-recoverable, 0 provably dead).
Reclaim plans produce unsigned batch claim XDR (≤100 ops) for balances the
signer can claim right now; PROVABLY_DEAD and UNKNOWN are never included.

## How to run (one command)

```bash
npm install
npm run demo        # live mainnet read-only demo rows; exits 1 by design (demo includes a WILL_FAIL look-alike row)
npm test            # unit tests
node cli.mjs check <destination> 25 USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN --from <sender G...>
node cli.mjs batch payments.csv          # columns: destination,asset_code,asset_issuer,amount,memo,source
node cli.mjs batch payments.csv --json   # machine-readable; exit 1 if any WILL FAIL
node cli.mjs check <dest> 25 USDC:<issuer> --from <sender> --repair --xdr
node cli.mjs batch payments.csv --repair --manifest repair.csv
node cli.mjs audit-claimable <sponsor G...> [--role claimant] [--xdr]
npm run mcp                              # MCP server (stdio) for agents
npm run seed                             # fresh testnet ground-truth validation (25 recipient scenarios)
npm run validate-sender                  # sender-side testnet ground truth (5 scenarios)
npm run validate-repair                  # repair ground truth (12 scenarios, ~6 min)
npm run stress                           # mainnet consistency 5x + 50-row batch timing
npm run validate-claimable               # claimable audit ground truth (12 scenarios)
npm run scan-claimable                   # mainnet stranded scan (oldest 5000 + newest 1000)
npm run benchmark                        # 154-row public benchmark vs native SDK baseline (docs/benchmark.md)
```

Web UI is static (`index.html` + `app.js` + `src/core.js`); serve the folder
with any static server or use the live demo. Horizon calls are keyless and
CORS-open, so the browser talks to Horizon directly — no proxy, no API key.

### MCP (agents must pre-flight before paying)

Tools: `preflight_check`, `preflight_batch`, `preflight_repair`, `preflight_batch_repair`, `preflight_propose`, `preflight_signing_handoff`, `preflight_confirm`, `savings_simulation`, `claimable_audit`, `asset_verify`, `failure_risk`, `batch_intelligence`, `validate_xdr`, `verify_receipt`, `batch_optimize`, `diagnose_payment` (16 tools). Example client config:

```json
{ "mcpServers": { "stellar-preflight": { "command": "node", "args": ["mcp.mjs"] } } }
```

## Integration: SDK, wallet, payment gateway, SDP

**Do not `npm install stellar-preflight`**: the unscoped name on npm belongs to a different project, not this one. This project is not published to npm yet (a scoped publish name is undecided) — install from source: `git clone https://github.com/mohamad824/stellar-preflight` then `npm install` inside the clone. Import from the clone paths so apps embed validation instead of writing
their own: `src/core.js` (dependency-free), `src/repair.js`,
`src/claimable.js`, `src/savings.js`, `src/approval.js`, `src/sdp.js`,
`src/tracking.js`, `src/xdr.js` (package subpath exports mirror these
paths for a future scoped publish; do not use bare `stellar-preflight`
specifiers until then — that npm name is a different project).
Runnable examples in `examples/`: payment-gateway middleware gate
(check → block with repair plan, or send), wallet handoff (SEP-7 link +
digest-bound proposal for wallet `signTransaction`, SEP-43-style; signing
stays in the wallet), and an SDP gate (below).

### Stellar Disbursement Platform adapter (example, not official)

Pre-Flight as the automatic check before an SDP batch is approved/sent:
import the SDP instruction CSV (columns subset of
`phone,email,id,amount,verification,paymentID,walletAddress` per SDP API
docs), rows with a `walletAddress` are pre-flighted against the
distribution account + asset, rows without one are `NEEDS_REGISTRATION`
(SDP invites the receiver first), and the operator gets an
`APPROVE_TO_SEND` (only when every row is READY) / `ALLOW_READY_WITH_WARNINGS` / `HOLD_DO_NOT_APPROVE_YET` decision, repair steps grouped
by signer, and a manifest CSV. Run:
`node cli.mjs sdp-gate disbursement.csv USDC:<issuer> --source <distribution G...> --manifest out.csv`
or `node examples/sdp-gate.mjs ...`. **Honest boundary: this is an example
adapter, not an official SDF plugin, and it has no access to any
production SDP instance** — wiring it into SDP's approve/start flow is the
operator's integration step.

## Accuracy & transparency provenance

Every verdict on every surface (web/CLI/MCP/SDK) carries `provenance`:
ledger sequence, ledger close time, checked-at timestamp, data source
(Horizon network + base URL, or "local validation" when no ledger was
read), and a validity block (basis, recommended re-check after 60 s).
The verdict receipt digest binds the ledger sequence. **GO is not a
guarantee of success**: it describes ledger state at the checked ledger;
balances, trustlines, limits, authorization and fees can change before
submission — re-run pre-flight immediately before signing/sending. This
warning is printed by the CLI, shown on every web verdict card, and
returned in MCP/SDK JSON.

## Cost-saving simulation (honest model)

`node cli.mjs simulate-savings --preset sdp_operator_illustrative`, MCP
`savings_simulation`, `simulateSavings()` SDK, and a calculator on the web
demo. Inputs are explicit assumptions (monthly volume or batch size x
batches/month, failure rate — preset or your measured %, prevention rate,
cost per failed payment, recovery minutes, operator cost); outputs are
expected failures, loss without pre-flight, residual failures/loss,
savings and recovery hours saved (monthly + yearly), every assumption
labelled. CLI: `--monthly-volume --payments --failure-rate
--cost-per-failure --prevention`.
Anchors stated with bias: measured mainnet sample floor 0.161% of Payment
ops failed recipient-readiness codes (bot-dominated; off-chain-prevented
failures never reach the ledger), SDP manual-retry troubleshooting, SDP
Q3 2026 volume $4.5M/13,484 payments. **Simulation, not proven savings** —
measure your own failure rate before quoting any figure.

## Agent approval flow (MCP)

`preflight_propose` (check + repair → digest-bound proposal
`PENDING_HUMAN_APPROVAL`, 15-min expiry) → human reviews →
`preflight_signing_handoff` verifies the human approval record against the
proposal digest/expiry (altered, mismatched or expired proposals are
refused) and returns SEP-7 link + unsigned XDR per step for the human's
wallet → `preflight_confirm` checks the submitted tx hash on Horizon.
No custody, no secret, never signs. The host must gate the approval step
to a human; the digest proves the approval matches this exact proposal,
not who produced the approval record.

## Claim → evidence

| Claim | Evidence |
|---|---|
| Verdicts match real payment outcomes | `data/validation.json`: **25/25 seeded testnet recipient scenarios correct**; `data/sender-validation.json`: **5/5 sender scenarios correct**; `data/repair-validation.json`: **12/12 repair scenarios correct** (verdict → plan → sign plan XDR → re-verdict → payment, incl. claimable claim/reclaim predicates, sponsored create, issuer authorize, memo correction, look-alike replacement, fee-bump, aggregate batch, and negatives `op_no_trust` early claim, `op_cannot_claim`, `op_low_reserve` revoke, `tx_bad_seq` stale XDR, impossible input with no repair XDR) — **42/42 total**, public evidence page at /evidence.html, verdict computed **before** each attempt — native/trustline GO, exact trustline boundary GO, over-by-0.0000001 `op_line_full`, `op_no_trust`, `op_no_destination` (asset + native), memo-required missing/with memo, muxed to memo-required account, look-alike and clawback RISKY payments attempted and succeeding, unauthorized → authorized → frozen trustline, receiver at/above reserve (below-reserve label corrected 2026-12-16: seed drain had silently failed; that state is unreachable via payment/fee under current protocol and is covered only by mock benchmark R01/R02 + unit test, not testnet ground truth), invalid amount/address/code/issuer/memo rejected locally, mixed batch, CSV robustness. Full testnet tx hashes in the table below. Reproduce: `npm run seed` |
| Stranded claimable balances are real and measurable | `data/claimable-scan.json` (`npm run scan-claimable`): oldest 5,000 mainnet entries, **2,780 PROVABLY_DEAD (55.6%), 1,889.5 XLM reserve locked**; newest 1,000: 0 dead, 837 claimable now. `data/claimable-validation.json`: **12/12 testnet audit scenarios** (audit before claim attempt; OR-dead-branch and no-trustline traps not labelled stranded; clawback dead predicate = RECOVERABLE_BY_ISSUER; rel_before window; batch reclaim XDR). Total ground truth now **54/54** (42 payment/repair + 12 claimable) |
| Look-alike hazard is real | Horizon `/assets?asset_code=USDC`, 15 Dec 2026: 584 issuers; Circle 2,649,371 authorized accounts vs 3,562 next. Registry in `src/core.js` with verification note |
| Works live on mainnet, keyless | `npm run demo` and the live demo call Horizon mainnet directly from the browser |
| Repeatable under load/failure | `data/stress.json` (`npm run stress`): same 8 mainnet probes 5 rounds, fresh client each round, identical verdicts; 50-row mixed batch, 0 ERROR. Unit tests cover Horizon 429/timeout/network-down: rows become ERROR, never crash or silent GO; failed fetches never poison the cache |
| No custody | No secret-key code path in product; XDR output is unsigned; seeding keys are generated in memory and never written |
| Batch is practical | Dedupe + per-session cache + concurrency pool + progress; CLI exit code for CI gating |

### Testnet transaction evidence (full hashes)

Verdict computed before each attempt; hashes are the actual payment transactions on Stellar testnet (verify on any testnet explorer). Failed-payment scenarios return result codes, not hashes, from Horizon — their codes are recorded in `data/validation.json`.

| Scenario | Verdict before attempt | Testnet tx hash |
|---|---|---|
| GO native XLM | GO | `eacfa1d9be9d9f5d41d23540bb9d58791cf2544f9e19e1be3b8d01bfa185cb82` |
| GO trustline payment | GO | `a2291c82e58a3a9218fe0cb4cda5a769f25321f8c64c8995ee2803670c3194dc` |
| GO exact trustline boundary (5 of remaining 5) | GO | `562bb71fe5e7bc8a7cc4299fa592e5ebb6d8b007451cff69505c374c5b402b9a` |
| memo_required with memo | GO | `58a4dac7231043f25f3ba1ecb1fe46700e831cb013c6d4f6119940a46986fa73` |
| muxed destination to memo-required account | GO | `aae5549355b39c3a3ece8c886ebe141f229420232da4dfcac086a31fe40baf87` |
| look-alike issuer (succeeds, wrong asset) | RISKY | `685c10ff2d2db717f35001e84d5b19cd310a8cccccbc37a304e77155b93f1fdf` |
| clawback-enabled trustline (succeeds, issuer can claw back) | RISKY | `39360f644c25628c390f0d98d133f3c159c2f741ee2ae168ec5b13d7332b137e` |
| destination receives XLM (label corrected: was NOT below minimum reserve) | GO | `92bec038a7cd9c6b15c8ca26c444a4bd134eadb3d807dfbbe0fda7155a3f0ef5` |
| authorized after issuer approval | GO | `48a71a0e0ca77f4563eef8d2dd1c2ff7a1e1c675a3d314789d5c8976b12294da` |

## What this does not claim

- It does not claim a GO payment will succeed end-to-end: chain state can change between check and send, and without a `source` the sender is unchecked. A verdict receipt proves what was checked, not that a payment will succeed; it is a digest, not a signature.
- It does not claim a RISKY asset is a scam or a look-alike destination is wrong — RISKY is evidence (unregistered issuer, clawback enabled), not proof.
- It does not claim memo content is correct, only whether a memo/muxed id is required and present.
- It does not claim the known-issuer registry is complete: it covers 19 verified codes (per-entry Horizon evidence in `src/core.js`; MGUSD/USDe/DAI/WBTC/XAUT/EURT deliberately unregistered); unregistered codes get no look-alike verdict either way.
- It does not claim wild-account accuracy: 25/25 is seeded testnet ground truth, stated as such.
- It is not a wallet, executor, or anti-scam signer screen, and it never holds keys or funds. Repair plans are conditional: GO AFTER REPAIR only after every step confirms on-chain and re-pre-flight passes; BLOCKED ON RECIPIENT/ISSUER is not GO.
- It does not claim demand for a paid standalone product: documented demand is for this as a feature inside payout/batch platforms (SDP manual-retry troubleshooting, batch-pay pre-flight requests).

## Honest limitations

- Memo **content** correctness cannot be proven on-chain; we flag
  memo-required destinations, we cannot prove your memo value is right.
- A RISKY verdict is evidence, not proof a destination is wrong. Look-alike
  detection covers registered codes; USDe/MGUSD are deliberately unregistered
  because no issuer could be verified confidently on 15 Dec 2026.
- Public Horizon throughput is ~2–3 req/s from our test environment; a
  500-row CSV of unique destinations takes minutes. Dedupe helps real
  disbursement files, which repeat destinations/assets.
- Horizon is nearing end-of-life upstream; all reads go through the
  `LedgerProvider` abstraction (`src/provider.js`): `HorizonProvider`
  (full capability) or `RpcProvider` (Stellar RPC via injected SDK;
  capability gaps — claimable listing, asset stats, operation-level
  confirmation — throw typed errors, never partial data). Cache TTL
  15s default; verdicts record a ledger snapshot window + freshness.
  Full P0 audit: [docs/p0-audit.md](docs/p0-audit.md).
- The official SDK documents `rpc.preflightPayment` (advisory
  single-payment check; not exported by SDK 17.5.0 at the 2026-12-16
  audit). Single-payment preflight alone is not claimed as unique;
  differentiation is batch aggregation, RISKY hazards, repair plans,
  claimable audit, provenance/receipts and agent surfaces. The
  published benchmark baseline predates it and must add it next run.
- Validation scenarios are seeded ground truth, not wild-account accuracy.
- Amounts must be plain decimals; exponent/hex forms some SDKs accept are
  rejected as format errors so a disbursement file means one thing everywhere.
- Repair XDR goes stale when the source sequence moves; rebuild before signing. Claimable fallbacks lock reserve and are public on-chain; the predicate window is an explicit tradeoff (no design gives recipient-eternal + sender-exclusive-reclaim). Sponsor reserve stays locked until revoked. Split tranches do not create capacity.
- Sender-side checks run only when `source` is provided (CLI `--from`, CSV
  `source` column, MCP/UI field); recipient-only rows can still fail if the
  sender cannot fund them. Fee estimate is recent-ledger mode/p90, not a quote.

## Adoption: onboarding, examples, pilots, evidence

- [Market research](docs/market-research.md) ·
  [Competitor comparison](docs/competitor-comparison.md) ·
  [Target customers](docs/target-customers.md) ·
  [Market validation report](docs/market-validation-report.md):
  sourced research with verified facts, measurements and inference
  labelled separately; demand is proven for pre-flight capability inside
  payout workflows, not yet for a standalone paid product.

- [Developer onboarding](docs/developer-onboarding.md) ·
  [Integration guide](docs/integration-guide.md) (JS/TS SDK, gateway,
  wallet, SDP, CLI/CI-CD, MCP agent) · runnable
  [examples/](examples/README.md) for each surface.
- [Pilot validation program](docs/pilot-validation.md): ethical,
  consent-based program with **targets** (10 interviews / 5 developer
  evaluations / 3 pilot batches / 2 SDK integrations / 1 documented
  pilot) — goals, not claimed results; today zero pilots, validation is
  the ground truth below. Templates in `docs/templates/`. No analytics
  or tracking installed; consent-only design documented there.
- [Public benchmark](docs/benchmark.md): 154 designed payment rows
  (128 mock-Horizon re-run 2026-12-16 + 26 live testnet rows
  preserved verbatim from 2026-12-15T21:58:54.866Z, ground truth confirmed
  26/26 by real attempts in that run; combined totals mix the two dates)
  vs the native SDK baseline (build-only, plus SEP-29 memo guard on
  testnet rows). Per tier (never combined across provenance/dates):
  mock accuracy 93.8%, detection 98.5%, FPR 11.7%; testnet accuracy
  96.2%, detection 94.4%, FPR 0/8 (small n, wide CI); SDK build-only
  detection 19.1% mock / 16.7% testnet. Exact duplicates, lowercase look-alike codes
  and issued-`XLM` look-alikes are flagged RISKY; remaining misses are
  published in the report, not hidden. Raw rows: `data/benchmark.json`;
  reproduce with `npm run benchmark`.
- [Evidence dashboard](evidence.html): ground-truth tables, benchmark
  slot (renders `data/benchmark.json`),
  supported features, limitations, SDK compatibility, integration
  examples, reproducible-evidence commands, release history
  ([CHANGELOG.md](CHANGELOG.md)), security policy
  ([SECURITY.md](SECURITY.md)). Only metrics recorded in `data/*.json`
  are quoted.

## Architecture

- `src/provider.js` — LedgerProvider abstraction: `HorizonProvider`
  (isolated Horizon REST, TTL cache) + `RpcProvider` (Stellar RPC via
  injected SDK, explicit capability gaps) + freshness/uncertainty model.
- `src/core.js` — verdict engine (recipient + sender) + CSV parser +
  registry + verdict receipts + batch capacity aggregation. Pure,
  dependency-free, Node + browser; no network paths of its own.
- `src/repair.js` — Repair Plan planner (pure). `src/claimable.js` — stranded audit + reclaim planner (pure, isolated from verdict core). `src/xdr.js` — unsigned XDR
  builder + `wrapFeeBump` (SDK injected). `src/tracking.js` — execution
  tracking state machine.
- `src/webhooks.js` — opt-in host-only signed webhooks (anti-SSRF).
  `src/anomaly.js` — heuristic batch anomaly scan (labelled assumptions).
  `src/fee-advice.js` — fee advisory (wallet owns the final fee).
  `src/signer-readiness.js` — signer/multisig threshold readiness
  (fail-closed). `src/policy.js` / `src/observability.js` — agent risk
  policies / redacted observability.
- `cli.mjs` — check / batch / demo / audit-claimable (+ `--repair`). `mcp.mjs` — MCP stdio server (16 tools; optional server-side policy gate via `PREFLIGHT_POLICY_PATH`).
- `index.html`, `app.js`, `styles.css` — static web UI (GitHub Pages).
- `scripts/seed-testnet.mjs` — friendbot-seeded validation scenarios.
- `test/` — unit tests (`node --test`).

MIT licensed. Built during Stellar Hacks: Full Orbit (Dec 2026).
## Competitive defensibility upgrade (16 Dec 2026)
Payment Intelligence Engine (batch dependencies, ordering, explainable
triage risk), Historical Failure Intelligence (1,292 classified mainnet
operation failures, reproducible sample), Asset Intelligence API (identity
separate from risk), advanced repair simulation + XDR validation, SDP
middleware policies + reconciliation, AI Agent Payment Guardian (MCP
tools, tool authorization, prompt-injection defenses), and a REST API
(`node cli.mjs rest`). Docs: competitive-gap-analysis, payment-intelligence,
historical-failure-intelligence, asset-intelligence, sdp-middleware,
agent-payment-guardian, security-reliability, defensibility-assessment,
roadmap (in `docs/`).

## P1–P3 upgrade (16 Dec 2026, v0.7.0)

- **Payment Failure Intelligence** — result-code taxonomy + Horizon
  `result_codes` parsing, sanitized historical records (no memos,
  addresses, or secret material), observed patterns/rates (explicit
  denominator or no rate), repair-outcome stats with confidence
  intervals; prediction explicitly not modeled.
- **Batch Payment Optimizer** (`node cli.mjs optimize payments.csv
  --export-json out.json --export-csv out.csv --manifest out.json`,
  MCP `batch_optimize`, REST `POST /v1/batch-optimize`) — duplicate
  groups, aggregate sender/destination totals vs capacity, fee/reserve
  totals, signer grouping, per-row simulation, actions by responsible
  party, safe ordering. Unknown capacity/fee stays null, never assumed.
- **Asset & Issuer Intelligence** — registry status
  VERIFIED/OBSERVED/UNKNOWN with source/timestamp/method/confidence/
  evidence, look-alike similarity, clawback/freeze signals; never a
  "safe" label.
- **MCP Guardian** — 16 tools, read-only by default, argument
  validation, resource limits (batch ≤500, 120 calls/min),
  `diagnose_payment` workflow with no fund control. See `docs/mcp.md`, `docs/security-audit.md`.
- **REST/SDK** — stable `stellar-preflight/rest@1` schema
  (`GET /v1/schema`), validation, per-IP rate limit. See `docs/api.md`, `docs/error-codes.md`.
- **SDP prototype** — batch→analysis→repair→review→revalidation→
  decision workflow (example adapter, not an official SDF plugin).
- **Benchmark publication** — `npm run metrics` recomputes
  accuracy/FPR/FNR/latency/throughput/repair correctness from recorded
  data only (`docs/metrics.md`, `data/metrics.json`), including the
  `rpc.preflightPayment` note (documented in SDK docs, not exported by
  SDK 17.5.0, not yet a baseline). Property-based + provider-consistency
  tests in `test/p3-metrics-property.test.mjs`.
- **UX** — freshness pill, responsible-party chips, batch summary
  (duplicates/over-capacity/signers/safe order), error retry, mobile
  verdict layout.
- Docs: `docs/architecture.md`, `docs/provider-matrix.md`,
  `docs/api.md`, `docs/mcp.md`, `docs/metrics.md`.

## v0.9.3 Dependency Security Patch (16 Dec 2026)

Transitive `axios` pinned to **1.22.0** via `overrides` (the SDK pins
1.20.0, in the affected range of 16 advisories, 7 High; manual
advisory check after `npm audit` was registry-policy blocked).
Lockfile updated; no schema changes. Tag `v0.9.2` preserved.

## v0.9.2 Verdict/Provider Hardening (16 Dec 2026)

Independent verdict/provider audit fixes: RPC liabilities from
`ext.v1` (native selling liabilities were hard-coded 0 — false GO;
trustline liabilities read from a non-existent field — non-native RPC
never GO), transient RPC errors no longer read as not-found, timeouts
cover Horizon body + RPC calls, batch aggregation charges cumulative
fees and groups muxed destinations by base account, `evaluatePayment`
fail-closed without freshness/issuer/source records, issuer mint/burn
semantics, fee floor 100 stroops. Report: `docs/security-v091.md`
(addendum). Tag `v0.9.1` preserved.

## v0.9.1 Security Hardening (16 Dec 2026)

Independent audit of v0.9.0 (tag `v0.9.0` preserved): fail-closed
approval verifier, true-median latency, memo-guard baseline definition
aligned, mainnet benchmark provenance restored, provider query encoding,
engines aligned with the SDK, per-tier benchmark headline. Report:
`docs/security-v091.md`. No schema changes.

## v0.9.0 Master Upgrade (16 Dec 2026)

The v0.8.1 state is preserved as git tag `v0.8.1` (`de89fbd`); v0.9.0
adds, without changing verdict/proposal/REST `rest@1`/MCP schemas:

- **Performance/reliability** — batch dedupe + concurrency clamp +
  cancellation, provider backoff/jitter/Retry-After + circuit
  breaker + bounded cache, REST shared providers + per-row upstream
  budget + fail-closed non-loopback auth, MCP bounded tool queue.
  Measured baseline vs after: `docs/master-upgrade-audit.md`.
- **Security** — persistent anti-replay nonce store (file or
  host-provided, fail-closed; MCP `PREFLIGHT_NONCE_STORE_PATH`) so
  consumed approvals survive restarts; Guardian bypass audit fixes.
  Report: `docs/security-audit.md`.
- **UX** — mobile hero compact (checker closer), freshness pill
  stale after 60 s, capped batch rendering.
- **Adoption** — `docs/error-codes.md`,
  `docs/version-compatibility.md`, `docs/migration-guide.md`,
  `docs/npm-publishing.md` (scoped-name investigation; not published).

## v0.8.1 final hardening (16 Dec 2026)

- **Version consistency** — `src/version.js` is the single source for
  package, REST `/health`, MCP serverInfo and CLI `--version`; an
  automated test keeps package/lock/README/CHANGELOG/evidence in sync.
- **Approval authentication** — exact-XDR digest binding (a modified
  XDR is refused at signing handoff) plus
  `createSignatureApprovalVerifier`: a host/wallet signature (Ed25519 or
  ECDSA, WebCrypto) over the canonical approval payload. The private
  key never enters Pre-Flight; `approvedBy` alone is still refused.
- **Provider/security tests** — Horizon+RPC REST parity, explicit
  `501 capability_unavailable`, outage/timeout/stale never GO, malicious
  MCP arguments, oversized REST body and CSV input refused.

## v0.8.0 hardening (16 Dec 2026)

Baseline before: 110/110 tests. After: **174/174 tests** (`npm test`).

- **CSV (P1)** — one RFC4180 parser (`src/csv.js`) for payment + SDP CSV:
  quoted commas/quotes, multiline fields, BOM, `;` auto-detect, malformed
  input throws with line number; CSV output is formula-injection-safe.
- **Approval (P2)** — a bare `approvedBy` label is refused: approval must
  carry a host attestation (or pass a caller `trustedVerifier`), bind
  proposal digest + network + payment/steps digests + nonce, resist replay,
  and signing handoff requires a fresh pre-flight (≤120 s) that has not
  worsened. The host-identity boundary is explicit: this module cannot
  prove a human approved; the host must gate approval to an authenticated
  human. No keys, no automatic signing.
- **REST (P3)** — LedgerProvider injection (`provider`/`providerFactory`),
  body `provider:"horizon"|"rpc"` honored or refused with explicit
  `501 capability_unavailable`; schema `rest@1` unchanged; binds
  127.0.0.1 by default.
- **Batch simulation (P4)** — sequential shared-balance/trustline-capacity
  consumption, duplicate/idempotency handling, fee/reserve only from
  recorded data (unknown stays `uncertain`/`null`, never invented),
  ordering never changes payment semantics.
- **Benchmark v2 (P5)** — `npm run benchmark:v2` → `data/benchmark-v2.json`:
  mock (128 rows, accuracy 93.75%), testnet ground truth (26 rows, 96.15%),
  mainnet observational failures, SDK baseline, and RPC preflight baseline
  separated by provenance/date. `rpc.preflightPayment` is documented by the
  official SDK but not exported by SDK 17.5.0, so no RPC baseline numbers
  are claimed.
- **SDP demo (P6)** — `npm run sdp-demo` reproducible prototype workflow
  CSV → preflight → HOLD/READY → repair → review → revalidation → decision;
  not an official SDP plugin. CLI `sdp-gate --policy` is fail-closed
  (unknown policy / empty batch refuse).
- **False-GO closure** — two-sided freshness (future/garbage ledger times,
  sequence regression, closing-ledger failure), account cache cannot
  outrank a fresher ledger, malformed provider data degrades to
  RISKY/INSUFFICIENT_DATA (never GO, never crash), per-chunk batch
  snapshots, secret redaction in verdicts, XDR validator refuses signed /
  expired / foreign-op-source envelopes.
