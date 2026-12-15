import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { simulateSavings } from "../src/savings.js";
import { createRestServer } from "../src/rest.js";

test("savings default label is measured floor, not custom", () => {
  const s = simulateSavings({});
  assert.match(s.preset, /Measured mainnet sample floor/);
  assert.match(s.assumptionLabels.join(" "), /Measured mainnet sample floor/);
  const c = simulateSavings({ failureRate: 0.05 });
  assert.equal(c.preset, "custom failureRate");
});

test("npm tarball includes failure data used by CLI/MCP", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.ok(pkg.files.includes("data/failure-intelligence.json"));
});

test("REST rejects arbitrary network URL and lists routes on 404", async () => {
  const srv = createRestServer();
  await new Promise((r) => srv.listen(0, r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const bad = await fetch(base + "/v1/check", { method: "POST", body: JSON.stringify({ network: "https://example.com" }) });
    assert.equal(bad.status, 400);
    const nf = await fetch(base + "/nope");
    assert.equal(nf.status, 404);
    assert.ok((await nf.json()).routes.includes("/v1/check"));
  } finally { srv.close(); }
});
