# Migration guide

## v0.9.3 → 1.0.0-rc.1

Additive only: new `./policy` and `./observability` subpaths, dashboard/risk-label display over the unchanged verdict schema, REST correlation-id header + additive health/schema fields. No verdict, proposal, approval, REST `rest@1`, or MCP tool schema changes. Policy daily-spend state must come from the host; observability redaction cannot be disabled.

## v0.8.1 → v0.9.0

No verdict, proposal, approval-payload, REST `rest@1`, or MCP tool
schema changes. The upgrade is security/UX/adoption hardening plus
the Master Upgrade performance work that landed after the `v0.8.1`
tag. Actions by surface:

### SDK embedders

- Optional but recommended: persist anti-replay state. Pass
  `nonceStore: createFileNonceStore(path)` (new subpath export
  `stellar-preflight/nonce-store`, Node only) or your own
  `{has, consume}` store to `signingHandoff`/`verifyApproval`.
  Existing `seenDigests` Sets keep working unchanged. Store errors
  now fail closed — a handoff that previously succeeded with a broken
  custom store will be refused; fix the store, do not bypass.
- New subpath exports: `./nonce-store`. All previous exports keep
  their shapes.
- Batch: `preflightBatch` gained per-chunk dedupe, concurrency
  clamping (1..32, default 16), and `opts.signal` cancellation
  (unstarted rows return ERROR/`cancelled`). Callers passing
  out-of-range concurrency get the clamped value instead of
  undefined behaviour.

### MCP hosts

- Set `PREFLIGHT_NONCE_STORE_PATH=/path/to/nonces.jsonl` for replay
  protection across restarts. If the file is corrupt, handoffs are
  refused (fail-closed) and the error is logged to stderr; read-only
  tools keep working. One MCP process per store file.
- Batch tools are charged per row against an upstream budget
  (default 2000 rows/min, `PREFLIGHT_MCP_UPSTREAM_PER_MINUTE`) in
  addition to the 120 calls/min limit. Split very large batches or
  raise the budget explicitly.
- Tool arguments are validated more strictly: secret-shaped keys or
  Stellar secret seeds at any nesting depth, reserved host-only
  parameters (`now`, `clockSkewSeconds`, `trustedVerifier`, …),
  non-boolean `includeXdr`/`preferClaimable`, and out-of-bounds
  numerics are refused. Well-formed calls are unaffected.

### REST operators

- Schema stays `stellar-preflight/rest@1`. Requests carrying
  host-only parameters now get `400 invalid_arguments` (previously
  ignored). The `provider` selector works as before.
- Non-loopback binds require a bearer token
  (`PREFLIGHT_AUTH_TOKEN`) unless explicitly opted out; batch routes
  are charged per row (default 2000/min/IP). Both landed after the
  `v0.8.1` tag — check your deployment env when upgrading from the
  tag.

### CLI / web

- No flag or output-shape changes. `node cli.mjs --version` prints
  `0.9.0`. Web: freshness pills mark verdicts stale after 60 s;
  batch/audit rendering caps at 100 cards with show-more (summary
  and exports still cover all rows).

## v0.8.0 → v0.8.1 (historical)

Single version source (`src/version.js`), exact-XDR approval
binding, `createSignatureApprovalVerifier`, CSV size caps. See
`CHANGELOG.md`.
