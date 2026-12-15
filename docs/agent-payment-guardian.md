# AI Agent Payment Guardian (MCP)
14 tools: preflight_check, preflight_batch, preflight_repair,
preflight_batch_repair, batch_intelligence, asset_verify, failure_risk,
validate_xdr, verify_receipt, claimable_audit, savings_simulation,
preflight_propose, preflight_signing_handoff, preflight_confirm.
Workflow: payment request → preflight → diagnosis → repair proposal
(digest-bound, expires 15 min) → HUMAN approval → wallet signing handoff
(SEP-7 + unsigned XDR, structurally validated) → on-chain confirmation.
Security: strict input schemas; tool authorization policy
(`src/guardian.js` TOOL_POLICY — signing handoff requires a human approval
record, agents cannot self-approve); prompt-injection defenses (untrusted
memo/asset strings sanitized and labelled data-only, injection patterns
detected); XDR operation allowlist + expected-source validation; receipt
digest verification. Never exposes private keys, never signs, no custody.
Limit: the host must gate approval to a real human; the digest proves the
approval matches this exact proposal, not who created the approval record.
