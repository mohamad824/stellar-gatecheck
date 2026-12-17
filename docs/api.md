# API reference (SDK + REST)

Schema: `stellar-gatecheck/rest@1`. Read-only everywhere; no signing,
no custody, no secret keys accepted (secret-looking arguments are
rejected by validation).

## SDK (package exports)

> Published on npm as `stellar-gatecheck@2.1.0` (2026-12-16):
> `npm install stellar-gatecheck` installs v2.1.0; this repo is
> v2.1.7, not published to npm yet. The examples below import from
> clone paths so they also run from a source checkout; the same
> specifiers work as package subpaths after install.

```js
import { gatecheckOne, gatecheckBatch, HorizonProvider } from "../src/core.js";
import { optimizeBatch, batchOptimizerCsv, batchManifest }
  from "../src/batch-optimizer.js";
import { classifyFailure, parseResultCodes, failurePatterns,
  repairOutcomeStats, sanitizeFailureRecord }
  from "../src/failure-intelligence.js";
import { assetIntelligence, classifyAssetRegistry, lookAlikeSimilarity,
  verifyIssuerIdentity } from "../src/asset.js";
import { validateToolArguments, createRateLimiter, guardianDiagnosis }
  from "../src/guardian.js";
```

The complete subpath list is at the end of this document.

Verdicts: `GO | RISKY | WILL_FAIL | ERROR`, each with findings
(severity/code/message/fix/source/checkedAt), provenance
(ledgerSequence/ledgerClosedAt/checkedAt/source/freshness/uncertainty/
validity), fee estimate when read, and a SHA-256 receipt. GO is not a
guarantee; re-check immediately before signing.

`gatecheckBatch(payments, { aggregateCapacity })`: default `true`
(shared sender/recipient capacity aggregation across rows); pass
`false` only when rows are independent payments, not one batch
(e.g. wild-account sampling).

Batch optimizer report schema: `stellar-gatecheck/batch-optimizer@1`
(duplicates, aggregates vs capacity with nulls for unread capacity,
fee/reserve totals, signer groups, per-row simulation + actions by
responsible party, safe ordering). Manifest schema:
`stellar-gatecheck/batch-manifest@1`.

Failure intelligence separates observed statistics from prediction
(`prediction.status: "not_modeled"`); rates require an explicit
denominator. Stored records keep only classification fields — memos,
addresses, emails and secret material are dropped by
`sanitizeFailureRecord`.

Asset registry status is `VERIFIED | OBSERVED | UNKNOWN` with
source/timestamp/method/confidence/evidence per claim. It is never a
"safety" label. Dynamic SEP-1 issuer verification
(`identity.dynamicVerification`: `IDENTITY_VERIFIED |
IDENTITY_MISMATCH | UNKNOWN`, home_domain stellar.toml CURRENCIES
match, anti-SSRF, cached, provenance+confidence+timestamp,
`safetyLabel: null`) is opt-in in the library
(`dynamicIssuerVerification` / injected `fetchFn`), default-on in
CLI `asset` and MCP `asset_verify` (`verifyIssuer:false` skips),
and explicit `verifyIssuer:true` on REST `/v1/asset`. Details:
`docs/asset-intelligence.md`.

## REST (canonical command: `node cli.mjs rest [port]`, default 8787)

`GET /health`, `GET /v1/schema` (machine-readable route schema), and
POST `/v1/check`, `/v1/repair`, `/v1/batch`, `/v1/batch-optimize`,
`/v1/asset`, `/v1/failure-classify` (accepts `{code}` or Horizon
`{extras:{result_codes}}`), `/v1/validate-xdr`, `/v1/verify-receipt`.

Limits: batch ≤ 500 rows, body ≤ 1 MB counted in **bytes** (not
characters), 120 requests/min/IP (429 + `Retry-After`), concurrency
cap 32 in-flight work requests (`503 too_many_concurrent_requests`;
`GET /health` is outside the cap so liveness stays answerable under
load, still rate-limited), and a per-request deadline (default
30 s, `opts.deadlineMs`) answering `504 deadline_exceeded` and
aborting cooperative batch work. Errors: `{error, code, schema}`
with stable codes (`invalid_json`, `invalid_arguments`,
`invalid_network`, `missing_fields`, `body_too_large`,
`rate_limited`, `upstream_budget_exceeded`, `unauthorized`,
`capability_unavailable`, `provider_network_mismatch`,
`too_many_concurrent_requests`, `deadline_exceeded`,
`request_failed`, `not_found`, `invalid_body`, `invalid_provider`). Unexpected failures return a generic
`request_failed` message with a correlation id — upstream messages
and credentialed provider URLs are never echoed.
Success bodies are stable within `rest@1`; additive fields may appear.
Every response carries `X-Gatecheck-Schema: stellar-gatecheck/rest@1`.

Reliability/amplification (Master Upgrade P0/P1): providers are
shared per kind+network across requests (cache/breaker persist);
batch routes are charged per payment row against an upstream budget
(default 2000/min/IP, `429 upstream_budget_exceeded`) in addition to
the per-request rate limit. Non-loopback binds are fail-closed:
without `opts.authToken` / `GATECHECK_AUTH_TOKEN` the server refuses
to start; with a token, all routes except `GET /health` require
`Authorization: Bearer <token>` (401 `unauthorized`).


All package subpath exports (2.1.7): `.`, `./provider`, `./repair`, `./claimable`, `./savings`, `./approval`, `./sdp`, `./tracking`, `./xdr`, `./intelligence`, `./asset`, `./issuer-verification`, `./failure-intelligence`, `./guardian`, `./repair-simulation`, `./rest`, `./batch-optimizer`, `./metrics`, `./csv`, `./benchmark-v2`, `./version`, `./concurrency`, `./nonce-store`, `./policy`, `./spending-reservations`, `./observability`, `./webhooks`, `./anomaly`, `./fee-advice`, `./signer-readiness`, `./ssrf`, `./redact`, `./sep41`, `./sep7`, `./anchor`, `./path-quote`. SEP-7 pay-URI parsing/validation: `stellar-gatecheck/sep7`
(`parseSep7PayUri`, `validateSep7Payment`) — fail-closed, only
`web+stellar:pay`; `web+stellar:tx` is rejected as out of scope and
callback/origin_domain/signature are reported, never trusted or
verified (see `docs/sep-coverage.md` for the full SEP matrix).
Policy/observability details: `docs/agent-risk-policies.md`, `docs/observability.md`; webhooks (host-only, no REST trigger): `docs/webhooks.md`.

v2.1.7 additive surface (no verdict/REST schema change):
`buildRepairPlan` (`stellar-gatecheck/repair`) also returns
`rankedOptions` + `recommendation` — the primary path and each
exclusive alternative scored on external signers, steps/estimated
fee, reserve locked (`null` when unreadable), and risk penalties,
rank 1 `recommended` with `recommendation.why`; sign the primary
path or one alternative, never both. `analyzeBatch`
(`stellar-gatecheck/intelligence`) also returns `failureGroups`,
`valueAtRiskByAsset` (never summed across assets),
`salvageability`, `executionPlan`, and `topActions`;
`batchIntelligenceCsv(analysis)` exports the summary as CSV
(formula-injection defended) and `explainVerdict(result,
{ lang: "en" | "id" })` renders a plain-language explanation for
the human approver (GO is not a guarantee; re-check instruction
always included). CLI: `check … --explain en|id`,
`intelligence payments.csv --export-csv summary.csv --explain id`.
Details: `docs/small-impactful-features.md`.
