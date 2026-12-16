# Asset Intelligence API
`src/asset.js` — identity verification kept separate from risk signals.
Identity verdicts: NATIVE_XLM, VERIFIED_KNOWN_ISSUER,
LOOKALIKE_OR_CASE_VARIANT, UNREGISTERED_ISSUER (not proof of fraud),
CONTRACT_ASSET_UNVERIFIED (C... contract issuer, SEP-41/SAC-style).
Signals (explainable, timestamped): clawback, freeze capability,
authorization required, missing home_domain, code-collision surface
(issuers using the same code), look-alike/case-variant. Holder stats from
Horizon /assets; provenance with ledger sequence. Identical codes with
different issuers are always distinguished; casing variants flagged.
Surfaces: SDK `src/asset.js`, CLI `asset CODE:ISSUER`,
MCP `asset_verify`, REST `POST /v1/asset`.
Code-collision sampling reports issuersUsingCodeTruncated explicitly.
SAC identity: with an injected SDK (opts.sdk) identity.sac carries the
derived Stellar Asset Contract id (SEP-41 on-chain behaviour stated
unverified); without one it states contractId: null + reason.
Limits: registry covers 19 verified issuers (evidence per entry in
src/core.js: Horizon mainnet holder dominance + home_domain, verified
2026-12-16; MGUSD/USDe/DAI/WBTC/XAUT/EURT deliberately unregistered —
implausible or ambiguous top issuers); issuer history beyond current
account state needs an indexer and is not claimed.
