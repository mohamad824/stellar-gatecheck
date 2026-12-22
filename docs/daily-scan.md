# Daily mainnet failure scan — operator-run

> **Operator-run scheduled scan, not user traction.** A GitHub Action runs
> this read-only scan daily against live Horizon mainnet state and commits
> the result. It proves the checker keeps running on real ledger data; it
> does not claim users, adoption, or market size. Pilot users today: zero
> (see [CLAIMS.md](../CLAIMS.md)).

- Collected: 2026-12-22T22:18:17.493Z
- Transactions scanned: 5000 (ledgers 66137282–66137297)
- Failed transactions: 1046
- Classified operation failures: 1127
- In classes Gatecheck checks before submission:
  **128 (11.4%)**
  — descriptive share of this bot/DEX-heavy sample, not a prevention
  guarantee; the majority of failures are path-payment slippage Gatecheck
  does not claim to prevent.

| Operation result code | Count | Share |
|---|---:|---:|
| `op_under_destmin` | 335 | 29.7% |
| `op_not_found` | 328 | 29.1% |
| `op_over_sendmax` | 207 | 18.4% |
| `op_trapped` | 110 | 9.8% |
| `op_underfunded` | 104 | 9.2% |
| `op_low_reserve` | 16 | 1.4% |
| `op_too_few_offers` | 11 | 1% |
| `op_cross_self` | 8 | 0.7% |
| `op_no_trust` | 7 | 0.6% |
| `op_invalid_limit` | 1 | 0.1% |

Method: most recent 5000 mainnet transactions at collection time via
`https://horizon.stellar.org/transactions?order=desc&include_failed=true`; operation result
codes of failed transactions, classified by
[`src/failure-intelligence.js`](../src/failure-intelligence.js).
Re-run locally: `node scripts/daily-scan.mjs 25`. Raw output:
[`data/daily-scan.json`](../data/daily-scan.json); run history:
[`data/daily-scan-history.json`](../data/daily-scan-history.json).
Workflow: [`.github/workflows/daily-scan.yml`](../.github/workflows/daily-scan.yml).
