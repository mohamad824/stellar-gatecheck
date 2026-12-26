# Daily mainnet failure scan — operator-run

> **Operator-run scheduled scan, not user traction.** A GitHub Action runs
> this read-only scan daily against live Horizon mainnet state and commits
> the result. It proves the checker keeps running on real ledger data; it
> does not claim users, adoption, or market size. Pilot users today: zero
> (see [CLAIMS.md](../CLAIMS.md)).

- Collected: 2026-12-26T08:45:50.425Z
- Transactions scanned: 5000 (ledgers 66196645–66196657)
- Failed transactions: 2180
- Classified operation failures: 2366
- In classes Gatecheck checks before submission:
  **409 (17.3%)**
  — descriptive share of this bot/DEX-heavy sample, not a prevention
  guarantee; the majority of failures are path-payment slippage Gatecheck
  does not claim to prevent.

| Operation result code | Count | Share |
|---|---:|---:|
| `op_under_destmin` | 940 | 39.7% |
| `op_over_sendmax` | 588 | 24.9% |
| `op_underfunded` | 368 | 15.6% |
| `op_cross_self` | 286 | 12.1% |
| `op_not_found` | 102 | 4.3% |
| `op_trapped` | 24 | 1% |
| `op_invalid_limit` | 23 | 1% |
| `op_too_few_offers` | 15 | 0.6% |
| `op_low_reserve` | 14 | 0.6% |
| `op_line_full` | 4 | 0.2% |
| `op_o` | 2 | 0.1% |

Method: most recent 5000 mainnet transactions at collection time via
`https://horizon.stellar.org/transactions?order=desc&include_failed=true`; operation result
codes of failed transactions, classified by
[`src/failure-intelligence.js`](../src/failure-intelligence.js).
Re-run locally: `node scripts/daily-scan.mjs 25`. Raw output:
[`data/daily-scan.json`](../data/daily-scan.json); run history:
[`data/daily-scan-history.json`](../data/daily-scan-history.json).
Workflow: [`.github/workflows/daily-scan.yml`](../.github/workflows/daily-scan.yml).
