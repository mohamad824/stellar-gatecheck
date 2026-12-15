# Integration examples

Install (one command, from npm once published / from this repo today):

```bash
npm install stellar-preflight   # or: git clone + npm install
```

```js
import { HorizonClient, preflightOne } from "stellar-preflight";
import { buildRepairPlan } from "stellar-preflight/repair";
import { simulateSavings } from "stellar-preflight/savings";
import { createProposal, signingHandoff, confirmTransaction } from "stellar-preflight/approval";
import { parseSdpCsv, sdpGate } from "stellar-preflight/sdp";
```

- `payment-gateway.mjs` — middleware gate in front of a gateway send function: check → block with repair plan, or send.
- `wallet-handoff.mjs` — SEP-7 link + digest-bound proposal for wallet `signTransaction` (SEP-43-style); signing stays in the wallet.
- `sdp-gate.mjs` + `sdp-disbursement-sample.csv` — Stellar Disbursement Platform adapter example: import SDP instruction CSV, gate approve/send, repair grouping, operator manifest. **Example adapter, not an official SDF plugin; no production SDP instance access.**
