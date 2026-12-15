# Stellar Pre-Flight

**The check a Stellar payment must pass before it is sent — the mandatory pre-flight before an agent pays, in the 2026 agent-payments stack.**

Paste a destination + asset + amount, or upload a disbursement CSV, and get a
per-row verdict — **GO / RISKY / WILL FAIL** — with the exact reason and fix,
before anything is signed. Built for disbursement teams, payroll, NGOs,
merchants, DAO treasuries, and agents that pay.

Live demo: https://mohamad824.github.io/stellar-preflight/ · Evidence: https://mohamad824.github.io/stellar-preflight/evidence.html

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
Nobody offered a public, no-account, batch recipient pre-flight. This is that
layer — independent of any wallet or executor, and it never touches keys.

## What it checks

| Check | Verdict |
|---|---|
| Destination address checksum (G/M), plain-decimal amount (≤7 fraction digits, int64 stroops), asset code (1–12 alnum), issuer G-address, memo ≤28 bytes | WILL FAIL if invalid, locally, no network needed |
| Account exists on-chain | WILL FAIL `op_no_destination` |
| Trustline for exact CODE:ISSUER | WILL FAIL `op_no_trust` |
| Trustline authorized by issuer | WILL FAIL `op_not_authorized` |
| Amount vs remaining capacity (limit − balance − buying liabilities), exact stroop arithmetic | WILL FAIL `op_line_full` |
| SEP-29 `config.memo_required` without memo/muxed id | WILL FAIL (uncredited) |
| Look-alike issuer vs known-issuer registry (USDC, EURC, PYUSD, AQUA, yXLM, BENJI, USDT0) | RISKY |
| Issuer clawback enabled **and** this trustline clawback-enabled | RISKY (info if trustline predates the flag) |
| Issuer account does not exist on this network | WILL FAIL `issuer_not_found` |
| Issuer flags unreadable (Horizon error) | RISKY — never a silent flag-unchecked GO |
| Issuer freeze (revocable) / auth-required flags | info |
| Muxed destination, muxed+memo conflict | info / RISKY |
| Native XLM reserve context | info |
| **Sender readiness (optional `source`)**: sender exists, holds the asset (`op_src_no_trust`), authorized (`op_src_not_authorized`), spendable balance − selling liabilities covers amount (`op_underfunded`), native spendable above reserve covers amount + fee | WILL FAIL with the predicted result code |
| Fee estimate from Horizon `/fee_stats` (mode + p90 actually charged) | attached to every verdict |
| Verdict receipt: canonical-JSON SHA-256 digest of payment + verdict + finding codes + network + timestamp | attached to every verdict; tamper-evident log/attach proof of what was checked |

Every finding carries severity, reason, fix, source endpoint, and timestamp.
GO rows get a SEP-7 pay link and (in the web UI) an unsigned XDR to sign in
your own wallet. Reports export as JSON/CSV.

## How to run (one command)

```bash
npm install
npm run demo        # live mainnet read-only demo rows
npm test            # unit tests
node cli.mjs check <destination> 25 USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN --from <sender G...>
node cli.mjs batch payments.csv          # columns: destination,asset_code,asset_issuer,amount,memo,source
node cli.mjs batch payments.csv --json   # machine-readable; exit 1 if any WILL FAIL
npm run mcp                              # MCP server (stdio) for agents
npm run seed                             # fresh testnet ground-truth validation (25 recipient scenarios)
npm run validate-sender                  # sender-side testnet ground truth (5 scenarios)
npm run stress                           # mainnet consistency 5x + 50-row batch timing
```

Web UI is static (`index.html` + `app.js` + `src/core.js`); serve the folder
with any static server or use the live demo. Horizon calls are keyless and
CORS-open, so the browser talks to Horizon directly — no proxy, no API key.

### MCP (agents must pre-flight before paying)

Tools: `preflight_check`, `preflight_batch`. Example client config:

