# Receipt Anchor — Soroban contract binding verdict-receipt digests

A small Soroban contract (`contracts/receipt-anchor`, ~120 lines of Rust,
3,017-byte optimized Wasm) that binds a Stellar Pre-Flight verdict-receipt
digest (SHA-256 of the canonical receipt body) to a ledger timestamp.
This is the on-chain component: the verdict engine itself stays read-only
and off-chain, because readiness checks must never require signing; the
contract exists so a receipt can later be proven to have existed at a
point in time.

## What it stores — and what it does not

`anchor(anchorer, digest: BytesN<32>, verdict: u32)` stores only the
32-byte digest, a verdict code (0 GO, 1 RISKY, 2 WILL_FAIL, 3 ERROR), the
anchoring address, and the first-anchor ledger sequence/timestamp.
**No payment details ever touch the chain.** `get(digest)` reads a record;
`count()` returns how many distinct digests are anchored.

First anchor wins: re-anchoring the same digest returns the original
record unchanged, so a receipt can never be re-dated or overwritten by
anyone, including the original anchorer.

Anchoring proves the digest existed no later than the anchor ledger. It
does **not** prove the verdict was correct, and it is not a payment
guarantee — the same honesty line as the receipt itself.

## Live testnet deployment (verifiable by judges)

Recorded in [`data/anchor.json`](../data/anchor.json):

| Fact | Value |
|---|---|
| Network | Stellar testnet |
| Contract ID | `CDOVYVW55L2LN2CGDDLBKI2YMK34R7ASFLHDPANUGSD7PCLIFUYGG2KC` |
| Wasm hash | `68a103e53d672ee4fad1a19d2cbfde41028ed88bf72e500608f71dd63adea488` |
| Upload tx | `4518117cb887f65b36d7ade56463aa4b3be0ffeafbedd0f3b308d7a8d5290458` |
| Deploy tx | `3e1a8e3775eb69c5d58c19bb1cea31b39e29e928f344eebf84e4eb4eba31d11b` (ledger 6273580) |
| First anchored digest | `e018c026…5460cc5` — the demo WILL_FAIL look-alike-issuer verdict receipt, mainnet ledger 66020044 |
| Anchor tx | `f3c79f0e3338d797d9fa239480c5c84dca0cb2e5606ad99f379199e41edb1dbb` (testnet ledger 6273581) |

Verify it yourself, read-only:

```bash
stellar contract invoke --id CDOVYVW55L2LN2CGDDLBKI2YMK34R7ASFLHDPANUGSD7PCLIFUYGG2KC \
  --network testnet --source <any-funded-testnet-account> -- \
  get --digest e018c026742f5559c470a41c7be5aba9a4a1f70a98b405a89bc240ba15460cc5
```

No mainnet contract is claimed; testnet is the honest scope for a
hackathon component whose value is the binding mechanism, not custody.

## JS integration (`src/anchor.js`, opt-in, fail-closed)

- `buildAnchorXdr({...})` — builds an **unsigned** anchor invocation for
  the caller's own wallet. This module never signs.
- `verifyAnchor({...})` — read-only simulation of `get(digest)` returning
  `ANCHORED` (with record), `NOT_ANCHORED` (contract definitively
  returned None), or `UNKNOWN` on any evidence gap (no SDK, no source
  account for simulation, RPC failure, malformed record). Absence of an
  anchor proves nothing about the receipt.
- Dependency-free: inject `@stellar/stellar-sdk` (`opts.sdk`) or a
  prebuilt `rpc.Server`, mirroring `src/provider.js`.

## Build and deploy

```bash
cd contracts/receipt-anchor
stellar contract build          # wasm32v1-none, soroban-sdk 25
stellar contract deploy --wasm target/wasm32v1-none/release/receipt_anchor.wasm \
  --source <identity> --network testnet
```

`scripts/deploy-anchor.mjs` performs upload + deploy + anchor + verify
via the JS SDK (secret from env/identity file, never printed) for
environments where the CLI cannot reach RPC.
