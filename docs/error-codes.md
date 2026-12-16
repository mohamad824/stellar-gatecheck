# Error code reference (through 2.1.2)

Stable machine-readable codes across web, CLI, SDK, MCP, and REST.
Finding `code` values and verdict statuses are additive within a
minor version: new codes may appear, existing codes keep their
meaning. Human-readable `message`/`fix` text may change; branch on
`code` + `severity`, never on message text.

## Verdict statuses

| Status | Meaning |
|---|---|
| `GO` | No fail/risk finding on readable, fresh data. Not a guarantee: re-check before signing. |
| `RISKY` | Payment may succeed but with a hazard, or data was insufficient/stale to prove GO. |
| `WILL_FAIL` | A fail-severity finding predicts the payment operation fails (or arrives uncredited). |
| `ERROR` | The check itself could not complete (provider failure, `cancelled`). Never treat as GO. |

## Finding codes

Severity: `fail` → WILL_FAIL, `risk` → at most RISKY, `info` →
context only. `op_*` codes mirror the Stellar operation result code
the payment is predicted to produce.

| Code | Severity | Meaning |
|---|---|---|
| `invalid_destination` / `invalid_amount` / `invalid_asset_code` / `invalid_issuer` / `invalid_source` / `invalid_memo` | fail | Local validation failed (checksum, decimal/int64-stroops amount, code shape, issuer/source G-address, memo >28 bytes). No network needed. |
| `op_no_destination` | fail | Destination account does not exist. |
| `op_no_trust` | fail | No trustline for exact CODE:ISSUER. |
| `op_not_authorized` | fail | Trustline exists, issuer has not authorized it. |
| `op_line_full` | fail | Amount exceeds remaining trustline capacity (limit − balance − buying liabilities). |
| `aggregate_op_line_full` | fail | Batch rows to one destination jointly exceed capacity. |
| `memo_required_missing` | fail | SEP-29 `config.memo_required` set, no memo/muxed id: funds arrive uncredited. |
| `memo_required_satisfied` / `memo_required_unavailable` | info / risk | Memo present (content unprovable on-chain) / memo-required flag unreadable. |
| `lookalike_issuer` / `lookalike_native` / `asset_code_casing` | risk | Code matches a known asset but issuer (or case, or XLM-with-issuer) differs: payment succeeds with the wrong asset. |
| `known_issuer` / `trustline_ok` / `native_payment` / `sender_funded` | info | Positive confirmations. |
| `issuer_not_found` | fail | Issuer account does not exist on this network. |
| `issuer_flags_unavailable` | risk | Issuer freeze/clawback flags unreadable; never a silent flag-unchecked GO. |
| `issuer_clawback` | risk | Clawback enabled and this trustline is clawback-enabled. |
| `issuer_clawback_not_on_trustline` / `issuer_revocable` / `issuer_auth_required` | info | Flag context. |
| `op_src_no_trust` / `op_src_not_authorized` / `op_underfunded` | fail | Sender holds none / unauthorized / spendable balance below amount (+fee/reserve for XLM). |
| `aggregate_op_underfunded` | fail | Batch rows from one sender jointly exceed spendable balance. |
| `sender_fee_underfunded` | fail | Spendable XLM above reserve does not cover the estimated fee. |
| `fee_headroom_below_p90` | risk | Spendable XLM covers amount + minimum fee but not amount + p90 fee estimate; may land only if the charged fee stays below p90. |
| `source_not_found` / `source_unavailable` | fail / risk | Sender missing / unreadable. |
| `destination_below_min_reserve` | info | Receiving succeeds; account cannot send until topped up. |
| `muxed_destination` / `muxed_plus_memo` | info / risk | Muxed id present; both muxed id and memo set. |
| `duplicate_payment` / `duplicate_conflict` | risk | Identical batch row repeated / same destination+asset with conflicting terms. |
| `base_reserve_unavailable` / `fee_estimate_unavailable` / `ledger_unavailable` | risk | Required ledger data unreadable → RISKY, never assumed defaults. |
| `stale_ledger_data` / `ledger_sequence_regression` / `stale_account_cache` / `snapshot_inconsistent` | risk | Freshness/snapshot integrity failed → RISKY. |
| `provider_data_malformed` | risk | Provider returned malformed data; degraded, never GO, never crash. |
| `signer_threshold_met` | info | Source ed25519 signer weights meet the medium threshold. |
| `signer_threshold_unmet` | fail | Total source signer weight is below the medium threshold; the payment cannot be authorized. |
| `signer_preauth_unverified` | risk | Threshold reachable only with preauth/hash/signed-payload weight whose preimage is not in evidence. |
| `horizon_error` | fail (ERROR row) | Provider read failed for this row. |
| `cancelled` | fail (ERROR row) | Batch cancelled via `opts.signal` before this row started; no network read was made. |

Uncertainty states on risk findings: `FRESH`, `STALE`,
`INSUFFICIENT_DATA`, `PROVIDER_UNAVAILABLE` (internal classification,
additive).

## REST error codes (`stellar-gatecheck/rest@1`)

Error body: `{error, code, schema}` (+ fields noted). Success bodies
are stable within `rest@1`; additive fields may appear.

