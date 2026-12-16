# AI Agent Risk Policies

Deterministic, model-independent spending/recipient/asset policy
enforcement for AI agents that propose Stellar payments. The policy
lives in host configuration (`src/policy.js`, export
`src/policy.js`); the model supplies only a payment
intent. Nothing in the intent can loosen a limit: policy-shaped
fields (`approved`, `spendingLimits`, `spentToday`, `bypass`, …)
inside the intent are a `reserved_parameter` denial, and the MCP/REST
argument validator (`src/guardian.js`) refuses the same knobs in tool
arguments.

Policy evaluation is one gate in the host flow, not a replacement for
the others:

```
agent intent ─> evaluateAgentPolicy ─> pre-flight (GO/RISKY/WILL_FAIL)
             ─> human approval (approval.js, digest-bound)
             ─> wallet signing handoff ─> on-chain confirmation
```

`ALLOW` means "within policy", never "will succeed on-ledger".
`REQUIRE_APPROVAL` and `DENY` both stop the flow; only a real human
approval obtained by the host (never a flag in the intent or the
spending state) can satisfy an approval threshold.

## Example

```js
import { createAgentRiskPolicy, evaluateAgentPolicy, assertPolicyAllows }
  from "../src/policy.js";

const policy = createAgentRiskPolicy({
  id: "support-agent-1",
  network: "mainnet",
  recipientAllowlist: ["G..."],            // exact addresses only
  recipientBlocklist: ["G..."],            // base-account match
  allowedAssets: [
    { code: "USDC", issuer: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN" },
    { code: "XLM" },                       // native: code XLM, no issuer
  ],
  spendingLimits: [
    { asset: { code: "USDC", issuer: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN" },
      perTransaction: "100", daily: "500" },
  ],
  approvalThresholds: [
    { asset: { code: "USDC", issuer: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN" },
      amount: "50" },                      // >= 50 USDC needs a human
  ],
  maxSpendingStateAgeSeconds: 300,
  requireSpendingWindow: true,
});

// Host-supplied spending state: explicit, never invented by the SDK.
const decision = evaluateAgentPolicy(policy,
  { destination: "G...", amount: "40", assetCode: "USDC",
    assetIssuer: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
    network: "mainnet" },
  { spentToday: "120.5", window: "2026-12-16", asOf: new Date() },
  { correlationId: "corr-..." });

assertPolicyAllows(decision); // throws PolicyDeniedError unless ALLOW
```

## Rules

- **Fail closed.** Invalid policy, intent, or (when a daily limit
  applies) spending state ⇒ `DENY` with reason codes.
  `evaluateAgentPolicy` never throws on hostile input;
  `createAgentRiskPolicy` throws at startup listing every config
  problem, including unknown/typo'd keys (a misspelled
  `recipientAllowList` must not silently drop the restriction).
  Created policies are frozen and re-validated on every evaluation,
  so a forged or mutated policy object cannot bypass checks.
- **Amounts** are plain decimal strings in the asset's own units
  (≤7 fraction digits), compared in exact stroops (BigInt). Numbers,
  exponents, signs, spaces and thousands separators are refused.
  Equal to a limit is allowed; above it is denied.
- **Spending state is the host's.** When a daily limit applies, the
  host must pass `spentToday` or `spentTodayByAsset`
  (`{ "XLM": "…", "USDC:G…": "…" }`) — exactly one of them. Missing
  state is a denial, never an assumed zero. The host owns the daily
  window (timezone, reset, persistence, and locking against
  concurrent evaluations); the SDK only checks
  `spent + amount ≤ daily`. `maxSpendingStateAgeSeconds` +
  `requireSpendingWindow` make stale/undated state a denial.
- **Asset identity is code + issuer, case-sensitive.** `usdc` ≠
  `USDC`; the same code from another issuer is another asset; `XLM`
  *with* an issuer is a non-native look-alike, not native XLM; a
  non-native code without an issuer identifies nothing and is
  invalid in policies and intents alike.
- **Recipient lists are asymmetric on purpose.** The allowlist
  matches the exact address only — a muxed `M...` variant of an
  allowlisted `G...` must be listed explicitly. The blocklist
  matches exact address *or base account*, so muxing a blocked
  account cannot bypass it. Blocklist wins over allowlist. An absent
  list means no restriction; a present-but-empty allowlist denies
  everyone.
- **Limits are per asset.** `spendingLimits` entries are keyed by
  asset; `spendingLimit` / `approvalThreshold` are fallbacks applied
  in each asset's own units. If limits are configured but none match
  the intent's asset, the payment is denied
  (`no_spending_limit_for_asset`) rather than unlimited.
- **Approval thresholds** (`amount ≥ threshold`) yield
  `REQUIRE_APPROVAL`. Denials take precedence and all applicable
  reason codes are reported together.
- **Intent snapshotting.** Intent fields are read exactly once, so
  getter/Proxy tricks cannot split the checked values from the
  audited ones. The decision object is frozen.
