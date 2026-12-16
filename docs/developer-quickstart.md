# Developer quickstart — Stellar Gatecheck in 5 minutes

Gatecheck checks whether a Stellar payment **can** succeed
(recipient + optional sender readiness) before anything is signed,
and produces a **Repair Plan** (ordered, signer-labelled, unsigned
XDR) for rows that would fail. It never holds keys, never signs,
never submits. Current version: **v2.1.0** (final packaging; not yet on npm).

> ⚠️ **Install from source — npm is not published yet.**
> Do **not** run `npm install stellar-gatecheck` yet: nothing is
> published under that name (registry 404, checked 2026-12-16). The prepared scoped
> candidate name is `@mohamad824/stellar-gatecheck`, but it is **not
> published** (registry 404; scope ownership not yet verified — see
> [npm-publishing.md](npm-publishing.md)), so
> `npm install @mohamad824/stellar-gatecheck` will not work either.
> Until a scoped publish is announced, clone this repo and import
> from clone paths, exactly as below. Do not use bare
> `"stellar-gatecheck"` import specifiers.

Prerequisite: Node.js **>= 22.12.0** (`engines` in `package.json`).

## Minute 0–1: clone and sanity-check

```bash
git clone https://github.com/mohamad824/stellar-gatecheck
cd stellar-gatecheck
npm install
npm run demo   # live mainnet read-only demo rows
```

`npm run demo` exits **1 by design**: the demo includes a look-alike
USDC issuer row that must come back `WILL_FAIL`, alongside a
known-issuer USDC row and an XLM row. Each verdict prints its
findings (reason + fix), provenance (ledger sequence, checked-at,
validity), and a SHA-256 receipt digest. Nothing is signed or sent.

## Minute 1–2: CLI — check one payment, gate a batch

```bash
# One payment (add --from "$SENDER" to also check sender readiness)
DEST=GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH  # sample holder; replace with your destination
SENDER=YOUR_SENDER_G_ADDRESS  # replace with your sender G address
node cli.mjs check "$DEST" 25 USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN --from "$SENDER"

# A disbursement CSV (columns: destination,asset_code,asset_issuer,amount,memo,source)
node cli.mjs batch sample-payments.csv --json
# exit 1 if any row WILL FAIL — drop this into CI as a pre-send gate

# Repair plans for non-GO rows, as a signer-grouped manifest
node cli.mjs batch sample-payments.csv --repair --manifest repair.csv  # sample rows are GO; use your disbursement CSV for a real gate
```

Verdicts are `GO` / `RISKY` / `WILL_FAIL` / `ERROR`. **GO is not a
guarantee** — it describes ledger state at the checked ledger;
re-run gatecheck immediately before signing. Never treat `ERROR`
or `BLOCKED ON RECIPIENT/ISSUER` as GO. Full CLI surface:
`node cli.mjs --help`.

## Minute 2–4: SDK — embed it in your service

Imports are relative clone paths until the scoped package is
published. Save this as `quickstart.mjs` in the clone root:

```js
import { HorizonProvider, gatecheckOne, gatecheckBatch, summarize }
  from "./src/core.js";
import { buildRepairPlan } from "./src/repair.js";

const client = new HorizonProvider("mainnet"); // or "testnet"

// 1) Single payment: verdict + findings + provenance + receipt.
const result = await gatecheckOne(
  {
    destination: "GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH",
    amount: "25",
    assetCode: "USDC",
    assetIssuer: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
    source: "", // set your sender G... to enable sender checks
  },
  client,
  { includeContext: true },
);
console.log(result.status, result.findings.map((f) => f.code));
console.log("provenance:", result.provenance);
console.log("receipt:", result.receipt?.digest);

// 2) Non-GO: ordered repair steps grouped by signer.
if (result.status !== "GO") {
  const plan = buildRepairPlan(result, {});
  console.log(plan.status, plan.steps.length, "repair step(s)");
}

// 3) Batch: dedupe + cache + shared-capacity aggregation across rows.
const batch = await gatecheckBatch(
  [{ destination: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
     amount: "5", assetCode: "XLM", assetIssuer: "", source: "" }],
  client,
);
console.log("batch summary:", summarize(batch));
```

```bash
node quickstart.mjs
DEST=GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH
node examples/js-sdk.mjs "$DEST" 25 USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN --from YOUR_SENDER_G_ADDRESS  # add --testnet for testnet
```

`src/core.js` is dependency-free (Node + browser); all ledger reads
go through the `LedgerProvider` abstraction in `src/provider.js`
(Horizon full capability, Stellar RPC via injected SDK with typed
capability gaps). Subpath map and REST reference: [api.md](api.md).
Runnable examples for gateway, wallet handoff, SDP gate, and CI:
[../examples/README.md](../examples/README.md).

## Minute 4–5: MCP — give your agent a guarded gatecheck

```bash
npm run mcp   # stdio MCP server (mcp.mjs), 19 tools
```

Point your MCP client at the clone (use the absolute path to
`mcp.mjs` on your machine):

```json
{ "mcpServers": { "stellar-gatecheck": { "command": "node", "args": ["/absolute/path/to/stellar-gatecheck/mcp.mjs"] } } }
```

Tools include `gatecheck_check`, `gatecheck_batch`,
`gatecheck_repair`, `gatecheck_propose`,
`gatecheck_signing_handoff`, `gatecheck_confirm`, `asset_verify`,
`diagnose_payment`, `policy_status`, and
`receipt_anchor_status` (full list in [mcp.md](mcp.md)). No tool
signs, submits, or holds keys; secret-looking arguments are
rejected before any ledger read. The safe agent loop is
**propose → human approval → signing handoff → confirm**: the host
must gate the approval step to an authenticated human, because the
approval digest proves the approval matches the exact proposal, not
who produced it. Optional host-side risk policy (allowlist, spending
limits, cross-call reservations): set `GATECHECK_POLICY_PATH` as
documented in [mcp.md](mcp.md) and
[agent-risk-policies.md](agent-risk-policies.md).

## Verify your setup

```bash
npm test   # offline unit tests, mocked Horizon
```

Then decide, before wiring anything to real money:

- [ ] Your policy for `RISKY` (block, warn, or allow with logging)
      and for `ERROR` (retry — never GO).
- [ ] The gate sits **before** signing, with a re-check immediately
      before submit if time passes between check and send.
- [ ] Verdict receipt digest + provenance are logged with the
      payment record.
- [ ] Sender `source` is supplied wherever sender readiness matters
      (without it, only the recipient is checked).
- [ ] Your own failure rate is measured before quoting any savings
      figure — `simulate-savings` is a labelled simulation, not
      proven savings.

## Where to go next

- Deeper onboarding + surface picker:
  [developer-onboarding.md](developer-onboarding.md)
- Integration patterns: [integration-guide.md](integration-guide.md)
- API / subpaths / REST: [api.md](api.md) · MCP: [mcp.md](mcp.md)
- Error codes: [error-codes.md](error-codes.md) ·
  Troubleshooting: [troubleshooting.md](troubleshooting.md)
- Security model: [security-model.md](security-model.md) ·
  [../SECURITY.md](../SECURITY.md)
- Disbursing for real? Join the [pilot program](pilot-program.md)
  (honest status: zero pilots so far) — a shadow pilot on one batch
  is the fastest way to learn whether this fits your flow.
