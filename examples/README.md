# Integration examples

Install from npm: `npm install stellar-gatecheck` (`stellar-gatecheck@2.1.0` published on npm 2026-12-16, maintainer mzul7734, registry-verified; repo v2.1.3 not on npm yet). Or install from source: `git clone https://github.com/mohamad824/stellar-gatecheck` then `npm install` inside the clone.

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

## Verified run commands (2026-12-17, live mainnet read-only)

```bash
# SDK: verdict GO for genuine Circle USDC to a known holder
node examples/js-sdk.mjs GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH 25 USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN
# REST: start the server, then the client (asset identity + failure classify)
node cli.mjs rest 8787 &
node examples/rest-client.mjs
# MCP: stdio server, 19 tools (tools/list verified)
npm run mcp
```

These are self-built integration examples against live Horizon/fixture
data — not third-party integrations, and no production user is claimed.

Every surface follows the same rule: gatecheck before signing, re-check
if time passes, never treat `ERROR` as GO, signing stays in your wallet.
