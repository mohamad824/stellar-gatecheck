# Stellar Gatecheck 2.1.0 — rename release (2026-12-16)

Rename release, no behaviour change. The product was renamed from
Stellar Pre-Flight to **Stellar Gatecheck** to avoid a namesake
collision with a separately funded Instawards project of the old name.

- Repo: `mohamad824/stellar-preflight` → `mohamad824/stellar-gatecheck`
  (GitHub redirects the old URL; demo/evidence move to
  https://mohamad824.github.io/stellar-gatecheck/).
- Package: `@mohamad824/stellar-gatecheck` (integrated, not yet
  published; checked 2026-12-16 both `stellar-gatecheck` and the scoped
  name return 404 on the npm registry, and GitHub search finds no
  exact-name collision).
- MCP tools renamed `gatecheck_*`, env vars `GATECHECK_*`, REST schema
  `stellar-gatecheck/rest@1`, webhook headers `x-gatecheck-*`.
- The official SDK's `rpc.preflightPayment` keeps its upstream name;
  references to the Instawards namesake keep theirs.
- 495/495 unit tests (479 at the v2.0.1 tag, 494 at v2.0.2, 495 at
  v2.0.3 and unchanged by this rename), benchmark verification 68/68, CI green.

Gates unchanged: A–E conditional, F Adoption not ready (pilot zero,
npm not published, external review zero).
