# npm scoped package — prepared, NOT published

First checked at v0.9.0, re-verified against the npm registry on
16 Dec 2026 for rc.8 (`npm view`); no publish performed:

| Name | Registry state |
|---|---|
| `stellar-preflight` (unscoped) | **Taken by a different project** (version 0.2.0). Never install or publish under this name expecting this project. |
| `@mohamad824/stellar-preflight` | **Not published (404)** at verification time. |

A 404 proves only that the package is not published. It does **not**
prove that the `@mohamad824` scope exists or is owned by the
maintainer; scope ownership can only be verified while logged in to
npm as that user/org.

## State of this branch

Branch `npm-scoped-1.0.0-rc.8` (based on tag `v1.0.0-rc.8`, master
unchanged) applies the scoped rename so the package is ready to
publish without further edits:

- `package.json` / `package-lock.json` name:
  `@mohamad824/stellar-preflight`, version stays `1.0.0-rc.8`.
- `"publishConfig": {"access": "public", "tag": "rc"}` — public
  access is required for a first scoped publish, and the `rc`
  dist-tag keeps this release candidate from becoming `latest`.
- The `bin` name stays `stellar-preflight` (binary names are
  independent of package scope).
- `files` allowlist already carries `CHANGELOG.md`, `README.md`,
  `LICENSE`, `src/`, `cli.mjs`, `mcp.mjs`, `examples/` and the listed
  data JSON — no tests, no `.github/`.

**Nothing has been published.** Until the publish below is done and
verified from a clean directory, install from source
(`git clone` + `npm install`) and do not tell users to install the
scoped name yet.

## Checklist for the maintainer (Zul)

1. **npm account + scope.** Create/log in to the npm account whose
   username is exactly `mohamad824` (the scope follows the username),
   or create an org named `mohamad824` you own. Enable 2FA
   (auth + writes). Verify locally:
   `npm login` then `npm whoami` must print `mohamad824`.
   If the username/scope is taken by someone else, stop — do not fall
   back to the unscoped name; pick a new scope and rename again.
2. **Token (only if publishing from CI).** Create a granular access
   token scoped to `@mohamad824/stellar-preflight` with read/write,
   store it as a CI secret, never in this repo. Local publish with
   2FA needs no token.
3. **Check out this branch** and re-verify:
   `git switch npm-scoped-1.0.0-rc.8 && npm ci && npm test`
   then `npm pack --dry-run` and inspect the file list.
4. **Dry-run publish** (no upload):
   `npm publish --dry-run --access public --tag rc`
5. **Publish** (the only irreversible step; needs your explicit go):
   `npm publish --access public --tag rc`
   Enter the 2FA code when prompted. Never publish without `--tag rc`
   for a release candidate, and never reuse a version number.
6. **Verify from a clean directory:**
   `npm install @mohamad824/stellar-preflight@rc`, import the root
   and one subpath (e.g. `@mohamad824/stellar-preflight/repair`),
   run `npx stellar-preflight --version`.
7. **Only after step 6 passes:** merge this branch to master, update
   README/docs install instructions to the scoped name, and remove
   the clone-only warning. Announce the exact scoped name everywhere
   the unscoped-name warning appears.
8. **If a bad tarball ships:** `npm deprecate
   @mohamad824/stellar-preflight@<version> "<reason>"` and publish a
   fixed prerelease under a new version. Do not unpublish a version
   others may have installed.
