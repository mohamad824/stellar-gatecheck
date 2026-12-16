import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { VERSION } from "../src/version.js";

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");

test("v1.0.0-rc.4 version consistency across surfaces", () => {
  assert.equal(VERSION, "1.0.0-rc.4");
  const pkg = JSON.parse(read("package.json"));
  const lock = JSON.parse(read("package-lock.json"));
  assert.equal(pkg.version, VERSION);
  assert.equal(lock.version, VERSION);
  assert.equal(lock.packages[""].version, VERSION);
  for (const f of ["README.md", "CHANGELOG.md", "SECURITY.md", "evidence.html", "docs/quality-gates.md", "docs/release-candidate.md", "docs/threat-model.md"]) {
    assert.ok(read(f).includes(VERSION), `${f} must mention ${VERSION}`);
  }
  assert.ok(pkg.exports["./policy"]);
  assert.ok(pkg.exports["./observability"]);
  for (const s of ["./webhooks", "./anomaly", "./fee-advice", "./signer-readiness"])
    assert.ok(pkg.exports[s], s);
});
