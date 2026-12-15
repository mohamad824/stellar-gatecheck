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
- Custom network URLs require an explicit network passphrase; a silent
  PUBLIC default is refused.
