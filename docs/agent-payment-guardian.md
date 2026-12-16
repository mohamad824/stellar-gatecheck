# AI Agent Payment Guardian (MCP)
19 tools: gatecheck_check, gatecheck_batch, gatecheck_repair,
gatecheck_batch_repair, batch_intelligence, batch_optimize,
diagnose_payment, asset_verify, failure_risk, validate_xdr,
verify_receipt, claimable_audit, savings_simulation, gatecheck_propose,
gatecheck_signing_handoff, gatecheck_confirm, policy_status,
policy_reserve_preview, receipt_anchor_status.
Workflow: payment request → gatecheck → diagnosis → repair proposal
(digest-bound, expires 15 min) → HUMAN approval → wallet signing handoff
(SEP-7 + unsigned XDR, structurally validated) → on-chain confirmation.
Security: strict input schemas; tool authorization policy
(`src/guardian.js` TOOL_POLICY — signing handoff requires a human approval
record; the host must gate approval to an authenticated human, because the
default stdio server by itself does not prevent an agent that can call
tools from fabricating an approval record); prompt-injection defenses (untrusted
memo/asset strings sanitized and labelled data-only, injection patterns
detected); XDR operation allowlist + expected-source validation; receipt
digest verification. Never exposes private keys, never signs, no custody.
Limit: the host must gate approval to a real human; the digest proves the
approval matches this exact proposal, not who created the approval record.
