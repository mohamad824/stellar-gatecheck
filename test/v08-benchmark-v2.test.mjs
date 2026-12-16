import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildBenchmarkV2, confusion, latencyStats } from "../src/benchmark-v2.js";
const read = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8"));

test("benchmark v2 separates provenance and never mixes dates silently", () => {
  const out = buildBenchmarkV2({ benchmark: read("../data/benchmark.json"),
    failures: read("../data/failure-intelligence.json"), sdk: { rpc: {} },
    sdkVersion: "17.5.0", generatedAt: "2026-12-16T00:00:00Z" });
  assert.equal(out.mockFixtures.rows + out.testnetGroundTruth.rows, 154);
  assert.ok(out.mockFixtures.runAt && out.testnetGroundTruth.runAt);
  assert.equal(out.rpcPreflightBaseline.available, false);
  assert.match(out.rpcPreflightBaseline.note, /NOT exported/);
  assert.ok(out.mainnetObservational.sampleSize > 0);
  for (const s of [out.mockFixtures, out.testnetGroundTruth]) {
    assert.ok(s.gatecheck.precision !== null && s.gatecheck.recall !== null);
    assert.ok(s.gatecheck.latency.medianMs !== null && s.gatecheck.latency.p95Ms !== null);
  }
});
test("confusion + latency math", () => {
  const rows = [{ expected: "GO" }, { expected: "WILL_FAIL" }, { expected: "RISKY" }, { expected: "GO" }];
  const c = confusion(rows, (r) => r.expected !== "GO");
  assert.deepEqual([c.tp, c.fp, c.tn, c.fn], [2, 0, 2, 0]);
  assert.equal(latencyStats([1, 2, 3, 100]).medianMs, 2.5); // true median (v0.9.1 fix)
});
