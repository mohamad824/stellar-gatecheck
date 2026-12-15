# Release history — Stellar Pre-Flight

Pre-1.0, built during Stellar Hacks: Full Orbit (Dec 2026). Entries are
grouped from the public git history; package version is in
`package.json` (0.6.0 currently). Metrics below are
the verified figures recorded in `data/*.json` at each milestone.

## 0.6.0 — market validation + competitive defensibility (2026-12-15)

- 154-row public benchmark (94.2% accuracy vs 54.5% SDK build-only baseline),
  market/competitor/target-customer research, pilot program (zero pilots yet),
  payment/failure/asset intelligence, SDP middleware policies, AI Agent
  Payment Guardian (14 MCP tools), REST API, security/reliability report.

## Unreleased — adoption deliverables

- Cost-saving calculator completed against the brief: monthly volume,
  batch size, custom failure rate, cost per failed payment, recovery
  time, prevention rate → failures, loss, savings, recovery hours
  (monthly + yearly), every assumption labelled (`src/savings.js`, web
  calculator, CLI flags, MCP schema).
- Developer onboarding + integration guide (`docs/`), ethical pilot
  validation program with consent templates (`docs/pilot-validation.md`),
  JS/TS + CI-CD + MCP-agent examples, evidence dashboard expansion,
  `SECURITY.md`, this changelog.

## Integration milestone (`a9a1175`, 2026-12-15)

- Provenance on every verdict (ledger sequence/time, source, validity);
  honest cost-saving simulation; agent approval flow
  (propose → human approval → signing handoff → confirm); SDP gate
  adapter example; SDK subpath exports + gateway/wallet/SDP examples.

## Claimable stranded audit (`2666795`–`bda35c7`, 2026-12-15)

- Conservative predicate evaluator with anti-false-stranded classes and
  fuzz tests; CLI/MCP/web audit surfaces + reclaim XDR; mainnet scan:
  2,780/5,000 oldest claimable balances PROVABLY_DEAD, 1,889.5 XLM
  reserve locked; claimable ground truth 12/12 (**54/54 total**).

## Repair Plan Engine (`1a69053`–`9bd7327`, 2026-12-15)

- Planner with batch capacity aggregation, dedupe/manifest/receipt;
  unsigned XDR builder (real source + sequence), execution tracking,
  CLI + MCP repair tools, web repair UI; fee-bump signing order fix;
  repair ground truth 12/12 (42/42 total at that point).

## Sender readiness + evidence (`74acb33`, 2026-12-15)

- Sender-side checks, fee estimate, verdict receipts, evidence page,
  SDK packaging.

## Core verdict engine (`a816fd0`–`f735a3d`, 2026-12-15)

- Recipient-readiness verdicts, CLI, batch CSV, MCP server, web UI;
  repeated scenario testing to **25/25 seeded testnet ground truth**;
  mainnet stress; explicit non-claims.