- **Audit.** Every decision carries a privacy-conscious
  `auditEvent` (masked destination/issuer, amount, reason codes,
  correlation ID — no memo, no secret, no full address).
  `createPolicyAuditLog({ maxEntries, retentionMs })` keeps an
  append-only in-memory trail; see [observability.md](observability.md)
  for shipping it to durable storage.

## Reason codes

Stable vocabulary (`POLICY_REASON_CODES`): `policy_invalid`,
`intent_invalid`, `reserved_parameter`, `secret_material`,
`invalid_destination`, `invalid_source`, `invalid_amount`,
`invalid_asset`, `network_mismatch`, `recipient_blocked`,
`recipient_not_allowlisted`, `asset_blocked`,
`asset_not_allowlisted`, `no_spending_limit_for_asset`,
`per_transaction_limit_exceeded`, `daily_limit_exceeded`,
`spending_state_missing`, `spending_state_invalid`,
`spending_state_stale`, `approval_required`.

## Limitations

- Policy is evaluated against the intent the host passes in. If the
  host later signs a different destination/amount/asset than it
  evaluated, policy cannot detect that — bind the evaluated intent
  to the signing handoff (the approval digest flow in
  `src/approval.js` exists for exactly this).
- Daily-limit correctness depends on host state quality: wrong
  timezone/reset or a wrong `spentToday` base figure still misstates
  headroom. Cross-call splitting/concurrency is closed when the
  host wires a spending reservation store (below); without one,
  two evaluations reading the same `spentToday` can each pass
  while together exceeding the limit.
- Limits are denominated in asset units, not fiat value. A volatile
  asset's real-world exposure can move without any limit changing;
  hosts that need value caps must convert with a price source they
  trust and re-evaluate.
- The REST routes deliberately do not enforce policy: they are
  read-only, and policy state must come from the host, never from a
  request body an agent controls. The MCP server does enforce it
  when the host opts in (below).

## MCP server enforcement (opt-in)

`mcp.mjs` enforces a host policy server-side when
`PREFLIGHT_POLICY_PATH` points at a host-controlled JSON file
(`{ "policy": {...}, "spendingState": {...} }`, or a bare policy
object). `createMcpPolicyGate` in `src/guardian.js` evaluates every
payment-bearing tool before dispatch: `DENY` refuses the call,
`REQUIRE_APPROVAL` is attached to the result (and refuses direct
unsigned-XDR repair), batch rows accumulate intra-batch spend
against the daily limit, and a missing/broken spending state or
policy file fails closed. Policy knobs in tool arguments are
refused as host-only parameters, so the model cannot loosen its
own limits. Full details: [mcp.md](mcp.md).

## Spending reservations (cross-call anti-splitting)

`src/spending-reservations.js` (export `./spending-reservations`)
is the host-side reservation store; `createMcpPolicyGate` accepts
it as `reservationStore` (the MCP server wires it automatically
when a policy is configured — persistent file via
`PREFLIGHT_SPENDING_RESERVATION_PATH`, else in-memory):

```js
import { createFileSpendingReservationStore }
  from "../src/spending-reservations.js";
const gate = createMcpPolicyGate({ policy, spendingState,
  reservationStore: createFileSpendingReservationStore(
    "/host/private/reservations.json"),
  reservationTtlSeconds: 900 }); // default; 60..3600
```

- `preflight_propose` **reserves** atomically: the store's
  `tryReserve` checks `baseSpent + reserved + committed + amount
  ≤ daily` and inserts in one synchronous operation, so concurrent
  or sequential split calls cannot both take the same headroom.
  The host binds the reservation to the proposal digest
  (`gate.bindReservation`, automatic in MCP) and releases it if
  proposal creation fails.
- `preflight_signing_handoff` **commits** the bound reservation
  before signing material is produced; missing, expired, released,
  mismatched (amount/asset/destination/network/policy/window) or
  already-committed reservations deny fail-closed. The bound
  amount is excluded from the handoff evaluation (counted once).
  Direct `preflight_repair` XDR reserves+commits identically.
- **Expiry releases** a still-reserved record (lazy sweep);
  committed spend counts for the rest of the window even if the
  human never submits — commit means "handed off", not "confirmed
  on-ledger". Rollback (`gate.rollbackReservation`, host-only) is
  only for proven no-material outcomes; MCP does it automatically
  when handoff/repair returns without signing material.
- Every gated evaluation counts `spentToday` **plus** active
  reservations. Hosts must not add committed reservations into
  `spendingState` (double-count); `spentToday` is spend outside
  this system. Supply `spendingState.window` matching the daily
  reset (UTC-date fallback bucketing otherwise).
- The file store is atomic (temp + rename + fsync, mode 0600),
  fails closed on corruption, and is single-writer; multi-process
  hosts pass a DB-backed store with the same interface
  (`tryReserve/bind/get/getByBinding/commit/release/totals`, may
  be async, must throw on backend failure — the gate denies).
- Model-facing surface is read-only: MCP `policy_status`
  (per-asset aggregates, no lists/destinations/ids) and
  `policy_reserve_preview` (dry-run, holds nothing). No tool can
  create/release/commit a reservation or loosen a limit.
