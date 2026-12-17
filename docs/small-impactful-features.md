# Ranked repair, batch intelligence, plain-language explain

Small operator-facing features on top of the existing verdict/repair
core. None of them changes verdict semantics, signs anything, or
executes a payment.

## Ranked auto-repair suggestions

`buildRepairPlan` now returns `rankedOptions` and `recommendation`.
The primary path and each exclusive alternative (claimable fallback,
split tranches) become separate options, scored transparently on:

- external signers required (recipient/issuer/sponsor),
- number of steps and estimated network fee (100 stroops per
  transaction-like step; split tranches count individually),
- XLM reserve locked (`null` — never assumed — when the base reserve
  could not be read),
- risk penalties: warnings, conditional tranches, claimable window
  and public balance, blocked-on-other-party steps.

Rank 1 is marked `recommended`, and `recommendation.why` states the
concrete factors. Example: for `op_no_trust`, recipient trustline +
payment outranks the claimable alternative (no claim window, no public
balance, less reserve locked); for `op_line_full`, raise-limit +
payment outranks conditional split tranches despite needing the
recipient, because later tranches only succeed if the recipient's
balance drops. The CLI prints the recommendation and ranked list, and
the repair receipt digest-binds the ranked summary. Alternatives stay
exclusive: sign the primary path **or** one alternative, never both.

## Batch intelligence

`analyzeBatch` additionally returns, backwards-compatibly:

- `failureGroups` — per finding code: distinct rows, responsible
  party, and affected value **per asset** (no double counting a row
  with the same code twice);
- `valueAtRiskByAsset` — total / ready / not-ready / salvageable /
  unrepairable per asset; amounts are never summed across assets as a
  headline number;
- `salvageability` — ready, sender-salvageable, blocked on
  recipient/issuer, unrepairable, unknown, risk-only counts and rows;
- `executionPlan` — safe phases: ready rows (final re-check first),
  sender repairs then re-check, recipient/issuer hold, unknown/risk
  review, duplicates/unrepairable hold;
- `topActions` — prioritized operator actions grouped by responsible
  party and code.

`batchIntelligenceCsv(analysis)` exports the summary as CSV
(formula-injection defended). CLI:
`node cli.mjs intelligence payments.csv --export-csv summary.csv --explain id`.
Offline example: `node examples/batch-intelligence.mjs`.

## Explain mode (EN/ID)

`explainVerdict(result, { lang: "en" | "id" })` turns a verdict into
a headline, one plain-language paragraph per finding, and a next
action — for the human approver, not the agent. GO is explicitly not
a guarantee and always carries the re-check instruction. CLI:
`node cli.mjs check <dest> <amount> [CODE:ISSUER] --explain id`.
