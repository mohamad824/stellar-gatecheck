# Migration guide

## 2.1.6 → 2.1.7

Additive surface only; no verdict status, finding code, REST
`rest@1`, proposal, or approval format changes, and nothing is
signed or executed. `buildRepairPlan` also returns
`rankedOptions` + `recommendation` (primary path and each
exclusive alternative scored on external signers, steps/
estimated fee, reserve locked — `null` when unreadable — and
risk penalties; sign the primary path or one alternative,
never both; the ranked summary is digest-bound into the repair
receipt). `analyzeBatch` also returns `failureGroups`,
`valueAtRiskByAsset` (never summed across assets),
`salvageability`, `executionPlan`, and `topActions`;
`batchIntelligenceCsv` and `explainVerdict(result,
{ lang: "en" | "id" })` are new exports from
`stellar-gatecheck/intelligence`. CLI adds `--explain en|id`
(`check`, `intelligence`) and `--export-csv` (`intelligence`).
Details: `docs/small-impactful-features.md`. v2.1.7 was
published to npm 2026-12-17 (`npm install stellar-gatecheck`
installs it, `latest` dist-tag).

## 2.1.4 → 2.1.6

Additive surface, two behaviour changes stated plainly. W...
muxed contract destinations (CAP-84) are now validated: a classic
payment to W verdicts WILL_FAIL
`muxed_contract_destination_not_classic_payment` (previously
`invalid_destination`) with the muxed id preserved on verdict +
receipt; the SEP-41 path accepts W as balance/from/to/spender.
This also fixes an `isMuxedAddress` raw-length bug that rejected
every valid M... address — valid M destinations now evaluate
against their base account. SEP-8: with opt-in
`dynamicIssuerVerification`, a regulated asset (stellar.toml
`regulated=true`) verdicts RISKY `sep8_approval_required` with
the approval server + criteria; nothing is sent to the approval
server, proven non-regulated assets are unchanged, and unproven
status is fail-closed RISKY. New read-only SEP-41
`checkSep41Allowance` (amount + sufficiency; expiration only from
a caller-supplied ledger). No verdict status, REST `rest@1`,
proposal, or approval format changes. v2.1.5/v2.1.6 were not
published to npm individually; the npm path from v2.1.0 is
straight to v2.1.7 (published 2026-12-17).

## 2.1.3 → 2.1.4

Additive surface, three fail-closed behaviour fixes. New subpath
`./sep7` (`parseSep7PayUri`, `validateSep7Payment`; root + 35
subpath exports, TypeScript declarations for all 36). Behaviour:
a thrown fee read now downgrades recipient-only verdicts to RISKY
`fee_estimate_unavailable` (a provider returning no estimate keeps
the legacy fee-absent behaviour); a truncated full-envelope Horizon
account record (`account_id` present, verdict-feeding fields
missing) is `provider_data_malformed` RISKY instead of defaulted
(records without `account_id` keep legacy/mock tolerance); the
split-payment repair alternative is withheld when the 100-tranche
cap would underpay. No verdict status, REST `rest@1`, proposal, or
approval format changes. v2.1.4 was not published to npm
individually; the npm path from v2.1.0 is straight to v2.1.7
(published 2026-12-17).

## 1.0.0-rc.4 → 2.0.0

Additive/opt-in, no verdict status, REST `rest@1`, proposal, or
approval format changes. New subpaths `./ssrf`, `./redact`, `./sep41`,
`./anchor`, `./path-quote` (root + 35 subpath exports; TypeScript
declarations now also for `./sep41`). MCP grows 18 → 19 tools
(read-only `receipt_anchor_status`, host-configured contract only;
optional `anchorInfo` on signing handoff, never automatic anchoring).
CLI adds `path-quote` (advisory only: slippage bound + TTL, fail-closed
UNKNOWN, never a repair step or execution guarantee). Package name is
unscoped `stellar-gatecheck`, first published on npm at v2.1.0 on
2026-12-16 (`npm install stellar-gatecheck` now installs v2.1.7,
published 2026-12-17);
install from source also works. Evidence added, not behaviour:
held-out benchmarks #1 (93 rows, 90.3%), #2 (198 rows, 89.9%), and
#3 (208 rows, exact 93.8%, hash-locked before the v2.1.1 fixes),
wild-account mainnet measurement (500 rows, not accuracy), live
Horizon throughput run, SEP-41 transfer/admin testnet ground truth
23/23, and `npm run verify:benchmarks` (144 offline recomputation
checks). Approval tamper/security regression hardening (RC.9) makes
malformed/reforged proposals, circular receipts, and hostile getters
fail closed instead of throwing/passing — well-formed host flows are
unaffected.

