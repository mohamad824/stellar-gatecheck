# Agentic Payments: where Gatecheck fits

Stellar's official framing is **Agentic Payments**: HTTP-native payment
protocols for AI agents and APIs, extending the `402 Payment Required`
status into a machine-readable payment negotiation layer
([developers.stellar.org/docs/build/agentic-payments](https://developers.stellar.org/docs/build/agentic-payments)).
Two protocols sit under that framing:

- **x402 on Stellar** — per-request payments using Soroban authorization
  entries, with facilitator-based verification and settlement.
- **MPP on Stellar** — the Machine Payments Protocol, for direct
  on-chain settlement via Soroban SAC transfers, with one-time charge
  payments and high-frequency off-chain payment channels.

Gatecheck is **not** an x402 or MPP implementation and this page is not
an official integration claim. Gatecheck is a **build-only / preflight
layer** that sits before signing in either flow:

```text
402 / payment requirements (x402)        session charge (MPP)
        |                                        |
        v                                        v
  Gatecheck preflight  ---- asset identity, recipient readiness,
  (this repo)               amount, policy gate, session-cap check
        |
        |  PASS only means the host may proceed
        v
  host wallet signs (authorization entry / session voucher)
        |
        v
  facilitator / channel settlement (outside Gatecheck)
```

Gatecheck never signs, never holds keys, and never settles. A `GO`
verdict or a policy `ALLOW` is not a guarantee of on-ledger success;
re-check immediately before signing.

## What the preflight checks

Runnable offline example (fixture data, self-built, no facilitator or
network contact):

```bash
node examples/agentic-payments-preflight.mjs
```

- **Asset** — the requirements' asset code+issuer is checked against
  the known-issuer registry (`lookupKnownIssuer`) and the host policy's
  `allowedAssets`. A look-alike USDC issuer is `RISKY` in the verdict
  and `DENY` in the policy gate.
- **Recipient** — address validity (`validateAddress`) plus a full
  `evaluatePayment` verdict (trustline, limit headroom, authorization,
  memo-required, look-alike issuer). In production use `gatecheckOne`
  with a `HorizonProvider`/`RpcProvider` so provenance and freshness
  are attached; the example uses a fixture ledger record to stay
  offline.
- **Amount** — exact stroops parsing (`toStroops`, no float math) plus
  the policy per-transaction limit.
- **Facilitator** — Gatecheck has **no facilitator registry** and makes
  no claim about any facilitator. The example shows the host checking
  the facilitator address against its own allowlist; that decision
  belongs to the host.
- **MPP session cap** — cumulative session spend vs a cap, evaluated
  with `evaluateAgentPolicy`. Gatecheck policy has no MPP session
  primitive; the example maps the session cap onto the policy daily
  limit and passes cumulative spend as host-supplied `spentToday`. The
  host owns the session window, persistence, and concurrency (see
  [agent-risk-policies.md](agent-risk-policies.md) and the cross-call
  spending reservations in [mcp.md](mcp.md)).

Expected output is documented in
[`examples/README.md`](../examples/README.md).

## The four agent-authority patterns

Stellar's agent authority model
([developers.stellar.org/docs/tools/cli/agent-cli/reference/authority-model](https://developers.stellar.org/docs/tools/cli/agent-cli/reference/authority-model))
bounds an agent's spending authority with protocol-level constraints
and custodial scoping, because a signing key by itself can sign for an
account's full balance. Gatecheck composes with each pattern; it
replaces none of them:

| Pattern | What bounds the agent | Gatecheck's role |
|---|---|---|
| **Protocol allowance** (on-chain spend limit, e.g. `stellar token approve`) | The network rejects transfers above the capped, time-bound allowance. | Preflight checks recipient/asset/amount and the host policy gate before the agent spends against the allowance, so allowance is not burned on payments that would fail or pay a look-alike asset. |
| **Native multisig thresholds** | The agent key has low weight; execution above its threshold needs additional signers. | Build-only proposal + diagnosis for the co-signers: `gatecheck_propose` → human approval → `gatecheck_signing_handoff` (unsigned XDR/SEP-7). The agent proposes; it cannot execute alone. |
| **Build-only handoffs** (`--build-only`) | Transaction assembly is separated from signing authority; a human or air-gapped signer reviews unsigned XDR. | This is Gatecheck's native shape: verdict, repair plan, and unsigned signing material only. No tool signs or submits. |
| **Sponsored gas / fee-bump kill switch** | The agent account holds zero XLM; a co-signer must wrap its transaction in a fee-bump, and refusing to fee-bump stops execution immediately. | Preflight evidence for the fee-bump co-signer: verdict + policy decision + receipt digest to check before wrapping. Refusing remains the co-signer's kill switch, not Gatecheck's. |

In every pattern the enforcement that actually stops money moving is
on-chain (allowance, thresholds, fee-bump refusal) or in the host
(policy file, human approval, facilitator allowlist). Gatecheck's
contribution is deterministic, model-independent checking **before**
any of those signing steps, so a manipulated or mistaken agent intent
is caught while it is still just data.

## Limits, stated plainly

- No official x402/MPP/Stellar integration, endorsement, or production
  user is claimed. The examples are self-built against fixture data.
- Gatecheck does not verify Soroban authorization entries, simulate
  SEP-41 transfers for contract destinations, or operate payment
  channels. A `C...` destination is `WILL_FAIL` for the classic
  payment path (`contract_destination_not_classic_payment`), and a
  `W...` muxed-contract destination (CAP-84) is `WILL_FAIL`
  (`invalid_destination`) on current master — see
  `examples/sdp-mixed-addresses.mjs`.
- Policy `ALLOW` means "within host policy", never "will succeed
  on-ledger". Verdict `GO` describes ledger state at the checked
  sequence; re-check immediately before signing.
