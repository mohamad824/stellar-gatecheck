# Stellar Hacks: Full Orbit — Plan

Status: foundation stage, 15 Dec 2026. No DoraHacks/RiseIn account created,
nothing submitted, no mainnet wallet, no posting. Decisions to register and
submit stay with Zul.

## 1. Verified rules

Sources checked 15 Dec 2026:

- RiseIn program page: https://www.risein.com/programs/stellar-hacks-full-orbit
- DoraHacks listing content mirrored at
  https://moonhub.tools/hackathons/stellar-hacks-full-orbit-3e3e1efdf3fc and
  https://www.hackathonradar.com/database/hackathon/stellar-hacks-full-orbit-2026
  (the DoraHacks rules page itself returned HTTP 405 to a text fetch, so
  eligibility details below that come only from secondary summaries are
  marked as such and must be re-verified on the official rules page before
  registering).

Facts:

- Theme: open. "No required theme, no required tech. Build anything on
  Stellar" — payments, DeFi, agent, game, developer tooling.
- Prize pool $10,000 paid in XLM, top 10: $3,000 / $2,000 / $1,250 / $1,000 /
  $750 / $400 x5 (6th-10th).
- Submissions open 14 Dec 2026 16:00 UTC. Deadline: DoraHacks mirror says
  29 Dec 2026 20:00 UTC (= 30 Dec 03:00 WIB); RiseIn event window ends
  29 Dec 20:59:59 UTC. Plan against the earlier time: **29 Dec 20:00 UTC**.
  Internal target: submitted by 28 Dec WIB, one full day of buffer.
- Submission requirements (light):
  1. Open-source public repo (GitHub/GitLab/Bitbucket) with full source and a
     clear README: what it does, who it is for, how to run it. Unfinished or
     mocked parts must be stated honestly.
  2. Something that runs on Stellar, testnet or mainnet. Include contract
     IDs or a few transaction hashes so judges can verify.
  3. Clear run instructions: setup steps, env vars (no secrets), one command
     that starts the demo, in README "How to run" or AGENTS.md. A live link
     also works. **Demo video is optional.**
- Judging, 100 points, only work done during the hackathon is scored;
  anything judges cannot confirm counts as not done; ties go to the higher
  Working product score:
  - Working product — 30. Builds, runs, does what the README says.
  - Innovation — 25. New for Stellar, or a real twist on a known idea.
  - Market fit — 25. Who it is for, would they actually use it.
  - Code quality — 20. Another developer would trust and build on it.
- Secondary-source details (re-verify on official rules before registering):
  worldwide, individuals/teams 18+; one prize per project; XLM at market
  rate on payment day; if fewer than ten eligible projects, remaining prizes
  not awarded; entrants keep ownership and choose licence; winners pass an
  ID + selfie check (Didit) and send W-9/W-8BEN within 14 days.
- No posting/social requirement found. No entry fee or deposit found.

Implication: this is a "judges clone and run it" hackathon. A zero-install
live demo plus one-command local run, honest limitations, and verifiable
testnet transaction hashes score directly on the 30-point criterion.

## 2. Free Stellar stack (verified)

- **Horizon testnet** `https://horizon-testnet.stellar.org` — keyless REST.
  Accounts (balances/trustlines, signers, thresholds, flags, data entries,
  subentry_count, sponsoring counters), assets, offers, order_book, trades,
  trade_aggregations, liquidity_pools, claimable_balances, paths, fee_stats,
  ledgers, operations, payments. Cursor pagination.
- **Horizon mainnet** `https://horizon.stellar.org` — SDF public instance,
  keyless, ~1 year history. Same read endpoints; usable read-only for real
  account/asset scans with no key and no wallet. (Horizon is nearing
  end-of-life per Stellar docs, but it is the indexed read API today; note
  this honestly in the README and isolate it behind one client module.)
- **Friendbot** `https://friendbot.stellar.org?addr=G...` — funds a new
  testnet account with 10,000 test XLM, free, rate-limited. This is how we
  seed demo/validation accounts and produce real testnet transaction hashes.
- **Soroban RPC testnet** `https://soroban-testnet.stellar.org` — keyless
  JSON-RPC for smart contracts (simulate/send, getLedgerEntries, getEvents).
  No SDF public mainnet RPC. Only needed if we deploy a contract; a classic-
  account tool does not need Soroban. Optional stretch, not core.
- **JS SDK** `@stellar/stellar-sdk` — Horizon + RPC clients, keypair,
  transaction building/signing for testnet seeding scripts. Secret keys only
  in local env, never committed.
- Stellar-specific facts the product is built on:
  - Base reserve currently 0.5 XLM (read `base_reserve_in_stroops` from the
    latest ledger, never hardcode). Minimum balance =
    (2 + subentries + num_sponsoring - num_sponsored) x base reserve.
    Subentries: trustlines, offers, extra signers, data entries; pool-share
    trustline counts double. Available = balance - minimum - selling
    liabilities. Closing an empty trustline/offer frees its reserve.
  - Assets are CODE:ISSUER; the same code from another issuer is a different
    (possibly look-alike) asset. `/assets?asset_code=USDC` lists every
    issuer using that code.
  - Issuer flags: auth_required (approve each holder), auth_revocable
    (freeze a holder, cancels their offers), auth_clawback_enabled (take
    back balances on trustlines created after the flag), auth_immutable
    (flags locked forever). Trustline authorization levels: full,
    maintain-liabilities only, unauthorized (frozen).
  - Signers + thresholds (low/medium/high): extra signers, master weight,
    pre-auth/hash(x)/signed-payload signers are all visible on Horizon.

## 3. Concepts considered

Scored against judging criteria and ~2 weeks of agent build time.
Estimates are judgment, not facts.

### A. Stellar Account Beres — trustline, reserve & signer safety scanner (recommended)

Read-only scan of any G-address (mainnet or testnet, no connect, no signing,
no key): XLM locked in reserves and how much is reclaimable by closing empty
trustlines/stale offers (slider simulation), signer/threshold risks (extra
signers that alone meet thresholds, master weight 0 traps, pre-auth
signers), per-asset issuer risk (freeze/clawback flags, frozen or
maintain-liabilities trustlines, look-alike codes vs known issuers),
claimable balances waiting, memo-required flag, concentration, and a
risk-ordered action list with safe instructions to execute in the user's own
wallet. Every finding cites its Horizon source + timestamp. Validation:
seeded testnet accounts with known ground truth (clean, empty trustlines,
clawback asset, frozen trustline, dangerous signer, stale offers, look-alike
USDC) scored precision/recall-style, plus recorded mainnet fixtures labelled
RECORDED.

