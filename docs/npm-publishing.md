# npm package name investigation (checked v0.9.0, still no publish performed)

Checked against the npm registry on 16 Dec 2026 (`npm view`):

| Name | Registry state |
|---|---|
| `stellar-preflight` (unscoped) | **Taken by a different project** (version 0.2.0, maintainer `salkimos`, repo `github.com/salkimos/Stellar-Preflight`). Never install it expecting this project. |
| `@mohamad824/stellar-preflight` | Not published (404). |
| `@stellar-preflight/preflight` | Not published (404). |
| `@preflight/stellar` | Not published (404). |

A 404 means the package is not published; it does **not** prove the
scope is available or owned by us. A scoped name can only be
published by the npm user/org that owns the scope, and scope
ownership could not be verified from this environment (the registry
user endpoint requires authentication).

## Prepared scoped publish (not performed, not authorized yet)

Candidate name: **`@mohamad824/stellar-preflight`** (matches the
GitHub account `mohamad824`). A ready-to-apply patch is prepared at
[`npm-scoped-publish.patch`](npm-scoped-publish.patch) — it renames
`name`, adds `"publishConfig": {"access": "public", "tag": "rc"}`
(public access is required for a first scoped publish; the `rc`
dist-tag keeps a release candidate from becoming `latest`), and adds
`CHANGELOG.md` to the `files` allowlist. The `bin` name stays
`stellar-preflight` (binary names are independent of package scope).
**The patch is deliberately not applied**: renaming the package and
publishing need the maintainer's explicit authorization, and scope
ownership (`mohamad824` as npm user/org) must be verified while
logged in to npm first — a registry 404 does not prove ownership.

Publish checklist, in order, once authorized:

1. Verify scope ownership: `npm whoami` shows the account that owns
   the `@mohamad824` scope (or create the org). If the scope is not
   owned, stop — do not fall back to the unscoped name.
2. Apply `docs/npm-scoped-publish.patch`; confirm `package.json`
   name is `@mohamad824/stellar-preflight` and version is the
   intended prerelease (e.g. `1.0.0-rc.4`).
3. `npm test` green, then `npm pack --dry-run` and inspect the
   tarball file list against the `files` allowlist (no `.github/`,
   tests, or data beyond the listed JSON; `README.md`,
   `CHANGELOG.md`, `LICENSE`, `src/`, `cli.mjs`, `mcp.mjs`,
   `examples/` present).
4. Publish with 2FA, from CI with provenance if available:
   `npm publish --access public --tag rc` (the `publishConfig` in
   the patch carries the same values so a bare `npm publish` cannot
   accidentally take `latest` or default to restricted access).
5. Verify from a clean directory: `npm install
   @mohamad824/stellar-preflight@rc`, import the root and one
   subpath (e.g. `@mohamad824/stellar-preflight/repair`), run the
   `stellar-preflight` bin `--version`.
6. Only then update README/docs install instructions and remove the
   clone-only warning; announce the exact scoped name everywhere the
   unscoped-name warning appears.
7. If a bad tarball ships: `npm deprecate
   @mohamad824/stellar-preflight@<version> "<reason>"` and publish a
   fixed prerelease under a new version — never reuse a version
   number, and do not unpublish a version others may have installed.

Until then: install from source (`git clone` + `npm install`). The
package `name` in this repo intentionally remains
`stellar-preflight` so clone installs and the bin keep working; it
must not be published under that unscoped name.
