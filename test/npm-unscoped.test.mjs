import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
const pkg = JSON.parse(read("package.json"));
const lock = JSON.parse(read("package-lock.json"));

test("npm unscoped: name, publishConfig, bin, lock in sync", () => {
  assert.equal(pkg.name, "stellar-gatecheck");
  assert.deepEqual(pkg.publishConfig, { access: "public" });
  assert.equal(pkg.bin["stellar-gatecheck"], "cli.mjs");
  assert.equal(lock.name, pkg.name);
  assert.equal(lock.packages[""].name, pkg.name);
  assert.equal(lock.version, pkg.version);
  for (const f of ["README.md", "CHANGELOG.md", "LICENSE", "cli.mjs", "mcp.mjs"]) {
    assert.ok(pkg.files.includes(f), f);
  }
  assert.ok(!pkg.files.some((f) => f.startsWith("test") || f.startsWith(".github")), "no tests/CI in tarball");
});

test("npm unscoped: docs say published v2.1.7", () => {
  const doc = read("docs/npm-publishing.md");
  assert.match(doc, /Published v2\.1\.7.*2026-12-17/s);
  assert.match(doc, /37d994b13651132022643a5a9e646fe0aeb8fffb/);
  assert.doesNotMatch(doc, /v2\.1\.7 is not published/i);
  assert.match(doc, /npm publish --access public/);
  assert.match(doc, /npm whoami/);
  assert.doesNotMatch(read("README.md"), /publish name is undecided/);
  // TS consumer project imports every export; paths point at real declarations.
  const consumer = read("examples/typescript-consumer/consumer.ts");
  const tsconfig = JSON.parse(read("examples/typescript-consumer/tsconfig.json"));
  const entries = Object.entries(pkg.exports);
  assert.equal(entries.length, 36);
  for (const [key, value] of entries) {
    const name = key === "." ? pkg.name : pkg.name + key.slice(1);
    assert.ok(consumer.includes(`from "${name}"`), `consumer imports ${name}`);
    assert.ok(value.types, `${key} has types`);
    assert.ok(existsSync(new URL(`../${value.types.replace("./", "")}`, import.meta.url)), value.types);
    const mapped = tsconfig.compilerOptions.paths[name];
    assert.ok(mapped?.[0]?.endsWith(value.types.replace("./", "")), `${name} paths -> ${value.types}`);
  }
  assert.equal(tsconfig.compilerOptions.strict, true);
  assert.equal(tsconfig.compilerOptions.skipLibCheck, false);
});
