# Payment Intelligence Engine
`src/intelligence.js` — pure batch-wide analysis over verdicts + repair plans.
- Two-sided readiness, trustline capacity and sender aggregation: core batch.
- Dependencies: shared trustline capacity, shared sender balance, duplicate
  conflicts, repair-unblocks-siblings edges with explanations.
- Ordering recommendation: ready → sender-repairable → blocked-on-others →
  unrepairable; larger amounts first within a class. Deterministic, rationale stated.
- Repairability classification per row; explainable triage risk (every point
  traceable to a finding code; explicitly not a failure probability).
- Findings by code and responsible party; value-at-risk triage totals.
- Failure groups with per-asset affected value, value-at-risk per asset
  (never summed across assets), salvageability counts, safe execution
  phases, prioritized operator actions, CSV summary export, and
  plain-language `explainVerdict` (EN/ID) for human approvers.
  See docs/small-impactful-features.md.
Surfaces: SDK `src/intelligence.js`, CLI `intelligence payments.csv`,
MCP `batch_intelligence`, REST `POST /v1/batch`. Tests: test/defensibility.test.mjs.
