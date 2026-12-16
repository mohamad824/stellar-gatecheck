# npm scoped package — integrated since v2.0.1, NOT published (current v2.1.0)

First checked at v0.9.0, re-verified against the npm registry on
16 Dec 2026 for rc.8 and integrated into master at v2.0.1; no publish performed:

| Name | Registry state |
|---|---|
| `stellar-gatecheck` (unscoped) | **Not published (404)** at verification time (2026-12-16, after the Gatecheck rename). Available as a future option; the prepared name remains the scoped one below. |
| `@mohamad824/stellar-gatecheck` | **Not published (404)** at verification time. |

A 404 proves only that the package is not published. It does **not**
prove that the `@mohamad824` scope exists or is owned by the
maintainer; scope ownership can only be verified while logged in to
npm as that user/org.

## State of this branch

Master at v2.1.0 carries the scoped rename so the package is ready to
publish without further edits:

- `package.json` / `package-lock.json` name:
  `@mohamad824/stellar-gatecheck`, version `2.1.0`.
- `"publishConfig": {"access": "public"}` — public access is required
  for a first scoped publish; v2.1.0 is the current release, so it takes
  the `latest` dist-tag when published.
- The `bin` name stays `stellar-gatecheck` (binary names are
  independent of package scope).
- `files` allowlist already carries `CHANGELOG.md`, `README.md`,
  `LICENSE`, `src/`, `cli.mjs`, `mcp.mjs`, `examples/` and the listed
  data JSON — no tests, no `.github/`.

**Nothing has been published.** Until the publish below is done and
verified from a clean directory, install from source
(`git clone` + `npm install`) and do not tell users to install the
scoped name yet.

Pre-publish evidence (16 Dec 2026): registry still 404 and
`npm whoami` unauthenticated on the build machine, so publish waits
on the maintainer account. The TypeScript consumer project in
`examples/typescript-consumer/` imports all 35 export subpaths and
passes `tsc --noEmit` (TypeScript 5.9.3, `strict`,
`skipLibCheck: false`); clean-install from the registry can only be
proven after step 5–6 below.

## Checklist for the maintainer (Zul)

1. **npm account + scope.** Create/log in to the npm account whose
   username is exactly `mohamad824` (the scope follows the username),
   or create an org named `mohamad824` you own. Enable 2FA
   (auth + writes). Verify locally:
   `npm login` then `npm whoami` must print `mohamad824`.
   If the username/scope is taken by someone else, stop — do not fall
   back to another name without re-checking collisions; pick a new scope and rename again.
2. **Token (only if publishing from CI).** Create a granular access
   token scoped to `@mohamad824/stellar-gatecheck` with read/write,
   store it as a CI secret, never in this repo. Local publish with
   2FA needs no token.
3. **Check out this branch** and re-verify:
   `npm ci && npm run typecheck && npm test` (on master / tag v2.1.0)
   then `npm pack --dry-run` and inspect the file list.
4. **Dry-run publish** (no upload):
   `npm publish --dry-run --access public`
5. **Publish** (the only irreversible step; needs your explicit go):
   `npm publish --access public`
   Enter the 2FA code when prompted. Never reuse a version number.
6. **Verify from a clean directory:**
   `npm install @mohamad824/stellar-gatecheck`, import the root
   and one subpath (e.g. `@mohamad824/stellar-gatecheck/repair`),
   run `npx stellar-gatecheck --version`.
7. **Only after step 6 passes:** update README/docs install
   instructions to the scoped name and remove the clone-only warning.
   Announce the exact published name everywhere install
   instructions appear.
8. **If a bad tarball ships:** `npm deprecate
   @mohamad824/stellar-gatecheck@<version> "<reason>"` and publish a
   fixed prerelease under a new version. Do not unpublish a version
   others may have installed.
