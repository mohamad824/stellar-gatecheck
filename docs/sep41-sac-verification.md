# Minimal SEP-41 / SAC verification (`src/sep41.js`)

Isolated, opt-in module. Exported as `@mohamad824/stellar-preflight/sep41` (scoped name integrated, not yet published; import from the clone until then). It is **not** wired into core verdicts, `asset.js`,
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

## Transfer / allowance / admin simulation (`simulateSep41TransferAdmin`)

Extension in the same module, same fail-closed contract: unsigned
`simulateTransaction` only, never signs, never submits,
`safetyLabel` always `null`. It first runs the minimal verification
above (instance/metadata/`balance(from)` at a fresh ledger); if that
does not pass, its status (`UNKNOWN` / `NOT_DEPLOYED` /
`INTERFACE_MISMATCH`) is returned and no transfer simulation is
attempted. Otherwise it simulates, each recorded per call in
`simulations[]` with outcome, return value, required authorization
entries (addresses parsed, never invented), host error string, and
ledger:

- `balance(from)`, `balance(to)`, and with a spender
  `allowance(from, spender)` — non-negative `i128` required
  (negative allowance/balance is `INTERFACE_MISMATCH`);
- `transfer(from, to, amountRaw)` — the headline probe. Auth entries
  are **expected** here (simulation assumes authorization; it does
  not grant it). A host-rejected simulation is
  `TRANSFER_SIMULATION_FAILED` with balances/allowance recorded so
  insufficient-funds vs frozen-trustline cases can be told apart; a
  transport/RPC failure is `UNKNOWN`, never "failed".
- `transfer_from`, `approve` (expiration ledger defaults to checked
  ledger + 1000), `burn`, `burn_from` when a spender is supplied /
  probes not disabled;
- the SAC admin surface when present: `admin()`, `authorized(from)`,
  `authorized(to)`, `mint`, `clawback`, `set_authorized`,
  `set_admin`. A generic SEP-41 contract without `admin()` yields
  `admin.present: null` (unknown), not a mismatch. A simulated admin
  call proves call shape with admin authorization recorded, not that
  an arbitrary caller holds admin rights.

Statuses: `TRANSFER_SIMULATED`, `TRANSFER_SIMULATION_FAILED`,
`INTERFACE_MISMATCH`, `NOT_DEPLOYED`, `UNKNOWN`. Amounts are raw
`i128` units (`amountRaw`, string/bigint/safe integer, `>= 0`);
invalid addresses/amounts/expiration return `UNKNOWN` before any RPC
call. `TRANSFER_SIMULATED` does not prove a real signed transaction
will succeed: signatures, fees, sequence, footprint/TTL, and state
changes after the checked ledger still apply. Re-simulate
immediately before signing.

```js
import { simulateSep41TransferAdmin } from "./src/sep41.js";

const r = await simulateSep41TransferAdmin(
  { assetCode: "USDC", assetIssuer: "GA5Z…KZVN",
    from: "G…", to: "G…", spender: "G…", amountRaw: "2500000000" },
  { sdk: SDK, network: "mainnet" });
// r.status, r.balances, r.allowanceRaw, r.admin, r.simulations[]
```

### Testnet ground truth

`node scripts/validate-sep41-testnet.mjs` creates ephemeral testnet
accounts (friendbot-funded, secrets in memory only), deploys the SAC
for a fresh classic test asset with revocable+clawback issuer flags,
records the library simulation prediction before each real signed
submission (mint, transfer, approve, transfer_from, burn, burn_from,
clawback, freeze/unfreeze via `set_authorized` including a real
pre-assembled transaction that fails on-chain while frozen,
`set_admin` round-trip with mint by the new admin, native-XLM SAC
transfer), and writes
[`data/sep41-testnet-validation.json`](../data/sep41-testnet-validation.json)
with public keys and tx hashes. Generic Wasm SEP-41 tokens are
mock-tested only, not ground-truthed on-chain; real submissions used
tx source = authorizing actor, so third-party-source auth-entry
signing was not exercised.

Recorded run 2026-12-16T03:59:00.564Z: **23/23 steps correct**. Asset `PF41:GCXZLRSZJAWVKJ7PJZ6NRLOEIDLYSPZBRCUTGS6XQJBC2RTZC2B5TTYB`, SAC `CCWN37XWSWAUN36LINYQ26PZO3BBB6ME4WZEUQXX56CPCVJMJWCQPPOQ`, alice `GCWEQJC4G5IG3KBYXGS4ZOIDOUIQDHQUKB5OZDDUSR57PQ6KACOK7D2X`, bob `GAIRQVOOBNJSONJKBZHHOUJPADFDHVYBPTMYSYGDE3M3N3BEK3O6CUX6`, native SAC `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`. Full predictions, balances and simulation outcomes: [`data/sep41-testnet-validation.json`](../data/sep41-testnet-validation.json).

