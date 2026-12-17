# Security policy — Stellar Gatecheck

## What Gatecheck never does

- It never asks for, stores, or transmits secret keys. There is no
  secret-key code path in the product; all XDR output is **unsigned**,
  and signing/submission stay in your wallet or signer. Anyone asking
  for your secret key in this project's name is an impostor.
- It holds no custody and submits no transactions.
- It installs no analytics or tracking. Adoption data is collected only
  through the consent-based pilot program (`docs/pilot-validation.md`).

## Reporting a vulnerability

Report privately via GitHub private vulnerability reporting:
https://github.com/mohamad824/stellar-gatecheck/security/advisories/new
(enabled on this repository 2026-12-16). If that is unavailable, open
a GitHub issue **without** exploit details or secrets, asking for a
private channel. Include: affected surface (web / CLI / SDK / MCP /
REST), version or commit, network, and a minimal reproduction using
testnet or read-only mainnet data. Do not include secret keys or
other people's personal data.

Scope: this repository's code (core verdict logic, repair/XDR
building, MCP/REST surfaces, demo page) at supported versions.
Out of scope: Stellar network/Horizon/RPC infrastructure, third-party
wallets and signers, and issues requiring a victim's secret key.

This is a solo-maintainer project. Honest response targets, not a
contractual SLA: acknowledge within 7 days, triage verdict within
14 days, fix or documented mitigation for confirmed high-severity
issues within 30 days where feasible. Reporters who want credit are
credited in the fix commit/release notes. There is no bug-bounty
program and no reward is promised. Please allow a reasonable
disclosure window before publishing details.

Related: [independent validation](INDEPENDENT-VALIDATION.md),
[quality gates](docs/quality-gates.md),
[security audit notes](docs/security-audit.md).

## Security-relevant design notes

- **GO is not a guarantee.** Verdicts describe ledger state at the
  checked ledger sequence (see `provenance` on every verdict). Re-run
  gatecheck immediately before signing; balances, trustlines, limits,
  authorization, and fees can change.
- **Receipts are digests, not signatures.** A verdict/plan receipt is a
  SHA-256 over canonical JSON: tamper-evident evidence of what was
  checked, not proof of who checked it.
- **Agent approval flow:** the proposal digest binds a human approval
  record to the exact proposal; it does not prove who produced the
  record. Hosts must gate the approval step to a human.
- **Repair XDR goes stale** when the source sequence moves; rebuild
  before signing (stale XDR is rejected `tx_bad_seq`, proven in ground
  truth). Claimable-balance fallbacks lock reserve and are public
  on-chain; sponsor reserve stays locked until revoked.
- **Known-issuer registry** covers 19 verified codes (per-entry Horizon
  evidence in `src/core.js`, verified 2026-12-16;
  MGUSD/USDe/DAI/WBTC/XAUT/EURT deliberately unregistered);
  unregistered codes get no look-alike verdict either way. RISKY is
  evidence, not proof an asset is a scam.
- **MCP/REST Guardian:** tools are read-only by default; argument
  validation rejects secret-looking fields, oversized batches
  (>500 rows) and unknown networks before any ledger read; rate limits
  apply (MCP 120/min/process, REST 120/min/IP). Signing handoff still
  requires a human approval record; agents cannot self-approve.
- **Historical failure records** store classification fields only;
  memos, addresses, emails and secret material are dropped on ingest.
- **Dependencies:** core is dependency-free; the only runtime dependency
  is `@stellar/stellar-sdk` (unsigned-XDR building). Horizon access is
  keyless and read-only, isolated behind the `LedgerProvider`
  abstraction (`HorizonProvider` / `RpcProvider`; `HorizonClient` is a
  back-compat alias export only).
- **Validation keys** used by testnet seeding scripts are generated in
  memory and never written to disk.

## Supported versions

| Version | Supported |
|---|---|
| 2.1.x (latest: v2.1.7) | Yes |
| < 2.1.0 | No |

Only the latest 2.1.x release / latest commit on the default branch
is supported. Pin a commit or tag if you embed the SDK, and re-run
`npm test` after updating. npm serves `stellar-gatecheck@2.1.7`
(published 2026-12-17, maintainer mzul7734, registry-verified;
first npm publish was v2.1.0 on 2026-12-16).

## Approval & host identity (v0.8.1)

