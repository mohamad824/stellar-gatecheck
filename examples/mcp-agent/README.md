# MCP agent example

An agent that pays must pre-flight before paying — and a human must
approve before anything is handed to a wallet for signing.

## Run the server

```bash
npm install
npm run mcp        # stdio MCP server (mcp.mjs)
```

Client config (see `mcp-client-config.example.json` in this folder):

```json
{ "mcpServers": { "stellar-preflight": { "command": "node", "args": ["mcp.mjs"] } } }
```

## Tools

`preflight_check`, `preflight_batch`, `preflight_repair`,
`preflight_batch_repair`, `preflight_propose`,
`preflight_signing_handoff`, `preflight_confirm`, `savings_simulation`,
`claimable_audit`.

## Safe agent loop (approval flow)

1. **Propose** — agent calls `preflight_propose` (check + repair plan →
   digest-bound proposal, `PENDING_HUMAN_APPROVAL`, 15-min expiry).
2. **Human approval** — a human reviews the exact payment + plan and
   produces an approval record `{decision:"approved", approvedBy,
   approvedAt, proposalDigest}`. **The host must gate this step to a
   human**; the digest proves the approval matches this exact proposal,
   not who produced the record.
3. **Handoff** — `preflight_signing_handoff` verifies the approval
   against the proposal digest/expiry (altered, mismatched, or expired
   proposals are refused) and returns a SEP-7 link + unsigned XDR per
   step for the human's wallet to sign.
4. **Confirm** — after submission, `preflight_confirm` checks the tx
   hash on Horizon (`CONFIRMED` / `FAILED_ON_CHAIN` / `NOT_IN_LEDGER` /
   `UNKNOWN`).

Rules for agent builders: never sign or submit from the agent; never
treat `ERROR` or `BLOCKED ON RECIPIENT/ISSUER` as GO; re-propose if the
proposal expires instead of extending it; quote `savings_simulation`
only as labelled simulation on stated assumptions, never as proven
savings. SDK equivalent: `src/approval.js`
(`createProposal` / `verifyApproval` / `signingHandoff` /
`confirmTransaction`), exercised in `test/integration.test.mjs`.
