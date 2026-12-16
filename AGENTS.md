# AGENTS.md

Stellar Pre-Flight: recipient-readiness checks before Stellar payments.

- Run demo: `npm install && npm run demo` (exits 1 by design: demo includes a WILL_FAIL look-alike row)
- Tests: `npm test`
- Batch: `node cli.mjs batch payments.csv --json` (exit 1 if any WILL FAIL)
- MCP server: `npm run mcp` (16 tools: preflight_check, preflight_batch, preflight_repair, preflight_batch_repair, preflight_propose, preflight_signing_handoff, preflight_confirm, savings_simulation, claimable_audit, asset_verify, failure_risk, batch_intelligence, validate_xdr, verify_receipt, batch_optimize, diagnose_payment)
- Repair: `node cli.mjs check <dest> <amt> CODE:ISSUER --from G... --repair --xdr`; batch `--repair --manifest repair.csv`
- Repair ground truth: `npm run validate-repair` (12 scenarios, writes data/repair-validation.json)
- Fresh testnet validation: `npm run seed` (25 scenarios, writes data/validation.json)
- Mainnet stress: `npm run stress` (writes data/stress.json)
- Core logic: `src/core.js` (no dependencies; Node + browser); all ledger reads via `src/provider.js` LedgerProvider (HorizonProvider full, RpcProvider via injected SDK, capability gaps typed) — never build Horizon paths outside provider.js
- P0 rules: GO only on readable+fresh data (unreadable reserve/fee/ledger or stale ledger = RISKY with uncertainty state); provider cache TTL 15s; repair via buildRepairPlanFresh (stale verdicts refused); XDR round-trip validated, custom network needs explicit passphrase; tracking confirmed only with matching operation. Audit: docs/p0-audit.md
- No secret keys in product code. Seeding keys are in-memory only.
- Claimable audit: `node cli.mjs audit-claimable <G...> [--role claimant] [--xdr]` (src/claimable.js, isolated from core)
- Claimable ground truth: `npm run validate-claimable` (12 scenarios); mainnet scan: `npm run scan-claimable`
- Public benchmark: `npm run benchmark` (128 mock rows + 26 live testnet rows vs native SDK build/memo-guard baseline; writes data/benchmark.json + docs/benchmark.md; `--mock-only` offline; `--mock-only --preserve-testnet` fresh mock + previous testnet rows verbatim, dates labelled)
- Provenance: every verdict carries ledgerSequence/ledgerClosedAt/checkedAt/source/validity (GO is not a guarantee; re-check before signing)
- Savings simulation (honest model, not proven): `node cli.mjs simulate-savings --preset sdp_operator_illustrative` (src/savings.js)
- SDP adapter example (not official SDF plugin): `node cli.mjs sdp-gate file.csv CODE:ISSUER --source G... --manifest out.csv` (src/sdp.js, examples/)
- Agent approval flow: src/approval.js (propose -> human approval -> signing handoff -> confirm)
- Defensibility: src/intelligence.js, src/failure-intelligence.js (`npm run collect-failures`), src/asset.js, src/guardian.js, src/repair-simulation.js, src/rest.js (`node cli.mjs rest`); MCP 16 tools (Guardian validation/limits in src/guardian.js); docs/competitive-gap-analysis.md etc.
- P1-P3 (0.7.0): batch optimizer `node cli.mjs optimize payments.csv [--export-json f] [--export-csv f] [--manifest f]` (src/batch-optimizer.js); failure records sanitized, observed!=prediction; asset registry VERIFIED/OBSERVED/UNKNOWN (never "safe"); REST rest@1 (`GET /v1/schema`, rate limit); SDP workflow runSdpWorkflow (review+revalidation, not official plugin); metrics `npm run metrics` -> data/metrics.json + docs/metrics.md (recorded data only, requestCount null until recorded); provider statsSnapshot() request counts. Docs: api/mcp/architecture/provider-matrix/metrics.
- v0.8.0 hardening: src/csv.js RFC4180 everywhere; approval host-attestation+nonce+fresh-preflight (label-only refused); REST provider injection + 501 capability_unavailable + loopback bind; batch simulateBatch sequential pools; benchmark v2 `npm run benchmark:v2`; SDP demo `npm run sdp-demo`, sdp-gate --policy fail-closed. Tests 174/174.
- v0.8.1: src/version.js single version source (REST/MCP/CLI --version + consistency test); approval exact-XDR digest + createSignatureApprovalVerifier (WebCrypto Ed25519/ECDSA, key stays with host); CSV maxBytes/maxRows caps; REST/provider/security tests in test/v081-hardening.test.mjs. Tests 180/180.
- Audit 8-arah fixes (on v0.8.1, version unchanged): npm unscoped name is a different project (clone only, scoped name undecided); validate_xdr REST/MCP whitelist expectedSource + guardian clockSkew cap 300s; repair/optimizer CSV via csvEscape; SDP duplicate/missing paymentID HOLD, zero-payable HOLD, --policy[=] fail-closed; provider account-id match + complete issuer flags or RISKY; approval TTL ≤30m, approval age ≤5m at handoff, attestedBy=approvedBy, host_signature needs signature; docs 16 MCP tools. Tests 193/193 (test/audit8-fixes.test.mjs).
- Master Upgrade P0/P1 perf-reliability (on v0.8.1, version unchanged; release 0.9.0 in final phase; tag v0.8.1 = de89fbd): batch per-chunk dedupe + concurrency clamp 1..32 default 16 + opts.signal cancellation (ERROR/cancelled rows); provider backoff+jitter+Retry-After, circuit breaker 5/30s, LRU cache 2048, in-flight dedupe; REST shared providers + per-row upstream budget 2000/min/IP + bearer auth fail-closed non-loopback (PREFLIGHT_AUTH_TOKEN); MCP bounded tool queue (PREFLIGHT_MCP_CONCURRENCY, default 4) + handoff mutex + shared clients. Perf: `npm run perf:batch` -> data/perf-batch.json; audit docs/master-upgrade-audit.md. Tests 207/207.
