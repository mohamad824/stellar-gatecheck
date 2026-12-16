# Security audit report — Master Upgrade final phase (v0.9.0)

Scope: approval anti-replay across restarts, approval/Guardian bypass
via other tools or parameters, plus the standing risk register in
`docs/master-upgrade-audit.md` (S1–S12). Method: code review of
`src/approval.js`, `src/guardian.js`, `mcp.mjs`, `src/rest.js`,
`cli.mjs` against the tool/route inventory, with regression tests in
`test/v09-final.test.mjs`. This is a self-audit, not an external
penetration test; no third-party audit has been performed.

## Findings and fixes

| # | Finding | Severity | State |
|---|---------|----------|-------|
| A1 | Anti-replay state was process-local (`seenDigests` Set in MCP). A restart forgot consumed approvals; a still-valid approval (proposal TTL ≤30 min, approval age ≤5 min at handoff) could be replayed after restart. | Medium | **Fixed**: optional persistent nonce store. `signingHandoff`/`verifyApproval` accept `opts.nonceStore` (`{has, consume}`, atomic consume, errors fail-closed). `src/nonce-store.js` ships `createFileNonceStore` (JSONL, temp+rename+fsync, expiry pruning, corrupt file refuses instead of resetting) and `createMemoryNonceStore`. MCP: set `PREFLIGHT_NONCE_STORE_PATH`; a configured-but-corrupt store refuses handoffs (fail-closed) while read-only tools keep working. Without the env var, replay protection remains per-process — documented, bounded by TTL/age caps. |
| A2 | Guardian secret scan was top-level only: `secretKey` nested in a batch row, proposal, or `extras` passed validation. Stellar secret seeds inside string values were not refused. | Medium | **Fixed**: recursive scan (depth/node caps) over all argument values; secret-shaped keys and `S…` seed-shaped strings refused at any depth. |
| A3 | Host-only parameters (`now`, `clockSkewSeconds`, `allowedOpSources`, `networkPassphrase`, `trustedVerifier`, `seenDigests`, `nonceStore`, `consumeReplay`, `freshPreflight`, `unsignedSteps`, provider/auth knobs) were ignored by surfaces that whitelist, but not refused — a future pass-through refactor would silently become a bypass. | Low (defense in depth) | **Fixed**: shared validator refuses reserved parameter names on every tool/route. REST strips its own `provider` selector before validation. |
| A4 | Boolean flags accepted truthy strings: `includeXdr: "false"` enabled XDR output. Numeric inputs (savings, claimable window) were unbounded/NaN-tolerant. `role` was unvalidated. | Low | **Fixed**: booleans must be booleans; numerics must be finite within documented bounds; `role` is `sponsor\|claimant`. |
| A5 | `authorizeTool` accepted any truthy `humanApproval` (e.g. the string `"yes"`). Full verification in `approval.js` still blocked handoff, but the policy gate was weaker than documented. | Low | **Fixed**: approval must be a non-array object at the policy gate; full digest/attestation verification unchanged. |
| A6 | MCP rate limiting charged one unit per call regardless of batch size (REST already charged per row): a 500-row batch cost the same as one check. | Low | **Fixed**: MCP batch tools are charged per row against a separate upstream budget (default 2000 rows/min, `PREFLIGHT_MCP_UPSTREAM_PER_MINUTE`), mirroring REST. |
| A7 | MCP signing handoff dereferenced `proposal.payment` without a shape check; a malformed proposal crashed the tool instead of a clean refusal. | Low | **Fixed**: proposal/payment shape guard before any ledger read. |

## Bypass analysis: other tools and parameters

- **Unsigned XDR without approval** (`preflight_repair` /
  `claimable_audit` with `includeXdr: true`, web/CLI equivalents):
  by design, and not an approval bypass. Unsigned XDR is public
  construction anyone can perform with the Stellar SDK; it moves no
  funds. The approval gate protects the *handoff semantics* (this
  exact payment/steps/XDR were human-approved) and the wallet still
  requires its owner's signature. Hosts that want approval before
  even constructing XDR must gate those tools themselves — the
  Guardian policy labels them `read_only` precisely because they
  cannot sign, submit, or custody.
- **Proposal forgery**: digests are recomputable, so an agent can
  fabricate a self-consistent proposal + approval record. This is
  the documented host-identity boundary, unchanged: without a host
  attestation gated to an authenticated human (or a
  `trustedVerifier` signature check), approval records are
  host-asserted, not proof. The stdio MCP server cannot by itself
  distinguish an agent-fabricated record from a host-minted one;
  hosts must not let the agent create attestation records.
- **Parameter injection into validation**: `validate_xdr` whitelists
  `expectedSource` only (clock-skew capped at 300 s in the library);
  reserved-parameter refusal (A3) now also blocks the attempt at the
  shared validator. Network is enum-checked; proposal/approval
  network mismatch is refused at handoff.
- **Replay variants**: same approval twice in one process (Set +
  store), after restart (store, A1), concurrent handoffs (atomic
  store consume + MCP handoff mutex), transplanted signature /
  modified XDR / stale approval (existing v0.8.1 checks, unchanged).
- **REST**: no approval/handoff route exists; bearer-token +
  fail-closed non-loopback bind, per-row upstream budget, and body
  caps from the P0/P1 phase are unchanged.

## Residual risks (accepted, documented)

- Host-identity boundary above; multi-process file-store use needs a
  host store with atomic consume (single-writer assumption for the
  file store).
- Rate limits are per-process/per-IP; distributed abuse needs a
  proxy/WAF (S11).
- Dependency vulnerability state: `npm audit` could not be completed
  in the build environment (registry policy); single runtime
  dependency (`@stellar/stellar-sdk`). Re-run in CI (S10).
- No external security audit; verdicts are advisory pre-flight
  checks, GO is not a guarantee (see `SECURITY.md`).
