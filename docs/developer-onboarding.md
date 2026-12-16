# Developer onboarding — Stellar Pre-Flight

Pre-Flight checks whether a Stellar payment **can** succeed (recipient +
optional sender readiness) before anything is signed, and produces a
**Repair Plan** (ordered, signer-labelled, unsigned XDR) for rows that
would fail. It never holds keys, never signs, never submits.

## 5-minute path

```bash
git clone https://github.com/mohamad824/stellar-preflight
cd stellar-preflight
npm install
npm test            # unit tests (offline, mocked Horizon)
npm run demo        # live mainnet read-only demo rows; exits 1 by design (includes a WILL_FAIL look-alike row)
```

Check one payment from the CLI:

```bash
DEST=GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH  # sample holder; replace with your destination
SENDER=YOUR_SENDER_G_ADDRESS  # replace with your sender G address
node cli.mjs check "$DEST" 25 USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN --from "$SENDER"
node cli.mjs batch sample-payments.csv --json   # exit 1 if any row WILL FAIL
```

## Pick your surface

| You are building… | Use | Start at |
|---|---|---|
| A JS/TS app or service | SDK (clone paths / package subpaths; not on npm yet — bare `stellar-preflight` is a different project) | [integration-guide.md](integration-guide.md#javascript--typescript-sdk) |
| A payment gateway / payout backend | Gateway gate example | `examples/payment-gateway.mjs` |
| A wallet | SEP-7 link + unsigned-XDR handoff | `examples/wallet-handoff.mjs` |
| An SDP disbursement flow | SDP gate adapter example | `examples/sdp-gate.mjs` |
| A CI/CD payout pipeline | CLI batch gate | `examples/ci-cd/` |
| An AI agent that pays | MCP server + approval flow | `examples/mcp-agent/` |
| A one-off operator check | Web UI / CLI | live demo, `cli.mjs` |

## Mental model

1. **Verdict first.** Every payment gets `GO` / `RISKY` / `WILL_FAIL` /
   `ERROR` with finding codes (e.g. `op_no_trust`, `op_line_full`,
   `op_no_destination`), a fee estimate, and **provenance** (ledger
   sequence, checked-at time, source, validity). GO describes ledger state
   at check time — it is **not a guarantee**; re-check immediately before
   signing.
2. **Repair, don't just reject.** Non-GO rows get a plan: steps grouped by
   signer (recipient / sender / issuer / sponsor), each with unsigned XDR
   built from the real source account + sequence. Conditional status:
   `GO AFTER REPAIR` / `BLOCKED ON RECIPIENT` / `BLOCKED ON ISSUER` /
   `WILL FAIL — NO REPAIR`. Blocked is not GO.
3. **Signing stays yours.** Pre-Flight outputs unsigned XDR and SEP-7
   links. Your wallet / signer signs; your executor submits. Repair XDR
   goes stale when the source sequence moves — rebuild before signing.
4. **Sender checks need `source`.** Without it, only the recipient is
   checked and a GO row can still fail on sender balance/trustline.

## First integration checklist

- [ ] Run `npm test` and `npm run demo` locally.
- [ ] Check one known-good and one known-bad destination on testnet
      (`--testnet` where supported / `new HorizonProvider("testnet")`).
- [ ] Decide your policy for `RISKY` (block, warn, or allow with logging)
      and for `ERROR` (retry — never treat ERROR as GO).
- [ ] Wire the gate **before** signing, and re-run pre-flight immediately
      before submit if time passes between check and send.
- [ ] Log the verdict receipt digest + provenance with your payment record.
- [ ] If you batch: use `preflightBatch` (dedupe + cache + concurrency)
      or the CLI CSV gate; aggregate capacity is handled across rows.
- [ ] Measure your own failure rate before quoting any savings figure —
      see the honest simulation model in `src/savings.js`.

## Where things live

- `src/core.js` — verdict engine (dependency-free, Node + browser;
  types in `src/core.d.ts`). `src/provider.js` — the only module that
  talks to Horizon/RPC (`HorizonProvider` / `RpcProvider`).
- `src/repair.js`, `src/xdr.js`, `src/tracking.js` — Repair Plan Engine.
- `src/claimable.js` — claimable-balance stranded audit.
- `src/savings.js` — cost-saving simulation (assumptions, not proof).
- `src/approval.js` — agent propose → human approval → handoff → confirm.
- `src/sdp.js` — SDP CSV adapter helpers (example, not official SDF).
- `cli.mjs`, `mcp.mjs`, `index.html`/`app.js` — CLI, MCP server, web UI.
- `evidence.html` + `data/*.json` — reproducible validation evidence.
- `docs/pilot-validation.md` — how pilots/feedback are run ethically.

## Getting help / reporting

Open a GitHub issue with: network, the payment shape (destination may be
redacted), verdict + finding codes, provenance ledger sequence, and what
the chain actually did. Security issues: see [../SECURITY.md](../SECURITY.md)
— do not post secrets; Pre-Flight never needs your secret key, and anyone
asking for it is not us.
