# Market Validation Improvement Report — Stellar Gatecheck

> **Update 2026-12-23 — parts below are superseded.** Current status:
> npm `stellar-gatecheck@2.1.7` published 2026-12-17 (maintainer
> mzul7734) and the v2.1.7 demo video uploaded 2026-12-21
> (https://youtu.be/Q1wrjvLM3ss), so every "npm publish / demo video
> remain planned" statement below describes 2026-12-16, not today.
> Primary user is now locked for all judge surfaces: builders of AI agents that pay on Stellar (x402/MPP-style flows);
> disbursement/batch operators are the explicit second user — the
> segment ordering in item 3 below (SDP operators first) is superseded
> for positioning, kept as the 2026-12-16 research record. Pain
> evidence (SDP PR #1002, 2026-12-20 scan 210/1,615 = 13.0%, the
> 2,674.81 USDC case) and the 12/12 testnet repair closed loop are on
> the README judge block and in CLAIMS.md. Adoption status is stated
> once on those surfaces.

Date: 16 December 2026. Baseline assessment given by the project owner: **5/10**.
This report separates what is now **implemented and verified** from what is
**planned and not yet evidenced**. No customers, interviews, pilots,
testimonials, partnerships, or adoption statistics are claimed, because none
have happened yet.

## Implemented and verified in this upgrade

1. **Market research** ([market-research.md](market-research.md)) — SDP,
   anchors, wallets, gateways, payroll/NGO disbursement, developer ecosystem,
   AI-agent payments, from official SDF documentation and public GitHub.
   Every claim labelled verified fact / measured here / inference.
   Key finding: demand is proven for gatecheck capability *inside* payout
   workflows (SDP's manual Retry loop, Batch-Pay issue #283, Fystack and
   Kinlock building pre-checks in-house, a paid x402 trustline check) — not
   yet for a standalone paid product. Willingness to pay is unproven in every
   segment.
2. **Competitor comparison** ([competitor-comparison.md](competitor-comparison.md))
   — SDP validation+Retry, LOBSTR/Varial+Blockaid, explorers, Stellar Lab,
   Anchor Platform, and the closest namesake, the Instawards-funded
   "Stellar Preflight" (SAC/SEP-41 coverage ahead of this repo; repair-plan
   XDR per signer, batch capacity aggregation, claimable audit,
   receipt/provenance and MCP approval flow ahead here). The name collision
   is stated openly.
3. **Target customer analysis** ([target-customers.md](target-customers.md)) —
   prioritised: SDP NGO/payroll operators, payroll/gateway platforms,
   x402/MPP agent builders, DAO/grant treasuries, anchors/exchanges, wallets
   as channel. Includes four tests that would prove or kill willingness to pay.
4. **Public benchmark** ([benchmark.md](benchmark.md),
   [../data/benchmark.json](../data/benchmark.json)) — 154 designed payment
   rows across trustline, balance, memo, authorization, issuer identity,
   reserve/fee, batch capacity, duplicates and input format. 128 labelled
   mock-Horizon rows + 26 real testnet rows with attempts, hashes and result
   codes (ground truth confirmed 26/26). Measured per tier (never
   combined across provenance/dates): mock accuracy **92.2%**, recall
   **100.0%**, FPR **16.7%** (re-run 17 Dec 2026 on v2.1.6; down from
   96.1%/98.5%/6.7% because the mock tier had not been re-measured
   since before the v2.1.2 fail-closed strictness); testnet accuracy **96.2%**, recall
   **94.4%**, FPR **0/8** (small n). Native SDK build-only baseline:
   mock 56.3% accuracy / 19.1% recall, testnet 42.3% / 16.7%. Classic
   payments have no Horizon dry-run endpoint and Soroban
   `simulateTransaction` rejects payment operations (recorded in the
   data); current SDK docs do document an advisory
   `rpc.preflightPayment`, not exported by SDK 17.5.0 at audit time,
   so it is not yet in the baseline (see `docs/benchmark.md`).
   Misses are published, not
   hidden. Hash-locked held-out sets the rules were not tuned on:
   #1 93 rows 90.3% (9 misses), #2 198 rows 89.9% (21 misses), and
   #3 208 rows exact 93.8% / binary 95.2% (13 misses, hash-locked
   before the v2.1.1 accuracy fixes);
   wild-account mainnet measurement 500 rows (GO 295 / RISKY 37 /
   WILL_FAIL 168, verdict mix not accuracy); SEP-41 transfer/admin
   testnet ground truth 23/23; `npm run verify:benchmarks` recomputes
   stored numbers offline (144 checks, 0 failures). The benchmark found three real product gaps — exact-duplicate
   payments unflagged, lowercase `usdc` look-alike bypass, non-native `XLM`
   asset — all three fixed with regression tests and the mock suite re-run.
5. **Cost calculator** — web + CLI + MCP; monthly volume, batch size,
   failure rate, cost per failure, recovery time, prevention rate →
   expected failures, operational loss, savings, time. Every assumption
   labelled; simulation, not customer results.
6. **Developer onboarding + integration guide**
   ([developer-onboarding.md](developer-onboarding.md),
   [integration-guide.md](integration-guide.md)) and examples for JS, TS,
   SDP gate, wallet handoff, payment gateway, CLI/CI-CD (example workflow),
   MCP agent approval loop.
7. **Pilot validation program** ([pilot-validation.md](pilot-validation.md)) —
   ethical workflow and templates; targets (10 interviews, 5 developer
   evaluations, 3 batch pilots, 2 SDK integrations, 1 documented pilot) are
   stated as a program with **zero completed today**. Analytics design is
   consent-only; no tracking is installed.
8. **Evidence dashboard** ([../evidence.html](../evidence.html)) — verified
   metrics only: ground truth 54/54, benchmark results, claimable scan
   (2,780/5,000 oldest entries provably stranded, 1,889.5 XLM locked,
   mostly low-value legacy airdrop assets), supported features, limitations,
   SDK compatibility, release history, security policy, reproduction commands.

## Planned, not yet evidenced

- Customer interviews, developer evaluations, pilots, external integrations:
  program and templates exist; **none completed**.
- npm publish (package ready, needs maintainer account) and demo
  video (script ready) remain planned. CI is live on GitHub Actions
  with a README badge (npm ci + typecheck + npm test +
  verify:benchmarks); that is engineering evidence, not adoption.
- Broader SAC/SEP-41 asset coverage wired into verdicts (today: minimal opt-in verification + testnet transfer/admin ground truth), where the namesake competitor is ahead.
- Any pricing or willingness-to-pay evidence.

## Honest score movement

Evidence quality moved from assertion to reproducible measurement: a public
benchmark with published misses, sourced market research, and an evidence
dashboard that only shows verified numbers. Market demand itself did not
move — it remains **proven as a feature inside payout workflows, unproven as
a standalone paid product**, with absorption risk by SDP/platform vendors
stated explicitly. The next score increase can only come from the pilot
program producing real external usage, not from more features.