```json
{ "mcpServers": { "stellar-preflight": { "command": "node", "args": ["mcp.mjs"] } } }
```

## Claim → evidence

| Claim | Evidence |
|---|---|
| Verdicts match real payment outcomes | `data/validation.json`: **25/25 seeded testnet recipient scenarios correct**; `data/sender-validation.json`: **5/5 sender scenarios correct** (funded GO, `op_underfunded` asset + native, `op_src_no_trust`, native GO) — **30/30 total**, public evidence page at /evidence.html, verdict computed **before** each attempt — native/trustline GO, exact trustline boundary GO, over-by-0.0000001 `op_line_full`, `op_no_trust`, `op_no_destination` (asset + native), memo-required missing/with memo, muxed to memo-required account, look-alike and clawback RISKY payments attempted and succeeding, unauthorized → authorized → frozen trustline, below-minimum-reserve receiver, invalid amount/address/code/issuer/memo rejected locally, mixed batch, CSV robustness. Full testnet tx hashes in the table below. Reproduce: `npm run seed` |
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
| destination below minimum reserve receives XLM | GO | `92bec038a7cd9c6b15c8ca26c444a4bd134eadb3d807dfbbe0fda7155a3f0ef5` |
| authorized after issuer approval | GO | `48a71a0e0ca77f4563eef8d2dd1c2ff7a1e1c675a3d314789d5c8976b12294da` |

## What this does not claim

- It does not claim a GO payment will succeed end-to-end: chain state can change between check and send, and without a `source` the sender is unchecked. A verdict receipt proves what was checked, not that a payment will succeed; it is a digest, not a signature.
- It does not claim a RISKY asset is a scam or a look-alike destination is wrong — RISKY is evidence (unregistered issuer, clawback enabled), not proof.
- It does not claim memo content is correct, only whether a memo/muxed id is required and present.
- It does not claim the known-issuer registry is complete: it covers seven verified codes; unregistered codes get no look-alike verdict either way.
- It does not claim wild-account accuracy: 25/25 is seeded testnet ground truth, stated as such.
- It is not a wallet, executor, or anti-scam signer screen, and it never holds keys or funds.

## Honest limitations

- Memo **content** correctness cannot be proven on-chain; we flag
  memo-required destinations, we cannot prove your memo value is right.
- A RISKY verdict is evidence, not proof a destination is wrong. Look-alike
  detection covers registered codes; USDe/MGUSD are deliberately unregistered
  because no issuer could be verified confidently on 15 Dec 2026.
- Public Horizon throughput is ~2–3 req/s from our test environment; a
  500-row CSV of unique destinations takes minutes. Dedupe helps real
  disbursement files, which repeat destinations/assets.
- Horizon is nearing end-of-life upstream; it is isolated behind one client
  module (`HorizonClient` in `src/core.js`) for a future RPC migration.
- Validation scenarios are seeded ground truth, not wild-account accuracy.
- Amounts must be plain decimals; exponent/hex forms some SDKs accept are
  rejected as format errors so a disbursement file means one thing everywhere.
- Sender-side checks run only when `source` is provided (CLI `--from`, CSV
  `source` column, MCP/UI field); recipient-only rows can still fail if the
  sender cannot fund them. Fee estimate is recent-ledger mode/p90, not a quote.

## Architecture

- `src/core.js` — verdict engine (recipient + sender) + Horizon client + CSV
  parser + registry + fee estimate + verdict receipts. Pure, dependency-free,
  runs in Node and browser; `src/core.d.ts` ships types, package is
  npm-ready (`exports`, `bin: stellar-preflight`, zero runtime dependencies).
- `cli.mjs` — check / batch / demo. `mcp.mjs` — MCP stdio server.
- `index.html`, `app.js`, `styles.css` — static web UI (GitHub Pages).
- `scripts/seed-testnet.mjs` — friendbot-seeded validation scenarios.
- `test/` — unit tests (`node --test`).

MIT licensed. Built during Stellar Hacks: Full Orbit (Dec 2026).
