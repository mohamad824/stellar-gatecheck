# Daily mainnet failure scan — operator-run

> **Operator-run scheduled scan, not user traction.** A GitHub Action runs
> this read-only scan daily against live Horizon mainnet state and commits
> the result. It proves the checker keeps running on real ledger data; it
> does not claim users, adoption, or market size. Pilot users today: zero
> (see [CLAIMS.md](../CLAIMS.md)).

- Collected: 2027-01-01T09:53:05.749Z
- Transactions scanned: 5000 (ledgers 66301098–66301128)
- Failed transactions: 523
- Classified operation failures: 604
- In classes Gatecheck checks before submission:
  **229 (37.9%)**
  — descriptive share of this bot/DEX-heavy sample, not a prevention
  guarantee; the majority of failures are path-payment slippage Gatecheck
  does not claim to prevent.

| Operation result code | Count | Share |
|---|---:|---:|
| `op_underfunded` | 213 | 35.3% |
| `op_under_destmin` | 183 | 30.3% |
| `op_trapped` | 85 | 14.1% |
| `op_too_few_offers` | 34 | 5.6% |
| `op_not_found` | 24 | 4% |
| `op_over_sendmax` | 19 | 3.1% |
| `op_cross_self` | 16 | 2.6% |
| `op_low_reserve` | 8 | 1.3% |
| `op_name_not_found` | 8 | 1.3% |
| `op_line_full` | 6 | 1% |
| `op_sell_not_authorized` | 4 | 0.7% |
| `op_buy_not_authorized` | 2 | 0.3% |

Method: most recent 5000 mainnet transactions at collection time via
`https://horizon.stellar.org/transactions?order=desc&include_failed=true`; operation result
codes of failed transactions, classified by
[`src/failure-intelligence.js`](../src/failure-intelligence.js).
Re-run locally: `node scripts/daily-scan.mjs 25`. Raw output:
[`data/daily-scan.json`](../data/daily-scan.json); run history:
[`data/daily-scan-history.json`](../data/daily-scan-history.json).
Workflow: [`.github/workflows/daily-scan.yml`](../.github/workflows/daily-scan.yml).
