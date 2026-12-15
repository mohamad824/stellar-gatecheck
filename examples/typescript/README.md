# TypeScript example

`preflight.ts` shows typed core usage. Honest limits:

- Types ship for the core entry only (`src/core.d.ts`, wired as the
  package `types` field). Subpath modules (`/repair`, `/savings`,
  `/approval`, `/sdp`, `/claimable`, `/tracking`, `/xdr`) are plain ESM
  without declaration files today — import them and narrow the results
  with your own types, or vendor minimal declarations.
- The example imports from `stellar-preflight` (the published-package
  shape). From a clone, point your `tsconfig` paths at `../../src/core.js`
  or run the JS example (`../js-sdk.mjs`) which uses relative imports.
- Replace the placeholder `G...` addresses before running; the example is
  illustrative and is not executed by the test suite.
