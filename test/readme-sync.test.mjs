// README sync guard: every version/engine/contract/tool/link/script the
// README states is derived from the real source, so drift fails CI.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";

const root = new URL("../", import.meta.url);
const readme = readFileSync(new URL("README.md", root), "utf8");
const pkg = JSON.parse(readFileSync(new URL("package.json", root), "utf8"));
const anchor = JSON.parse(readFileSync(new URL("data/anchor.json", root), "utf8"));
const mcp = readFileSync(new URL("mcp.mjs", root), "utf8");

test("README states the package version and Node engine", () => {
  assert.ok(readme.includes(`v${pkg.version}`), "version");
  assert.ok(readme.includes(pkg.engines.node.replace(">=", ">= ")), "engines");
  assert.ok(readme.includes(`releases/tag/v${pkg.version}`), "release link");
});

test("README states the deployed anchor contract id", () => {
  assert.ok(readme.includes(anchor.contractId));
});

test("README lists every MCP tool and the right count", () => {
  const tools = [...mcp.matchAll(/\{ name: "([a-z_]+)", description:/g)].map((m) => m[1]);
  assert.ok(tools.length > 0);
  assert.ok(readme.includes(`${tools.length} tools`), "tool count");
  for (const t of tools) assert.ok(readme.includes(`\`${t}\``), t);
});

test("every relative README link exists", () => {
  for (const m of readme.matchAll(/\]\(([^)]+)\)/g)) {
    if (!m[1].startsWith("http")) assert.ok(existsSync(new URL(m[1], root)), m[1]);
  }
});

test("every npm script the README names exists", () => {
  for (const m of readme.matchAll(/npm run ([a-z:.-]+)/g)) {
    assert.ok(pkg.scripts[m[1]], m[1]);
  }
  assert.ok(pkg.scripts.test && readme.includes("npm test"));
});
