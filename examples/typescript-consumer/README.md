# TypeScript consumer check (35/35 exports)

`consumer.ts` imports every published export subpath of
`@mohamad824/stellar-gatecheck` (root + 34 subpaths) exactly as a
consumer project would. `tsconfig.json` maps each specifier to the
declaration file the package `exports` map points at, with
`strict: true` and `skipLibCheck: false`, so declaration errors inside
the package surface too.

Verified 16 Dec 2026 with TypeScript 5.9.3:

```bash
npm run typecheck   # pinned typescript 5.9.3 devDependency; also a CI step
# (no output = pass)
```

After the npm publish, the same imports resolve from `node_modules`
without the `paths` mapping; delete `paths`/`baseUrl` then.
Declarations for dynamic APIs are permissive (`any`-typed) by design —
the documented contract lives in `docs/api.md`.
