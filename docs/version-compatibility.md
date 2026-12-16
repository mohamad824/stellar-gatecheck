# Version compatibility matrix (through 1.0.0-rc.4)

Pre-1.0: pin a commit or tag if you embed the SDK. Within a minor
version, verdict/finding codes and REST success bodies are additive;
breaking changes bump the minor version and are listed in
`CHANGELOG.md` + `docs/migration-guide.md`.

| Surface | Version marker | v0.8.1 (tag `v0.8.1`, `de89fbd`) | v0.9.0 | 1.0.0-rc.4 (current) |
|---|---|---|---|---|
| Package | `package.json` / `src/version.js` `VERSION` | 0.8.1 | 0.9.0 | 1.0.0-rc.4 (0.9.1–0.9.3, rc.1, rc.2 tags preserved) |
| REST schema | `stellar-preflight/rest@1`, `x-preflight-schema` header, `GET /v1/schema` | rest@1 | rest@1 (additive: reserved-parameter refusal) | rest@1 (additive: `/health` outside concurrency cap, byte-counted body cap, `504 deadline_exceeded`, generic `request_failed`; success bodies unchanged) |
| MCP | protocol `2024-11-05`, `serverInfo.version`, 16 tools | 0.8.1 | 0.9.0, same 16 tools | 1.0.0-rc.4, same 16 tools, optional server-side policy gate (`PREFLIGHT_POLICY_PATH`) |
| CLI | `node cli.mjs --version` | 0.8.1 | 0.9.0 | 1.0.0-rc.4 |
| Proposal format | `proposal.v` | v2 (v1 accepted) | v2 (v1 accepted, unchanged) | v2 (v1 accepted, unchanged) |
| Approval payload | `approvalCanonicalPayload` `v: 1` | v1 | v1 (signatures remain valid across the upgrade) | v1 (unchanged) |
| Receipt / diagnosis schemas | digest over canonical JSON; `stellar-preflight/diagnosis@1` | @1 | @1 | @1 |
| Benchmark data | `stellar-preflight/benchmark@2` | @2 | @2 (sections keep original run dates) | @2; wild-account data is a separate schema (`stellar-preflight/wild-accounts@1`), never merged with seeded/benchmark tiers |
| SDK subpaths | `package.json` `exports` | core/provider/repair/claimable/tracking/xdr + intelligence/asset/guardian/rest/batch-optimizer/metrics/csv/benchmark-v2/version/concurrency/nonce-store | same | additive `./policy`/`./observability` (rc.1) + `./webhooks`/`./anomaly`/`./fee-advice`/`./signer-readiness` (rc.3); TypeScript declarations for core/provider/repair/claimable/tracking/xdr only |
| Known-issuer registry | `KNOWN_ISSUERS` in `src/core.js` | 7 codes | 7 codes | 19 verified codes |
| Node | `engines` | >=20 | >=20 (0.9.1+: >=22.12.0) | >=22.12.0 |
| Runtime dependency | `@stellar/stellar-sdk` | ^17.5.0 | ^17.5.0 (only dependency) | ^17.5.0 (only dependency; axios override 1.22.0) |
| Networks | `mainnet` \| `testnet` (custom passphrase explicit for XDR) | same | same | same |

Compatibility rules:

- A v0.8.1 proposal/approval pair verifies under v0.9.0 and
  1.0.0-rc.4 (same digest bindings and canonical payload); replay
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
- `npm install stellar-preflight` is a different project; install
  from this repo until a scoped package is published
  (`docs/npm-publishing.md`).
