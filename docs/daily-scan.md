# Daily mainnet failure scan — operator-run

> **Operator-run scheduled scan, not user traction.** A GitHub Action runs
> this read-only scan daily against live Horizon mainnet state and commits
> the result. It proves the checker keeps running on real ledger data; it
> does not claim users, adoption, or market size. Pilot users today: zero
> (see [CLAIMS.md](../CLAIMS.md)).

- Collected: 2026-12-22T22:25:27.565Z
- Transactions scanned: 5000 (ledgers 66137373–66137384)
- Failed transactions: 2371
- Classified operation failures: 2566
- In classes Gatecheck checks before submission:
  **556 (21.7%)**
  — descriptive share of this bot/DEX-heavy sample, not a prevention
  guarantee; the majority of failures are path-payment slippage Gatecheck
  does not claim to prevent.

| Operation result code | Count | Share |
|---|---:|---:|
| `op_under_destmin` | 1210 | 47.2% |
| `op_underfunded` | 456 | 17.8% |
| `op_over_sendmax` | 435 | 17% |
| `op_not_found` | 234 | 9.1% |
| `op_trapped` | 99 | 3.9% |
| `op_invalid_limit` | 86 | 3.4% |
| `op_too_few_offers` | 22 | 0.9% |
| `op_low_reserve` | 11 | 0.4% |
| `op_cross_self` | 8 | 0.3% |
| `op_no_trust` | 2 | 0.1% |
| `op_o` | 1 | 0% |
| `op_resource_limit_exceeded` | 1 | 0% |

Method: most recent 5000 mainnet transactions at collection time via
`https://horizon.stellar.org/transactions?order=desc&include_failed=true`; operation result
codes of failed transactions, classified by
[`src/failure-intelligence.js`](../src/failure-intelligence.js).
Re-run locally: `node scripts/daily-scan.mjs 25`. Raw output:
[`data/daily-scan.json`](../data/daily-scan.json); run history:
[`data/daily-scan-history.json`](../data/daily-scan-history.json).
Workflow: [`.github/workflows/daily-scan.yml`](../.github/workflows/daily-scan.yml).
