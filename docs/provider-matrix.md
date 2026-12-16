# Provider matrix

Generated from PROVIDER_CAPABILITIES in src/provider.js (source of truth).
true = implemented and tested; text = implemented with stated limitation;
false = throws typed CAPABILITY_UNAVAILABLE, never partial data.

| capability | Horizon | Stellar RPC |
|---|---|---|
| account | true | via injected SDK getAccountEntry; balances = native + the one requested trustline (RPC has no list-all-balances call) |
| trustlineViaAccount | true | only for the asset passed to getAccount(id, {asset}) |
| memoRequiredData | true | via getLedgerEntries data entry when SDK exposes xdr builders; otherwise unavailable |
| latestLedger | true | true |
| baseReserve | true | parsed from getLatestLedger headerXdr when present; null (insufficient data) otherwise, never guessed |
| feeEstimate | true | RPC getFeeStats inclusionFee distribution |
| transaction | true | status only (SUCCESS/FAILED/NOT_FOUND); no fee_charged/created_at parity |
| transactionOperations | true | false |
| claimableListBySponsorOrClaimant | true | false |
| claimableById | true | via injected SDK getClaimableBalance |
| assetStats | true | false |
| assetIssuersByCode | true | false |
| federationLookup | SEP-2 read-only via domain stellar.toml; result is the domain server's claim, not on-chain proof | SEP-2 read-only via domain stellar.toml (not an RPC call); result is the domain server's claim, not on-chain proof |
| sacContractId | only with an injected SDK (deriveSacContractId); SEP-41 on-chain behaviour unverified | via injected SDK Asset.contractId; SEP-41 on-chain behaviour unverified (no simulation) |

## Notes

- Base reserve: Horizon from latest ledger; RPC parsed from
  getLatestLedger headerXdr when present, otherwise null (insufficient
  data, never guessed); reserve-dependent GO downgrades to RISKY.
- rpc.preflightPayment: documented in current official SDK docs
  (advisory classic-payment check) but NOT exported by
  @stellar/stellar-sdk 17.5.0. RpcProvider.preflightPayment()
  cross-checks when an injected SDK exposes it, else throws
  CAPABILITY_UNAVAILABLE. Do not claim the SDK has no classic-payment
  preflight.
- Both providers: 15s cache TTL, freshness assessment, request stats
  via statsSnapshot() (requests/cacheHits/retries/errors).
- Pagination is explicit, never silent: list reads report
  truncated/truncationReason/returnedCount/limit/pagesFetched
  (array APIs carry non-enumerable .truncated/.pagination). A short
  final page is proven complete; hitting the limit with records
  behind it, a page cap, or an unusable next link on a full page is
  truncated with a reason. Malformed pages are PROVIDER_UNAVAILABLE,
  never an empty list. Legacy clients that do not report completeness
  yield truncated: null (unknown).
- Negative cache: not-found answers expire sooner than positive
  records (default min(cacheTtlMs, 5s), opts.negativeCacheTtlMs) and
  getAccountLookup() returns their provenance (cached, cacheAgeMs,
  ttlMs, fetchedAt, cachedAtLedger, source) on both providers;
  verdicts label cached 404s in provenance.notFoundReads and in the
  finding source.
- Error parity: every upstream failure from either provider is a
  ProviderError with code PROVIDER_UNAVAILABLE /
  CAPABILITY_UNAVAILABLE / INVALID_NETWORK (normalizeProviderError);
  deterministic Horizon 4xx carries status + retryable:false and does
  not trigger failover. Raw SDK/fetch errors never escape.
- SAC/SEP-41: deriveSacContractId(sdk, asset, passphrase) derives the
  Stellar Asset Contract id through an injected SDK only; SEP-41
  deployment/balance/transfer behaviour is NOT simulated and is
  stated unverified. Contract (C...) destinations and federation
  (name*domain) destinations get explicit local findings, not a
  generic invalid-address verdict.
- Custom network URLs require an explicit network passphrase; a silent
  PUBLIC default is refused.
