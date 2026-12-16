import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
const pkg = JSON.parse(read("package.json"));
const lock = JSON.parse(read("package-lock.json"));

test("npm scoped: name, publishConfig, bin, lock in sync", () => {
  assert.equal(pkg.name, "@mohamad824/stellar-preflight");
  assert.deepEqual(pkg.publishConfig, { access: "public", tag: "rc" });
  assert.equal(pkg.bin["stellar-preflight"], "cli.mjs");
  assert.equal(lock.name, pkg.name);
  assert.equal(lock.packages[""].name, pkg.name);
  assert.equal(lock.version, pkg.version);
  for (const f of ["README.md", "CHANGELOG.md", "LICENSE", "cli.mjs", "mcp.mjs"]) {
    assert.ok(pkg.files.includes(f), f);
  }
  assert.ok(!pkg.files.some((f) => f.startsWith("test") || f.startsWith(".github")), "no tests/CI in tarball");
});

test("npm scoped: docs say prepared, not published", () => {
  const doc = read("docs/npm-publishing.md");
  assert.match(doc, /NOT published/);
  assert.match(doc, /npm publish --access public --tag rc/);
  assert.match(doc, /npm whoami/);
  assert.doesNotMatch(read("README.md"), /scoped publish name is undecided/);
});
