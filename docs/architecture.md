# Architecture

```
            ┌─ web (index.html/app.js) ─┐
 inputs ────┼─ CLI (cli.mjs)            ┤
 (payment,  ├─ MCP (mcp.mjs, Guardian)  ┼─► verdict engines (pure)
  batch CSV,├─ REST (src/rest.js)      │    core.evaluatePayment
  SDP CSV)  └─ SDK (package exports)   ┘    repair / claimable /
                                              intelligence / optimizer /
                                              failure / asset / metrics
                                                    │
                                          LedgerProvider (src/provider.js)
                                          ├─ HorizonProvider (full)
                                          └─ RpcProvider (injected SDK,
                                             capability gaps typed)
```

- `src/core.js` — pure verdict logic over normalized ledger records;
  no network, no Horizon paths, browser-safe. Batch capacity
  aggregation + duplicate flagging + receipts.
- `src/provider.js` — the only module that talks to Horizon/RPC.
  Cache TTL 15s, snapshot window, freshness/uncertainty gate (GO only
  on readable, fresh data), request stats (`statsSnapshot()`).
- `src/repair.js` / `src/repair-simulation.js` — ordered repair plans
  per signer, dedupe/grouping, manifest, fresh revalidation, local
  simulation of promised repair effects (labelled, not on-chain proof).
- `src/intelligence.js` — batch dependencies, ordering, explainable
  triage risk, responsible party, repairability.
- `src/batch-optimizer.js` — duplicates, aggregate totals vs capacity,
  fee/reserve totals, signer groups, actions by party, JSON/CSV/manifest.
- `src/failure-intelligence.js` — result-code taxonomy, sanitized
  historical records, observed patterns/rates/repair outcomes;
  prediction explicitly not modeled.
- `src/asset.js` — issuer identity (VERIFIED/OBSERVED/UNKNOWN registry
  with provenance) kept separate from risk signals (clawback, freeze,
  look-alike, code collision). Never a safety label.
- `src/claimable.js` — stranded claimable audit, conservative
  PROVABLY_DEAD, reclaim plans.
- `src/guardian.js` + `src/approval.js` — MCP tool policy, argument
  validation, rate limiting, XDR validation, propose→human-approval→
  handoff→confirm. No signing code path anywhere in product code.
- `src/sdp.js` — SDP example adapter + workflow prototype
  (batch→analysis→repair→review→revalidation→decision); not an
  official SDF plugin, no production SDP access.
- `src/metrics.js` — publication metrics recomputed from recorded
  data files only; unrecorded values stay null.

Trust boundaries: ledger providers are untrusted (freshness gate,
typed capability errors, no assumed reserve/fee); counterparty strings
(memo, asset code, CSV cells) are data, never instructions; the human
signer is the only fund-control point.
