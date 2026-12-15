# AGENTS.md

Stellar Pre-Flight: recipient-readiness checks before Stellar payments.

- Run demo: `npm install && npm run demo`
- Tests: `npm test`
- Batch: `node cli.mjs batch payments.csv --json` (exit 1 if any WILL FAIL)
- MCP server: `npm run mcp` (tools: preflight_check, preflight_batch, preflight_repair, preflight_batch_repair)
- Repair: `node cli.mjs check <dest> <amt> CODE:ISSUER --from G... --repair --xdr`; batch `--repair --manifest repair.csv`
- Repair ground truth: `npm run validate-repair` (12 scenarios, writes data/repair-validation.json)
- Fresh testnet validation: `npm run seed` (25 scenarios, writes data/validation.json)
- Mainnet stress: `npm run stress` (writes data/stress.json)
- Core logic: `src/core.js` (no dependencies; Node + browser)
- No secret keys in product code. Seeding keys are in-memory only.
