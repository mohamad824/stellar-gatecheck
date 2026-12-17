# Competitive Gap Analysis (16 Dec 2026)

Hard conclusion: Gatecheck is not a classic-payment simulator and its raw
ingredients are mostly native. Horizon supplies account/trustline/flag/
memo-required/fee state, the SDK builds XDR and guards SEP-29 at submit,
wallets sign and screen scams, SDP executes disbursements and retries.
The defensible value is composition: executor-agnostic batch verdicts
before signing + multi-signer repair plans + exact claimable audit +
receipt/provenance + agent/MCP surfaces. A single recipient check alone
is weak differentiation and easily absorbed by SDP/wallets/payout platforms.

| Layer | Native / incumbent | Gatecheck | Class |
|---|---|---|---|
| Format validation & tx building | JS SDK Asset/Operation/Memo/TransactionBuilder/fee-bump/XDR | Local validation, unsigned XDR, SEP-7 | Wrapper — not claimed as innovation |
| SEP-29 memo guard | `Horizon.Server.checkMemoRequired(tx)` at submit | Per-row check before submit, batch/muxed | Extended wrapper |
| Simulation / payment gatecheck | RPC `simulateTransaction`: Soroban only, classic payment rejected (benchmark data). **But** current SDK docs document `rpc.preflightPayment` (advisory classic-payment check; not exported by SDK 17.5.0 at 2026-12-16 audit — see docs/p0-audit.md P0-9) | Batch verdicts + RISKY hazards + repair/claimable/provenance beyond a single-payment advisory check; no Soroban simulation | Single-payment gatecheck is NOT a moat; differentiation is batch/repair/evidence only; loses on SAC/SEP-41/archived state |
| State data | Horizon accounts/balances/flags/claimable/fee stats; Horizon nearing EOL, RPC recommended | LedgerProvider abstraction (Horizon + RPC, capability gaps explicit, docs/p0-audit.md) | Data wrapper + verdict innovation; RPC parity incomplete (no claimable listing/asset stats) |
| Disbursement execution | SDP lifecycle, CSV, registration, approval, TSS submit, retry FAILED | Gate before approve/start; no execution/KYC/custody | Complementary; high absorption risk |
| Wallet tools | Varial/LOBSTR Blockaid screening, Wallets Kit signing | SEP-7/XDR handoff, 19-code look-alike registry, no threat intel | Loses distribution/anti-scam; wins batch operator/agent pre-wallet |
| Developer tools | Stellar Lab manual build/simulate/sign | Batch CSV, verdict, repair manifest, CLI exit codes, MCP | Lab = one tx manual; Gatecheck = batch decision automation |
| Repair | Native ops exist; manual assembly via SDK/Lab | 8 repair categories (13 step kinds) ordered, signer-labelled, unsigned XDR per signer, conditional status, batch dedupe, manifest, tracking | Genuine innovation #1 |
| Batch aggregation | No native cross-row trustline-capacity + sender-balance assessment | Aggregate capacity/balance, duplicates, signer grouping, dependencies, ordering | Genuine innovation |
| Claimable stranded | Horizon exposes entries; no provably-dead classification | Exact predicate evaluation over time/anchors, conservative labels, reclaim XDR; mainnet scan 2,780/5,000 oldest dead, 1,889.5 XLM locked | Genuine innovation #2; market size unproven |
| Evidence/audit | Tx hash/result after submit; SDP status after execution | Provenance (ledger seq/time/source/60s validity), SHA-256 receipts, 154-row benchmark per-tier (mock 92.2% re-run 2026-12-17 / testnet 96.2% preserved), held-out #1 93 rows 90.3% + #2 198 rows 89.9% + #3 208 rows exact 93.8% + #6 216 rows exact 93.5% misses published, 54/54 ground truth + signer 3/3 + SEP-41 23/23, verify:benchmarks 144 checks | Process innovation; receipt is not a signature/guarantee |
| Agent | Wallet signing; no agent approval flow in SDK/Lab | MCP 19 tools (incl. `batch_optimize`, `diagnose_payment`, `receipt_anchor_status`), propose→human approval (digest-bound)→handoff→confirm, tool policy, injection defenses | Surface innovation; moat only with real agent adoption |

## Weak differentiation — not headlines
Name/category (namesake Instawards project covers SAC/SEP-41/federation/
archived state); single trustline/memo/look-alike checks; batch CSV alone;
GO verdict (state changes; sender unchecked without source); Horizon-only
reads. Registry of 19 issuers is not anti-scam.

## Sustainable advantages (realistic)
Multi-party repair orchestration verified by ground truth; reproducible
evidence corpus (benchmark vs honest SDK baseline, 54/54, claimable scan,
failure-intelligence sample); executor-agnostic middleware (SDP, gateway,
wallet, CI, MCP — incumbents are not neutral across executors); exact
anti-false-stranded claimable audit; standardized receipts if integrators
adopt them. Without adoption these are features, not yet a moat.
Next hardening: benchmark vs `rpc.preflightPayment`, SAC/SEP-41 + federation, wider verified
registry, one real SDP operator pilot.
Sources: developers.stellar.org (SDKs, simulation, APIs, SDP, Lab, wallets),
github.com/stellar/js-stellar-sdk, docs/benchmark.md in this repo.
