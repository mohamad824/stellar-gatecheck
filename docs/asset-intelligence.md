# Asset Intelligence API
`src/asset.js` — identity verification kept separate from risk signals.
Identity verdicts: NATIVE_XLM, VERIFIED_KNOWN_ISSUER,
LOOKALIKE_OR_CASE_VARIANT, UNREGISTERED_ISSUER (not proof of fraud).
Signals (explainable, timestamped): clawback, freeze capability,
authorization required, missing home_domain, code-collision surface
(issuers using the same code), look-alike/case-variant. Holder stats from
Horizon /assets; provenance with ledger sequence. Identical codes with
different issuers are always distinguished; casing variants flagged.
Surfaces: SDK `stellar-preflight/asset`, CLI `asset CODE:ISSUER`,
MCP `asset_verify`, REST `POST /v1/asset`.
Limits: registry covers 7 verified issuers; issuer history beyond current
account state needs an indexer and is not claimed.
