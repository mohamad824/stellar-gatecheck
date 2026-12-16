# TypeScript example

`preflight.ts` shows typed core usage. Honest limits:

- Types ship for the core entry only (`src/core.d.ts`, wired as the
  package `types` field). Subpath modules (`/repair`, `/savings`,
  `/approval`, `/sdp`, `/claimable`, `/tracking`, `/xdr`) are plain ESM
  without declaration files today — import them and narrow the results
  with your own types, or vendor minimal declarations.
- The example imports from relative clone paths (`../../src/core.js`):
  the project is not published to npm and the bare `stellar-preflight`
  specifier would resolve to a different project.
- Replace the placeholder `G...` addresses before running; the example is
  illustrative and is not executed by the test suite.
