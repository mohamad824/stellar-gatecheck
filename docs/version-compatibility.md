# Version compatibility matrix (through 2.1.7)

Pin a commit or tag if you embed the SDK (current repo: `v2.1.7`;
npm serves `stellar-gatecheck@2.1.7`, published 2026-12-17,
maintainer mzul7734). Verdict/finding codes and REST success bodies are
additive within a minor version; breaking changes are listed in
`CHANGELOG.md` + `docs/migration-guide.md`.

| Surface | Version marker | v0.8.1 (tag `v0.8.1`, `de89fbd`) | v0.9.0 | 2.1.7 (current repo; rc.1–rc.8 tags preserved) |
|---|---|---|---|---|
| Package | `package.json` / `src/version.js` `VERSION` | 0.8.1 | 0.9.0 | 2.1.7 in repo and on npm (published 2026-12-17; first publish `stellar-gatecheck@2.1.0` 2026-12-16; 0.9.1–0.9.3, rc.1–rc.8 tags preserved) |
| REST schema | `stellar-gatecheck/rest@1`, `x-gatecheck-schema` header, `GET /v1/schema` | rest@1 | rest@1 (additive: reserved-parameter refusal) | rest@1 (additive: `/health` outside concurrency cap, byte-counted body cap, `504 deadline_exceeded`, generic `request_failed`; success bodies unchanged) |
| MCP | protocol `2024-11-05`, `serverInfo.version`, 19 tools | 0.8.1 | 0.9.0, same 16 tools | 2.1.7, 19 tools (incl. read-only `receipt_anchor_status`), optional server-side policy gate (`GATECHECK_POLICY_PATH`) |
| CLI | `node cli.mjs --version` | 0.8.1 | 0.9.0 | 2.1.7 (adds `path-quote` in rc.8; `--explain en|id` and intelligence `--export-csv` in v2.1.7) |
| Proposal format | `proposal.v` | v2 (v1 accepted) | v2 (v1 accepted, unchanged) | v2 (v1 accepted, unchanged) |
| Approval payload | `approvalCanonicalPayload` `v: 1` | v1 | v1 (signatures remain valid across the upgrade) | v1 (unchanged) |
| Receipt / diagnosis schemas | digest over canonical JSON; `stellar-gatecheck/diagnosis@1` | @1 | @1 | @1 |
| Benchmark data | `stellar-gatecheck/benchmark@2` | @2 | @2 (sections keep original run dates) | @2; held-out #1/#2/#3, wild-account (`stellar-gatecheck/wild-accounts@1`) and perf-live data are separate schemas, never merged with seeded/benchmark tiers; `npm run verify:benchmarks` recomputes stored numbers (144 checks) |
| SDK subpaths | `package.json` `exports` | core/provider/repair/claimable/tracking/xdr + intelligence/asset/guardian/rest/batch-optimizer/metrics/csv/benchmark-v2/version/concurrency/nonce-store | same | additive `./policy`/`./observability` (rc.1) + `./webhooks`/`./anomaly`/`./fee-advice`/`./signer-readiness` (rc.3) + `./ssrf`/`./redact`/`./sep41`/`./anchor`/`./path-quote` (rc.6–rc.8) + `./sep7` (v2.1.6), root + 35 subpaths; TypeScript declarations for all 36 exports (`npm run typecheck`, pinned typescript 5.9.3) |
| Known-issuer registry | `KNOWN_ISSUERS` in `src/core.js` | 7 codes | 7 codes | 19 verified codes |
| Node | `engines` | >=20 | >=20 (0.9.1+: >=22.12.0) | >=22.12.0 |
| Runtime dependency | `@stellar/stellar-sdk` | ^17.5.0 | ^17.5.0 (only dependency) | ^17.5.0 (only dependency; axios override 1.22.0) |
| Networks | `mainnet` \| `testnet` (custom passphrase explicit for XDR) | same | same | same |

Compatibility rules:

- A v0.8.1 proposal/approval pair verifies under v0.9.0 and
  2.1.7 (same digest bindings and canonical payload); replay
  state is the only new input — pass the same
  `seenDigests`/`nonceStore` you used before, or approvals consumed
  pre-upgrade are forgotten unless a persistent store was already in
  use.
- REST clients on `rest@1` need no changes; requests that relied on
  sending host-only parameters (`now`, `clockSkewSeconds`, …) receive
  `400 invalid_arguments` instead of having them ignored. Clients
  that parsed the free-text `error` of `request_failed` must switch
  to the stable `code` (+ `correlationId`): the message is now
  generic by design.
- MCP clients need no changes; batch calls are additionally charged
  per row against the upstream budget (default 2000 rows/min).
- Web demo is static (GitHub Pages); cache-busting query strings
  version the assets, no API compatibility promise for `app.js`
  internals. SDK subpath exports are the embedding surface.
- `stellar-gatecheck@2.1.7` is published on npm (2026-12-17,
  `latest` dist-tag) — `npm install stellar-gatecheck` installs
  v2.1.7; installing from this repo also works
  (`docs/npm-publishing.md`).
