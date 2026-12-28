# Daily mainnet failure scan — operator-run

> **Operator-run scheduled scan, not user traction.** A GitHub Action runs
> this read-only scan daily against live Horizon mainnet state and commits
> the result. It proves the checker keeps running on real ledger data; it
> does not claim users, adoption, or market size. Pilot users today: zero
> (see [CLAIMS.md](../CLAIMS.md)).

- Collected: 2026-12-28T09:54:09.861Z
- Transactions scanned: 5000 (ledgers 66232000–66232032)
- Failed transactions: 1189
- Classified operation failures: 1353
- In classes Gatecheck checks before submission:
  **233 (17.2%)**
  — descriptive share of this bot/DEX-heavy sample, not a prevention
  guarantee; the majority of failures are path-payment slippage Gatecheck
  does not claim to prevent.

| Operation result code | Count | Share |
|---|---:|---:|
| `op_under_destmin` | 875 | 64.7% |
| `op_over_sendmax` | 172 | 12.7% |
| `op_underfunded` | 166 | 12.3% |
| `op_too_few_offers` | 38 | 2.8% |
| `op_no_trust` | 26 | 1.9% |
| `op_src_no_trust` | 23 | 1.7% |
| `op_invalid_limit` | 13 | 1% |
| `op_cross_self` | 11 | 0.8% |
| `op_sell_not_authorized` | 9 | 0.7% |
| `op_trapped` | 4 | 0.3% |
| `op_o` | 4 | 0.3% |
| `op_buy_not_authorized` | 4 | 0.3% |

Method: most recent 5000 mainnet transactions at collection time via
`https://horizon.stellar.org/transactions?order=desc&include_failed=true`; operation result
codes of failed transactions, classified by
[`src/failure-intelligence.js`](../src/failure-intelligence.js).
Re-run locally: `node scripts/daily-scan.mjs 25`. Raw output:
[`data/daily-scan.json`](../data/daily-scan.json); run history:
[`data/daily-scan-history.json`](../data/daily-scan-history.json).
Workflow: [`.github/workflows/daily-scan.yml`](../.github/workflows/daily-scan.yml).
