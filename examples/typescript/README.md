# TypeScript example

`preflight.ts` shows typed core usage. Honest limits:

- Types ship for six entries: core (`src/core.d.ts`, wired as the
  package `types` field) plus `./provider`, `./repair`,
  `./claimable`, `./tracking` and `./xdr` (each with its own
  `.d.ts`). The remaining subpaths (`./savings`, `./approval`,
  `./sdp`, `./intelligence`, `./rest`, …) are plain ESM without
  declaration files today — import them and narrow the results
  with your own types, or vendor minimal declarations.
- The example imports from relative clone paths (`../../src/core.js`):
  the project is not published to npm and the bare `stellar-preflight`
  specifier would resolve to a different project.
- Replace the placeholder `G...` addresses before running; the example is
  illustrative and is not executed by the test suite.
