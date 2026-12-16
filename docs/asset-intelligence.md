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
Dynamic issuer verification (`src/issuer-verification.js`, re-exported
from `src/asset.js`; package subpath `./issuer-verification`): the
issuer account's on-chain `home_domain` is fetched as
`https://<domain>/.well-known/stellar.toml` (SEP-1) and its
`[[CURRENCIES]]` entries are matched exactly on code+issuer.
`identity.dynamicVerification.status` is `IDENTITY_VERIFIED`
(domain and issuer claim each other), `IDENTITY_MISMATCH` (toml
parsed cleanly but lists this code under another issuer, or not at
all), or `UNKNOWN` for every failure — no home_domain, SSRF-refused
domain, HTTP error/404, redirect, oversized (>100 KiB) or malformed
toml, timeout, or a toml declaring another network's passphrase.
Fail-closed throughout; each result carries provenance
(source/method/homeDomainSource/checkedAt/fetchedAt/expiresAt/
cached/httpStatus), confidence (medium for verified/mismatch — the
binding is self-asserted by the domain+issuer pair; none for
UNKNOWN), timestamp, and `safetyLabel: null`. Identity verified is
not safe/legitimate/solvent, an issuer may control its own
home_domain, and a toml match never changes the registry
classification (OBSERVED stays OBSERVED). A mismatch adds a high
`dynamic_issuer_mismatch` risk signal; an UNKNOWN (other than
no_home_domain, which has its own signal) adds a low signal.
Anti-SSRF: home_domain is attacker-influenced, so the toml URL must
pass `src/ssrf.js` (https, public DNS name, port 443, no
credentials/fragment) before any fetch; redirects are refused, the
body is capped while streaming, one deadline (default 5 s) bounds
the fetch; DNS rebinding through fetch remains the host's stated
responsibility (same limit as SEP-2 federation). Parsed tomls are
cached per domain (default TTL 300 s, 404 ≤60 s, failures/malformed
never cached, ≤256 domains; injectable cache/TTL/clock/fetchFn).
Opt-in shape: library `assetIntelligence(..., {
dynamicIssuerVerification: true | {fetchFn, cache, ttlMs,
timeoutMs, now} })` or injecting `opts.fetchFn` — a bare library
call fetches nothing and reports UNKNOWN/`not_requested`. CLI
`asset` and MCP `asset_verify` enable it by default
(`--no-verify-issuer` / `verifyIssuer:false` to skip); REST
`POST /v1/asset` only on explicit `verifyIssuer:true` (extra
upstream a network-facing caller must ask for). Standalone:
`verifyIssuerIdentity({assetCode, assetIssuer, homeDomain}, opts)`
never throws for upstream/hostile input.
Limits: registry covers 19 verified issuers (evidence per entry in
src/core.js: Horizon mainnet holder dominance + home_domain, verified
2026-12-16; MGUSD/USDe/DAI/WBTC/XAUT/EURT deliberately unregistered —
implausible or ambiguous top issuers); issuer history beyond current
account state needs an indexer and is not claimed.
