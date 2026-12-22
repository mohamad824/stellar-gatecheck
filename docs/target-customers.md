# Target Customers — Stellar Gatecheck

*Researched 16 December 2026. Segments are defined by workflow, not by
named companies: no customer, pilot, or testimonial is claimed for
Stellar Gatecheck. [Verified fact] = sourced; [Inference] = our reasoning.
Willingness to pay is labelled inference throughout and is unproven.*

> **Update 2026-12-23 — ordering superseded for positioning.** The
> primary user on every judge surface is now locked as builders of AI agents that pay on Stellar (x402/MPP-style flows);
> disbursement/batch operators are the explicit second user. The
> beachhead ordering below (SDP operators first, agent builders third)
> is the 2026-12-16 research record and no longer describes how the
> product is positioned; the per-segment workflow/problem analysis
> still stands as research.

## Beachhead logic

**[Inference]** Gatecheck is worth most where three conditions coincide:
(1) payments are **bulk and recurring** (the same recipient list runs
again), (2) recipients are **not controlled** by the sender (their
trustlines/limits drift between runs), and (3) a failed row costs
**operator time and beneficiary delay**, not just a retry click. That
points at disbursement operators first, payout platforms second, and
single-payment wallet users last (wallets already screen; see
competitor-comparison.md).

## Segment 1 — SDP operators (NGO / aid / payroll disbursement teams)

