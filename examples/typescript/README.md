# TypeScript example

`gatecheck.ts` shows typed core usage. Honest limits:

- Types ship for all 35 exports (root + 34 subpaths, each with its
  own `.d.ts` wired through the package `exports` types conditions).
  Dynamic APIs are permissive (`any`-typed) by design; the documented
  contract lives in `docs/api.md`. `npm run typecheck` (pinned
  typescript 5.9.3) checks `examples/typescript-consumer/`, which
  imports every subpath, in CI.
- The example imports from relative clone paths (`../../src/core.js`):
  the project is not published to npm yet (registry 404 for both names,
  checked 2026-12-16), so the bare `stellar-gatecheck` specifier would
  not resolve to this project.
- Replace the placeholder `G...` addresses before running; the example is
  illustrative and is not executed by the test suite.