- Working product: high — pure keyless reads, static demo, seeded testnet
  accounts give real tx hashes. Reuses a proven product pattern, all code
  written fresh for Stellar during the hackathon window.
- Innovation: medium-high — account explorers exist; a plain-language
  safety/reserve-reclaim report with issuer-flag risk and a labeled
  validation set is a real twist for Stellar.
- Market fit: high — every Stellar user with trustlines/offers; anchors and
  wallets could embed it. Reserve lockup is a Stellar-specific pain nobody
  explains well.
- Effort: core in ~4-5 days, validation + polish in week 2.

### B. SDEX Zombie Census — liquidity/exit-capacity index for Stellar assets

Snapshot census of issued assets and liquidity pools via Horizon: zombie
share (thin reserves + no trades), order-book depth and exit capacity at
$100/$1k/$10k, issuer concentration, early-warning diffs between snapshots.

- Working product: medium — `/assets` and `/liquidity_pools` pagination over
  a huge universe, valuation mostly in XLM terms, sampling bias must be
  designed and stated.
- Innovation: medium — analytics dashboards exist; exit-capacity framing is
  the twist.
- Market fit: medium — researchers/issuers, narrower than A.
- Effort: similar to A but data plumbing heavier, demo less personal.

### C. Asset DD Agent — issuer/asset risk scoring with labeled dataset

Score any CODE:ISSUER: issuer flags, home domain + stellar.toml, holder
count, order-book depth, trade activity, look-alike detection against known
issuers; labeled set of legitimate vs look-alike/scam assets.

- Working product: medium — stellar.toml fetching (CORS), ground-truth
  labeling is genuinely hard and accusation-adjacent; language must stay
  "consistent with", never "scam" as fact.
- Innovation: high for Stellar.
- Market fit: high (wallets, anchors, users checking a token).
- Effort: highest risk of the three in 2 weeks.

### Recommendation

**Build A, with a lite version of C inside it**: the account scanner is the
core (highest working-product certainty), and each held asset gets an issuer
risk panel (flags, look-alike check, order-book depth) borrowed from C.
The seeded-testnet validation set carries the labeled-validation strength.
B's census is dropped; one snapshot statistic (e.g. share of sampled assets
with no order book) can appear as context if time remains, not as a pillar.

