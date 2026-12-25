# Daily mainnet failure scan — operator-run

> **Operator-run scheduled scan, not user traction.** A GitHub Action runs
> this read-only scan daily against live Horizon mainnet state and commits
> the result. It proves the checker keeps running on real ledger data; it
> does not claim users, adoption, or market size. Pilot users today: zero
> (see [CLAIMS.md](../CLAIMS.md)).

- Collected: 2026-12-25T09:07:39.244Z
- Transactions scanned: 5000 (ledgers 66179629–66179643)
- Failed transactions: 1796
- Classified operation failures: 2037
- In classes Gatecheck checks before submission:
  **346 (17%)**
  — descriptive share of this bot/DEX-heavy sample, not a prevention
  guarantee; the majority of failures are path-payment slippage Gatecheck
  does not claim to prevent.

| Operation result code | Count | Share |
|---|---:|---:|
| `op_not_found` | 667 | 32.7% |
| `op_under_destmin` | 429 | 21.1% |
| `op_cross_self` | 289 | 14.2% |
| `op_underfunded` | 245 | 12% |
| `op_over_sendmax` | 180 | 8.8% |
| `op_trapped` | 64 | 3.1% |
| `op_too_few_offers` | 62 | 3% |
| `op_invalid_limit` | 51 | 2.5% |
| `op_low_reserve` | 26 | 1.3% |
| `op_line_full` | 13 | 0.6% |
| `op_no_trust` | 10 | 0.5% |
| `op_cannot_claim` | 1 | 0% |

Method: most recent 5000 mainnet transactions at collection time via
`https://horizon.stellar.org/transactions?order=desc&include_failed=true`; operation result
codes of failed transactions, classified by
[`src/failure-intelligence.js`](../src/failure-intelligence.js).
Re-run locally: `node scripts/daily-scan.mjs 25`. Raw output:
[`data/daily-scan.json`](../data/daily-scan.json); run history:
[`data/daily-scan-history.json`](../data/daily-scan-history.json).
Workflow: [`.github/workflows/daily-scan.yml`](../.github/workflows/daily-scan.yml).
