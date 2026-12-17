# Integration guide — Stellar Gatecheck

One rule for every surface: **gatecheck before signing, re-check if time
passes, never treat `ERROR` as GO, and keep signing in your own wallet /
signer.** Gatecheck holds no keys and submits nothing.

Install: `npm install stellar-gatecheck` (installs v2.1.0, published 2026-12-16; repo v2.1.7 not on npm yet), or install from source: `git clone https://github.com/mohamad824/stellar-gatecheck` then `npm install` inside the clone. Import from the repo paths (examples use
relative imports so they run from a clone unchanged).

## JavaScript / TypeScript SDK

Subpath exports keep bundles small; core is dependency-free (Node ≥22.12 +
browser), XDR building takes the Stellar SDK as an injected dependency.

```js
import { HorizonProvider, gatecheckOne, gatecheckBatch } from "../src/core.js";
import { buildRepairPlan, buildBatchRepairPlan } from "../src/repair.js";
import { simulateSavings } from "../src/savings.js";
import { createProposal, signingHandoff, confirmTransaction } from "../src/approval.js";
import { parseSdpCsv, sdpRowsToPayments, sdpGate } from "../src/sdp.js";
import { auditClaimable, buildReclaimPlan } from "../src/claimable.js";
```

Runnable: `examples/js-sdk.mjs` (plain JS) and
`examples/typescript/gatecheck.ts` (typed, against `src/core.d.ts`).

```js
const client = new HorizonProvider("mainnet"); // or "testnet"
const result = await gatecheckOne(
  { destination, amount: "25", assetCode: "USDC", assetIssuer, source },
  client, { includeContext: true });
if (result.status !== "GO") {
  const plan = buildRepairPlan(result, {});
  // plan.status: GO AFTER REPAIR / BLOCKED ON RECIPIENT / ...; plan.steps[]
}
```

Notes: amounts are decimal strings (plain form ≤7 fraction digits; exact exponent form like `2.5e1` also accepted for user input and canonicalized to plain decimal — provider data stays strict plain-decimal); pass `source` to
enable sender-readiness checks; `gatecheckBatch` dedupes destinations,
caches per session, and aggregates shared trustline capacity / sender
balance across rows. Every verdict carries `provenance` and a receipt
digest — persist both with your payment record.

## Payment gateway

Wrap your send function so a non-GO payment is blocked **before** signing
with a repair plan attached, instead of failing on-chain:
`examples/payment-gateway.mjs` (`gatecheckGate(sendFn, { network,
allowRisky })`). Decide explicitly whether `RISKY` sends (default: block).

## Wallet

`examples/wallet-handoff.mjs`: verdict → repair plan → digest-bound
proposal → SEP-7 pay link for GO rows; on human approval,
`signingHandoff` returns unsigned XDR per step for the wallet's
`signTransaction(xdr, { networkPassphrase })` (SEP-43-style). Signing and
submission stay in the wallet. Never paste a secret key into Gatecheck.

Handoff validation (fail-closed): the **total** fund movement across
every payment/claimable/createAccount operation in every step must not
exceed the approved amount — or an explicit `approvedTotalAmount` the
host set on the proposal *before* human approval (e.g. a 1 XLM
create-account starting balance plus a 0.5 XLM payment needs
`approvedTotalAmount: "1.5"` shown to the human; it is never derived
from the step list). Repair alternatives (claimable fallback, split
tranches) are exclusive with the primary payment step: material for
both is refused as an ambiguous handoff, and CLI/MCP/batch surfaces
withhold alternative XDR unless that path is chosen explicitly
(`--claimable` / `preferClaimable`, which the proposal binds in
`repairOptions` so a handoff rebuild uses the same options).
Claimable claimants must include the approved destination (only the
sender may be an extra reclaim claimant); sponsored create-trustline
must match the exact begin/create(0)/changeTrust/end sequence with the
destination as co-signer; replace-issuer validates against the
digest-bound target asset in step `params` (legacy proposals without
params fail closed — re-propose). Path payments spending a different
asset than approved are refused. **Self-approval boundary:** the module
binds approval to the exact proposal digest; it does not prove a human
approved. The host must gate attestation to an authenticated human
session/signature, or supply a `trustedVerifier` — an agent asserting
its own approval is a host failure, not a module guarantee.