| step | prediction | actual | tx hash | ledger |
|---|---|---|---|---:|
| deploy SAC for PF41 test asset | SUCCESS | SUCCESS | ad21b7c0e3cac107c8e9b57f497e3ab9003c9831330b7a3fdd705a52a9b06297 | 6273962 |
| verifySep41Sac PF41 SAC | INTERFACE_VERIFIED_MINIMAL | INTERFACE_VERIFIED_MINIMAL | — | — |
| simulate transfer 250 before mint (balance 0) | TRANSFER_SIMULATION_FAILED | TRANSFER_SIMULATION_FAILED | — | — |
| SAC mint 1000 PF41 to alice (admin issuer) | SUCCESS | SUCCESS | 94d07520a64a33567f5ff295d5af8292f6a9e210774e4f640958941246e07d9a | 6273963 |
| simulate transfer 250 alice->bob | TRANSFER_SIMULATED | TRANSFER_SIMULATED | — | — |
| transfer 250 alice->bob | SUCCESS | SUCCESS | 1ac2f93fe3f054c5f0e156c016e8f0e3d4bc21764671ad52f0cf8ea0e4553432 | 6273964 |
| approve spender bob 100 PF41 | SUCCESS | SUCCESS | 815828c31d03c65ef603fe246e8b5a51c527f0e12ab88ad22ef63d253fe6d369 | 6273965 |
| simulate transfer 40 (allowance 100) | TRANSFER_SIMULATED | TRANSFER_SIMULATED | — | — |
| transfer_from 40 by spender bob | SUCCESS | SUCCESS | e7393210b0145b2b52ec6dc6ceea43754febd1bdf77e3404eff44c679dbf57e5 | 6273966 |
| burn 10 PF41 from alice | SUCCESS | SUCCESS | 575a601ad3774150e50286013faad5184fd5953b025805dd660be144ffd93cbd | 6273967 |
| burn_from 5 PF41 by spender bob | SUCCESS | SUCCESS | 192262ee3da6da07bd56f1ebae15834577af73c5906d99bc889d3e16e20a62af | 6273968 |
| clawback 15 PF41 from alice (admin issuer) | SUCCESS | SUCCESS | 43f64f618004159358905f6f9e414fc4722c5ac960366257a85dc315dc10a002 | 6273969 |
| set_authorized bob=false (freeze) | SUCCESS | SUCCESS | 00dccceaac86a7ede1879d59935f81b8fe90c2d8549aa8e228b69b7091912f31 | 6273970 |
| simulate transfer 1 to frozen bob | TRANSFER_SIMULATION_FAILED | TRANSFER_SIMULATION_FAILED | — | — |
| submit pre-assembled transfer 1 to frozen bob | FAILED | FAILED | 1d9c19d5f0a5da50747c3d7609212bc59953823d6d9ab037ab4c862b9189eca0 | 6273971 |
| set_authorized bob=true (unfreeze) | SUCCESS | SUCCESS | 22904fc9de28ad5b2af38700b472c328ea2b2053977b35f8fca606cb9996aa41 | 6273972 |
| transfer 1 alice->bob after unfreeze | SUCCESS | SUCCESS | 0a2dfaf1f0afdb9722d549b013aa911362e596ec8c2d4300664f3db71f7d3453 | 6273973 |
| set_admin issuer->bob | SUCCESS | SUCCESS | 5391c61fba3c145340244080873eb4651470c934db678f4c936359dc43416984 | 6273974 |
| mint 7 PF41 to alice by new admin bob | SUCCESS | SUCCESS | f8d5da7473e8d28413409ac4bca6cca57237708fdf9b74c3007eea9b24d0de9b | 6273975 |
| set_admin bob->issuer (restore) | SUCCESS | SUCCESS | a07f1b5088b2a2e3ae2bc067c0c4c4bee7e72760092aaa8b3f6d9363f8e6e24e | 6273976 |
| simulate native SAC transfer 1 XLM alice->bob | TRANSFER_SIMULATED | TRANSFER_SIMULATED | — | — |
| native SAC transfer 1 XLM alice->bob | SUCCESS | SUCCESS | 73f83ae62ccbd0d44e1534b1c12be843c4093fecb6a51cffd3d2ae56dd6cc56b | 6273977 |
| final PF41 balances SAC vs Horizon classic | 686/291 tokens, allowance 55 | 6860000000/2910000000 raw, allowance 550000000 raw | — | — |

## Tests

`test/sep41-transfer.test.mjs` — 8 mock-RPC regression tests (no
network): full SAC probe with auth recording, host-rejected transfer,
generic Wasm token without `admin()`, input validation before RPC,
minimal-verification passthrough, negative allowance / wrong admin,
RPC transport failure as `UNKNOWN`, spender-less probe set.

`test/sep41.test.mjs` — 13 mock-RPC regression tests (no network):
verified SAC/native/generic-Wasm, executable and metadata mismatches,
absent/expired/wrong-contract instance, simulation error/auth/malformed
returns, wrong network/stale ledger/RPC failure/timeout, input
validation before any RPC call, SSRF-refused custom RPC URLs, and the
no-safe-label contract.
