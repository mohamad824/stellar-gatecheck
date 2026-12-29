# Daily mainnet failure scan — operator-run

> **Operator-run scheduled scan, not user traction.** A GitHub Action runs
> this read-only scan daily against live Horizon mainnet state and commits
> the result. It proves the checker keeps running on real ledger data; it
> does not claim users, adoption, or market size. Pilot users today: zero
> (see [CLAIMS.md](../CLAIMS.md)).

- Collected: 2026-12-29T09:42:04.772Z
- Transactions scanned: 5000 (ledgers 66249151–66249164)
- Failed transactions: 1284
- Classified operation failures: 1540
- In classes Gatecheck checks before submission:
  **263 (17.1%)**
  — descriptive share of this bot/DEX-heavy sample, not a prevention
  guarantee; the majority of failures are path-payment slippage Gatecheck
  does not claim to prevent.

| Operation result code | Count | Share |
|---|---:|---:|
| `op_under_destmin` | 531 | 34.5% |
| `op_cross_self` | 345 | 22.4% |
| `op_not_found` | 260 | 16.9% |
| `op_underfunded` | 257 | 16.7% |
| `op_over_sendmax` | 85 | 5.5% |
| `op_trapped` | 47 | 3.1% |
| `op_too_few_offers` | 9 | 0.6% |
| `op_low_reserve` | 4 | 0.3% |
| `op_invalid_limit` | 1 | 0.1% |
| `op_line_full` | 1 | 0.1% |

Method: most recent 5000 mainnet transactions at collection time via
`https://horizon.stellar.org/transactions?order=desc&include_failed=true`; operation result
codes of failed transactions, classified by
[`src/failure-intelligence.js`](../src/failure-intelligence.js).
Re-run locally: `node scripts/daily-scan.mjs 25`. Raw output:
[`data/daily-scan.json`](../data/daily-scan.json); run history:
[`data/daily-scan-history.json`](../data/daily-scan-history.json).
Workflow: [`.github/workflows/daily-scan.yml`](../.github/workflows/daily-scan.yml).