An `approvedBy` label alone is never accepted. Approval requires a host
attestation (`host_session`/`host_signature`) or a caller-supplied
`trustedVerifier`, binds the exact proposal/payment/steps/network/nonce,
and signing handoff requires a fresh, non-worsened gatecheck. This
library cannot prove a human approved anything: the host application must
gate approval to an authenticated human session/signature and must not let
an agent create attestation records. REST binds 127.0.0.1 by default.
v0.8.1 adds exact-XDR digest binding (modified XDR refused at handoff)
and `createSignatureApprovalVerifier` for host/wallet signatures over
the canonical approval payload; the signing key stays outside
Gatecheck, and proving that key belongs to an authenticated human
remains the host's responsibility.

## Anti-replay persistence (v0.9.0)

Consumed approvals are remembered in-process by default. For replay
protection that survives restarts, pass a persistent `nonceStore`
(`createFileNonceStore(path)` from `src/nonce-store.js`, or a
host-provided `{has, consume}` store with atomic consume) to
`signingHandoff`, or set `GATECHECK_NONCE_STORE_PATH` for the MCP
server. Store errors fail closed: handoff is refused, never treated
as "not replayed". Full audit: `docs/security-audit.md`.


## v2.1.7

Ranked-repair / batch-intelligence+ / explain-EN/ID release
(613 declared tests; 642 in the runner total including
subtests): repair plans carry transparently scored
`rankedOptions` plus a `recommendation` (exclusive alternatives
— sign the primary path or one alternative, never both; reserve
locked is `null`, never assumed, when unreadable; the ranked
summary is digest-bound into the repair receipt); batch
analysis adds per-asset failure groups / value at risk (never
summed across assets), salvageability, a phased execution
plan, prioritized operator actions, and a formula-injection-
defended CSV summary; `explainVerdict` renders a verdict in
plain English or Indonesian for the human approver (GO is
explicitly not a guarantee). No verdict semantics change;
nothing is signed or executed. Published to npm 2026-12-17
(`stellar-gatecheck@2.1.7`, maintainer mzul7734).

## v2.1.6

Duplicate-reset / exponent-amount release (601 declared tests;
630 in the runner total including subtests): batch duplicate
reset narrowed to issuer mint/burn supply cycles (ordinary round
trips no longer clear duplicate identity); user-input exponent
amounts parsed exactly with BigInt under length/digit/
|exponent| caps checked before any power, canonicalized to
plain decimal; provider-data parsing stays strict plain-decimal
and policy/reservation/SEP-7 surfaces keep refusing exponent
form. Held-out #6 measured exact 93.5%, 14 misses published.
Not published to npm yet (npm serves v2.1.0).

## v2.1.5

Muxed-W / SEP-8 / allowance release (583 declared tests; 612 in the
runner total including subtests): W... muxed contract addresses
(CAP-84) validated dependency-free, classic payment to W rejected
explicitly (`muxed_contract_destination_not_classic_payment`, muxed
id preserved), SEP-41 path accepts W; SEP-8 regulated-asset
detection from stellar.toml (`regulated`/`approval_server`/
`approval_criteria`, strict types) verdicts RISKY
`sep8_approval_required` and sends nothing to the approval server;
`checkSep41Allowance` read-only. Also fixes an `isMuxedAddress`
raw-length bug that rejected every valid M... address. Not
published to npm yet (npm serves v2.1.0).

## v2.1.4

Tech-hardening release (568 declared tests; 597 in the runner total
including subtests): property-based invariants (5,276 generated
evaluations), Horizon resilience scenarios (all fail-closed), SEP
coverage matrix + fail-closed SEP-7 pay-URI parser
(`stellar-gatecheck/sep7`), and three bug fixes the new tests found
(thrown fee read downgrading recipient-only verdicts, truncated
full-envelope Horizon records marked malformed — records without
`account_id` keep legacy/mock tolerance — and split-payment repair
withheld when the tranche cap would underpay). Not published to npm
yet (npm serves v2.1.0).

## v2.1.3

Scorecard-hardening release (519 declared tests at that release): ClusterFuzzLite fuzz
target for parser surfaces, SLSA-signed release workflow,
soroban-sdk 26 (both Rust Dependabot alerts cleared), tighter
branch protection. No verdict-behaviour change. Not published to
npm yet (npm serves v2.1.0).

