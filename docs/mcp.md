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

## Server-side agent risk policy (opt-in)

Set `PREFLIGHT_POLICY_PATH` to a JSON file the **host** controls:

```json
{ "policy": { "id": "support-agent-1", "network": "mainnet",
              "recipientAllowlist": ["G..."],
              "spendingLimit": { "perTransaction": "100", "daily": "500" },
              "approvalThreshold": "50" },
  "spendingState": { "spentToday": "120.5", "window": "2026-12-16" } }
```

(a bare policy object is also accepted; use `spentTodayByAsset` for
multi-asset policies — a bare `spentToday` is applied to whichever
asset is evaluated). The **whole file** — policy and `spendingState`
— is re-read and re-validated on every gated call, so tightening,
corrupting or deleting it takes effect immediately and fail-closed
(the startup snapshot is never silently kept); fixing the file
restores gated tools without a restart. See
[agent-risk-policies.md](agent-risk-policies.md) for the policy
schema.

When configured, every payment-bearing tool (`preflight_check`,
`preflight_repair`, `preflight_propose`, `diagnose_payment`,
`failure_risk` with a payment, `preflight_batch`,
`preflight_batch_repair`, `batch_intelligence`, `batch_optimize`,
`preflight_signing_handoff`, and `claimable_audit` with
`includeXdr` — reclaim XDR is signing material with no payment
intent to evaluate, so it is refused under a configured policy;
the audit alone stays ungated) is evaluated against the policy
**before** any ledger read or signing material is produced:

- `DENY` refuses the call (including read-only checks — no
  limit-probing oracle, no XDR for payments outside policy).
- `REQUIRE_APPROVAL` attaches `policyDecision` +
  `policyRequiresApproval` to the result and still allows read-only
  checks, proposal creation, and signing handoff (which
  independently verifies the human approval record). It refuses
  `preflight_repair` with `includeXdr`: unsigned XDR is signing
  material and must go through propose → human approval → handoff.
- Batch rows accumulate intra-batch spend, so splitting one payment
  into many rows cannot slip under the daily limit.
- Decisions are logged to stderr as masked `policyDecision` audit
  events (no full addresses, memos, or secrets).

The model cannot loosen its own limits: policy/limit/state/webhook
knobs in tool arguments (including nested in batch rows,
`proposal.payment`, receipts and extras, at any depth) are refused
as host-only parameters; unknown argument keys are refused rather
than ignored, argument structures are depth/node capped, and each
stdin request line is capped (default 2 MiB,
`PREFLIGHT_MCP_MAX_LINE_BYTES`) with oversize lines refused without
killing the server. The
intent evaluated is built from a whitelist of payment fields. A
configured-but-unreadable or invalid policy file fails closed:
gated tools are refused, non-payment tools keep working. Without
`PREFLIGHT_POLICY_PATH` no policy is enforced and behaviour is
unchanged.
