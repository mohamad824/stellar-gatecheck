# TypeScript consumer check (36/36 exports)

`consumer.ts` imports every published export subpath of
`stellar-gatecheck` (root + 35 subpaths) exactly as a
consumer project would. `tsconfig.json` maps each specifier to the
declaration file the package `exports` map points at, with
`strict: true` and `skipLibCheck: false`, so declaration errors inside
the package surface too.

Verified 16 Dec 2026 with TypeScript 5.9.3:

```bash
npm run typecheck   # pinned typescript 5.9.3 devDependency; also a CI step
# (no output = pass)
```

Since the npm publish (v2.1.0 2026-12-16, v2.1.7 2026-12-17), the
same imports also resolve from `node_modules` without the `paths`
mapping in a consumer project; this in-repo check keeps `paths` so
it tests the declarations in the tree.
Declarations for dynamic APIs are permissive (`any`-typed) by design —
the documented contract lives in `docs/api.md`.