## Stellar Disbursement Platform (SDP) — example adapter

`examples/sdp-gate.mjs` + `examples/sdp-disbursement-sample.csv`, or
`SOURCE=YOUR_DISTRIBUTION_G_ADDRESS node cli.mjs sdp-gate examples/sdp-disbursement-sample.csv USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN --source "$SOURCE" --manifest out.csv`. Rows with a `walletAddress` are
gatechecked; rows without one are `NEEDS_REGISTRATION`; output is an
`APPROVE_TO_SEND` / `HOLD_DO_NOT_APPROVE_YET` decision, repair steps
grouped by signer, and an operator manifest CSV. Each verdict must bind
to its row (destination/amount/asset/source/network) and be fresh
(`checkedAt` within 300 s by default), otherwise the row holds
(`HOLD_VERDICT_MISMATCH` / `HOLD_VERDICT_STALE`). The manifest carries
asset/source/network, batch and payable totals, `generatedAt`,
`expiresAt`, and a SHA-256 `manifestHash`; middleware refuses expired
or hash-mismatched manifests under every policy. When any row holds,
allowance is only for a **filtered** disbursement containing exactly
`payableRows` (`scope: "filtered_payable_only"`) — without that list
the decision fails closed (`HOLD_ROWS_NOT_FILTERED`), because READY on
the original batch would pay the held rows. **Honest boundary: an
example adapter, not an official SDF plugin, with no access to any
production SDP instance** — wiring it into SDP's approve/start flow is the
operator's integration step.

## CLI / CI-CD

```bash
node cli.mjs batch sample-payments.csv --json   # exit 1 if any WILL FAIL
node cli.mjs batch sample-payments.csv --repair --manifest repair.csv  # sample rows are GO; use your disbursement CSV for a real gate
node cli.mjs simulate-savings --monthly-volume 10000 --payments 500 \
  --failure-rate 0.05 --cost-per-failure 12 --prevention 0.9
```

Gate a payout file in CI before it can be released:
`examples/ci-cd/gatecheck-gate.example.yml` (GitHub Actions **example
file** — copy it into your own repo's `.github/workflows/` to activate;
it is deliberately not an active workflow in this repo) and
`examples/ci-cd/README.md` for generic CI. CSV columns:
`destination,asset_code,asset_issuer,amount,memo,source`.

## MCP agent

```bash
npm run mcp   # stdio MCP server
```

Tools: `gatecheck_check`, `gatecheck_batch`, `gatecheck_repair`,
`gatecheck_batch_repair`, `gatecheck_propose`,
`gatecheck_signing_handoff`, `gatecheck_confirm`, `savings_simulation`,
`claimable_audit`, `asset_verify`, `failure_risk`,
`batch_intelligence`, `validate_xdr`, `verify_receipt`,
`batch_optimize`, `diagnose_payment`, `policy_status`,
`policy_reserve_preview`, `receipt_anchor_status` (19 tools). Client config and the safe agent loop (propose →
**human** approval → handoff → confirm; the host must gate approval to a
human — the digest binds approval to the exact proposal, it does not
prove who approved) are in `examples/mcp-agent/`.

## Claimable-balance audit

```bash
SPONSOR=YOUR_SPONSOR_G_ADDRESS
node cli.mjs audit-claimable "$SPONSOR" --xdr  # add --role claimant if needed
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
operator cost/hour. Outputs: expected failures, loss without gatecheck,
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
- TypeScript: declarations ship for all 36 exports (root + 35
  subpaths; dynamic APIs are permissive `any`-typed by design).
  `npm run typecheck` (pinned typescript 5.9.3) checks the consumer
  project in `examples/typescript-consumer/`; see also
  `examples/typescript/`.
