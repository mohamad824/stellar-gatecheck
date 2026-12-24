# Daily mainnet failure scan — operator-run

> **Operator-run scheduled scan, not user traction.** A GitHub Action runs
> this read-only scan daily against live Horizon mainnet state and commits
> the result. It proves the checker keeps running on real ledger data; it
> does not claim users, adoption, or market size. Pilot users today: zero
> (see [CLAIMS.md](../CLAIMS.md)).

- Collected: 2026-12-24T08:56:58.513Z
- Transactions scanned: 5000 (ledgers 66162223–66162238)
- Failed transactions: 1665
- Classified operation failures: 1931
- In classes Gatecheck checks before submission:
  **304 (15.7%)**
  — descriptive share of this bot/DEX-heavy sample, not a prevention
  guarantee; the majority of failures are path-payment slippage Gatecheck
  does not claim to prevent.

| Operation result code | Count | Share |
|---|---:|---:|
| `op_not_found` | 857 | 44.4% |
| `op_cross_self` | 266 | 13.8% |
| `op_underfunded` | 238 | 12.3% |
| `op_over_sendmax` | 216 | 11.2% |
| `op_under_destmin` | 211 | 10.9% |
| `op_trapped` | 65 | 3.4% |
| `op_low_reserve` | 51 | 2.6% |
| `op_not_authorized` | 15 | 0.8% |
| `op_too_few_offers` | 6 | 0.3% |
| `op_o` | 6 | 0.3% |

Method: most recent 5000 mainnet transactions at collection time via
`https://horizon.stellar.org/transactions?order=desc&include_failed=true`; operation result
codes of failed transactions, classified by
[`src/failure-intelligence.js`](../src/failure-intelligence.js).
Re-run locally: `node scripts/daily-scan.mjs 25`. Raw output:
[`data/daily-scan.json`](../data/daily-scan.json); run history:
[`data/daily-scan-history.json`](../data/daily-scan-history.json).
Workflow: [`.github/workflows/daily-scan.yml`](../.github/workflows/daily-scan.yml).
