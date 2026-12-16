# Stellar Pre-Flight v2.0.2 — evaluation fixes

Security infrastructure for AI-powered Stellar payments: check → verdict
(GO / RISKY / WILL FAIL) → repair plan with unsigned XDR per signer →
human approval → signing handoff. No keys, no custody, never signs.

Fix release on top of v2.0.1 (tag preserved): master, tag `v2.0.2`,
GitHub Release, and package metadata are aligned at the 494-test state
(the v2.0.1 tag carried 479 tests; 15 new regressions in
`test/v202-evaluation-fixes.test.mjs`).

What was fixed:

- **LICENSE** is now the complete MIT text GitHub recognises.
- **Approval/handoff** validates TOTAL outflow across every
  payment/claimable/createAccount operation against the approved
  amount — split 10 + payment 25, and one XDR carrying 3x25, against a
  25 approval are rejected. A larger total needs an explicit host-set
  `approvedTotalAmount` approved by the human, never derived from the
  step list. Repair alternatives (claimable fallback, split tranches)
  are exclusive with the primary payment step: ambiguous material is
  refused fail-closed and CLI/MCP/batch withhold alternative XDR unless
  that path is chosen explicitly (`preferClaimable` is bound in the
  proposal's `repairOptions` and reused on handoff rebuild). Claimable
  claimant objects, createAccount `startingBalance`, the sponsored
  co-signer exact sequence, and replace-issuer against digest-bound
  params validate; legacy proposals without params and path payments
  spending another asset fail closed.
- **SDP gate** binds each verdict to its row
  (destination/amount/asset/source/network) with `checkedAt` freshness
  (300 s default); the manifest carries asset/source/network, batch
  and payable totals, a SHA-256 hash, and expiry. Middleware refuses
  expired or hash-mismatched manifests, and when any row holds it
  allows only a filtered disbursement of exactly `payableRows` —
  balanced no longer allows READY on a batch containing HOLD rows.
- **REST** holds the concurrency slot until the handler finishes, not
  until the 504 deadline response is sent.
- **Web/mobile**: WILL FAIL label everywhere (was BLOCKED),
  scroll-padding-top, pill wrap at <=520px, XDR built on the verdict's
  network instead of the select value at click time, run buttons locked
  during an active run.
- **Developer/TS**: batch docs use the shipped `sample-payments.csv`,
  shell-safe placeholders, pinned typescript 5.9.3 devDependency with
  `npm run typecheck` as a CI step, stale partial-types docs aligned
  to 35/35 exports, `Provenance.failover`/`notFoundReads` typed.
- **Docs**: market-validation CI claim corrected — CI is live on
  GitHub Actions (typecheck + tests + verify:benchmarks).

Evidence: 494/494 tests, `npm run typecheck`, `npm run
verify:benchmarks` 68 offline checks, ground truth 54/54 + signer 3/3
+ SEP-41 transfer/admin 23/23 testnet, held-out 93 rows 90.3% and 198
rows 89.9% (misses published), wild mainnet 500 rows (GO 295 / RISKY
37 / WILL_FAIL 168, not an accuracy claim), Receipt Anchor Soroban
contract on testnet
`CDOVYVW55L2LN2CGDDLBKI2YMK34R7ASFLHDPANUGSD7PCLIFUYGG2KC`.

Honest gates unchanged: A–E conditional, F Adoption **not ready**
(pilot zero, scoped npm `@mohamad824/stellar-preflight` integrated but
**not published**, demo video script only — not published, no external
review). Self-approval remains a host boundary: the module binds
approval to the exact proposal digest; it does not prove a human
approved — the host must gate attestation to an authenticated human
session/signature or supply a `trustedVerifier`.

Demo: https://mohamad824.github.io/stellar-preflight/
Evidence: https://mohamad824.github.io/stellar-preflight/evidence.html
