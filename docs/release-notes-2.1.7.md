# Stellar Gatecheck 2.1.7 — Ranked repair suggestions, batch intelligence+, explain EN/ID (2026-12-17)

Operator-facing features on top of the existing verdict/repair
core. None of them changes verdict semantics, signs anything, or
executes a payment. **Published to npm 2026-12-17** as
`stellar-gatecheck@2.1.7` (`latest` dist-tag, maintainer
mzul7734, registry-verified; first npm publish was v2.1.0 on
2026-12-16). Details:
`docs/small-impactful-features.md`.

- Ranked auto-repair suggestions (`src/repair.js`):
  `buildRepairPlan` now returns `rankedOptions` and
  `recommendation`. The primary path and each exclusive
  alternative (claimable fallback, split tranches) become
  separate options, scored transparently on external signers
  required (recipient/issuer/sponsor), number of steps and
  estimated network fee (100 stroops per transaction-like step;
  split tranches count individually), XLM reserve locked
  (`null` — never assumed — when the base reserve could not be
  read), and risk penalties (warnings, conditional tranches,
  claimable window and public balance, blocked-on-other-party
  steps). Rank 1 is marked `recommended`, and
  `recommendation.why` states the concrete factors. Example:
  for `op_no_trust`, recipient trustline + payment outranks the
  claimable alternative (no claim window, no public balance,
  less reserve locked); for `op_line_full`, raise-limit +
  payment outranks conditional split tranches despite needing
  the recipient, because later tranches only succeed if the
  recipient's balance drops. Alternatives stay exclusive: sign
  the primary path **or** one alternative, never both. The CLI
  prints the recommendation and ranked list, and the repair
  receipt digest-binds the ranked summary.
- Batch intelligence+ (`src/intelligence.js`): `analyzeBatch`
  additionally returns, backwards-compatibly, `failureGroups`
  (per finding code: distinct rows, responsible party, and
  affected value **per asset**, with no double counting a row
  carrying the same code twice), `valueAtRiskByAsset` (total /
  ready / not-ready / salvageable / unrepairable per asset;
  amounts are never summed across assets as a headline
  number), `salvageability` (ready, sender-salvageable, blocked
  on recipient/issuer, unrepairable, unknown, risk-only counts
  and rows), `executionPlan` (safe phases: ready rows with
  final re-check first, sender repairs then re-check,
  recipient/issuer hold, unknown/risk review,
  duplicates/unrepairable hold), and `topActions` (prioritized
  operator actions grouped by responsible party and code).
  `batchIntelligenceCsv(analysis)` exports the summary as CSV
  (formula-injection defended). CLI:
  `node cli.mjs intelligence payments.csv --export-csv summary.csv --explain id`.
  Offline example: `node examples/batch-intelligence.mjs`.
- Explain mode EN/ID: `explainVerdict(result, { lang: "en" | "id" })`
  turns a verdict into a headline, one plain-language paragraph
  per finding, and a next action — for the human approver, not
  the agent. GO is explicitly not a guarantee and always
  carries the re-check instruction. CLI:
  `node cli.mjs check <dest> <amount> [CODE:ISSUER] --explain id`.
- Evidence unchanged from v2.1.6: held-out #6 (216 rows, exact
  93.5%, binary 95.4%, precision 97.6%, recall 94.5%, F1 96.0%,
  14 misses published, hash-locked before the v2.1.6 fixes) and
  the public benchmark tiers (mock 128 rows accuracy 92.2%,
  recall 100.0%, FPR 16.7%, re-run 2026-12-17; testnet 26 rows
  96.2% preserved) were not re-measured for this release;
  `npm run verify:benchmarks` still recomputes them offline
  (144 checks, 0 failures).
- Exports unchanged: root + 35 subpaths (36 exports, all with
  TypeScript declarations, including the new
  `rankedOptions`/`recommendation` repair types and the
  `batchIntelligenceCsv`/`explainVerdict` intelligence
  declarations; `npm run typecheck` green).

Test-count reconciliation: 479 at v2.0.1, 516 at v2.1.2, 519 at
v2.1.3, 568 at v2.1.4, 583 at v2.1.5, 601 at v2.1.6, 613 at
v2.1.7 (642 in the `node --test` runner total including
subtests; 12 new tests in `test/repair-ranking.test.mjs` (7)
and `test/batch-intelligence-plus.test.mjs` (5)).
