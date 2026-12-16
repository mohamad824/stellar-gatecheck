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

Recommendation, when the maintainer decides to publish:

1. Prefer `@mohamad824/stellar-preflight` if the maintainer's npm
   username is `mohamad824` (matching the GitHub account); otherwise
   create the `@stellar-preflight` npm org and publish
   `@stellar-preflight/preflight`. Verify scope ownership while
   logged in to npm before changing anything in this repo.
2. Rename `name` in `package.json` to the scoped name, add
   `"publishConfig": {"access": "public"}`, keep the `bin` name
   `stellar-preflight` (binary names are independent of package
   scope).
3. `npm pack --dry-run` and inspect the tarball (`files` allowlist
   already restricts contents; no `.github/`, tests, or data beyond
   the listed JSON).
4. Publish with 2FA and provenance from CI, then update README
   install instructions and remove the clone-only warning.
5. Until then: install from source (`git clone` + `npm install`).
   The package `name` in this repo intentionally remains
   `stellar-preflight` so clone installs and the bin keep working;
   it must not be published under that unscoped name.
