# TypeScript example

`gatecheck.ts` shows typed core usage. Honest limits:

- Types ship for all 36 exports (root + 35 subpaths, each with its
  own `.d.ts` wired through the package `exports` types conditions).
  Dynamic APIs are permissive (`any`-typed) by design; the documented
  contract lives in `docs/api.md`. `npm run typecheck` (pinned
  typescript 5.9.3) checks `examples/typescript-consumer/`, which
  imports every subpath, in CI.
- The example imports from relative clone paths (`../../src/core.js`)
  so it runs inside the repo without installing; the published package
  is `stellar-gatecheck@2.1.7` on npm (2026-12-17).
- Replace the placeholder `G...` addresses before running; the example is
  illustrative and is not executed by the test suite.
