# Daily mainnet failure scan — operator-run

> **Operator-run scheduled scan, not user traction.** A GitHub Action runs
> this read-only scan daily against live Horizon mainnet state and commits
> the result. It proves the checker keeps running on real ledger data; it
> does not claim users, adoption, or market size. Pilot users today: zero
> (see [CLAIMS.md](../CLAIMS.md)).

- Collected: 2026-12-27T08:56:50.422Z
- Transactions scanned: 5000 (ledgers 66214046–66214066)
- Failed transactions: 1073
- Classified operation failures: 1305
- In classes Gatecheck checks before submission:
  **324 (24.8%)**
  — descriptive share of this bot/DEX-heavy sample, not a prevention
  guarantee; the majority of failures are path-payment slippage Gatecheck
  does not claim to prevent.

| Operation result code | Count | Share |
|---|---:|---:|
| `op_over_sendmax` | 521 | 39.9% |
| `op_under_destmin` | 245 | 18.8% |
| `op_src_no_trust` | 133 | 10.2% |
| `op_underfunded` | 129 | 9.9% |
| `op_trapped` | 106 | 8.1% |
| `op_too_few_offers` | 81 | 6.2% |
| `op_invalid_limit` | 23 | 1.8% |
| `op_low_reserve` | 19 | 1.5% |
| `op_cross_self` | 19 | 1.5% |
| `op_no_trust` | 12 | 0.9% |
| `op_not_authorized` | 6 | 0.5% |
| `op_not_found` | 5 | 0.4% |

Method: most recent 5000 mainnet transactions at collection time via
`https://horizon.stellar.org/transactions?order=desc&include_failed=true`; operation result
codes of failed transactions, classified by
[`src/failure-intelligence.js`](../src/failure-intelligence.js).
Re-run locally: `node scripts/daily-scan.mjs 25`. Raw output:
[`data/daily-scan.json`](../data/daily-scan.json); run history:
[`data/daily-scan-history.json`](../data/daily-scan-history.json).
Workflow: [`.github/workflows/daily-scan.yml`](../.github/workflows/daily-scan.yml).