| HTTP | `code` | Meaning |
|---|---|---|
| 400 | `invalid_json` / `invalid_body` / `invalid_network` / `invalid_provider` | Body not JSON object / bad enum values. |
| 400 | `invalid_arguments` | Guardian validation failed; `problems[]` lists each. Includes reserved host-only parameters and secret-shaped arguments. |
| 400 | `missing_fields` | Route-required fields absent. |
| 400 | `provider_network_mismatch` | Injected provider bound to another network; refused rather than answered wrong. |
| 400 | `request_failed` | Unexpected request error. `error` is generic by design (upstream messages / credentialed provider URLs are never echoed); `correlationId` joins to server logs. Branch on `code`, not message text. |
| 401 | `unauthorized` | Missing/invalid bearer token (all routes except `GET /health` when a token is configured). |
| 404 | `not_found` | Unknown route; `routes[]` lists valid paths. |
| 413 | `body_too_large` | Body exceeds the configured cap (default 1 MB), counted in bytes, not characters. |
| 503 | `too_many_concurrent_requests` | Concurrency cap (default 32 work requests) saturated; retry later. `GET /health` is outside the cap. |
| 504 | `deadline_exceeded` | Per-request deadline (default 30 s, `opts.deadlineMs`) fired; cooperative batch work was aborted. `correlationId` included. |
| 429 | `rate_limited` | Per-IP request limit; `retryAfterMs` + `Retry-After` header. |
| 429 | `upstream_budget_exceeded` | Per-row upstream budget (batch amplification); `cost`/`limit` included. |
| 501 | `capability_unavailable` | Selected provider cannot serve this route; `provider`, `route`, `capabilities[]` included. No partial data. |

## Provider errors (SDK)

`ProviderError.code`: `CAPABILITY_UNAVAILABLE` (typed capability
gap, e.g. RPC asset stats), `PROVIDER_UNAVAILABLE` (outage, timeout,
circuit breaker open), `INVALID_NETWORK`, `NOT_FOUND` where a read
distinguishes absence from failure. Provider failure degrades a
verdict to RISKY/ERROR; it never produces GO.

## Approval / handoff refusals

`verifyApproval` returns `{ok, errors[], warnings[]}`;
`signingHandoff` returns `status: "BLOCKED_NO_VALID_APPROVAL"` with
the same `errors[]`. These are stable human-readable strings, not
codes — branch on `ok`/`status`. Refusal classes: proposal digest /
payment / steps / XDR digest mismatch, unsupported proposal version,
TTL >30 min, expired proposal, decision not `approved`, missing or
mismatched binding fields (network/paymentDigest/stepsDigest/
xdrDigest/nonce), replay (seenDigests or nonce store, including
after restart with a persistent store), nonce-store failure
(fail-closed), approval timing (future, before creation, after
expiry, >5 min old at handoff), host attestation missing/inconsistent
(`approvedBy` alone never suffices), `trustedVerifier` rejection,
fresh gatecheck missing/stale/worse than proposal verdict,
unsigned-steps mismatch, exact-XDR mismatch.

## Claimable audit classes

`PROVABLY_DEAD` (only when every claimant predicate is proven
unsatisfiable forever and clawback is disabled), `CLAIMABLE_NOW`,
`RECOVERABLE_BY_SPONSOR`, `RECOVERABLE_BY_ISSUER`, `AT_RISK`,
`UNKNOWN`. See README claimable section; `UNKNOWN` is never labelled
stranded.

## MCP errors

Tool-call failures return JSON-RPC error `-32000` with the message
(invalid arguments, rate/upstream budget, unknown tool, handoff
refusals that throw before verification); parse errors `-32700`,
unknown methods `-32601`. A blocked handoff is a normal tool result
with `ok: false`, not a transport error.

## Agent policy reason codes (MCP server-side enforcement added in 1.0.0-rc.4; policy module in rc.1/rc.2, reference introduced in 0.9.0)

`evaluateAgentPolicy` (`src/policy.js`) returns `ALLOW`,
`REQUIRE_APPROVAL`, or `DENY` with stable reason codes from
`POLICY_REASON_CODES` (spending-limit, allowlist/blocklist, asset-restriction,
approval-threshold, reserved-parameter, and spending-state classes).
DENY wins over REQUIRE_APPROVAL; missing/stale host spending state denies.
See `docs/agent-risk-policies.md`.

## rc.3 additions

Destination-shape findings: `contract_destination_not_classic_payment`
(`C...` Soroban contract destination; SEP-41/SAC readiness not verified
by this gatecheck) and `federation_destination_unresolved`
(`name*domain` SEP-2 address must be resolved first, then the resolved
account + federation memo gatechecked). Provider failures share one
taxonomy across Horizon/RPC: `PROVIDER_UNAVAILABLE`,
`CAPABILITY_UNAVAILABLE`, `INVALID_NETWORK` (deterministic Horizon 4xx
carries `status` + `retryable: false`). Webhook delivery codes
(host-only): `delivered`, `invalid_url`, `ssrf_refused`,
`payload_refused`, `redirect_refused`, `http_error`, `network_error`,
`dns_error` (`docs/webhooks.md`). Signer readiness values include
`ready`, `insufficient_available_weight`, `structurally_sufficient`,
and fail-closed `unknown`. Fee advice `status: "unavailable"` means no
recommendation was invented from unreadable fee data.

## rc.6–2.1.1 additions

Dynamic issuer verification (SEP-1, opt-in): `IDENTITY_VERIFIED` /
`IDENTITY_MISMATCH` / `UNKNOWN` with `safetyLabel: null` — identity is
never a safety label. SEP-41/SAC minimal verification:
`INTERFACE_VERIFIED_MINIMAL` or fail-closed `UNKNOWN` (transfer/admin
ground truth on testnet 23/23; generic Wasm tokens mock-tested only).
Receipt Anchor status: `ANCHORED` / `NOT_ANCHORED` / `UNKNOWN`
(first-anchor-wins; proves digest existence by that ledger, not
verdict correctness). Path quote advisory: quote with exact slippage
bound + TTL, `UNKNOWN` fail-closed on stale/unreadable data — never a
repair step or execution guarantee.
