# Daily mainnet failure scan — operator-run

> **Operator-run scheduled scan, not user traction.** A GitHub Action runs
> this read-only scan daily against live Horizon mainnet state and commits
> the result. It proves the checker keeps running on real ledger data; it
> does not claim users, adoption, or market size. Pilot users today: zero
> (see [CLAIMS.md](../CLAIMS.md)).

- Collected: 2027-01-02T09:15:56.262Z
- Transactions scanned: 5000 (ledgers 66317947–66317961)
- Failed transactions: 2224
- Classified operation failures: 2573
- In classes Gatecheck checks before submission:
  **554 (21.5%)**
  — descriptive share of this bot/DEX-heavy sample, not a prevention
  guarantee; the majority of failures are path-payment slippage Gatecheck
  does not claim to prevent.

| Operation result code | Count | Share |
|---|---:|---:|
| `op_under_destmin` | 1076 | 41.8% |
| `op_over_sendmax` | 815 | 31.7% |
| `op_underfunded` | 287 | 11.2% |
| `op_src_no_trust` | 190 | 7.4% |
| `op_invalid_limit` | 72 | 2.8% |
| `op_trapped` | 69 | 2.7% |
| `op_not_found` | 24 | 0.9% |
| `op_too_few_offers` | 17 | 0.7% |
| `op_name_not_found` | 9 | 0.3% |
| `op_cross_self` | 8 | 0.3% |
| `op_line_full` | 5 | 0.2% |
| `op_sell_not_authorized` | 1 | 0% |

Method: most recent 5000 mainnet transactions at collection time via
`https://horizon.stellar.org/transactions?order=desc&include_failed=true`; operation result
codes of failed transactions, classified by
[`src/failure-intelligence.js`](../src/failure-intelligence.js).
Re-run locally: `node scripts/daily-scan.mjs 25`. Raw output:
[`data/daily-scan.json`](../data/daily-scan.json); run history:
[`data/daily-scan-history.json`](../data/daily-scan-history.json).
Workflow: [`.github/workflows/daily-scan.yml`](../.github/workflows/daily-scan.yml).
