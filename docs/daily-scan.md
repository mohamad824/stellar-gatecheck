# Daily mainnet failure scan — operator-run

> **Operator-run scheduled scan, not user traction.** A GitHub Action runs
> this read-only scan daily against live Horizon mainnet state and commits
> the result. It proves the checker keeps running on real ledger data; it
> does not claim users, adoption, or market size. Pilot users today: zero
> (see [CLAIMS.md](../CLAIMS.md)).

- Collected: 2026-12-22T22:15:20.501Z
- Transactions scanned: 5000 (ledgers 66137247–66137262)
- Failed transactions: 1645
- Classified operation failures: 1996
- In classes Gatecheck checks before submission:
  **578 (29%)**
  — descriptive share of this bot/DEX-heavy sample, not a prevention
  guarantee; the majority of failures are path-payment slippage Gatecheck
  does not claim to prevent.

| Operation result code | Count | Share |
|---|---:|---:|
| `op_under_destmin` | 782 | 39.2% |
| `op_underfunded` | 419 | 21% |
| `op_over_sendmax` | 242 | 12.1% |
| `op_not_found` | 209 | 10.5% |
| `op_invalid_limit` | 127 | 6.4% |
| `op_trapped` | 112 | 5.6% |
| `op_too_few_offers` | 63 | 3.2% |
| `op_low_reserve` | 25 | 1.3% |
| `op_cross_self` | 9 | 0.5% |
| `op_no_trust` | 6 | 0.3% |
| `op_o` | 1 | 0.1% |
| `op_sell_no_trust` | 1 | 0.1% |

Method: most recent 5000 mainnet transactions at collection time via
`https://horizon.stellar.org/transactions?order=desc&include_failed=true`; operation result
codes of failed transactions, classified by
[`src/failure-intelligence.js`](../src/failure-intelligence.js).
Re-run locally: `node scripts/daily-scan.mjs 25`. Raw output:
[`data/daily-scan.json`](../data/daily-scan.json); run history:
[`data/daily-scan-history.json`](../data/daily-scan-history.json).
Workflow: [`.github/workflows/daily-scan.yml`](../.github/workflows/daily-scan.yml).
