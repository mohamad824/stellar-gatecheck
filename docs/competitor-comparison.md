# Competitor Comparison — Stellar Gatecheck

*Researched 16 December 2026; judge-surface update 23 December 2026
(`rpc.preflightPayment` + spending-cap/Stellar Agent Guard rows added,
SEP-41 wording corrected to the current minimal opt-in state).
[Verified fact] = sourced below;
[Inference] = our assessment. This comparison is deliberately honest about
where alternatives are stronger. "Competitor" includes substitutes:
platforms that absorb the check, wallets that screen, and tools a developer
would reach for instead.*

## Summary table

| Alternative | What it does | Batch pre-send check | Repair plan / unsigned XDR | Silent-failure checks (memo, look-alike) | Claimable audit | Agent/MCP surface | Where it beats Gatecheck |
|---|---|---|---|---|---|---|---|
| **Stellar Gatecheck (this repo)** | Executor-agnostic readiness verdicts + repair + claimable audit, no keys | Yes, with aggregate capacity | Yes, 8 repair kinds, signer-grouped manifest | Yes (SEP-29, known-issuer registry) | Yes, exact predicate evaluation | Yes, MCP + approval flow | — |
| SDP validation + Retry | CSV format validation; post-send failure states + manual retry | No (format only) | No | No | No | No | It actually executes, registers recipients, is SDF-maintained production software |
| Stellar Preflight (Instawards, Türkiye) | Payment pre-check incl. SAC/SEP-41, federation, archived state; batch + npm SDK in progress | Planned/adding (per Oct 2026 report) | Not reported | Not reported | Not reported | Not reported | Broader asset coverage (SAC/SEP-41), federation addresses, grant-funded, earlier start |
| LOBSTR / Varial + Blockaid | In-wallet transaction/token scam screening | No | No | Partial (malicious token warnings) | No | No | Distribution: already in the signing path of real users; threat intel |
| Explorers (Stellar Expert etc.) | Post-hoc account/asset/tx inspection | No | No | Partial (manual issuer inspection) | Manual only | No | Trusted, indexed history, directory labels |
| Stellar Lab | Build/simulate/sign/submit single transactions, XDR tools | No | Manual construction | No | No | No | Official, simulation for Soroban, full tx lifecycle |
| Anchor Platform | SEP-6/24/31 on/off-ramp server | N/A (interactive flows) | No | Memo handled in-flow | No | No | Production ramp infrastructure; Gatecheck is not a ramp |
| SDK `rpc.preflightPayment` | Official advisory single-payment preflight (documented; not exported by SDK 17.5.0 at 2026-12-16 audit) | Single payment only | No | Not reported | No | No | Official, simplest path for one payment; absorption channel if SDF extends it |
| Spending-cap guardrails, incl. Stellar Agent Guard | Cap agent authority: per-transaction + rolling limits, destination allowlists, human-approval thresholds, audit log (Agent Guard demo settled on testnet) | No (sender authority, not recipient readiness) | No | Memo only as audit binding, not SEP-29 readiness | No | Yes (agent-facing) | Enforceable in the signing path, in some designs on-chain; Gatecheck is advisory pre-sign and complements caps |
| In-house checks (Batch-Pay, Fystack, Kinlock, x402-doctor) | Each platform checks its own recipients | Within own product | Claimable conversion proposed (Batch-Pay) | Varies | No | x402-doctor: yes (paid API/MCP) | Zero integration cost for their own users; context-specific |

## 1. SDP validation + Retry — the incumbent workflow

