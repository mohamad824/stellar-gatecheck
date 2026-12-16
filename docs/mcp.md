# MCP Guardian

Server: `npm run mcp` (stdio JSON-RPC 2.0). 16 tools, read-only by
default. No tool signs, submits, or holds keys; secret-looking
arguments are rejected before any ledger read.

| tool | policy |
|---|---|
| preflight_check, preflight_batch, preflight_repair, preflight_batch_repair | read_only |
| batch_intelligence, batch_optimize, diagnose_payment | read_only |
| asset_verify, failure_risk, claimable_audit, savings_simulation | read_only |
| validate_xdr, verify_receipt, preflight_confirm | read_only |
| preflight_propose | creates proposal; requires human approval next |
| preflight_signing_handoff | requires human approval record; host must gate approval to an authenticated human (default stdio alone does not prevent agent self-approval) |

Guardian enforcement (`src/guardian.js`): tool authorization policy,
argument validation (types, network enum, string/batch limits —
batch ≤ 500 rows, claimable limit ≤ 200, txHash 64 hex), per-process
rate limit (120 calls/min), untrusted-string sanitization
(memos/asset codes are data, never instructions), unsigned-XDR
structural validation (operation allowlist, expected source, memo
bounds), receipt digest verification.

## Diagnosis workflow (example, no fund control)

1. `diagnose_payment` — verdict + repair plan + local simulation +
   guardian summary. Produces no signing material.
2. Human reviews findings and responsible parties.
3. If repair is wanted: `preflight_propose` → human approval record →
   `preflight_signing_handoff` (unsigned XDR/SEP-7 for the human's
   wallet) → human signs/submits in their own wallet.
4. `preflight_confirm` — operation-verified confirmation of the
   submitted hash; then re-pre-flight before paying.

Batch flow: `batch_optimize` for duplicates/aggregates/signer groups/
ordering, then the same propose→approve→handoff path per signer group.

Concurrency: tool calls run in a bounded queue (default 4,
`PREFLIGHT_MCP_CONCURRENCY`) instead of head-of-line blocking behind
one slow batch; replies are correlated by JSON-RPC id and may arrive
out of order. `preflight_signing_handoff` stays serialized
(anti-replay), and provider clients are shared per network.