- **Workflow [Verified fact]:** fund distribution account → upload CSV
  (`phone,email,id,amount,verification,paymentID,walletAddress` subset) →
  invite first-time recipients to register a wallet → pay registered
  recipients → handle `FAILED` rows via troubleshooting + Retry.
  [Admin overview](https://developers.stellar.org/docs/platforms/stellar-disbursement-platform/admin-guide/overview),
  [Upload instructions](https://developers.stellar.org/docs/platforms/stellar-disbursement-platform/api-reference/upload-disbursement-instructions),
  [Troubleshooting](https://developers.stellar.org/docs/platforms/stellar-disbursement-platform/admin-guide/troubleshooting)
- **Problem [Verified fact]:** `op_no_trust`, `op_no_destination`,
  `op_underfunded` surface after submission; the documented fix is
  out-of-band receiver action plus manual Retry. Reported SDP scale
  ($4.5M / 13,484 payments, Q3 2026) means even a small failure rate is a
  recurring operator queue.
  [Blockworks Q3 2026](https://app.blockworks.com/report/stellar-token-holder-report-q3-2026)
- **Existing solutions:** SDP Retry; recipient registration (prevents some
  first-payment failures, not drift between runs); support tickets.
- **Gatecheck need [Inference]:** gate the batch before approve/start —
  per-row GO/RISKY/WILL FAIL against the distribution account + asset,
  `NEEDS_REGISTRATION` for rows without a wallet address, repair manifest
  grouped by signer, verdict receipt for audit. This repo's
  `examples/sdp-gate.mjs` sketches exactly this; it is not an official
  SDF plugin and wiring into SDP's approve flow is the operator's step.
- **Integration complexity [Inference]:** low as a sidecar CLI/API step
  before approval (CSV in, manifest out, no keys); medium as an in-SDP
  feature (requires SDF/operator engineering and upstream acceptance).
- **Willingness to pay [Inference — unproven]:** NGOs/aid programs are
  grant-funded and price-sensitive; the payer is more plausibly the
  platform/SDF public-goods budget than the field operator. No price is
  asserted.
- **Acquisition [Inference]:** open-source presence where SDP operators
  already look (SDP docs/community, SCF public-goods rounds), a runnable
  SDP-gate example, and failure-rate measurement help ("measure your own
  rate first" — the savings simulator's stated method) rather than ROI
  claims.

## Segment 2 — Payroll / contractor payout platforms & gateways

- **Workflow [Verified fact]:** SDF markets bulk stablecoin payroll via
  API with recipient registration and compliance controls; independent
  builders implement batch payouts with in-house trustline pre-checks
  (Fystack) or request them (Batch-Pay).
  [Payroll/disbursements](https://stellar.org/solutions/payroll-and-disbursements),
  [Fystack SCF](https://communityfund.stellar.org/submissions/recnhuk2Ta1QzQKVq),
  [Batch-Pay issue](https://github.com/jahrulezfrancis/stellar-batch-pay/issues/283)
- **Problem [Inference]:** recipient addresses come from customers/
  contractors, so readiness failures arrive as support load and late pay;
  one bad recipient can fail a multi-operation batch transaction.
- **Existing solutions:** in-house pre-checks of varying depth; retry
  queues; manual explorer inspection.
- **Gatecheck need [Inference]:** embeddable SDK/API check at payout-
  creation time (not just run time), aggregate capacity across the run,
  repair instructions the platform can show the contractor ("add this
  trustline / raise limit to X") with unsigned XDR for their wallet.
- **Integration complexity [Inference]:** low-medium — library import or
  HTTP call in the payout path; the hard part is UX for repair states
  (BLOCKED ON RECIPIENT is not GO) and re-check timing before signing.
- **Willingness to pay [Inference — unproven]:** platforms already spend
  engineering time re-implementing checks, which suggests the capability
  has internal value; whether they pay a third party vs build is exactly
  the unproven question. Plausible models are support/embedding or
  hosted-API fees; none is validated.
- **Acquisition [Inference]:** npm SDK + gateway middleware example
  (`examples/payment-gateway.mjs`), GitHub presence in batch-pay
  discussions, SCF/Instawards-style grants to fund the public layer.

## Segment 3 — DAO treasuries, grant programs, reward distributors

- **Workflow [Inference]:** recurring or one-off bulk distributions
  (grants, bounties, airdrops) to community wallets, often via claimable
  balances so recipients need not be ready at send time.
- **Problem [Verified fact + Measured here]:** claimable balances lock
  0.5 XLM reserve per claimant and claimants still need trustlines;
  55.6% of the oldest 5,000 mainnet entries are provably dead, locking
  1,889.5 XLM (`data/claimable-scan.json`).
  [Claimable balances](http://stellardevelopmentfoundation-preview.mintlify.app/docs/build/guides/transactions/claimable-balances)
- **Existing solutions:** manual explorer checks; including self as
  claimant (SDF-recommended) if remembered at creation time.
- **Gatecheck need [Inference]:** pre-send batch check to avoid
  claimable fallback where direct payment works; claimable audit +
  reclaim XDR for existing entries; predicate design check before
  creating new ones (recovery predicate for the sender).
- **Integration complexity [Inference]:** low — CLI/web audit by sponsor
  address, no keys; reclaim XDR signed in the treasury's existing wallet/
  multisig flow.
- **Willingness to pay [Inference — unproven]:** recovered reserve is
  small per entry (0.5 XLM/claimant); value is hygiene/audit, so this
  segment fits free-tool + grant funding better than fees.
- **Acquisition [Inference]:** publish the stranded-balance scan as a
  public report; treasuries self-serve the audit.

## Segment 4 — Anchors & exchanges (treasury/payout edge)

- **Workflow [Verified fact]:** SEP-6/24/31 ramp flows via Anchor
  Platform; pooled deposit accounts attributed by memo (SEP-29).
  [Anchor Platform](https://developers.stellar.org/docs/platforms/anchor-platform),
  [Anchors](https://developers.stellar.org/docs/learn/fundamentals/anchors),
  [Memo-less payments](https://STELlar.org/blog/developers/fixing-memo-less-payments)
- **Problem [Inference]:** interactive flows catch some errors in-session;
  residual exposure is bulk treasury payouts and senders depositing
  without memos to pooled accounts.
- **Existing solutions:** SEP-29 flag + compliant wallets; in-flow
  validation; support recovery for memo-less deposits.
- **Gatecheck need [Inference]:** pre-send check for operational payout
  batches; memo-required verification as a sender-side SDK call.
- **Integration complexity [Inference]:** medium — regulated operators
  require vendor/security review disproportionate to a small tool;
  realistic path is library embedding, not a hosted dependency.
- **Willingness to pay [Inference — unproven]:** anchors pay for
  compliance infrastructure, but no evidence they would pay for this
  slice separately.
- **Acquisition [Inference]:** SEP-ecosystem presence; not a beachhead.

## Segment 5 — AI-agent payment builders (x402 / MPP)

- **Workflow [Verified fact]:** agents pay per HTTP request (x402) or via
  sessions (MPP), live on Stellar mainnet since April 2026; classic
  accounts still need USDC trustlines; adjacent tooling already checks
  payout-account trustlines (x402-doctor).
  [x402](https://developers.stellar.org/docs/build/agentic-payments/x402),
  [MPP](https://developers.stellar.org/docs/build/agentic-payments/mpp),
  [Launch](https://developers.stellar.org/meetings/2026/04/16),
  [x402-doctor](https://github.com/Fizzl13/x402-doctor)
- **Problem [Inference]:** agents sign at machine speed; a readiness
  failure or wrong-issuer asset is discovered after settlement or not at
  all, and humans need an approval artifact bound to the exact proposal.
- **Existing solutions:** facilitator verify/settle; spend caps in agent
  frameworks; x402-doctor endpoint checks.
- **Gatecheck need [Inference]:** MCP `gatecheck_check`/`batch` before
  paying, propose→human-approval→signing-handoff with digest-bound
  receipts, repair plan instead of a bare failure code.
- **Integration complexity [Inference]:** low for MCP-native agent stacks
  (stdio server, no keys); the approval gate must be enforced by the host
  — Gatecheck proves approval matches the proposal, not who approved.
- **Willingness to pay [Inference — unproven]:** per-call micropayment
  pricing exists in this niche (x402-doctor charges per check), which
  proves a pricing *mechanism*, not demand for Gatecheck specifically.
- **Acquisition [Inference]:** MCP registries, agent-framework examples,
  x402/MPP builder communities.

## Segment 6 — Wallet & developer-tool integrators (channel, not buyer)

- **Workflow [Verified fact]:** wallets screen single transactions
  (Blockaid in LOBSTR/Varial); Lab builds/simulates single transactions.
  [Blockaid](https://lumenloop.com/knowledge/blockaid-launched-stellar-wallet-security-lobstr-freighter-AaJwgEyqfoC35qA0Wn6QiA),
  [Lab](https://developers.stellar.org/docs/tools/lab)
- **Need [Inference]:** a verdict/repair library behind a "check before
  you send" surface for bulk senders inside wallets; SEP-7 handoff keeps
  signing in the wallet.
- **Willingness to pay [Inference — unproven]:** treat as distribution;
  monetization, if any, follows Segments 1–2 embedding.

## Prioritization

| Priority | Segment | Why |
|---|---|---|
| 1 | SDP operators | Documented post-send failure workflow; recurring batches; adapter already sketched |
| 2 | Payroll/gateway platforms | Documented in-house re-implementation = embeddable-library opening |
| 3 | Agent builders | MCP surface ready; protocol momentum verified; volume unquantified |
| 4 | DAO/grant treasuries | Claimable audit is unique; value is hygiene, grant-funded fit |
| 5 | Anchors/exchanges | Real but regulated/slow; library path only |
| Channel | Wallets/dev tools | Distribution, not revenue |

## Validation plan (what would prove or kill willingness to pay)

**[Inference]** None of the following has happened yet; they are the tests,
stated so claims stay honest:

1. An SDP or gateway operator runs the gate on a real batch and reports
   their measured failure rate before/after (the savings simulator's
   inputs, measured not assumed).
2. A platform embeds the SDK instead of its in-house check, or states why
   not (absorption risk made concrete).
3. A funder (SCF public goods / Instawards-style) funds maintenance —
   evidence of public-goods value, not customer revenue.
4. Paid per-check usage via an agent-payment rail, if offered — evidence
   of transactional willingness to pay at micropayment scale.

Until one of these occurs, the correct statement is: **documented demand
for the capability inside payout workflows; standalone willingness to pay
unproven.**
