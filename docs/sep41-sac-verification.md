# Minimal SEP-41 / SAC verification (`src/sep41.js`)

Isolated, opt-in module. Exported as `stellar-preflight/sep41`. It is **not** wired into core verdicts, `asset.js`,
CLI, MCP, or REST — wiring it into verdict paths
is a separate step. Importing it changes no
existing behaviour.

## What it proves

`verifySep41Sac(input, opts)` checks, read-only via Stellar RPC and at one
fresh ledger:

1. The RPC endpoint serves the expected network (`getNetwork` passphrase
   match) and a fresh latest ledger (default max age 60 s).
2. A contract-instance ledger entry exists for the contract id, its TTL
   (`liveUntilLedgerSeq`) is readable and unexpired, and its executable
   type is known. For a SAC expectation the executable must be the
   protocol `stellar_asset` type, not arbitrary Wasm.
3. Unsigned `simulateTransaction` calls for the SEP-41 read-only surface —
   `decimals()`, `name()`, `symbol()`, `balance(Address)` — succeed with
   no auth entries required and return exact SEP-41 types
   (`u32` / `String` / `String` / `i128 >= 0`).
4. For a classic-asset SAC the metadata matches the asset: decimals `7`,
   symbol = asset code, name = `CODE:ISSUER`. Native XLM SAC is the
   special case decimals `7`, name/symbol `"native"` (observed live,
   below — not `"XLM"`).

Nothing is signed or submitted; simulation envelopes are unsigned and no
fee is charged. A caller-supplied existing `G...` `sourceAccount` is
required to build them (no default third-party account is used).

## Statuses (fail-closed, never "safe")

| Status | Meaning |
|---|---|
| `INTERFACE_VERIFIED_MINIMAL` | Instance + executable + simulated metadata/balance all match the expectation. Confidence `high` for a SAC, `medium` for a generic Wasm SEP-41 contract. |
| `INTERFACE_MISMATCH` | Definitive disagreement: supplied id ≠ derived SAC, SAC expectation on a Wasm contract, metadata/return-type mismatch, negative balance. |
| `NOT_DEPLOYED` | Instance entry absent in a successful RPC response. |
| `UNKNOWN` | Any evidence gap: no SDK/source, wrong or stale network data, RPC failure/timeout, simulation error, unexpected auth, malformed/unreadable instance (incl. missing TTL — e.g. archived), SSRF-refused custom RPC URL. |

`safetyLabel` is always `null`. This does **not** test
transfer/transfer_from/approve/allowance/burn/mint or admin/clawback/
freeze behaviour, does not prove a balance can move (authorization,
freeze/clawback, limits, fees, later state still apply), and does not
prove a generic Wasm token is honest or non-upgradeable. For a SAC, the
`stellar_asset` executable proves the protocol contract for the derived
asset id; the classic issuer can still freeze/claw back where its flags
allow. Every result carries `checks[]`, `instance`, `metadata`,
`limitations`, and provenance (network, RPC URL, protocol version,
ledger sequence/close time, freshness, checked-at).

`verifySep41Sac` never throws for hostile/upstream input.
`unverifiedSep41(...)` returns the same shape as `UNKNOWN` for callers
that do not request verification.

## Usage

```js
import * as SDK from "@stellar/stellar-sdk";
import { verifySep41Sac } from "./src/sep41.js";

// Classic asset -> its SAC (id derived via the injected SDK):
const r = await verifySep41Sac(
  { assetCode: "USDC", assetIssuer: "GA5Z…KZVN" },
  { sdk: SDK, network: "mainnet", sourceAccount: "G…" });

// Generic SEP-41 contract, or SAC-pattern check without an asset:
await verifySep41Sac({ contractId: "C…" },
  { sdk: SDK, network: "testnet", sourceAccount: "G…" });
await verifySep41Sac({ contractId: "C…", expectedKind: "sac" },
  { sdk: SDK, network: "mainnet", sourceAccount: "G…" });
```

Options: `rpcServer` (injected) or `network: "mainnet" | "testnet"`, or a
custom `rpcUrl` (public https only, SSRF-validated via `src/ssrf.js`,
explicit `networkPassphrase` required — never assumed mainnet);
`balanceFor` (default `sourceAccount`); `expectedDecimals/Name/Symbol`;
`timeoutMs` total deadline (default 20 s for ~8 sequential RPC calls;
live checks measured 2.5–3.9 s unloaded and >10 s under parallel load);
`maxLedgerAgeSeconds`; `now` clock injection for tests.

## Live read-only evidence (2026-12-16, protocol 30)

Run through this module itself; no signing, no submission.

| Case | Result | Ledger | Evidence |
|---|---|---|---|
| Mainnet native SAC `CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA` | `INTERFACE_VERIFIED_MINIMAL` | 66019961 | `stellar_asset`, live until 69123283, decimals 7, name/symbol `native`, balance(i128) simulated, freshness FRESH |
| Mainnet USDC SAC `CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75` | `INTERFACE_VERIFIED_MINIMAL` | 66019962 | `stellar_asset`, live until 69095570, decimals 7, symbol `USDC`, name `USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN` |
| Testnet native SAC `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` | `INTERFACE_VERIFIED_MINIMAL` | 6273493 | `stellar_asset`, live until 9382700, decimals 7, name/symbol `native` |
| Testnet SAC derived for mainnet USDC issuer `CA2E53VHFZ6YSWQIEIPBXJQGT6VW3VKWWZO555XKRQXYJ63GEBJJGHY7` | `UNKNOWN` (`instance_ttl_unreadable`) | 6273494 | Instance entry returned with `stellar_asset` executable but no `liveUntilLedgerSeq` (archived/unreadable TTL) — fail-closed, not verified and not claimed absent |

An earlier live run under heavy parallel load hit the then-10 s total
deadline on every case and correctly returned `UNKNOWN`/`timeout`
(never a false verified); the default deadline was raised to 20 s from
that measurement.

## Tests

`test/sep41.test.mjs` — 13 mock-RPC regression tests (no network):
verified SAC/native/generic-Wasm, executable and metadata mismatches,
absent/expired/wrong-contract instance, simulation error/auth/malformed
returns, wrong network/stale ledger/RPC failure/timeout, input
validation before any RPC call, SSRF-refused custom RPC URLs, and the
no-safe-label contract.
