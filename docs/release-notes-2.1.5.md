# Stellar Gatecheck 2.1.5 — Muxed W, SEP-8 detection, SEP-41 allowance (2026-12-17)

Behaviour-changing release: W... muxed contract addresses
(Protocol 30/CAP-84) are validated, SEP-8 regulated assets are
detected from stellar.toml, and SEP-41 allowance can be checked
read-only. **v2.1.5 is not published to npm yet** — npm still
serves 2.1.0 (published 2026-12-16, maintainer mzul7734);
publish waits for explicit maintainer go-ahead.

- Muxed contract W... (`src/provider.js`, `src/core.js`,
  `src/sep41.js`, `src/sep7.js`): dependency-free StrKey
  decode/encode (version byte 0xb0, verified against
  `@stellar/stellar-sdk` 17.5.0). The classic verdict rejects W
  destinations explicitly — WILL_FAIL
  `muxed_contract_destination_not_classic_payment` (previously
  `invalid_destination`) — with the muxed id preserved on the
  verdict and receipt; the SEP-41 path accepts W as
  balance/from/to/spender. Also fixes an `isMuxedAddress`
  raw-length bug (41 → 43) that rejected every valid M...
  address; valid M destinations now evaluate against their base
  account.
- SEP-8 regulated-asset detection (`src/issuer-verification.js`,
  `src/core.js`): the SEP-1 parser reads `regulated`,
  `approval_server`, and `approval_criteria` from
  `[[CURRENCIES]]` (strict types, uppercase aliases; a
  non-boolean `regulated` makes the document malformed rather
  than half-read as not regulated). With opt-in
  `dynamicIssuerVerification`, a regulated asset verdicts RISKY
  `sep8_approval_required` carrying the approval server and
  criteria; proven non-regulated assets are unchanged and
  unproven status is fail-closed RISKY. Nothing is sent to the
  approval server — detection only; the authorize→transact→
  deauthorize approval flow stays with the wallet/host that
  holds signatures (see `docs/sep-coverage.md`).
- SEP-41 allowance (`src/sep41.js`): `checkSep41Allowance` is
  read-only — allowance amount plus sufficiency for a planned
  `transfer_from`; expiration is judged only from a
  caller-supplied ledger because SEP-41 exposes no expiration
  getter. Mock-RPC tested; no signing, no submission.
- Examples: the mixed G/M/C/W SDP fixture
  (`examples/sdp-mixed-addresses.mjs`) now asserts the W row
  finding `muxed_contract_destination_not_classic_payment`;
  agentic-payments preflight example (x402/MPP-style, offline
  fixture, not an official integration), `llms.txt`, and
  `SKILL.md` landed on master before this release and are
  included in the tag.
- Exports unchanged: root + 35 subpaths (36 exports, all with
  TypeScript declarations; `npm run typecheck` green).

Test-count reconciliation: 479 at v2.0.1, 516 at v2.1.2, 518 on
master after CodeQL test-alert split, 519 at v2.1.3, 568 at
v2.1.4, 583 at v2.1.5 (612 in the `node --test` runner total
including 29 subtests; 15 new tests in
`test/muxed-w-sep8-allowance.test.mjs`).
