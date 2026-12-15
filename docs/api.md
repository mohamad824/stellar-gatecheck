# API reference (SDK + REST)

Schema: `stellar-preflight/rest@1`. Read-only everywhere; no signing,
no custody, no secret keys accepted (secret-looking arguments are
rejected by validation).

## SDK (package exports)

> Not published to npm yet; the unscoped npm name `stellar-preflight`
> belongs to a different project — do not install it. Clone this repo
> and import from its paths (a scoped publish name is undecided); the
> specifiers below show the package-export shape.

```js
import { preflightOne, preflightBatch, HorizonClient } from "stellar-preflight";
import { optimizeBatch, batchOptimizerCsv, batchManifest }
  from "stellar-preflight/batch-optimizer";
import { classifyFailure, parseResultCodes, failurePatterns,
  repairOutcomeStats, sanitizeFailureRecord }
  from "stellar-preflight/failure-intelligence";
import { assetIntelligence, classifyAssetRegistry, lookAlikeSimilarity }
  from "stellar-preflight/asset";
import { validateToolArguments, createRateLimiter, guardianDiagnosis }
  from "stellar-preflight/guardian";
```

Other subpaths: `./provider`, `./repair`, `./claimable`, `./tracking`,
`./xdr`, `./intelligence`, `./repair-simulation`, `./approval`, `./sdp`,
`./savings`, `./rest`, `./metrics`.

Verdicts: `GO | RISKY | WILL_FAIL | ERROR`, each with findings
(severity/code/message/fix/source/checkedAt), provenance
(ledgerSequence/ledgerClosedAt/checkedAt/source/freshness/uncertainty/
validity), fee estimate when read, and a SHA-256 receipt. GO is not a
guarantee; re-check immediately before signing.

Batch optimizer report schema: `stellar-preflight/batch-optimizer@1`
(duplicates, aggregates vs capacity with nulls for unread capacity,
fee/reserve totals, signer groups, per-row simulation + actions by
responsible party, safe ordering). Manifest schema:
`stellar-preflight/batch-manifest@1`.

Failure intelligence separates observed statistics from prediction
(`prediction.status: "not_modeled"`); rates require an explicit
denominator. Stored records keep only classification fields — memos,
addresses, emails and secret material are dropped by
`sanitizeFailureRecord`.

Asset registry status is `VERIFIED | OBSERVED | UNKNOWN` with
source/timestamp/method/confidence/evidence per claim. It is never a
"safety" label.

## REST (`node src/rest.js [port]`, default 8787)

`GET /health`, `GET /v1/schema` (machine-readable route schema), and
POST `/v1/check`, `/v1/repair`, `/v1/batch`, `/v1/batch-optimize`,
`/v1/asset`, `/v1/failure-classify` (accepts `{code}` or Horizon
`{extras:{result_codes}}`), `/v1/validate-xdr`, `/v1/verify-receipt`.

Limits: batch ≤ 500 rows, body ≤ 1 MB, 120 requests/min/IP
(429 + `Retry-After`). Errors: `{error, code, schema}` with stable
codes (`invalid_json`, `invalid_arguments`, `invalid_network`,
`missing_fields`, `body_too_large`, `rate_limited`, `not_found`).
Success bodies are stable within `rest@1`; additive fields may appear.
Every response carries `X-Preflight-Schema: stellar-preflight/rest@1`.
