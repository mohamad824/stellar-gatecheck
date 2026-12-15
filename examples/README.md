# Integration examples

Install from source: **Do not `npm install stellar-preflight`**: the unscoped name on npm belongs to a different project, not this one. This project is not published to npm yet (a scoped publish name is undecided) — install from source: `git clone https://github.com/mohamad824/stellar-preflight` then `npm install` inside the clone.

```bash
git clone https://github.com/mohamad824/stellar-preflight
cd stellar-preflight && npm install
```

```js
import { HorizonClient, preflightOne } from "stellar-preflight";
import { buildRepairPlan } from "stellar-preflight/repair";
import { simulateSavings } from "stellar-preflight/savings";
import { createProposal, signingHandoff, confirmTransaction } from "stellar-preflight/approval";
import { parseSdpCsv, sdpGate } from "stellar-preflight/sdp";
```

Full walkthrough: [`docs/developer-onboarding.md`](../docs/developer-onboarding.md)
and [`docs/integration-guide.md`](../docs/integration-guide.md).

| Example | Surface | What it shows |
|---|---|---|
| `js-sdk.mjs` | JavaScript SDK | Single check, repair plan, batch summary, savings simulation |
| `typescript/preflight.ts` | TypeScript SDK | Typed core usage (`src/core.d.ts`); subpath typing limits noted |
| `payment-gateway.mjs` | Payment gateway | Middleware gate: check → block with repair plan, or send |
| `wallet-handoff.mjs` | Wallet | SEP-7 link + digest-bound proposal for wallet `signTransaction` (SEP-43-style); signing stays in the wallet |
| `sdp-gate.mjs` + `sdp-disbursement-sample.csv` | SDP disbursement | Import SDP instruction CSV, gate approve/send, repair grouping, operator manifest. **Example adapter, not an official SDF plugin; no production SDP instance access.** |
| `ci-cd/` | CLI / CI-CD | Batch gate (exit 1 on WILL FAIL) + GitHub Actions **example** workflow file (copy into your repo to activate; not active here) |
| `mcp-agent/` | MCP agent | Client config + propose → human approval → signing handoff → confirm loop |

Every surface follows the same rule: pre-flight before signing, re-check
if time passes, never treat `ERROR` as GO, signing stays in your wallet.
