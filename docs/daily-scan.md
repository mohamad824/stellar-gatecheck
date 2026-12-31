# Daily mainnet failure scan — operator-run

> **Operator-run scheduled scan, not user traction.** A GitHub Action runs
> this read-only scan daily against live Horizon mainnet state and commits
> the result. It proves the checker keeps running on real ledger data; it
> does not claim users, adoption, or market size. Pilot users today: zero
> (see [CLAIMS.md](../CLAIMS.md)).

- Collected: 2026-12-31T09:32:05.472Z
- Transactions scanned: 5000 (ledgers 66283586–66283598)
- Failed transactions: 1681
- Classified operation failures: 1920
- In classes Gatecheck checks before submission:
  **266 (13.9%)**
  — descriptive share of this bot/DEX-heavy sample, not a prevention
  guarantee; the majority of failures are path-payment slippage Gatecheck
  does not claim to prevent.

| Operation result code | Count | Share |
|---|---:|---:|
| `op_under_destmin` | 701 | 36.5% |
| `op_cross_self` | 286 | 14.9% |
| `op_over_sendmax` | 268 | 14% |
| `op_underfunded` | 258 | 13.4% |
| `op_not_found` | 157 | 8.2% |
| `op_name_not_found` | 129 | 6.7% |
| `op_trapped` | 111 | 5.8% |
| `op_low_reserve` | 3 | 0.2% |
| `op_not_authorized` | 2 | 0.1% |
| `op_too_few_offers` | 2 | 0.1% |
| `op_no_destination` | 1 | 0.1% |
| `op_line_full` | 1 | 0.1% |

Method: most recent 5000 mainnet transactions at collection time via
`https://horizon.stellar.org/transactions?order=desc&include_failed=true`; operation result
codes of failed transactions, classified by
[`src/failure-intelligence.js`](../src/failure-intelligence.js).
Re-run locally: `node scripts/daily-scan.mjs 25`. Raw output:
[`data/daily-scan.json`](../data/daily-scan.json); run history:
[`data/daily-scan-history.json`](../data/daily-scan-history.json).
Workflow: [`.github/workflows/daily-scan.yml`](../.github/workflows/daily-scan.yml).
