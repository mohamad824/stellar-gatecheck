# Integration examples

Install from source: This project is not published to npm yet (both `stellar-gatecheck` and the scoped name return 404 on the registry, checked 2026-12-16) (scoped name `@mohamad824/stellar-gatecheck` integrated, publish pending) — install from source: `git clone https://github.com/mohamad824/stellar-gatecheck` then `npm install` inside the clone.

```bash
git clone https://github.com/mohamad824/stellar-gatecheck
cd stellar-gatecheck && npm install
```

```js
import { HorizonProvider, gatecheckOne } from "../src/core.js";
import { buildRepairPlan } from "../src/repair.js";
import { simulateSavings } from "../src/savings.js";
import { createProposal, signingHandoff, confirmTransaction } from "../src/approval.js";
import { parseSdpCsv, sdpGate } from "../src/sdp.js";
```

Full walkthrough: [`docs/developer-onboarding.md`](../docs/developer-onboarding.md)
and [`docs/integration-guide.md`](../docs/integration-guide.md).

| Example | Surface | What it shows |
|---|---|---|
| `js-sdk.mjs` | JavaScript SDK | Single check, repair plan, batch summary, savings simulation |
| `typescript/gatecheck.ts` | TypeScript SDK | Typed core usage (`src/core.d.ts`); subpath typing limits noted |
| `payment-gateway.mjs` | Payment gateway | Middleware gate: check → block with repair plan, or send |
| `wallet-handoff.mjs` | Wallet | SEP-7 link + digest-bound proposal for wallet `signTransaction` (SEP-43-style); signing stays in the wallet |
| `sdp-gate.mjs` + `sdp-disbursement-sample.csv` | SDP disbursement | Import SDP instruction CSV, gate approve/send, repair grouping, operator manifest. **Example adapter, not an official SDF plugin; no production SDP instance access.** |
| `ci-cd/` | CLI / CI-CD | Batch gate (exit 1 on WILL FAIL) + GitHub Actions **example** workflow file (copy into your repo to activate; not active here) |
| `mcp-agent/` | MCP agent | Client config + propose → human approval → signing handoff → confirm loop |
| `consumer-xdr-json.mjs` | CLI consumer | Runs `check --repair --xdr --json` as an external integrator, parses stdout JSON, decodes unsigned XDR (live mainnet read-only) |
| `consumer-xdr-consistency.mjs` | CLI + MCP consumer | Same payment via CLI JSON and MCP `gatecheck_repair`; decoded XDR operations must match semantically (sequence/timebounds excluded) |
| `host-approval.mjs` | Host approval | Host Ed25519 key signs the canonical approval payload; forged approval rejected; prints the `GATECHECK_APPROVAL_PUBLIC_KEY_B64` to configure MCP |

Every surface follows the same rule: gatecheck before signing, re-check
if time passes, never treat `ERROR` as GO, signing stays in your wallet.