## v2.1.2

Gap-fix release (518-test state on master): signer/threshold readiness in the
verdict, sequential batch chain-state simulation, provider format
strictness, impossible-ledger-state detection, input-type and
fee/reserve edges; held-out #5 202 rows exact 96.0% hash-locked
before the fixes (held-out #4 blind exact 73.4% exposed the gaps).
Not published to npm yet (npm serves v2.1.0). Gates unchanged:
A–E conditional, F Adoption not ready.

## v2.1.1

Accuracy-fix release (501-test state): clawback trustline-only, muxed
source decoded to the base account, self-payment netting + batch
fee-pool aggregation (minimum fee certain, p90 estimate aggregate
RISKY); held-out #3 208 rows exact 93.8% hash-locked before the
fixes. Not published to npm yet (npm serves v2.1.0). Gates
unchanged: A–E conditional, F Adoption not ready.

## v2.1.0

Rename release (495-test state): product/repo/package/MCP tools/env vars
renamed to Stellar Gatecheck to avoid a namesake collision; no
behaviour change. Gates unchanged: A–E conditional, F Adoption not
ready.

## v2.0.3

CLI XDR fix release (495-test state; v2.0.2 tag carried 494): `check
--repair --xdr --json` (and batch) now attach the unsigned XDR to each
repair step in the JSON payload — previously it was only built while
printing text, so JSON integrations lost the signing material.
Exclusive-alternative material stays withheld in every surface;
`--xdr` implies `--repair` instead of being silently dropped. Gates
unchanged: A–E conditional, F Adoption not ready.

## v2.0.2

Evaluation-fix release (494-test state; v2.0.1 tag carried 479): approval
handoff validates TOTAL outflow against the approved amount (explicit
`approvedTotalAmount` only, never derived), exclusive repair
alternatives cannot be issued alongside primary material, claimable
claimant / createAccount / sponsored co-signer / replace-issuer
handoff paths validate against digest-bound params (legacy proposals
without params fail closed), SDP verdicts bind to their row and must
be fresh with a hashed, expiring manifest and filtered-payable-only
allowance, REST concurrency slot is held until the handler finishes
(not released by the 504), complete MIT LICENSE text, TypeScript
typecheck (pinned 5.9.3) in CI. Self-approval remains a host boundary:
the module binds approval to the proposal digest, it does not prove a
human approved. Gates unchanged: A–E conditional, F Adoption not
ready (pilot zero, npm not published, no external audit).

## v2.0.1

Version-alignment release: master, tag, GitHub Release, and package
metadata aligned at the 479-test state (docs-sync guard tests +
documentation/demo sync from after v2.0.0; no product-code change).
Gates unchanged: A–E conditional, F Adoption not ready.

## v2.0.0

Approval tamper + security regression suite (18 tests) added; malformed
or reforged proposals, circular receipts, and hostile getters in
redaction/guardian fail closed instead of throwing or passing. Benchmark
evidence is verifiable offline (`npm run verify:benchmarks`). Scoped npm
name integrated, not published. Self-audit only; no external audit.

## v1.0.0-rc.8

Path quotes are advisory only (slippage bound + TTL, fail-closed
UNKNOWN, never an execution guarantee). MCP `receipt_anchor_status`
is read-only against a host-configured contract; handoff anchor info
never triggers anchoring or signing. SEP-41 transfer/admin checks are
simulation-only and unsigned; testnet ground truth does not imply
mainnet safety.

## v1.0.0-rc.7

Receipt Anchor contract stores only receipt digests + verdict codes;
first anchor wins so records cannot be re-dated. `src/anchor.js` never
signs (unsigned XDR only) and verification is fail-closed UNKNOWN.
SEP-41/SAC verification is simulation-only, unsigned, fail-closed
UNKNOWN on any evidence gap, and never emits a safety label.

## v1.0.0-rc.6

Dynamic issuer verification fetches issuer-controlled
`stellar.toml` only through the anti-SSRF guard (bare DNS
home_domain, https public host, redirects refused, 100 KiB cap,
strict parser); every failure is UNKNOWN fail-closed and
`safetyLabel` stays null — identity verified is not "safe".
Cross-call spending reservations bind MCP policy daily limits
across separate propose calls (atomic store, fail-closed on
corrupt/unreadable store); no MCP tool can loosen limits or
release/commit reservations.

## v1.0.0-rc.5

MCP signing-handoff argument validation no longer refuses the
digest-bound `proposal.provenance.provider` data-source label
("horizon"|"rpc") that `createProposal` embeds in every proposal —
the exemption is exact-path + exact-enum in the guardian reserved-key
scan, so a `provider` knob anywhere else (or any other value there)
is still refused as host-only. Regression coverage includes a real
MCP propose → approval → handoff round-trip
(`test/rc5-handoff.test.mjs`).

## v1.0.0-rc.4

Outbound webhooks are opt-in and host-only (`src/webhooks.js`): no MCP
tool or REST route can trigger one, and the model/agent never supplies
the URL, secret, or retry policy. Delivery is https-only to
public-unicast addresses (every DNS answer validated, connection
pinned to the validated IP with hostname TLS verification, redirects
never followed), payloads are HMAC-SHA256-signed with a per-attempt
timestamp (receivers must verify signature + timestamp freshness and
dedupe on the event id), retries are bounded (hard cap 5), and the
secret never appears in results, errors, or logs. There is no
persistent outbox; hosts queue durably themselves. The MCP server can
enforce a host agent-risk policy server-side
(`GATECHECK_POLICY_PATH`): `DENY` refuses before any ledger read,
`REQUIRE_APPROVAL` refuses direct unsigned-XDR repair, batch spend
accumulates intra-batch, and unreadable policy/state fails closed;
policy knobs in tool arguments are refused. Anomaly scan output is a
labelled-assumption heuristic, not a probability; fee advice is
advisory (the wallet owns the final fee); signer readiness fails
closed to `unknown` and never verifies key possession. Provider list
reads report pagination truncation explicitly, cached 404s carry
provenance, Horizon/RPC errors share one taxonomy, SAC derivation
needs an injected SDK (SEP-41 on-chain unverified), and SEP-2
federation results are the domain server's claim, not on-chain proof.
Still not production-ready as a hosted service, not published to npm,
pilot: none, CI live on GitHub Actions; see `docs/quality-gates.md`.
## v1.0.0-rc.2

Signing handoff validates every handed-off XDR (unsigned, operation
allowlist, destination/amount/asset against the approved payment) even
when no XDR digest was bound, and requires the fresh gatecheck to be
digest-bound to the proposal payment. Verdict inputs redact
apiKey/token/authorization/mnemonic material and label memo content
untrusted. REST bounds concurrency and rate-limits GET routes; the MCP
tool queue bounds pending calls. Provider failover is opt-in only and
sticky per cooldown so one verdict never mixes two providers'
snapshots. Still not production-ready as a hosted service; see
`docs/quality-gates.md`.

## v1.0.0-rc.1 release candidate

Agent risk policies fail closed and cannot be loosened via MCP tool arguments (reserved parameters); observability redaction cannot be disabled and never logs secrets/memos/full addresses by default. Host identity, daily-spend state truth, and serialization remain host responsibilities. Not production-ready as a hosted service; see `docs/quality-gates.md`.

## v0.9.3 dependency security patch

`npm audit` is blocked by registry policy in the build environment
(403 `policy_denied`), so dependencies were checked manually against
public advisory databases: transitive `axios` 1.20.0 (pinned by
`@stellar/stellar-sdk` 17.5.0) is in the affected range of 16
advisories (7 High / 8 Medium / 1 Low, fixes from 1.21.0). v0.9.3
pins `axios` to **1.22.0** via `overrides` in `package.json`
(lockfile verified: `axios@1.22.0 overridden`); other checked
packages were clean at installed versions. Manual checking is not a
full substitute for `npm audit`; re-run it from an unrestricted
network/CI. Tag `v0.9.2` preserved.

## v0.9.2 verdict/provider hardening

See the addendum in `docs/security-v091.md` (H1–H5, M1–M6 fixed with regressions in `test/v092-hardening.test.mjs`).

## v0.9.1 independent hardening audit

Phase 0–10 audit of v0.9.0 with confirmed findings, fixes, regression
tests, remaining risks and a production-readiness checklist:
`docs/security-v091.md`. Self-audit by the project agent, not an
external audit; no absolute-security or production-ready claim.
