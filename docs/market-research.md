# Market Research — Stellar Pre-Flight

*Researched 16 December 2026. Sources are official Stellar/SDF
documentation, public GitHub, and named ecosystem reports. Every claim below
is labelled **[Verified fact]** (sourced), **[Measured here]** (this repo's
own reproducible measurement), or **[Inference]** (our reasoning, not
evidence). No customers, adoption figures, market sizes, or testimonials are
claimed for Stellar Pre-Flight: none exist yet that we can verify.*

## Executive summary

- **[Verified fact]** Stellar's payment model makes recipient readiness a
  precondition, not a detail: a non-XLM payment fails if the destination has
  no trustline for the exact `CODE:ISSUER` (`op_no_trust`), insufficient
  trustline limit headroom (`op_line_full`), no account
  (`op_no_destination`), or no issuer authorization (`op_not_authorized`).
  [Payment result codes](https://developers.stellar.org/docs/data/apis/horizon/api-reference/errors/result-codes/operation-specific/payment),
  [List of operations](https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations)
- **[Verified fact]** The flagship bulk-payment product, the Stellar
  Disbursement Platform (SDP), documents these failures as a *post-send*
  troubleshooting flow: diagnose the Horizon operation code, ask the
  receiver to fix their account, then press **Retry**.
  [SDP troubleshooting](https://developers.stellar.org/docs/platforms/stellar-disbursement-platform/admin-guide/troubleshooting),
  [Retry Payments API](https://developers.stellar.org/docs/platforms/stellar-disbursement-platform/api-reference/retry-payments)
- **[Verified fact]** Demand for pre-send checking is documented in public,
  independent of this project: a batch-pay tool filed "Pre-flight Trustline
  Verification" because missing trustlines cause per-operation failures in a
  batch, asking for Horizon checks, highlighted rows, skip-or-claimable
  options ([issue](https://github.com/jahrulezfrancis/stellar-batch-pay/issues/283));
  an SCF submission describes pre-checking each recipient's USDC trustline
  because "one bad recipient fails the batch"
  ([SCF submission](https://communityfund.stellar.org/submissions/recnhuk2Ta1QzQKVq));
  and a separately funded "Stellar Preflight" Instawards project is building
  the same category (see competitor-comparison.md).
- **[Inference]** The unmet need is therefore not "another payment rail" but
  a *pre-send readiness + repair layer* that sits in front of existing
  executors (SDP, gateways, wallets, agents), is executor-agnostic, holds no
  keys, and turns a predicted failure into the minimum signer-labelled fix.
  Willingness to pay for this as a standalone product is **unproven**; the
  documented demand is for the capability inside payout/batch workflows.

## 1. Why Stellar payments fail in ways other chains' do not

**[Verified fact]** On Stellar an issued asset is identified by code *plus*
issuer; two assets called USDC from different issuers are unrelated, and an
account must opt in via a trustline before it can receive one. Each
trustline also raises the account's minimum XLM reserve.
[Trustlines guide](https://stellarscan.org/guides/trustlines-and-assets),
[USDC on Stellar](https://stellarscan.org/guides/usdc-on-stellar)

**[Measured here]** Horizon listed 584 issuers using the code `USDC` on
15 Dec 2026, with 113,590 trustlines on non-Circle USDC (README, reproducible
via Horizon `/assets?asset_code=USDC`). A payment to a look-alike issuer
*succeeds* — with the wrong asset — so no result code ever warns the sender.
SDF's own scam guidance names look-alike assets as a scam class.
[StellarScan USDC guide](https://stellarscan.org/guides/usdc-on-stellar)

**[Verified fact]** Pooled/custodial accounts (exchanges, anchors) attribute
deposits by memo; SEP-29 lets an account publish `config.memo_required` so
compliant clients refuse memo-less payments, but it is a client-side
convention, not protocol enforcement — a memo-less payment still lands and
becomes a manual support case.
[Fixing memo-less payments](https://STELlar.org/blog/developers/fixing-memo-less-payments),
[Memo guide](https://stellarscan.org/guides/stellar-memo)

**[Verified fact]** Claimable balances (CAP-0023) split sending from
receiving: the claimant still needs a trustline to claim, each claimant
locks one base reserve (0.5 XLM) from the sponsor, and SDF's docs recommend
including your own account as a claimant so the entry can be cleaned up.
[Claimable balances](http://stellardevelopmentfoundation-preview.mintlify.app/docs/build/guides/transactions/claimable-balances)

**[Measured here]** Of the 5,000 oldest mainnet claimable balances, 2,780
(55.6%) are provably dead — every predicate unsatisfiable at any future
ledger time, clawback disabled — locking 1,889.5 XLM of sponsor reserve
(`data/claimable-scan.json`, `npm run scan-claimable`). Honest context from
the README: these are dominated by old airdrop tokens of small value; this
proves stranded reserve is real and measurable, not that it is a large
market. The 1,000 newest entries (837 claimable now, 0 dead) show the
mechanism is still actively used, so new stranded entries are still being
created by construction whenever predicates expire unclaimed.

### Failure taxonomy (all documented result codes)

| Failure | Code | When it surfaces today | Pre-send detectable? |
|---|---|---|---|
| No trustline | `op_no_trust` | After submission / SDP Retry flow | Yes — account read |
| Trustline limit headroom | `op_line_full` | After submission | Yes — limit − balance − buying liabilities |
| Account does not exist | `op_no_destination` | After submission | Yes — account read |
| Issuer has not authorized trustline | `op_not_authorized` | After submission | Yes — trustline flags |
| Sender underfunded / no trust / unauthorized | `op_underfunded`, `op_src_no_trust`, `op_src_not_authorized` | After submission | Yes — sender read |
| Memo required, none supplied | *(no code — funds arrive uncredited)* | Support ticket | Yes — SEP-29 data entry |
| Look-alike issuer | *(no code — wrong asset delivered)* | Recipient complaint, if ever | Yes — known-issuer registry |
| Clawback-enabled trustline | *(no code — succeeds, reversible by issuer)* | Later clawback | Yes — issuer + trustline flags |
| Expired claimable predicate | `op_cannot_claim` at claim time | Claim attempt, possibly years later | Yes — predicate evaluation over future time |

Sources: [payment result codes](https://developers.stellar.org/docs/data/apis/horizon/api-reference/errors/result-codes/operation-specific/payment),
[SDP troubleshooting](https://developers.stellar.org/docs/platforms/stellar-disbursement-platform/admin-guide/troubleshooting),
[claimable balances](http://stellardevelopmentfoundation-preview.mintlify.app/docs/build/guides/transactions/claimable-balances).
The last three rows are the ones no executor retry can fix, because the
transaction either succeeded or the window closed. **[Inference]** That is
where a pre-flight layer adds value that retry logic structurally cannot.

## 2. Ecosystem map

### 2.1 Stellar Disbursement Platform (SDP) — bulk disbursement

- **[Verified fact]** SDP is SDF's open-source tool for organizations to make
  bulk payments (humanitarian aid, global payroll, government transfers,
  enterprise remittances), with CSV instruction upload (columns are a subset
  of `phone,email,id,amount,verification,paymentID,walletAddress`),
  recipient registration invitations, and a dashboard/API.
  [SDP introduction](https://developers.stellar.org/docs/platforms/stellar-disbursement-platform),
  [Admin guide overview](https://developers.stellar.org/docs/platforms/stellar-disbursement-platform/admin-guide/overview),
  [Upload instructions](https://developers.stellar.org/docs/platforms/stellar-disbursement-platform/api-reference/upload-disbursement-instructions),
  [Backend repo](https://github.com/stellar/stellar-disbursement-platform-backend)
- **[Verified fact]** Reported scale: Q3 2026 disbursements totalled
  $4.5M across 13,484 payments (GIZ $2.3M of it), up from $0.7M / 2,079 in
  Q2 ([Blockworks token holder report Q3 2026](https://app.blockworks.com/report/stellar-token-holder-report-q3-2026));
  lifetime disbursements passed $10M in late 2025, split roughly $4.8M cash
  assistance / $5.9M payroll
  ([State of Stellar Q4 2025](https://app.blockworks.com/report-pdf/047f95e2094b6b451b46f720569bb00ccf477d8c.pdf)).
  These are SDP's numbers, cited as ecosystem context — not Pre-Flight's
  market size, and no TAM is derived from them here.
- **[Verified fact]** SDP's documented failure handling is reactive:
  `FAILED` payments "can be retried"; troubleshooting walks the operator
  through reading the operation code, having the receiver add a trustline,
  then pressing Retry. CSV validation checks instruction format and
  duplicate contacts, not on-chain recipient readiness.
  [Payments UI](https://developers.stellar.org/docs/platforms/stellar-disbursement-platform/admin-guide/user-interface/payments),
  [Troubleshooting](https://developers.stellar.org/docs/platforms/stellar-disbursement-platform/admin-guide/troubleshooting),
  [validators package](https://pkg.go.dev/github.com/stellar/stellar-disbursement-platform-backend/internal/serve/validators)
- **[Inference]** SDP operators are the clearest beachhead: they already run
  recurring batches to recipients who may be first-time wallet users, and
  every failed row is manual operator work plus a delayed beneficiary.
  Pre-Flight's SDP gate example (`examples/sdp-gate.mjs`) is an adapter
  sketch, explicitly not an official SDF plugin.

### 2.2 Payment infrastructure & gateways

- **[Verified fact]** SDF markets Stellar for global payroll/disbursements
  with bulk stablecoin payments via API, recipient registration and
  compliance controls, and cites 17 stablecoins across 9+ fiat currencies
  processing ~95.9M transactions monthly (Allium data through Feb 2026, as
  presented by SDF). [Payroll and disbursements](https://stellar.org/solutions/payroll-and-disbursements)
- **[Verified fact]** Independent payout/batch builders are re-implementing
  recipient checks inside their own products (Batch-Pay issue, Fystack SCF
  submission, Kinlock architecture doc — links in §1 and
  competitor-comparison.md). **[Inference]** Repeated in-house
  re-implementation is the classic signal for a shared library/API layer;
  it is also the main competitive risk, because the feature can be absorbed
  by each platform (see competitor-comparison.md).
- **[Inference]** Gateways that accept a destination address from their own
  customers (merchant payouts, creator payouts, marketplace settlements)
  inherit recipient-readiness failures they did not cause. A check API with
  a repair manifest lets them push the fix to the right signer instead of
  absorbing support cost. No gateway customer is claimed.

### 2.3 Anchors (on/off-ramps)

- **[Verified fact]** Anchors bridge Stellar assets and traditional rails,
  discovered via SEP-1 `stellar.toml`, authenticated via SEP-10, with SEP-6
  (programmatic) / SEP-24 (hosted) deposit-withdrawal and SEP-31
  cross-border payments; the Anchor Platform implements SEP-1/6/10/12/24
  and SEP-31 receive.
  [Anchors overview](https://developers.stellar.org/docs/learn/fundamentals/anchors),
  [Anchor Platform](https://developers.stellar.org/docs/platforms/anchor-platform),
  [SEP list](https://developers.stellar.org/docs/learn/fundamentals/stellar-ecosystem-proposals)
- **[Verified fact]** Anchor deposit flows are exactly the pooled-account +
  memo pattern SEP-29 addresses, and an anchor paying out to a user wallet
  faces the same `op_no_trust`/`op_line_full` surface as any sender.
  [Memo-less payments](https://STELlar.org/blog/developers/fixing-memo-less-payments)
- **[Inference]** Anchors are a secondary segment: their flows are already
  SEP-mediated and interactive (the wallet is present), which catches some
  errors in-flow. The residual gap is bulk/treasury payouts from anchor
  operational accounts and deposit-address memo safety for their senders.

### 2.4 Wallets

- **[Verified fact]** LOBSTR and Varial (formerly Freighter, renamed
  29 Oct 2026) integrate Blockaid transaction screening that flags malicious
  transactions/tokens before signing.
  [Blockaid launch summary](https://lumenloop.com/knowledge/blockaid-launched-stellar-wallet-security-lobstr-freighter-AaJwgEyqfoC35qA0Wn6QiA),
  [Varial guide](https://whalehub.io/blog/freighter-wallet-guide)
- **[Inference]** Wallet screening is single-transaction, in-wallet, and
  scam-oriented. It does not check a 500-row CSV before a disbursement run,
  does not aggregate trustline capacity across rows to one destination, and
  does not produce a repair manifest grouped by signer. Wallets are a
  distribution/integration channel for Pre-Flight verdicts (SEP-7 handoff),
  not the primary buyer.

### 2.5 Enterprise disbursement, payroll, NGOs

- **[Verified fact]** The named production uses of SDP are humanitarian aid
  (UNHCR Ukraine since Dec 2022; GIZ; UNDP; WFP among partners reported),
  payroll, and enterprise remittances.
  [SDP bulk payments](https://stellar.org/blog/developers/explore-the-open-source-solution-for-bulk-payments-the-stellar-disbursement-platform),
  [Q3 2025 report](https://cdn.sanity.io/files/e2r40yh6/production-i18n/e4e3f596c54de116b1fc8ae73420362147cd2228.pdf),
  [State of Stellar Q1 2026](https://app.blockworks.com/report/state-of-stellar-q1-2026)
- **[Inference]** These operators share three traits that matter here:
  recurring batches (the same recipients monthly), recipients with low
  wallet literacy or churned accounts, and audit obligations (a verdict
  receipt digest is evidence of what was checked before funds moved).
  Recurrence is what makes pre-flight compound: a recipient fixed once
  stays fixed for later runs, and a check that runs every cycle catches
  drift (closed trustlines, lowered limits, frozen authorization).

### 2.6 Developer ecosystem

- **[Verified fact]** SDF ships Stellar Lab (build/simulate/sign/submit,
  XDR tools, Horizon+RPC explorers), SDKs, Scaffold Stellar, Raven MCP and
  Stellar Skills for AI-assisted development; SCF public-goods awards fund
  shared tooling (SDKs, explorers, security tooling) — Q4 2026 approved 23
  proposals worth $581,100.
  [Stellar Lab docs](https://developers.stellar.org/docs/tools/lab),
  [Ecosystem resources](https://github.com/stellar/ecosystem-resources/blob/HEAD/README.md),
  [SCF Q4 2026 results](https://lumenloop.com/news/scf-q4-2026-public-goods-award-results)
- **[Inference]** The ecosystem funds public-goods tooling that nobody
  sells. **[Inference]** That makes grant/public-goods funding a more
  credible near-term sustainability path for Pre-Flight than SaaS fees,
  until a platform integrator pays for embedding. This is a funding
  hypothesis, not a commitment from any funder.

### 2.7 AI-agent payments

- **[Verified fact]** x402 and MPP agent-payment protocols are live on
  Stellar mainnet (April 2026): x402 settles per HTTP request via signed
  Soroban authorization entries through a facilitator; MPP adds sessions/
  channels. A classic `G…` account still needs a USDC trustline before it
  can hold USDC in these flows.
  [Agentic payments live](https://developers.stellar.org/meetings/2026/04/16),
  [x402 on Stellar](https://developers.stellar.org/docs/build/agentic-payments/x402),
  [MPP on Stellar](https://developers.stellar.org/docs/build/agentic-payments/mpp),
  [x402 seller/agent guide](https://developers.stellar.org/docs/build/agentic-payments/x402/seller-and-agent-guide)
- **[Verified fact]** Adjacent agent-safety tooling already checks payout
  trustlines: x402-doctor's `stellar-payout-trustline` check flags a payout
  account that was never funded or lacks an authorized Circle-USDC
  trustline, "every payment fails".
  [x402-doctor](https://github.com/Fizzl13/x402-doctor)
- **[Inference]** Agents amplify both sides of the problem: they pay at
  machine speed without a human reading result codes, and they need a
  machine-readable GO/NO-GO plus a human-approval gate before signing.
  Pre-Flight's MCP tools and propose→approve→handoff flow target exactly
  that seam. Agent-payment volume on Stellar is **not** quantified here;
  no figure was verified.

## 3. Problems that remain inadequately solved

1. **Pre-send batch readiness.** **[Verified fact]** SDP validates CSV
   format; failure discovery is post-send + manual Retry (sources §2.1).
   **[Inference]** No public, no-account, executor-agnostic batch
   recipient check with aggregate capacity accounting was found in this
   research; each platform that needs one builds its own (Batch-Pay,
   Fystack, Kinlock examples).
2. **Repair, not just diagnosis.** **[Verified fact]** Troubleshooting docs
   tell the operator the receiver "must add a trustline" and then retry —
   the fix is coordinated out-of-band. **[Inference]** Nobody found
   produces signer-labelled unsigned XDR for each fix (recipient
   changeTrust, issuer authorize, sponsored create, claimable fallback,
   fee-bump) grouped across a batch with dedupe.
3. **Silent-success failures.** Memo-less pooled deposits and look-alike
   issuers produce no error code (§1). Retry logic cannot catch them;
   only pre-send checks can. **[Inference]**
4. **Aggregate batch effects.** **[Inference]** Rows to one destination
   share trustline capacity and rows from one sender share spendable
   balance; per-row checks in isolation over-promise GO. This is arithmetic,
   not sourced market data — the README documents the aggregation.
5. **Stranded claimable balances.** **[Measured here]** 55.6% of the oldest
   5,000 are provably dead, locking 1,889.5 XLM reserve; predicate expiry
   is decidable exactly, yet no audit tool was found in this research.
6. **Agent payment gating.** **[Verified fact]** x402/MPP settle fast and
   programmatically (§2.7); **[Inference]** a pre-signing readiness +
   human-approval receipt is not part of either protocol's documented flow.

## 4. What this research does not establish

- No willingness-to-pay evidence for a standalone Pre-Flight product.
- No market-size (TAM/SAM/SOM) estimate: SDP volumes are cited as context,
  and extrapolating a serviceable market from them would be invention.
- No claim that Pre-Flight has users, integrators, or revenue.
- Full Orbit competitor field is incomplete: submissions were still open
  (14–29 Dec 2026) when this was written; see competitor-comparison.md.

## Sources

- SDP: [introduction](https://developers.stellar.org/docs/platforms/stellar-disbursement-platform) ·
  [overview](https://developers.stellar.org/docs/platforms/stellar-disbursement-platform/admin-guide/overview) ·
  [troubleshooting](https://developers.stellar.org/docs/platforms/stellar-disbursement-platform/admin-guide/troubleshooting) ·
  [payments UI](https://developers.stellar.org/docs/platforms/stellar-disbursement-platform/admin-guide/user-interface/payments) ·
  [retry API](https://developers.stellar.org/docs/platforms/stellar-disbursement-platform/api-reference/retry-payments) ·
  [upload instructions](https://developers.stellar.org/docs/platforms/stellar-disbursement-platform/api-reference/upload-disbursement-instructions) ·
  [backend repo](https://github.com/stellar/stellar-disbursement-platform-backend)
- Protocol/docs: [payment result codes](https://developers.stellar.org/docs/data/apis/horizon/api-reference/errors/result-codes/operation-specific/payment) ·
  [operations](https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations) ·
  [anchors](https://developers.stellar.org/docs/learn/fundamentals/anchors) ·
  [Anchor Platform](https://developers.stellar.org/docs/platforms/anchor-platform) ·
  [SEPs](https://developers.stellar.org/docs/learn/fundamentals/stellar-ecosystem-proposals) ·
  [claimable balances](http://stellardevelopmentfoundation-preview.mintlify.app/docs/build/guides/transactions/claimable-balances) ·
  [memo-less payments](https://STELlar.org/blog/developers/fixing-memo-less-payments) ·
  [Stellar Lab](https://developers.stellar.org/docs/tools/lab)
- Ecosystem reports: [Blockworks Q3 2026](https://app.blockworks.com/report/stellar-token-holder-report-q3-2026) ·
  [State of Stellar Q4 2025](https://app.blockworks.com/report-pdf/047f95e2094b6b451b46f720569bb00ccf477d8c.pdf) ·
  [State of Stellar Q1 2026](https://app.blockworks.com/report/state-of-stellar-q1-2026) ·
  [payroll/disbursements](https://stellar.org/solutions/payroll-and-disbursements)
- Demand signals: [Batch-Pay issue #283](https://github.com/jahrulezfrancis/stellar-batch-pay/issues/283) ·
  [Fystack SCF submission](https://communityfund.stellar.org/submissions/recnhuk2Ta1QzQKVq) ·
  [x402-doctor](https://github.com/Fizzl13/x402-doctor)
- Agent payments: [x402](https://developers.stellar.org/docs/build/agentic-payments/x402) ·
  [MPP](https://developers.stellar.org/docs/build/agentic-payments/mpp) ·
  [mainnet launch](https://developers.stellar.org/meetings/2026/04/16)