Working name: **Stellar Account Beres** (final name is Zul's call).

## 4. Architecture (concept A+)

- One core module (TypeScript or plain JS, no build step if possible):
  `horizon.js` (keyless client, mainnet/testnet switch, pagination, retry),
  `scan.js` (account -> findings), `reserve.js` (minimum/available/reclaim
  math from live base reserve), `issuer.js` (flags, look-alike, depth),
  `report.js` (risk-ordered actions, source+timestamp per finding).
- Web UI: static page (GitHub Pages), address input, network toggle,
  recorded demo accounts, reclaim slider, findings table. No wallet connect,
  no signing, no API key anywhere.
- CLI: `node cli.js scan G... [--testnet]` prints the same report; one
  command judges can run.
- Seeding script (dev only): friendbot-fund testnet accounts, create
  trustlines/offers/signers/flags for each validation scenario, record tx
  hashes into `data/testnet-scenarios.json`. Secret keys from local env
  file, gitignored, never committed.
- Validation: `npm test` unit tests for reserve math and finding rules;
  scenario ground truth vs scanner output -> precision/recall table in
  README, limitations stated (seeded scenarios, not wild-account accuracy).
- Honesty rules carried over: RECORDED fixtures labelled, live scan
  best-effort with clear error states, no price prediction, no "scam"
  verdicts — flags and facts only.

## 5. Schedule to 29 Dec 2026

- 15-16 Dec: foundation (this plan). Zul confirms concept/name. Verify
  official DoraHacks rules + eligibility on the rules page itself.
- 17-19 Dec: core scanner + reserve math + CLI, unit tests, first testnet
  seeding (friendbot, trustlines, offers), tx hashes recorded.
- 20-22 Dec: web UI + recorded demos + issuer risk panel (flags, look-alike,
  depth). GitHub repo public, Pages live.
- 23-25 Dec: validation scenarios complete (7+), precision/recall table,
  README (what/who/how-to-run, limitations, tx hashes), AGENTS.md.
- 26-27 Dec: polish, demo video (optional but cheap insurance), submission
  draft written and read back against rules.
- 28 Dec: register/submit on DoraHacks (Zul's go-ahead), verify submission
  stored. Buffer day before the 29 Dec 20:00 UTC deadline.
- 29 Dec: only fixes if something is broken; no new features.

## 6. Open decisions for Zul

1. Concept A+ and name "Stellar Account Beres" — or pick B/C?
2. Public GitHub repo under mohamad824 when build starts (needed for
   submission; creation is an external action, needs his word).
3. DoraHacks registration timing (proposed 28 Dec, or earlier to lock the
   account in; winners need ID check + W-8BEN, only if we place).

## 7. Ecosystem research (15 Dec 2026, before concept lock)

### 7.1 Ecosystem map 2026
Sources: RiseIn Full Orbit page (2026 year-in-review framing), SDF-cited
figures via secondary summaries, Horizon mainnet reads 15 Dec 2026 12:38 UTC.
- RWA/tokenized funds: largest growth story; RiseIn cites RWA $785M -> >$5B
  in 2026, tokenized funds/treasuries >$5B (SAFO, SWEEP, JQQQ launches;
  Franklin BENJI, WisdomTree, Spiko earlier). DTCC tokenization planned 2027
  (secondary sources).
- Stablecoins/payments: USDC/EURC (Circle), PYUSD, plus 2026 additions
  USDT0, USDe, MGUSD (MoneyGram), YLDS; monthly payment volume cited
  $1.8B Jan -> $18.5B Oct 2026 (RiseIn). Anchors/ramps: MoneyGram Ramps.
- Soroban DeFi: Blend (lending, v2.1), Soroswap, Aquarius, Phoenix, plus
  2026 Curve/Sushi/AXIS/Zenex/Templar; oracles Reflector + RedStone/Pyth/
  Chainlink. TVL still modest vs Solana/EVM (secondary estimate ~$220M,
  Jun 2026).
- Wallets: Varial (ex-Freighter, renamed Oct 2026), LOBSTR, xBull, Albedo,
  Hana; MetaMask added Stellar as default network (RiseIn).
- Agents/cross-chain/ZK: x402 + MPP agent payments live mainnet; Axelar,
  Circle CCTP, LayerZero live; ZK cryptography upgrades in 2026 protocols.
- Horizon mainnet snapshot 15 Dec 2026 12:38 UTC: ledger 66,009,397,
  169 successful tx / 359 ops in that ledger, base reserve 0.5 XLM.
  Look-alike scale (Horizon /assets, first 100 issuers per code):
  USDC >=100 issuers — real Circle issuer 2,649,309 authorized accounts /
  307.9M USDC, next issuers 1,952 and 1,323 accounts claiming 9.8B and
  11.5B supply. EURC, AQUA, yXLM each >=100 issuers; BENJI 64 issuers.
  Fake/look-alike issuance is rampant and measurable keyless.

### 7.2 What wins Stellar hackathons
- Stellar Hacks: Agents (Apr 2026, $10k): Cards402 (agent wallets + virtual
  Visa), CleverCon (agent marketplace, Soroban USDC), RenderGate, x402 MCP
  template, TollPay — agent payments saturated.
- Stellar Hacks: Swaps & Vaults / PaltaLabs (2025): 124 registered, 27
  submissions; winners DeFi Quest (passkey onboarding), Verbex (AI DeFi
  assistant + MCP), Soroswap Pro Trader (bot) — DeFi UX/agent layer wins,
  raw DeFi protocols do not.
- Hack Pera (Jun 2025, 72 projects): Kale Predict, Luminate, BrainOn,
  Riskon (credit scoring), PayStream (payroll), Steptions (options),
  FlashPerp — consumer novelty + clear user story beats infra clones.
- ZK Gaming editions: games with ZK verification win their themed rounds.
- Pattern: working demo with a named user and a twist; themed categories
  (agents, ZK games, DeFi bots) are crowded; safety/data/read-only tools
  are absent from winner lists.

### 7.3 Gaps found
- Reserve-reclaim/account-closure is TAKEN: LumenWipe and Account
  Demolisher (both live, mainnet) unwind trustlines/offers/signers, exit
  DeFi, merge accounts, and include Soroban allowance inspectors
  (revoke.cash-style). A pure "reclaim your reserve" pitch would read as a
  clone. Differentiation must be read-only safety reporting, not draining.
- No winner/incumbent found for: plain-language account safety report
  (signer/threshold risk, issuer freeze/clawback exposure, frozen
  trustlines), look-alike asset detection with labeled validation, or
  issuer-risk panel for held assets. Varial has Blockaid transaction
  screening, which validates demand but is wallet-embedded, not a public
  check-any-address/asset tool.
- Look-alike assets are a real, quantified Stellar-specific hazard
  (>=100 USDC issuers on Horizon) with no labeled public dataset found.

### 7.4 Concept re-score (judge criteria, estimate)
- A Account Beres as-is: Working 26/30, Innovation 14/25 (reclaim taken),
  Market 20/25, Code 16/20 = ~76. Viable but clone-adjacent headline.
- B SDEX Zombie Census: ~64. Data plumbing heavy, narrow market.
- C Asset DD alone: ~72. Innovation high, ground truth hard.
- D (new, recommended) "Stellar Trust Check" = A reframed safety-first +
  C's look-alike/issuer panel as headline: paste any G-address or
  CODE:ISSUER, get a plain-language trust report — look-alike verdict vs
  known issuers with evidence (holder count, supply sanity, home domain,
  flags), issuer freeze/clawback exposure, signer/threshold risks, frozen
  trustlines, reserve lockup as a secondary section, risk-ordered actions,
  every finding sourced+timestamped, zero signing/connect. Validation:
  labeled look-alike set built from Horizon (real vs look-alike issuers of
  USDC/EURC/AQUA/yXLM/BENJI) + seeded testnet safety scenarios,
  precision/recall in README. Estimate: Working 26, Innovation 20,
  Market 22, Code 16 = ~84. Same build as A+, different headline and
  dataset; avoids the LumenWipe/Demolisher clone problem and rides the
  quantified look-alike hazard.
- Final name is Zul's call (working name: Stellar Trust Check).

## 8. Must-use research (15 Dec 2026, Zul asked for a concept people must use)

Question: not "a good tool" but a flow people are forced to repeat.
Three research passes: mandatory-flow map, demand evidence, competitors.

### 8.1 Strongest mandatory flows (ranked)
1. **Payment destination readiness** — every non-XLM payment must pass:
   trustline exists (op_no_trust), issuer authorization, trustline limit
   (op_line_full), memo required SEP-29, muxed/memo consistency, reserve,
   path availability, fee. Failures are concrete, reproducible on testnet,
   and happen at the moment money should move. Market context: Blockworks
   Q3 2026 — Stellar payment volume $29.22B, USDC 76.5% of it, 462M tx,
   22.6% overall tx failure (not attributable to one cause).
2. **Pooled-account reconciliation** — exchanges/merchants/anchors must
   match every inbound payment to a customer via memo/muxed ID daily;
   missing/wrong memo = funds on-chain but uncredited, manual recovery
   (Kraken documents this explicitly).
3. **Soroban TTL/rent upkeep** — every contract team must extend TTL
   before archival, weekly-monthly forever; no auto-extension on read/write.
4. **Anchor SEP health** — wallets routing to anchors must know which are
   healthy now; live failures observed Dec 2026 (MoneyGram missing
   TRANSFER_SERVER_SEP0024, Anclap expired TLS, PeraHub 403s).
5. Sponsorship audit (CAP-33), issuer monitoring, recovery readiness —
   real but monthly/rare or narrow-operator flows.

### 8.2 Demand evidence (strongest, dated)
- GitHub issue 15 Dec 2026 (anchor-tools/stellar-toml-lint #703): pooled
  accounts without on-chain config.memo_required leave wallets unable to
  warn before a memo-less send — explicit tool need, catastrophic-loss risk.
- Wallet proposal (Edge): retail stablecoin on Stellar is hard — issuer
  knowledge, trustline, XLM reserve, DEX choice; many assets share code
  USDT/USDT0, only issuer distinguishes real from fake; users quit or move
  to custodial exchanges. Their fix: issuer-pinning + pre-flight checks.
- Anchor degradation measured hourly, 7 Dec 2026 (stellar-intel #16).
- Protocol 30 mainnet 23 Nov 2026: W... muxed contract addresses break old
  SDK decode; memo forbidden on Soroban tx; Horizon nearing EOL (docs
  11 Nov 2026), RPC retention ~7 days — forced adaptation, timely now.
- TTL: explicit CLI feature request 15 Dec 2026; rent-keeper exists.
- Weak/anecdotal, not to oversell: reserve confusion alone, claimable
  spam, freeze/clawback dashboard demand. No usable StackExchange/Discord
  frequency data found — do not claim it.

### 8.3 Competitors in must-use categories
- Explorers saturated; StellarExpert API paid since Nov 2026. NEW: 
  StellarChain added an Account Trust Checker Q3 2026 — Trust Check's
  84 estimate is probably optimistic on innovation/market.
- Account closure taken (LumenWipe, Account Demolisher), once-per-account.
- Blockaid in LOBSTR/Varial since Oct 2024: in-wallet, single tx, at
  signing. Does not serve batch senders, CSV ops, other wallets, or
  pre-build checks (trustline/memo/reserve/look-alike), no exportable report.
- Anchor monitoring: Plumbline (15-min scans), Anchor Doctor (early),
  AnchorMock; SDF anchor-tests is operator-side at integration time.
- TTL: Evergreen (testnet, alerts not on), Rent-Keeper (key-holding
  daemon), Archguard (custodial prepaid). Mainnet read-only + real alerts open.
- Tax: Koinly/CoinTracker (no custom Soroban tokens); seasonal anyway.
- Sponsorship: docs + calculator only, no manager.

### 8.4 Must-use candidates (estimates, working/innovation/market/code)
1. **Pre-Flight Payment Guardian** ~87 (27/19-20/23-24/17): paste
   destination+asset+amount or upload CSV batch -> per-row verdict
   GO / WILL FAIL (exact reason+fix) / RISKY (look-alike, memo-required,
   new account), path+fee quote, claimable-balance fallback suggestion,
   exportable report, unsigned XDR/SEP-7. Trust Check becomes its risk
   module. Frequency: every payment/batch — highest. Users: disbursement
   ops, payroll, NGO/aid, merchants, DAO treasury, anyone paying many
   addresses, individuals before large exchange deposits. Competition:
   Blockaid partial only. Risk: low-medium, Horizon rate limits on batch.
2. **Memo/Muxed Reconciliation** ~85 (27/20/22/16): pooled account + CSV
   of expected invoices -> match inbound payments, flag unknown memo,
   under/overpay, duplicates, unpaid; exception export, browser-only
   processing. Daily for operators; competition ~empty (spreadsheets).
   Narrower market than #1.
3. **Soroban TTL/Rent Ops Console** ~82-84: contract watchlist, TTL days
   left, rent projection, 14/7/1-day alerts that actually send, unsigned
   extend XDR. Mandatory for every Soroban team; storage-key enumeration
   incomplete must be stated.
4. **Anchor SEP Continuous Monitor (deep)** ~79-83: SEP-10 challenge
   cryptographic verification, cert expiry, /info drift, SEP-29 pooled
   check, degradation history. Demand strong but Plumbline is right there.
5. **Sponsorship & Reserve Manager** ~78: who sponsors whom, locked XLM,
   revoke simulation, onboarding cost planner. Innovation high, users few.

### 8.5 Verdict vs Stellar Trust Check (~84, likely optimistic)
Yes — there is a more must-use concept. Trust Check is checked when
suspicious (low frequency) and now overlaps StellarChain's checker.
Pre-Flight Guardian moves the same safety core to the moment of payment,
adds eligibility checks (trustline/memo/reserve/path) and batch CSV,
raising frequency to every send and giving judges a concrete wajib-pakai
story: disbursement teams must run this before a batch or payments fail
mid-run. Recommendation: build #1 with Trust Check inside it; #2 is the
best alternative if Zul prefers an empty-competition operator tool.
Final name is Zul's call.

## 9. Mainnet existence check (15 Dec 2026, Zul asked: is Pre-Flight already on mainnet?)

Checked official pages/docs 15 Dec 2026, no accounts created. "Not found"
means no public evidence in docs, not proof of absence in a UI.

### 9.1 What already exists (real, mainnet)
- **Blockaid in LOBSTR + Varial (ex-Freighter, renamed 29 Oct 2026):**
  automatic single-transaction anti-scam screening inside the wallet —
  malicious dApp/token/airdrop, transaction outcome before signing. Varial
  adds Send-flow scanning, code+issuer token verification, preview of
  signer/trustline/allowance changes. Free, built in.
  https://blockaid.io/blog/stellar-bolsters-ecosystem-wide-security-with-blockaid
  https://varialwallet.com/changelog
- **LOBSTR native send:** destination without trustline -> suggests pending
  payment / claimable balance (mobile), incl. inactive accounts; error if
  fee breaches sender minimum reserve. Single send, in-wallet only.
  https://lobstr.freshdesk.com/support/solutions/articles/151000001595/create_ticket
- **StellarChain Account Trust Checker:** public read-only investigation of
  accounts/transactions that already happened (1-hop evidence, flows,
  timeline, JSON/CSV/HTML evidence export). Post-transaction diagnosis
  (paymentNoTrust, paymentLineFull), NOT pre-send checks. Mainnet+testnet,
  free. https://stellarchain.io
- **Stellar Lab:** public free developer toolkit — build/simulate/sign/
  submit, XDR import, path-payment operations, up to 100 ops per tx.
  Form validation only; no recipient trustline/limit/memo-required/
  look-alike pre-flight for classic payments. https://lab.stellar.org
- **LumenWipe + Account Demolisher:** live mainnet account closure
  (unwind trustlines/offers/DeFi, merge, exchange memo via mediator,
  allowance inspector), free, open source. Source-account readiness, not
  recipient readiness. https://www.lumenwipe.com https://demolisher.app
- **Plumbline + Anchor Doctor:** read-only anchor SEP conformance scans
  with scores (Plumbline ~15-min directory + API/CLI; Anchor Doctor CLI,
  npm not yet published). Objects are anchor endpoints, not recipients.
  https://plumbline-web.onrender.com/about
  https://stellar-anchor-doctor-docs.vercel.app/
- **Wallets xBull / Albedo:** standard single send, memo field, custom XDR
  lab / delegated-signer intents. No documented destination-trustline,
  memo-required, or look-alike-address warnings.
- **Stellar Disbursement Platform (SDP, SDF):** real batch execution up to
  10,000 payments per CSV, operator-only (self-host/hosted admin), open
  source. Validates CSV format, identity verification (OTP+DOB/PIN),
  address+memo format, duplicate receiver addresses. It does NOT validate
  recipient trustline, trustline limit, or account existence before the
  batch: payments fail op_no_trust/op_no_destination and are retried
  manually (official troubleshooting docs; a trustline-validation PR was
  rejected in favour of async error resolution).
  https://developers.stellar.org/docs/platforms/stellar-disbursement-platform/admin-guide/troubleshooting
  https://github.com/stellar/stellar-disbursement-platform-backend/pull/1002
- **Anchor Platform (SDF):** SEP-6/24/31 operator stack, pending_trust
  status, deprecated (EOL earliest end Q1 2027). Not recipient pre-flight.
- **Circle Mint/Payouts API:** business/KYB only, address book with
  addressTag (= Stellar memo). No public evidence of destination
  trustline/limit/memo-required checks before send.
  https://developers.circle.com/circle-mint/references/supported-chains-and-currencies

### 9.2 What does not exist anywhere found
- Public batch CSV recipient pre-flight with per-row GO / WILL FAIL /
  RISKY verdicts before signing or sending. (StellarChain CSV is evidence
  export; Lab 100 ops is manual tx building; SDP batch is execution
  without recipient validation.)
- SEP-29 memo-required destination check as a payment pre-flight in any
  wallet/tool above (SDKs enforce it at build time if the flag is set;
  exchanges often do not set it; memo content correctness is not provable
  on-chain — flag risk, never claim proof).
- Recipient trustline remaining-limit vs amount check before send.
- Explicit look-alike issuer comparison for a payment (Blockaid/Varial
  cover malicious-token and code+issuer verification partially, in-wallet,
  single transaction).
- One public check-any-payment tool outside a wallet combining trustline,
  limit, account existence, memo-required, reserve, look-alike, path/fee
  quote, and exportable report.

### 9.3 Verdict
The batch pre-flight gap is real but narrow. Pieces exist in isolation:
anti-scam screening (Blockaid, in-wallet, single), claimable-balance
fallback (LOBSTR), batch execution without recipient validation (SDP,
operator-only), post-hoc investigation (StellarChain), manual building
(Lab). Nobody found combines recipient-readiness checks + batch CSV +
per-row verdicts as a public, no-account, pre-send layer. Position
Pre-Flight Guardian as that independent layer / SDP-and-wallet add-on,
not as an SDP replacement and not as anti-scam screening (Blockaid owns
that). Honest limits: correct memo content and look-alike addresses need
a trusted off-chain reference; Guardian flags risk, it does not prove a
destination wrong.

## 10. Is there a bigger gap? (15 Dec 2026, Zul asked)

Method: gap size = users affected x frequency x loss per event x absence
of solution. Three research passes (payments, infra/operator,
security/data + new gaps), Horizon mainnet sampled 15 Dec 2026
12:48-12:54 UTC, dated public sources. Scores are estimates against
judge criteria (working 30 / innovation 25 / market 25 / code 20),
buildable read-only/no-custody in ~2 weeks unless noted.

Key context that caps several claims: Blockworks Q3 2026 payment volume
$29.22B (USDC 76.5%), 462M tx, 22.6% tx failure, but only 70,304 daily
active addresses and Soroban = 42.9% of tx / 96.0% of fees — the failure
rate is mostly bot/Soroban activity and must NOT be claimed as
preventable retail payment failure. SDP batch volume Q2 2026 was only
$0.6M / 2,050 payments: the batch market outside SDP is real but
unmeasured. Horizon samples 15 Dec: failure 21.7-26.1% across windows,
median fee = base fee 100 stroops, capacity usage 0.44-0.52.

### Ranked gaps (estimate)

| Gap | Size evidence (dated) | Competition | 2 wks? | Judge est. |
|---|---|---|---|---|
| **Pre-flight batch payment** | Atomic 100-op tx: one bad row fails batch; SDP docs op_no_trust/op_no_destination + manual retry; users est. hundreds-thousands of orgs, weekly/monthly, loss per event high (irreversible look-alike send) | Blockaid single in-wallet; SDP/BatchPay/U.CASH execute without recipient audit | Yes | **86-87** |
| Oracle & collateral market-quality monitor | Proven loss: YieldBlox/Blend 22 Feb 2026, $10.97M drained via $0.50 trade moving Reflector VWAP $1.06->$106.74; TVL DeFi ~$141-189M Dec 2026 | Damper (Nov 2026, direct), Blockaid reactive | Yes (monitor+backtest) | **85** (88 if Blend coverage complete) |
| Freeze/clawback issuer monitor | 97.8% of $1.16B classic RWA clawback-enabled (16 Oct 2026); RWA $4.12B, 15,956 wallets; 11 real clawbacks in 12 mo to 30 Sep 2026; USDC 2.65M trustlines freeze-capable | Static flag tables only; no event alerting found | Yes | **85** |
| Asset-risk registry (look-alike + issuer flags) | Horizon 15 Dec: USDC 584 issuers, 113,590 trustlines on non-Circle USDC; XLM-code 859 issuers/174k trustlines; EURC/AQUA/yXLM/BENJI/PYUSD all 64-119 issuers | Blockaid closed/paid, StellarExpert, StellarScan, StellarChain checker | Yes | **81-85** combined |
| Anchor SEP + settlement monitor | 74 anchors (5 Oct 2026); scan 8 Sep: 63/108 anchor accounts no settlement >30d; 7 Dec probes: Anclap TLS cert expired, PeraHub 403 streak 28 (MoneyGram failure likely wrong-domain false positive — corrected) | Plumbline (conformance), stellar-intel (6 anchors), Landfall (settlement, no alerts) | Yes | **82** |
| Memo/muxed reconciliation | 107 memo-required accounts in public directory; Kraken inbound sample 15 Dec: 2/100 no memo no muxed (2%; StellarScan 14 Dec: 2/41 = 4.9%); ~9 exceptions/day at Kraken alone (estimate) | Internal exchange systems, spreadsheets | Yes | **82** |
| Signer/threshold recovery-readiness auditor | >10M accounts, mostly single-signer (estimate); loss = whole balance; SEP-30 adoption minimal | LOBSTR Vault/multisig (not cross-wallet auditor) | Yes | **81** |
| Claimable-balance spam/dead scanner | 7.56M claimable entries (ledger 48.9M example); sample 15 Dec: 398/400 newest from 3 token families, 74/400 oldest dead-predicate; pending Circle USDC only 1,970 / $32,785 — clutter/phishing, not locked billions | LumenWipe (closure), wallet pending lists | Yes | **80** |
| Soroban TTL/rent ops | 5,584 WASM mainnet (8 Nov 2026); rent $30,596/quarter +47% QoQ; TTL min ~120d; temporary entries deleted permanently | Evergreen, Rent-Keeper, Archguard — crowded; Protocol 23 auto-restore cut the loss | Yes read-only | **80** |
| Bridge/wrapped-asset risk monitor | CCTP live on Stellar (wrapped-USDC risk shrinking); LayerZero USDT0 47,630 trustlines/$4.40M, DVN config unmonitored; yXLM ~$18M redemption promise | None public found | Yes | **80** |
| Accounting/tax reconciliation (Soroban-aware) | Koinly: custom Soroban tokens not imported; 717k USDC accounts; seasonal frequency | Koinly, CoinTracker | Partial | **78** |
| Horizon EOL -> RPC migration auditor | Horizon nearing EOL, no SDF public mainnet RPC, RPC retention ~7d; EOL date unannounced | SDF migration guides | Yes | **78** |
| Sponsorship/reserve manager | 13,562 new addresses/day (8 Dec); sponsor lockup est. ~2,000 XLM/day if 10% sponsored (unverified); revoke-to-empty impossible (LowReserve) | SDF calculator, LumenWipe | Yes | **75** |
| SEP-7/SEP-10 conformance tester | 74-82 anchors + wallets; loss = account takeover | SDK validation partial | Yes | **74** |
| Path-payment routing auditor | Majors already tight: 100k XLM->USDC rate only 0.059% worse than 100 XLM (15 Dec quotes); long-tail unmeasured | Soroswap, LumAgg aggregators | Auditor only | **72** |
| Claimable/memo spam filter | Phishing via claimable+memo; loss 0.5 XLM + phishing risk | Blockaid warnings, StellarPrune | Yes | **72** |
| Trustline onboarding retail | 2.65M USDC trustlines; pain real but Authline SCF RFP + Soroswap gasless trustline already building it; read-only version weak | Authline, Soroswap | Partial | **69** |
| SEP-1 stellar.toml validator | Hundreds of domains; failures observed Dec 2026 | Plumbline + Anchor Doctor + SEP Helper + SDF anchor-tests — saturated | Yes | **69** |
| Fee-bump/surge advisor | Total network fees Q3 only $124,975; median fee = base fee | SDK fee_stats built in | Yes | **64** |
| Dormant/reserve recovery planner | ~$0.9M XLM scenario locked, but lost keys unfixable | LumenWipe + Account Demolisher complete | Yes | **63** |
| Muxed tooling standalone | Muxed destination 1/133 payment ops sampled; SDK encode/decode exists | StellarScan memo checker | Yes | **62** |
| MEV/sandwich protection | Rejected on evidence: pseudo-random ordering, no documented sandwiching on Stellar | — | — | **55** |

### Verdict

**No single gap clearly beats pre-flight batch.** Two are larger in
raw value-at-risk but weaker as hackathon entries: oracle/collateral
market-quality (one proven $10.97M loss, but users = a handful of
lending protocols, Damper already there, market-fit score capped) and
freeze/clawback monitoring ($1.16B+ clawback-enabled RWA, but events
are rare — 11 clawbacks/year — so the demo is undramatic). Both score
~85 vs pre-flight 86-87, within estimate error, but pre-flight wins on
frequency (every batch), demo concreteness (CSV in, verdicts out,
testnet-reproducible failures), and named users.

The strongest realistic build is therefore **pre-flight batch with the
asset-risk registry inside it**: look-alike dataset (584 USDC issuers,
113,590 trustlines on fake USDC — hard, dated evidence) + issuer
freeze/clawback flags as the risk module, memo-required directory and
trustline-limit checks as the eligibility module. That folds the #3/#4
gaps into the #1 product instead of competing with it. Honest pitch
limits: do not claim the 22.6% network failure rate, do not claim SDP
volume, memo-content correctness is unprovable on-chain.

Best alternative if Zul prefers a different risk profile: oracle
market-quality monitor with the 22 Feb 2026 incident backtest as the
demo (higher innovation, narrower market, Damper competition).

## 11. End-to-end feasibility check (15 Dec 2026, Zul asked: can we finish it?)

All items below were tested live from this VM on 15 Dec 2026 ~20:00 WIB,
not assumed. Verdict: **yes, finishable by the 28 Dec internal target**,
with the conditions in 11.7.

### 11.1 Horizon mainnet + testnet keyless — verified
- Endpoints tested 200 on both networks, no key: `/ledgers`, `/fee_stats`,
  `/assets`, `/order_book`, `/paths/strict-receive`, `/accounts/<id>`.
  Mainnet ledger 66,009,659, base reserve 5,000,000 stroops (0.5 XLM),
  base fee 100 stroops. Circle USDC issuer account read shows flags
  (auth_revocable true) and balances — issuer-risk module data confirmed.
- CORS: Horizon echoes `Access-Control-Allow-Origin` for
  `https://mohamad824.github.io` on every endpoint tested — a static
  GitHub Pages demo can call Horizon directly from the browser, no proxy,
  no key. (Contrast Wallet Beres Solana RPC, which needed a proxy.)
- Latency from this VM: 0.6-1.7 s/request. Rate limit: no
  `x-ratelimit-*` headers returned; 30 sequential and 40 parallel mainnet
  account reads all 200, zero 429 (40 parallel took 17.8 s wall, so
  effective throughput ~2-3 req/s from here). Batch design consequence:
  dedupe destinations/assets, concurrency pool ~8, cache per session,
  progress UI; a 500-row CSV with unique destinations is minutes, not
  seconds — cap demo batch and state it. Single checks are instant-feel.

### 11.2 Friendbot + failure reproduction — verified on testnet
- Friendbot funded 7 fresh testnet accounts across two runs, all 200.
- `@stellar/stellar-sdk` 17.5.0 installed from npm in 17 s (41 packages).
- Reproduced exactly the demo failure set with real testnet txs:
  - GO payment 5 USDC to trustlined receiver: success
    `cc1c37a55890f2401382972478b297d261e753e3b1b8454c64e18429bd72773e`
  - `op_line_full`: pay 100 vs limit 10 / balance 5 — tx_failed as expected
  - `op_no_trust`: pay EURC to account without that trustline — tx_failed
  - `op_no_destination`: pay USDC to unfunded account — tx_failed
  - Look-alike: second issuer's USDC trustlined by same receiver fine
    (proves code-only checks are insufficient; issuer must be compared)
  - SEP-29 `config.memo_required=1` data entry set on receiver; readable
    via Horizon account `data` (base64) — memo-required check is a plain read
  - Receiver state read back: balance 5 / limit 10 / is_authorized true —
    remaining-limit check is arithmetic on Horizon fields
- One transient submit failure on the first run (no result codes, likely
  sequence/timing right after friendbot); retry with fresh loadAccount
  succeeded. Seeding script needs retry-with-reload — noted, trivial.

### 11.3 Unsigned XDR + SEP-7 without keys — verified
- TransactionBuilder from a read-only loaded account produced unsigned
  envelope XDR (268 chars base64, 0 signatures) for a payment+memo.
- SEP-7 links constructed: `web+stellar:tx?xdr=...` and
  `web+stellar:pay?destination=...&amount=...&asset_code=USDC&asset_issuer=...&memo=...`.
  No secret key involved at any point in the product path.
- Muxed M-address encode/validate via StrKey verified
  (`isValidMed25519PublicKey` true); decode base-account + id is standard.

### 11.4 Hosting + repo — verified precedent
- `gh` CLI logged in as mohamad824 on this VM. GitHub Pages precedent
  live: mohamad824.github.io/wallet-beres returns 200. Static demo +
  public repo path is proven; creation still needs Zul's word (external
  action) and final project name.

### 11.5 Submit flow DoraHacks/RiseIn — researched, not registered
- Registration + BUIDL submission happen on DoraHacks
  (dorahacks.io/hackathon/stellar-hacks-full-orbit); RiseIn is the program
  page. Official rules page returns HTTP 405 to text fetch (re-confirmed
  15 Dec) — eligibility must be read in a real browser at registration.
- Secondary sources consistent: worldwide, 18+, free, no deposit;
  Indonesia not excluded in any summary found. Winners: Didit ID+selfie
  check + W-8BEN (non-US) within 14 days; prize in XLM at payment-day rate.
- BUIDL standard fields: name, tagline, description, tech stack, public
  repo link, demo link/video, team. Organizer questions may exist and on
  some events lock at first submit — read the form fully before entering
  anything; draft answers offline first.
- Submission requirements (official text via mirrors): public repo +
  README, something running on Stellar testnet/mainnet with tx hashes,
  run instructions or live link. Video optional.

### 11.6 Day-by-day schedule 16-28 Dec (WIB), risks, fallbacks
- 16 Dec: Zul locks name + repo-public permission. Core module skeleton:
  horizon client (dedupe/cache/concurrency), verdict engine rules, unit
  tests. Risk: none technical. Fallback: build local-only, repo later.
- 17-18 Dec: eligibility checks complete (trustline, limit, auth,
  memo-required, muxed, account existence, reserve for XLM sends),
  CLI `preflight check` + CSV batch. Risk: Horizon latency — mitigated
  by design in 11.1. Fallback: recorded fixtures for demo rows.
- 19-20 Dec: asset-risk registry module (known-issuer list for
  USDC/EURC/PYUSD/AQUA/yXLM/BENJI from Horizon data, look-alike verdict,
  issuer flags freeze/clawback), path+fee quote. Risk: labeling disputes
  — language stays factual ("issuer differs from Circle's, N holders").
- 21-22 Dec: web UI static demo (single + CSV upload, verdict table,
  export report, unsigned XDR/SEP-7 output), recorded demo batch,
  GitHub Pages live. Risk: browser CORS — already verified echoes origin.
- 23-24 Dec: testnet scenario pack seeded fresh (GO + 3 failure modes +
  look-alike + memo-required), tx hashes into README; validation table
  (seeded ground truth vs verdicts); README/AGENTS.md. Risk: friendbot
  rate limit — seed early, reuse accounts.
- 25-26 Dec: polish, edge cases (muxed, claimable fallback suggestion,
  malformed CSV), optional demo video (agent-made; Zul uploads if wanted).
- 27 Dec: submission draft complete offline; read DoraHacks form in
  browser; register account (Zul's go-ahead; email mzul7734@gmail.com).
  Risk: organizer questions lock early — draft first, enter once.
- 28 Dec: submit BUIDL, read back stored submission, verify links.
  Buffer: deadline 29 Dec 20:00 UTC = 30 Dec 03:00 WIB, so 28 Dec submit
  leaves >1 day. 29 Dec: fixes only.
- Standing fallback: if any module slips, cut order is path-quote ->
  video -> registry depth; core verdict batch + demo + README is the
  minimum viable submission and is reachable by ~22 Dec on this schedule.

### 11.7 Who does what
- Agent alone: all code, tests, testnet seeding, registry data, UI,
  Pages deploy (once repo exists), README, submission draft, video file.
- Needs Zul: (1) lock concept+name, (2) permission to create public
  GitHub repo mohamad824, (3) DoraHacks account registration approval
  (and any email verification click), (4) submit go-ahead 28 Dec,
  (5) optional video upload to his channel, (6) only if we place:
  Didit ID+selfie KYC + W-8BEN + XLM receiving address.
- Conditions for "finishable": name/repo decision by ~17 Dec so Pages
  and README links are stable; DoraHacks registration not left to
  deadline day. No other blocker found — every technical link in the
  chain (data, CORS, seeding, XDR, hosting) is verified working today.

## 12. Judge taste research (15 Dec 2026, Zul asked)

### 12.1 Who judges Full Orbit
- **No Full Orbit judge names found announced** as of 15 Dec 2026: the
  RiseIn program page lists no people; searches return the rubric, not a
  panel. Do not build strategy on named judges.
- Organizer evidence: the Stellar Hacks series is SDF/BuildOnStellar,
  submission and rules on DoraHacks; RiseIn is proven only as a program
  listing for this edition (it operates other Stellar hackathons: APAC,
  Istanbul, Indonesia chapter). Estimate: judges are likely SDF
  DevRel/ecosystem staff, as in Agents (SDF-run launch/office hours,
  retrospective by an SDF Developer Advocate).
- Rubric language is the taste signal: "What actually runs counts for
  more than what's claimed", "Anything the judges can't confirm counts
  as not done", "Judges will clone and run your project."
- Culture evidence: RiseIn Indonesia judged 86 APAC submissions by
  verifying code behind pitch claims; some "integrations" were mockups.
  RiseIn also offers AI-assisted first-pass evaluation (advisory, human
  judges decide) on its platform; no evidence it is used for Full Orbit,
  which runs on DoraHacks. Practical implication either way: README maps
  every claim to evidence (tx hash, run command, validation table).
- Stellar Passport (profile + linked public repo) is mandatory in some
  RiseIn programs with disqualification, but the Full Orbit page does
  not mention it. Verify in the official DoraHacks rules before submit;
  assume neither way.

### 12.2 What won before (official lists; per-project judge reasons are
not published, so "why" below is labelled inference from artifacts)
- **Agents (Apr 2026, ~600 hackers, 260+ projects):** Cards402,
  CleverCon, RenderGate, x402 MCP Template, TollPay. All agent-payment
  infrastructure, zero pretty consumer apps. Pattern: one-sentence
  specific pain; demo = live endpoint judges can hit (3/5 mainnet),
  curl examples, tx hashes, npm packages; README is the pitch (problem,
  how, explicit per-call price, try-it, architecture); honesty about
  failures published (RenderGate lists blocked sites + auto-refund);
  Soroban depth varied from none (RenderGate) to vault+policy
  (CleverCon) — depth only where the problem needs it; spending
  limits/policy/non-custodial in 4/5; MCP surface in 5/5. No evidence
  demo videos mattered there.
- **Swaps & Vaults / PaltaLabs (27 submissions):** DeFi Quest (passkey
  gamified onboarding), Verbex (AI chat + MCP over Soroswap/Blend/
  DeFindex), Soroswap Pro Trader (bot). UX layer over existing protocols
  beat deeper new protocols; real composability beat single-contract
  depth. All three winners had videos.
- **Hack Pera (72 projects, 10 winners, $25k):** Consumer won by
  demoable novelty/UX (Kale Predict, Luminate publishing on mainnet,
  BrainOn hardware); DeFi & Infra won by new primitives (Riskon credit
  scoring, Steptions options, FlashPerp) or concrete payroll pain
  (PayStream). Organizer celebrated: one team launched mainnet during
  the hackathon, 100+ users in hours, "real projects, not just demos."
  Only 1/10 winners was mainnet — mainnet is a differentiator, not a
  requirement.
- **APAC / Istanbul (RiseIn x SDF):** named local users win (Olio:
  Indonesian freelancers paid in private USDC; Pera Wallet: lira via
  local anchor to USDC + DeFindex vault + Soroban agent limits; Pacta:
  medical-tourism escrow). Stellar must be load-bearing (anchor, escrow,
  Soroban-enforced limits, passkey), not decoration. Olio won on
  testnet; its later SCF grant was rejected for no real users — traction
  is demanded at the next stage, not necessarily to win the hackathon.

### 12.3 How the 30/25/25/20 rubric maps to evidence
- Working 30: clone-and-run + live demo + tx hashes; mockups are
  detected and fatal. This is the largest single block and the
  tie-breaker.
- Innovation 25: new primitive OR real twist/UX layer over existing
  protocols both win; saturated categories (agent payments, DeFi bots,
  explorers) are penalized by field crowding, not by rule.
- Market fit 25: one named user with a specific recurring pain beats
  TAM claims; small real usage (100 users, live anchor tests) beats
  projections.
- Code 20: public repo, tests, honest scope; another developer could
  build on it (SDK/MCP/API surface counts as adoption evidence).

### 12.4 Pre-Flight Guardian fit vs this taste (estimate)
- Fits: working-product evidence is our strongest suit (live static
  demo calling Horizon mainnet keyless, seeded testnet failure txs,
  one-command CLI); named users (disbursement/payroll/NGO ops) with a
  wajib-pakai moment; safety/limits theme matches the spending-governance
  taste; labeled validation table matches RenderGate-style honesty;
  category (recipient readiness) is empty in winner lists.
- Clashes/risks: classic-payment layer, no Soroban contract — RenderGate
  proves this can still win, but Full Orbit framing celebrates 2026
  ships (ZK, smart accounts, agent payments, cross-chain, RWA), so a
  pure classic tool must explicitly connect to that mixtape (new
  stablecoins USDT0/USDe/MGUSD look-alikes, agent disbursement
  pre-flight, cross-chain payout destinations). Batch-ops market is
  narrower than consumer; pitch must be one named operator story, not
  infrastructure-for-everyone. No MCP surface yet — winners' adoption
  pattern suggests adding one.
- Adjustments that raise score without changing the core:
  1. MCP server + tiny SDK/CLI so agents and other tools can call
     pre-flight (adoption surface, Agents-edition pattern).
  2. Agent framing: "the check an agent must pass before it pays" —
     spending-governance taste, x402/MPP disbursement batches.
  3. Mixtape tie-in in README/demo data: check rows for USDT0/USDe/
     MGUSD/PYUSD destinations and look-alikes, not only USDC.
  4. Optional light Soroban module only if it enforces something real
     (e.g. read a spending-limit/policy contract or TTL check for
     contract destinations); decorative contract = negative.
  5. Short video (60-90s) selling the named-user story first minute;
     live demo + tx hashes remain the proof.
  6. README claim-to-evidence table + published failure/limitations
     list (memo-content unprovable, batch latency) — honesty pattern.
  7. Mainnet read-only checks in demo (real destinations) with testnet
     seeded failures — mainnet differentiator without custody risk.

## Status update 2026-12-16 (P0–P3, v0.7.0)

P0 audit hardening shipped (LedgerProvider, freshness gate, XDR
validation; docs/p0-audit.md). P1–P3 shipped in commits 50409e7 (P1
failure/batch-optimizer/asset registry), 4d51e6f (P2 MCP Guardian,
REST rest@1, SDP workflow), and the P3 commit (metrics publication,
property/provider-consistency tests, UX, docs). Tests 110/110.
Next phase candidates: benchmark baseline with rpc.preflightPayment
once an SDK exports it, per-row request-count recording in benchmark
runs, wider verified-issuer registry, SAC/SEP-41 coverage, pilot
validation with real operators. See docs/metrics.md, docs/roadmap.md.

## v0.8.0 hardening (16 Dec 2026) — done

P1 CSV RFC4180, P2 approval security, P3 provider-independent REST, P4 batch simulation, P5 benchmark v2 provenance separation, P6 SDP workflow demo, plus 8-direction simulation P0 closure (false GO, XDR validator, SDP CLI policy, secret redaction, per-chunk snapshots, form default, evidence/version alignment). Baseline 110/110 → 174/174 tests.
