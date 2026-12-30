# Daily mainnet failure scan — operator-run

> **Operator-run scheduled scan, not user traction.** A GitHub Action runs
> this read-only scan daily against live Horizon mainnet state and commits
> the result. It proves the checker keeps running on real ledger data; it
> does not claim users, adoption, or market size. Pilot users today: zero
> (see [CLAIMS.md](../CLAIMS.md)).

- Collected: 2026-12-30T09:26:46.188Z
- Transactions scanned: 5000 (ledgers 66266240–66266257)
- Failed transactions: 1181
- Classified operation failures: 1300
- In classes Gatecheck checks before submission:
  **181 (13.9%)**
  — descriptive share of this bot/DEX-heavy sample, not a prevention
  guarantee; the majority of failures are path-payment slippage Gatecheck
  does not claim to prevent.

| Operation result code | Count | Share |
|---|---:|---:|
| `op_cross_self` | 402 | 30.9% |
| `op_not_found` | 319 | 24.5% |
| `op_under_destmin` | 196 | 15.1% |
| `op_over_sendmax` | 166 | 12.8% |
| `op_underfunded` | 166 | 12.8% |
| `op_trapped` | 30 | 2.3% |
| `op_no_trust` | 7 | 0.5% |
| `op_sell_not_authorized` | 4 | 0.3% |
| `op_src_no_trust` | 4 | 0.3% |
| `op_low_reserve` | 3 | 0.2% |
| `op_too_few_offers` | 1 | 0.1% |
| `op_buy_not_authorized` | 1 | 0.1% |

Method: most recent 5000 mainnet transactions at collection time via
`https://horizon.stellar.org/transactions?order=desc&include_failed=true`; operation result
codes of failed transactions, classified by
[`src/failure-intelligence.js`](../src/failure-intelligence.js).
Re-run locally: `node scripts/daily-scan.mjs 25`. Raw output:
[`data/daily-scan.json`](../data/daily-scan.json); run history:
[`data/daily-scan-history.json`](../data/daily-scan-history.json).
Workflow: [`.github/workflows/daily-scan.yml`](../.github/workflows/daily-scan.yml).
