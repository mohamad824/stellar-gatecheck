# npm unscoped package — prepared, NOT published (current v2.1.0)

Maintainer decision 2026-12-16: publish the **unscoped** name
`stellar-gatecheck` (short, matches the product and repo name).
First checked at v0.9.0, re-verified against the npm registry on
2026-12-16 after the Gatecheck rename; no publish performed yet:

| Name | Registry state |
|---|---|
| `stellar-gatecheck` (unscoped, chosen) | **Not published (404)** at verification time (2026-12-16). |
| `@mohamad824/stellar-gatecheck` (scoped, not chosen) | **Not published (404)** at verification time. Kept only as a future option. |

A 404 proves only that the name is not published. It does not reserve
the name: anyone could publish `stellar-gatecheck` first, so publish
promptly once the maintainer login below is verified.

## State of the repo

Master at v2.1.0 carries the unscoped name so the package is ready to
publish without further edits:

- `package.json` / `package-lock.json` name: `stellar-gatecheck`,
  version `2.1.0`.
- `"publishConfig": {"access": "public"}` — unscoped packages are
  public by default; the config is kept explicit. v2.1.0 is the
  current release, so it takes the `latest` dist-tag when published.
- The `bin` name is also `stellar-gatecheck`.
- `files` allowlist already carries `CHANGELOG.md`, `README.md`,
  `LICENSE`, `src/`, `cli.mjs`, `mcp.mjs`, `examples/` and the listed
  data JSON — no tests, no `.github/`.
- Repository: https://github.com/mohamad824/stellar-gatecheck
  (homepage/demo: https://mohamad824.github.io/stellar-gatecheck/).
- After publish, the package page will be
  https://www.npmjs.com/package/stellar-gatecheck — that URL is not
  live until the publish below succeeds; do not link it as live yet.

**Nothing has been published.** Until the publish below is done and
verified from a clean directory, install from source
(`git clone https://github.com/mohamad824/stellar-gatecheck` +
`npm install`) and do not tell users to
`npm install stellar-gatecheck` yet.

Pre-publish evidence (16 Dec 2026): registry still 404 and
`npm whoami` unauthenticated on the build machine, so publish waits
on the maintainer account. The TypeScript consumer project in
`examples/typescript-consumer/` imports all 35 export subpaths under
the unscoped name and passes `tsc --noEmit` (TypeScript 5.9.3,
`strict`, `skipLibCheck: false`); clean-install from the registry
can only be proven after steps 6-7 below.

## Checklist for the maintainer (Zul) — exact login steps

1. **npm account.** Create/log in to your npm account at
   https://www.npmjs.com/login (any username works for an unscoped
   name; it does not need to be `mohamad824`). Enable 2FA
   (auth + writes) under Account Settings -> Two-Factor Authentication.
2. **Log in on this machine.** In a terminal in the repo root run:

   ```bash
   npm login
   ```

   npm prints a URL (`https://www.npmjs.com/login?next=/login/cli/...`);
   open it in your browser, confirm the login, and enter your 2FA
   code if prompted. The terminal then prints
   `Logged in on https://registry.npmjs.org/`.
3. **Verify the login** (must print your npm username, not an error):

   ```bash
   npm whoami
   ```

   If it errors (`ENEEDAUTH`), the login did not complete — repeat
   step 2. Do not publish until `npm whoami` succeeds.
4. **Re-verify the package** on master:
   `npm ci && npm run typecheck && npm test`, then
   `npm pack --dry-run` and inspect the file list.
5. **Dry-run publish** (no upload):
   `npm publish --dry-run --access public`
6. **Publish** (the only irreversible step; needs your explicit
   final go-ahead after login is verified):
   `npm publish --access public`
   Enter the 2FA code when prompted. Never reuse a version number;
   a published version cannot be re-published or truly undone.
7. **Verify from a clean directory:**
   `npm install stellar-gatecheck`, import the root and one subpath
   (e.g. `stellar-gatecheck/repair`), run
   `npx stellar-gatecheck --version`, and open
   https://www.npmjs.com/package/stellar-gatecheck to confirm the
   page, README, and repository link render correctly.
8. **Only after step 7 passes:** update README/docs install
   instructions to `npm install stellar-gatecheck`, link the npm
   package URL, and remove the clone-only warning everywhere install
   instructions appear (README, quickstart, integration guide,
   examples, submission draft).
9. **If a bad tarball ships:** `npm deprecate
   stellar-gatecheck@<version> "<reason>"` and publish a fixed
   release under a new version. Do not unpublish a version others
   may have installed.
