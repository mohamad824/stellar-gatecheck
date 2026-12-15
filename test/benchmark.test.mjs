import { test } from "node:test";
import assert from "node:assert/strict";
import { buildMockScenarios, runMock, confusion, sdkBuildCheck, MOCK_ADDR } from "../scripts/benchmark.mjs";

test("benchmark mock suite covers >=100 rows and all required categories", () => {
  const scenarios = buildMockScenarios();
  const rows = scenarios.reduce((n, s) => n + s.inputs.length, 0);
  assert.ok(rows >= 100, `expected >=100 designed rows, got ${rows}`);
  const cats = new Set(scenarios.map((s) => s.category));
  for (const required of ["trustline", "insufficient-balance", "memo", "authorization",
    "issuer-identity", "reserve-fee", "batch-capacity", "duplicate"]) {
    assert.ok(cats.has(required), `missing category ${required}`);
  }
  for (const s of scenarios) assert.equal(s.expected.length, s.inputs.length, s.id);
});

test("confusion metrics math", () => {
  const rows = [
    { expected: "WILL_FAIL" }, { expected: "RISKY" }, { expected: "GO" }, { expected: "GO" },
  ];
  const pred = [true, false, true, false];
  const m = confusion(rows, (r) => pred[rows.indexOf(r)]);
  assert.deepEqual([m.tp, m.fp, m.tn, m.fn], [1, 1, 1, 1]);
  assert.equal(m.accuracy, 0.5);
  assert.equal(m.falsePositiveRate, 0.5);
  assert.equal(m.falseNegativeRate, 0.5);
});

test("sdk build baseline catches syntax, not account state", () => {
  const base = { destination: MOCK_ADDR.dest, amount: "10", assetCode: "USDC",
    assetIssuer: MOCK_ADDR.issuer, memo: "", source: MOCK_ADDR.sender };
  assert.equal(sdkBuildCheck(base).detected, false); // no-trust etc. invisible to build
  assert.equal(sdkBuildCheck({ ...base, amount: "0" }).detected, true);
  assert.equal(sdkBuildCheck({ ...base, memo: "x".repeat(29) }).detected, true);
});

test("mock run: labelled rows, measured metrics, closed gaps stay closed", async () => {
  const rows = await runMock();
  assert.ok(rows.length >= 100);
  assert.ok(rows.every((r) => r.evidence === "mock" && r.attempt === null));
  assert.ok(rows.every((r) => r.preflightLatencyMs >= 0 && r.sdkBuildLatencyMs >= 0));
  const pf = confusion(rows, (r) => r.verdict !== "GO");
  const sdk = confusion(rows, (r) => r.sdkBuildDetected);
  assert.ok(pf.detectionRateRecall > sdk.detectionRateRecall);
  // Gaps closed 2026-12-16: exact duplicates, lowercase look-alike code,
  // and non-native XLM must be flagged RISKY (first duplicate row stays GO).
  const dup = rows.filter((r) => r.group === "D01");
  assert.deepEqual(dup.map((r) => r.expected), ["GO", "RISKY"]);
  assert.deepEqual(dup.map((r) => r.verdict), ["GO", "RISKY"]);
  assert.ok(!dup[0].findingCodes.includes("duplicate_payment"));
  assert.ok(dup[1].findingCodes.includes("duplicate_payment"));
  for (const id of ["D02.2", "D05.2", "D05.3"]) {
    const r = rows.find((x) => x.id === id);
    assert.equal(r.verdict, "RISKY", id);
    assert.ok(r.findingCodes.includes("duplicate_payment"), id);
  }
  const s07 = rows.find((r) => r.id === "S07");
  assert.equal(s07.verdict, "RISKY");
  assert.ok(s07.findingCodes.includes("lookalike_issuer"));
  assert.ok(s07.findingCodes.includes("asset_code_casing"));
  const s11 = rows.find((r) => r.id === "S11");
  assert.equal(s11.verdict, "RISKY");
  assert.ok(s11.findingCodes.includes("lookalike_native"));
});