- **[Verified fact]** SDP validates disbursement instruction CSVs (format,
  duplicate contacts) and manages payment states; `FAILED` payments can be
  retried via dashboard or `PATCH /payments/retry`. Troubleshooting for
  `op_no_trust` / `op_no_destination` / `op_underfunded` is: read the
  operation code, have the receiver fix their account, press Retry.
  [Upload instructions](https://developers.stellar.org/docs/platforms/stellar-disbursement-platform/api-reference/upload-disbursement-instructions),
  [Payments UI](https://developers.stellar.org/docs/platforms/stellar-disbursement-platform/admin-guide/user-interface/payments),
  [Troubleshooting](https://developers.stellar.org/docs/platforms/stellar-disbursement-platform/admin-guide/troubleshooting),
  [Retry API](https://developers.stellar.org/docs/platforms/stellar-disbursement-platform/api-reference/retry-payments),
  [validators](https://pkg.go.dev/github.com/stellar/stellar-disbursement-platform-backend/internal/serve/validators)
- **[Verified fact]** SDP is production software with reported volume
  ($4.5M / 13,484 payments in Q3 2026) and recipient registration flows
  Gatecheck does not attempt.
  [Blockworks Q3 2026](https://app.blockworks.com/report/stellar-token-holder-report-q3-2026),
  [Admin overview](https://developers.stellar.org/docs/platforms/stellar-disbursement-platform/admin-guide/overview)
- **[Inference]** Gatecheck is complementary, not a replacement: a gate
  before SDP approve/start. The honest risk is absorption — SDF could add
  readiness checks to SDP itself, at which point Gatecheck's value narrows
  to non-SDP executors, repair manifests, and the claimable audit. Our SDP
  adapter is an example, not an official plugin, and has no access to any
  production SDP instance (README).

## 2. Stellar Preflight (Instawards) — the direct namesake

- **[Verified fact]** A Türkiye Instawards project named "Stellar Preflight"
  was in its second month in October 2026 ($5,000/month Instawards):
  "Gatecheck checks whether a payment will succeed before it's sent. It
  supports XLM, classic assets, SAC, and SEP-41 tokens, and by the end of
  the first month it was validated across 21 live testnet scenarios. In the
  second month, it adds sender-side checks (post-reserve balance, trustline
  authorization, fees), federation addresses (name*domain), and archived
  Soroban state detection. The biggest addition is batch checking… The SDK
  is shipping on npm."
  [Rise In, October Instawards](https://www.risein.com/blog/15-projects-from-trkiye-received-75000-in-stellar-instawards-grants-in-october)
- **Honest comparison.** That project is ahead on asset coverage: SAC and
  SEP-41 tokens, federation addresses, archived Soroban state. Of
  those, this repo checks none fully today: federation is read-only
  resolution, archived state is not detected, and SEP-41/SAC coverage
  is minimal and opt-in (interface verification + transfer/admin
  testnet ground truth 23/23, not wired into core verdicts; see §9) —
  core verdicts cover classic assets + native XLM. It also
  has grant funding and a head start. This repo is ahead, on public
  evidence, on: repair plans with unsigned XDR per signer, batch aggregate
  capacity + deduped signer-grouped manifests, claimable-balance stranded
  audit, verdict receipts/provenance, and an MCP agent-approval flow;
  ground truth here is 54/54 seeded scenarios vs their reported 21 live
  testnet scenarios in month one (different scenario sets — not a
  like-for-like accuracy claim). **[Inference]** The category is validated
  by their funding; the name collision is real and differentiation must be
  on repair/audit/agent surface, not on the word "gatecheck".
- **[Inference]** If they ship batch + npm SDK as reported, "batch
  recipient check" alone stops being a differentiator within this
  hackathon's judging window.

## 3. LOBSTR / Varial / Blockaid — wallet screening

- **[Verified fact]** Blockaid launched on Stellar with LOBSTR and
  Freighter (now Varial) in October 2024: automatic transaction checks,
  dApp scanning, malicious airdrop-token warnings, no user configuration.
  [Blockaid launch](https://lumenloop.com/knowledge/blockaid-launched-stellar-wallet-security-lobstr-freighter-AaJwgEyqfoC35qA0Wn6QiA),
  [Varial guide](https://whalehub.io/blog/freighter-wallet-guide)
- **[Inference]** This is the strongest substitute for a *single* payment
  by a *wallet user*: it is already in the signing path and has threat
  intelligence Gatecheck does not. It does not address an operator's
  500-row CSV, aggregate capacity, repair coordination across signers, or
  claimable predicates. Gatecheck's RISKY look-alike flag is narrower
  (known-issuer registry, 19 codes) than Blockaid's screening and should
  not be marketed as anti-scam protection.

## 4. Explorers

- **[Verified fact]** Explorers and lookup tools expose account balances,
  trustlines, issuer flags and asset pages; StellarScan's guides document
  manually verifying issuer identity and memo requirements, and note 582
  assets using code `USDC` as of 14 Dec 2026 (this repo measured 584 on
  15 Dec — the count moves).
  [StellarScan](https://stellarscan.org/),
  [trustlines guide](https://stellarscan.org/guides/trustlines-and-assets),
  [USDC guide](https://stellarscan.org/guides/usdc-on-stellar)
- **[Inference]** An expert can answer any single Gatecheck question with
  an explorer + arithmetic. The product gap is batch automation, exact
  stroop capacity math, and a verdict/repair artifact — not data access.

## 5. Stellar Lab

- **[Verified fact]** Lab is SDF's free browser toolkit to build, simulate
  (Soroban), sign and submit transactions, inspect XDR, and call Horizon/
  RPC endpoints.
  [Lab docs](https://developers.stellar.org/docs/tools/lab),
  [Lab reference](https://lab.stellar.org/llms.txt)
- **[Inference]** Lab is where a developer manually constructs the repair
  transaction Gatecheck generates, and its Soroban simulation covers
  contract calls Gatecheck does not check. Lab has no batch CSV verdicts,
  no recipient-readiness semantics, and no repair planning; it is a
  complement (our unsigned XDR can be inspected/signed there).

## 6. Anchor Platform

- **[Verified fact]** The Anchor Platform implements SEP-1/6/10/12/24 and
  SEP-31 (receive) for building on/off-ramps, with business-server
  callbacks for KYC, rates and transaction status.
  [Anchor Platform](https://developers.stellar.org/docs/platforms/anchor-platform),
  [SEP-24 integration](https://developers.stellar.org/docs/platforms/anchor-platform/sep-guide/sep24/integration),
  [Anchors](https://developers.stellar.org/docs/learn/fundamentals/anchors)
- **[Inference]** Not a competitor for readiness checking; it solves ramp
  compliance/flows. Overlap is only at the payout edge (anchor treasury →
  user wallet), where Gatecheck could sit in front of the anchor's own
  disbursement account.

## 7. In-house and adjacent checks (the absorption risk)

- **[Verified fact]** Batch-Pay issue #283 (Apr 2026): batch system assumed
  trustlines exist, causing per-operation failures; requested Horizon
  gatecheck, highlighted rows, skip-or-claimable conversion.
  [Issue](https://github.com/jahrulezfrancis/stellar-batch-pay/issues/283)
- **[Verified fact]** Fystack's SCF submission: native batch payouts
  "pre-checks each recipient's USDC trustline (one bad recipient fails the
  batch) and retries failures."
  [SCF submission](https://communityfund.stellar.org/submissions/recnhuk2Ta1QzQKVq)
- **[Verified fact]** Kinlock's architecture specifies shared gatecheck
  checks (sender balance, payee payout account exists with authorized USDC
  trustline and sufficient limit).
  [Architecture doc](https://github.com/kinlock-org/kinlock-contracts/blob/HEAD/docs/ARCHITECTURE.md)
- **[Verified fact]** x402-doctor sells a paid pre-payment check including
  `stellar-payout-trustline` (unfunded or unauthorized-USDC-trustline
  payout account) via API/MCP.
  [Repo](https://github.com/Fizzl13/x402-doctor)
- **[Inference]** These prove demand and simultaneously cap the standalone
  market: platforms embed the check where the money already is. Gatecheck
  wins, if at all, as (a) the shared library they embed instead of
  re-implementing, (b) the repair/audit depth none of them report, and
  (c) the no-account public tool for operators whose executor has no check.

## 8. Full Orbit field (nearest participants)

- **[Verified fact]** Stellar Hacks: Full Orbit is an open-theme hackathon,
  $10,000 across the top ten, submissions 14–29 Dec 2026; the 2026 context
  includes agent payments (x402/MPP), new stablecoins, and Varial.
  [Full Orbit](https://www.risein.com/programs/stellar-hacks-full-orbit),
  [Hackathon Radar](https://www.hackathonradar.com/database/hackathon/stellar-hacks-full-orbit-2026)
- **[Verified fact — limited]** As of 16 Dec 2026, public search surfaced
  one adjacent Full Orbit build with a public repo: Stellar Policy Pay
  (passkey registration, fee-sponsored vault actions, CCTP funding) — a
  policy/vault payments product, not a recipient-readiness checker.
  [Repo](https://github.com/Stellar-Policy-Pay/frontend)
- **Honest limitation:** the DoraHacks BUIDL list was not verified in this
  research and submissions were still open; other readiness/agent-payment
  entries may exist or arrive before 29 Dec. No claim of being the only
  gatecheck entry is made. The Instawards namesake (§2) is the closest
  known product whether or not it enters Full Orbit.

## 9. Where Gatecheck is weaker (stated plainly)

- SAC/SEP-41 coverage is minimal and opt-in (interface verification +
  transfer/admin testnet ground truth 23/23, not wired into core
  verdicts; generic Wasm tokens mock-tested only), federation is
  read-only resolution (domain-server claim), and there is no
  archived-state detection — the Instawards namesake reports broader
  coverage of all three.
- No execution, custody, registration, KYC, or ramp — SDP/Anchor Platform
  territory, deliberately out of scope.
- No threat intelligence — Blockaid territory; RISKY is registry evidence,
  not a scam verdict.
- Public Horizon throughput varies (one measured 500-row run in
  27.31 s under a self-imposed 20 req/s pacing cap; an earlier run saw
  ~2.2 req/s) and very large unique-recipient batches can still be
  slow without a self-hosted Horizon/RPC migration (README
  limitations).
- Known-issuer registry covers 19 codes; unregistered codes get no
  look-alike verdict.
- No users, integrators, or revenue verified at time of writing.
