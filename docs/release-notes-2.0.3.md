# Stellar Pre-Flight v2.0.3 — CLI XDR JSON fix

Security infrastructure for AI-powered Stellar payments: check → verdict
(GO / RISKY / WILL FAIL) → repair plan with unsigned XDR per signer →
human approval → signing handoff. No keys, no custody, never signs.

Fix release on top of v2.0.2 (tag preserved): master, tag `v2.0.3`,
GitHub Release, and package metadata are aligned at the 495-test state
(the v2.0.1 tag carried 479 tests, v2.0.2 carried 494; 1 new regression
in `test/cli-xdr-json.test.mjs`).

What was fixed:

- **CLI `--xdr --json` dropped the unsigned XDR.** `check --repair
  --xdr` built the signing material only while printing text, so the
  `--json` payload — the surface integrations actually consume — had
  no XDR at all. XDR is now attached to each repair step before
  output through one shared helper (`attachUnsignedXdr` in
  `src/xdr.js`, also used by the MCP `preflight_repair` tool), so CLI
  text, CLI JSON, batch, and MCP present exactly the same material:
  `step.unsignedXdr` on success, `step.xdrError` when a build fails,
  and exclusive-alternative steps withheld (`unsignedXdr: null` +
  `xdrWithheld`) beside the primary payment in every surface.
  `--xdr` now implies `--repair` instead of being silently dropped.

Evidence: 495/495 tests, `npm run typecheck`, `npm run
verify:benchmarks` 68 offline checks, ground truth 54/54 + signer 3/3
+ SEP-41 transfer/admin 23/23 testnet, held-out 93 rows 90.3% and 198
rows 89.9% (misses published), wild mainnet 500 rows (GO 295 / RISKY
37 / WILL_FAIL 168, not an accuracy claim), Receipt Anchor Soroban
contract on testnet
`CDOVYVW55L2LN2CGDDLBKI2YMK34R7ASFLHDPANUGSD7PCLIFUYGG2KC`.
Live mainnet check of the fix: look-alike USDC row returns WILL_FAIL /
BLOCKED_ON_RECIPIENT with unsigned XDR on the change-trust, payment,
and replace-issuer steps in the JSON payload and the claimable
alternative withheld.

Honest gates unchanged: A–E conditional, F Adoption **not ready**
(pilot zero, scoped npm `@mohamad824/stellar-preflight` integrated but
**not published**, demo video script only — not published, no external
review). Self-approval remains a host boundary: the module binds
approval to the exact proposal digest; it does not prove a human
approved — the host must gate attestation to an authenticated human
session/signature or supply a `trustedVerifier`.

Demo: https://mohamad824.github.io/stellar-preflight/
Evidence: https://mohamad824.github.io/stellar-preflight/evidence.html