## v1.0.0-rc.2 → 1.0.0-rc.4

Additive/opt-in: new `./webhooks`, `./anomaly`, `./fee-advice`, and
`./signer-readiness` subpaths; optional MCP server-side policy gate via
`GATECHECK_POLICY_PATH` (unset = unchanged behaviour; set-but-broken
fails closed for gated tools); provider list reads now report
pagination truncation explicitly and cached 404s carry provenance
(additive fields); Horizon/RPC errors share one `ProviderError`
taxonomy (deterministic 4xx is `retryable: false` and no longer
triggers failover); `C...`/`name*domain` destinations get explicit
findings instead of a generic invalid-address verdict; known-issuer
registry expands 7 → 19 codes (look-alike verdicts may newly appear
for the 12 added codes). No verdict status, REST `rest@1`, proposal,
approval, or MCP tool schema changes. Webhooks have no persistent
outbox; anomaly thresholds are labelled assumptions; fee advice does
not bid (wallet owns the final fee).

## v0.9.3 → 1.0.0-rc.2

Additive only: new `./policy` and `./observability` subpaths, dashboard/risk-label display over the unchanged verdict schema, REST correlation-id header + additive health/schema fields. No verdict, proposal, approval, REST `rest@1`, or MCP tool schema changes. Policy daily-spend state must come from the host; observability redaction cannot be disabled.

## v0.8.1 → v0.9.0

No verdict, proposal, approval-payload, REST `rest@1`, or MCP tool
schema changes. The upgrade is security/UX/adoption hardening plus
the Master Upgrade performance work that landed after the `v0.8.1`
tag. Actions by surface:

### SDK embedders

- Optional but recommended: persist anti-replay state. Pass
  `nonceStore: createFileNonceStore(path)` (new subpath export
  `src/nonce-store.js`, Node only) or your own
  `{has, consume}` store to `signingHandoff`/`verifyApproval`.
  Existing `seenDigests` Sets keep working unchanged. Store errors
  now fail closed — a handoff that previously succeeded with a broken
  custom store will be refused; fix the store, do not bypass.
- New subpath exports: `./nonce-store`. All previous exports keep
  their shapes.
- Batch: `gatecheckBatch` gained per-chunk dedupe, concurrency
  clamping (1..32, default 16), and `opts.signal` cancellation
  (unstarted rows return ERROR/`cancelled`). Callers passing
  out-of-range concurrency get the clamped value instead of
  undefined behaviour.

### MCP hosts

- Set `GATECHECK_NONCE_STORE_PATH=/path/to/nonces.jsonl` for replay
  protection across restarts. If the file is corrupt, handoffs are
  refused (fail-closed) and the error is logged to stderr; read-only
  tools keep working. One MCP process per store file.
- Batch tools are charged per row against an upstream budget
  (default 2000 rows/min, `GATECHECK_MCP_UPSTREAM_PER_MINUTE`) in
  addition to the 120 calls/min limit. Split very large batches or
  raise the budget explicitly.
- Tool arguments are validated more strictly: secret-shaped keys or
  Stellar secret seeds at any nesting depth, reserved host-only
  parameters (`now`, `clockSkewSeconds`, `trustedVerifier`, …),
  non-boolean `includeXdr`/`preferClaimable`, and out-of-bounds
  numerics are refused. Well-formed calls are unaffected.

### REST operators

- Schema stays `stellar-gatecheck/rest@1`. Requests carrying
  host-only parameters now get `400 invalid_arguments` (previously
  ignored). The `provider` selector works as before.
- Non-loopback binds require a bearer token
  (`GATECHECK_AUTH_TOKEN`) unless explicitly opted out; batch routes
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
