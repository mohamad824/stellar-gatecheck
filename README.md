# Stellar Pre-Flight

**The check a Stellar payment must pass before it is sent.**

Paste a destination + asset + amount, or upload a disbursement CSV, and get a
per-row verdict — **GO / RISKY / WILL FAIL** — with the exact reason and fix,
before anything is signed. Built for disbursement teams, payroll, NGOs,
merchants, DAO treasuries, and agents that pay.

Live demo: https://mohamad824.github.io/stellar-preflight/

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
| Destination address checksum (G/M), amount, issuer format | WILL FAIL if invalid |
| Account exists on-chain | WILL FAIL `op_no_destination` |
| Trustline for exact CODE:ISSUER | WILL FAIL `op_no_trust` |
| Trustline authorized by issuer | WILL FAIL `op_not_authorized` |
| Amount vs remaining capacity (limit − balance − buying liabilities) | WILL FAIL `op_line_full` |
| SEP-29 `config.memo_required` without memo/muxed id | WILL FAIL (uncredited) |
| Look-alike issuer vs known-issuer registry (USDC, EURC, PYUSD, AQUA, yXLM, BENJI, USDT0) | RISKY |
| Issuer clawback enabled | RISKY |
| Issuer freeze (revocable) / auth-required flags | info |
| Muxed destination, muxed+memo conflict | info / RISKY |
| Native XLM reserve context | info |

Every finding carries severity, reason, fix, source endpoint, and timestamp.
GO rows get a SEP-7 pay link and (in the web UI) an unsigned XDR to sign in
your own wallet. Reports export as JSON/CSV.

## How to run (one command)

```bash
npm install
npm run demo        # live mainnet read-only demo rows
npm test            # unit tests
node cli.mjs check <destination> 25 USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN
node cli.mjs batch payments.csv          # columns: destination,asset_code,asset_issuer,amount,memo
node cli.mjs batch payments.csv --json   # machine-readable; exit 1 if any WILL FAIL
npm run mcp                              # MCP server (stdio) for agents
npm run seed                             # fresh testnet ground-truth validation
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
| Verdicts match real payment outcomes | `data/validation.json`: 6 seeded testnet scenarios, verdict computed **before** each attempt — 6/6 correct, incl. real `op_line_full` / `op_no_trust` / `op_no_destination` failures and a successful GO payment (tx `999a03e8…dcb15`). Reproduce: `npm run seed` |
| Look-alike hazard is real | Horizon `/assets?asset_code=USDC`, 15 Dec 2026: 584 issuers; Circle 2,649,371 authorized accounts vs 3,562 next. Registry in `src/core.js` with verification note |
| Works live on mainnet, keyless | `npm run demo` and the live demo call Horizon mainnet directly from the browser |
| No custody | No secret-key code path in product; XDR output is unsigned; seeding keys are generated in memory and never written |
| Batch is practical | Dedupe + per-session cache + concurrency pool + progress; CLI exit code for CI gating |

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

## Architecture

- `src/core.js` — verdict engine + Horizon client + CSV parser + registry.
  Pure, dependency-free, runs in Node and browser.
- `cli.mjs` — check / batch / demo. `mcp.mjs` — MCP stdio server.
- `index.html`, `app.js`, `styles.css` — static web UI (GitHub Pages).
- `scripts/seed-testnet.mjs` — friendbot-seeded validation scenarios.
- `test/` — unit tests (`node --test`).

MIT licensed. Built during Stellar Hacks: Full Orbit (Dec 2026).
