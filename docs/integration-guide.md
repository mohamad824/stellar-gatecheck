# Integration guide — Stellar Pre-Flight

One rule for every surface: **pre-flight before signing, re-check if time
passes, never treat `ERROR` as GO, and keep signing in your own wallet /
signer.** Pre-Flight holds no keys and submits nothing.

Install: **Do not `npm install stellar-preflight`**: the unscoped name on npm belongs to a different project, not this one. This project is not published to npm yet (scoped name `@mohamad824/stellar-preflight` integrated, publish pending) — install from source: `git clone https://github.com/mohamad824/stellar-preflight` then `npm install` inside the clone. Import from the repo paths (examples use
relative imports so they run from a clone unchanged).

## JavaScript / TypeScript SDK

Subpath exports keep bundles small; core is dependency-free (Node ≥22.12 +
browser), XDR building takes the Stellar SDK as an injected dependency.

```js
import { HorizonProvider, preflightOne, preflightBatch } from "../src/core.js";
import { buildRepairPlan, buildBatchRepairPlan } from "../src/repair.js";
import { simulateSavings } from "../src/savings.js";
import { createProposal, signingHandoff, confirmTransaction } from "../src/approval.js";
import { parseSdpCsv, sdpRowsToPayments, sdpGate } from "../src/sdp.js";
import { auditClaimable, buildReclaimPlan } from "../src/claimable.js";
```

Runnable: `examples/js-sdk.mjs` (plain JS) and
`examples/typescript/preflight.ts` (typed, against `src/core.d.ts`).

```js
const client = new HorizonProvider("mainnet"); // or "testnet"
const result = await preflightOne(
  { destination, amount: "25", assetCode: "USDC", assetIssuer, source },
  client, { includeContext: true });
if (result.status !== "GO") {
  const plan = buildRepairPlan(result, {});
  // plan.status: GO AFTER REPAIR / BLOCKED ON RECIPIENT / ...; plan.steps[]
}
```

Notes: amounts are plain decimals (≤7 fraction digits); pass `source` to
enable sender-readiness checks; `preflightBatch` dedupes destinations,
caches per session, and aggregates shared trustline capacity / sender
balance across rows. Every verdict carries `provenance` and a receipt
digest — persist both with your payment record.

## Payment gateway

Wrap your send function so a non-GO payment is blocked **before** signing
with a repair plan attached, instead of failing on-chain:
`examples/payment-gateway.mjs` (`preflightGate(sendFn, { network,
allowRisky })`). Decide explicitly whether `RISKY` sends (default: block).

## Wallet

`examples/wallet-handoff.mjs`: verdict → repair plan → digest-bound
proposal → SEP-7 pay link for GO rows; on human approval,
`signingHandoff` returns unsigned XDR per step for the wallet's
`signTransaction(xdr, { networkPassphrase })` (SEP-43-style). Signing and
submission stay in the wallet. Never paste a secret key into Pre-Flight.

## Stellar Disbursement Platform (SDP) — example adapter

`examples/sdp-gate.mjs` + `examples/sdp-disbursement-sample.csv`, or
`node cli.mjs sdp-gate disbursement.csv USDC:<issuer> --source
<distribution G...> --manifest out.csv`. Rows with a `walletAddress` are
pre-flighted; rows without one are `NEEDS_REGISTRATION`; output is an
`APPROVE_TO_SEND` / `HOLD_DO_NOT_APPROVE_YET` decision, repair steps
grouped by signer, and an operator manifest CSV. **Honest boundary: an
example adapter, not an official SDF plugin, with no access to any
production SDP instance** — wiring it into SDP's approve/start flow is the
operator's integration step.

## CLI / CI-CD

```bash
node cli.mjs batch payments.csv --json   # exit 1 if any WILL FAIL
node cli.mjs batch payments.csv --repair --manifest repair.csv
node cli.mjs simulate-savings --monthly-volume 10000 --payments 500 \
  --failure-rate 0.05 --cost-per-failure 12 --prevention 0.9
```

Gate a payout file in CI before it can be released:
`examples/ci-cd/preflight-gate.example.yml` (GitHub Actions **example
file** — copy it into your own repo's `.github/workflows/` to activate;
it is deliberately not an active workflow in this repo) and
`examples/ci-cd/README.md` for generic CI. CSV columns:
`destination,asset_code,asset_issuer,amount,memo,source`.

## MCP agent

```bash
npm run mcp   # stdio MCP server
```

Tools: `preflight_check`, `preflight_batch`, `preflight_repair`,
`preflight_batch_repair`, `preflight_propose`,
`preflight_signing_handoff`, `preflight_confirm`, `savings_simulation`,
`claimable_audit`, `asset_verify`, `failure_risk`,
`batch_intelligence`, `validate_xdr`, `verify_receipt`,
`batch_optimize`, `diagnose_payment`, `policy_status`,
`policy_reserve_preview`, `receipt_anchor_status` (19 tools). Client config and the safe agent loop (propose →
**human** approval → handoff → confirm; the host must gate approval to a
human — the digest binds approval to the exact proposal, it does not
prove who approved) are in `examples/mcp-agent/`.

## Claimable-balance audit

```bash
node cli.mjs audit-claimable <sponsor G...> [--role claimant] [--xdr]
```

Classifies balances `PROVABLY_DEAD` / `CLAIMABLE_NOW` /
`RECOVERABLE_BY_SPONSOR` / `RECOVERABLE_BY_ISSUER` / `AT_RISK` /
`UNKNOWN` (conservative: never falsely "stranded") and can emit unsigned
batch reclaim XDR. See README for the method and mainnet scan results.

## Cost-saving simulation

Web calculator, CLI `simulate-savings`, MCP `savings_simulation`, and
`simulateSavings()` share one model (`src/savings.js`). Inputs: monthly
volume (or batch size × batches/month), failure rate (preset or your
measured %), prevention rate, cost per failed payment, recovery minutes,
operator cost/hour. Outputs: expected failures, loss without pre-flight,
residual failures/loss, savings, recovery hours saved — monthly and
yearly, with every assumption labelled. **Simulation on stated
assumptions, not proven savings**; the measured anchor is a 0.161%
mainnet sample floor (bot-dominated; off-chain-prevented failures never
reach the ledger).

## Compatibility

- Node ≥22.12 (`engines` in `package.json`); core also runs in browsers
  (dependency-free ESM). `@stellar/stellar-sdk` ^17.5.0 is the only
  runtime dependency, used for unsigned-XDR building.
- Networks: Stellar mainnet + testnet. All ledger reads go through the
  `LedgerProvider` abstraction (`src/provider.js`, subpath
  `src/provider.js`): `HorizonProvider` (keyless, CORS-open;
  `HorizonClient` is a back-compat alias) or `RpcProvider` (Stellar RPC
  via an injected `@stellar/stellar-sdk`). RPC capability gaps (no
  claimable listing, no asset holder stats, no operation-level tx
  confirmation) throw typed `CAPABILITY_UNAVAILABLE` errors — see
  `PROVIDER_CAPABILITIES` and `docs/p0-audit.md`.
- Freshness: GO requires readable, fresh ledger data. Unreadable base
  reserve/fee/ledger or a stale ledger downgrades to RISKY with
  `provenance.freshness` / `provenance.uncertainty` stating why.
- TypeScript: declarations ship for core, provider, repair, claimable,
  tracking and xdr entries; other subpaths are plain ESM — see
  `examples/typescript/`.
