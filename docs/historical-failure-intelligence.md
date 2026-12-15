# Historical Failure Intelligence
`src/failure-intelligence.js` + `scripts/collect-failures.mjs` →
`data/failure-intelligence.json`. Descriptive only; no predictive claims.

## Collected sample (16 Dec 2026, reproducible: `npm run collect-failures`)
3,000 most recent mainnet transactions scanned, 702 failed, 1,292 classified
operation failures (ledgers 66016295–66016307, ~1 minute of traffic):
op_under_destmin 495 (38.3%), op_no_trust 444 (34.4%), op_not_found 186
(14.4%), op_over_sendmax 98 (7.6%), op_underfunded 49 (3.8%), op_line_full 7,
op_invalid_limit 5, op_not_authorized 5, op_too_few_offers 2, op_sell_no_trust 1.
Pre-flight-detectable classes: 511/1,292 (39.6%) — share of sampled failure
classes Pre-Flight checks before submission, not a prevention guarantee.

## Honest limits
One minute of bot/DEX-heavy mainnet traffic is not a population census;
op_no_trust volume is dominated by automated claimable/payment bots, not
disbursement operators. Horizon only sees failures that reached a ledger;
client-side prevented failures are invisible. Historical shares do not
forecast a specific batch. Taxonomy maps each code to root cause,
responsible party, repairability, and preflight-detectability; unknown
codes stay unknown. Privacy: only public ledger result codes and timestamps
are stored, no account identifiers in the dataset records.

## Stratified historical study (independent measurement, 16 Dec 2026)
84 ledgers across 7 date strata (Dec 2025–Dec 2026, 12 ledgers/day at
2-hour targets), complete enumeration with include_failed=true, counts
matched ledger metadata 84/84: 23,919 transactions, 5,974 failed (24.98%;
cluster-bootstrap 95% CI 20.99–29.62%). Market/liquidity path-payment
failures dominate: 4,600/5,974 (77.0%) underDestmin/overSendmax/tooFewOffers;
Soroban trapped 388 (6.5%, concentrated in few contracts); statically
preflight-detectable classes 768 (12.9%). Path-payment transactions failed
86.1% vs non-path 5.9% vs single payment 6.5% — different populations, never
quote the network-wide rate as a retail payment failure rate. Pure-payment
subset: 226 failures, all statically detectable in principle, 70.8%
recipient-side (mostly paymentNoTrust). No monotone time trend supported
(Spearman -0.04, 7 strata). Full method, per-stratum table, patterns and
confidence limits were reported with the study; this section is its summary.
