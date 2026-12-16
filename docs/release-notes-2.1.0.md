# Stellar Gatecheck 2.1.0 — rename release (2026-12-16)

Rename release, no behaviour change. The product was renamed from
Stellar Pre-Flight to **Stellar Gatecheck** to avoid a namesake
collision with a separately funded Instawards project of the old name.

- Repo: `mohamad824/stellar-preflight` → `mohamad824/stellar-gatecheck`
  (GitHub redirects the old URL; demo/evidence move to
  https://mohamad824.github.io/stellar-gatecheck/).
- Package: `stellar-gatecheck@2.1.0` published on npm 2026-12-16
  (maintainer mzul7734, registry-verified; `npm install stellar-gatecheck`).
- MCP tools renamed `gatecheck_*`, env vars `GATECHECK_*`, REST schema
  `stellar-gatecheck/rest@1`, webhook headers `x-gatecheck-*`.
- The official SDK's `rpc.preflightPayment` keeps its upstream name;
  references to the Instawards namesake keep theirs.
- 495/495 unit tests (479 at the v2.0.1 tag, 494 at v2.0.2, 495 at
  v2.0.3 and unchanged by this rename), benchmark verification 68/68, CI green.

Gates unchanged: A–E conditional, F Adoption not ready (pilot zero,
npm published 2026-12-16, external review zero).
