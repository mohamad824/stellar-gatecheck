# npm unscoped package — published v2.1.7 (2026-12-17)

Maintainer decision 2026-12-16: publish the **unscoped** name
`stellar-gatecheck` (short, matches the product and repo name).
First checked at v0.9.0, re-verified against the npm registry on
2026-12-16 after the Gatecheck rename. First published 2026-12-16
by maintainer mzul7734: `stellar-gatecheck@2.1.0`, tarball shasum
`a224494d64df5101e8bddc520d04da1c899e25ef` (verified against the
registry after publish). Current publish: **v2.1.7 on 2026-12-17**,
`latest` dist-tag, tarball shasum
`37d994b13651132022643a5a9e646fe0aeb8fffb` — registry-verified
after publish (dist-tag latest = 2.1.7, shasum matches the packed
tarball, maintainer mzul7734, and a clean-directory install runs
`stellar-gatecheck --version` → 2.1.7). v2.1.1–v2.1.6 were not
published individually; npm went 2.1.0 → 2.1.7.

| Name | Registry state |
|---|---|
| `stellar-gatecheck` (unscoped, chosen) | **Published v2.1.7** on 2026-12-17 (`latest`); first publish v2.1.0 on 2026-12-16. |
| `@mohamad824/stellar-gatecheck` (scoped, not chosen) | **Not published (404)** at verification time. Kept only as a future option. |

The name is now registered to maintainer mzul7734.

## State of the repo

Master at v2.1.7 carries the unscoped name, and **v2.1.7 is
published to npm** (2026-12-17): npm serves v2.1.7 as `latest`,
in sync with this repo. The demo video still shows v2.1.0; a new
video is being made separately and is not uploaded yet.

- `package.json` / `package-lock.json` name: `stellar-gatecheck`,
  version `2.1.7`.
- `"publishConfig": {"access": "public"}` — unscoped packages are
  public by default; the config is kept explicit. v2.1.7 holds the
  `latest` dist-tag.
- The `bin` name is also `stellar-gatecheck`.
- `files` allowlist already carries `CHANGELOG.md`, `README.md`,
  `LICENSE`, `src/`, `cli.mjs`, `mcp.mjs`, `examples/` and the listed
  data JSON — no tests, no `.github/`.
- Repository: https://github.com/mohamad824/stellar-gatecheck
  (homepage/demo: https://mohamad824.github.io/stellar-gatecheck/).
- Package page: https://www.npmjs.com/package/stellar-gatecheck

**Published (v2.1.7).** `npm install stellar-gatecheck` installs
v2.1.7; installing from source (clone) also works and tracks
master.

Pre-publish evidence (16 Dec 2026): The TypeScript consumer project in
`examples/typescript-consumer/` imports all 36 exports under
the unscoped name and passes `tsc --noEmit` (TypeScript 5.9.3,
`strict`, `skipLibCheck: false`). Clean-install from the registry
was proven after the v2.1.7 publish (17 Dec 2026): empty-directory
install, CLI `--version` → 2.1.7.

## Checklist for the maintainer (Zul) — exact login steps (for the next publish)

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
