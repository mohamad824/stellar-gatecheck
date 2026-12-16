// Held-out benchmark #2 integrity: dataset lock, separation from the
// public benchmark and held-out #1, row floor, and published-output
// consistency. Deliberately does NOT assert any verdict accuracy —
// held-out rows must never become a tuning target that a test enforces.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  loadDataset2, verifyLock2, checkOnly2,
  LOCKED_DATASET_SHA256, MIN_ROWS,
} from "../scripts/heldout2-benchmark.mjs";

test("held-out-2 dataset matches the hash locked before the first run", () => {
  const { sha256 } = loadDataset2();
  assert.equal(sha256, LOCKED_DATASET_SHA256);
  verifyLock2(sha256); // must not throw
  assert.throws(() => verifyLock2("0".repeat(64)), /hash mismatch/);
});

test("held-out-2 has >=150 rows and no name overlap with benchmark/held-out-1", () => {
  const { dataset } = loadDataset2();
  const check = checkOnly2(dataset);
  assert.equal(check.nameOverlap, 0);
  assert.ok(check.rows >= MIN_ROWS, `${check.rows} rows`);
  assert.ok(check.scenarios >= 100);
  const mix = {};
  for (const s of dataset.scenarios)
    for (const e of s.expected) mix[e] = (mix[e] || 0) + 1;
  // All three classes materially represented (dataset design, not accuracy).
  assert.ok(mix.GO >= 50 && mix.RISKY >= 20 && mix.WILL_FAIL >= 40,
    JSON.stringify(mix));
});

test("held-out-2 published output is internally consistent with the locked dataset", () => {
  const out = JSON.parse(readFileSync(
    new URL("../data/heldout2-benchmark.json", import.meta.url), "utf8"));
  assert.equal(out.reproducibility.datasetSha256, LOCKED_DATASET_SHA256);
  assert.equal(out.binary.n, out.rows.length);
  assert.equal(out.binary.tp + out.binary.fp + out.binary.tn +
    out.binary.fn, out.binary.n);
  assert.equal(out.misses.length,
    out.rows.filter((r) => r.verdict !== r.expected).length);
  const matrixTotal = Object.values(out.multiclass.matrix)
    .flatMap((row) => Object.values(row)).reduce((a, b) => a + b, 0);
  assert.equal(matrixTotal, out.binary.n);
  for (const miss of out.misses)
    assert.ok(out.rows.some((r) => r.id === miss.id &&
      r.expected === miss.expected && r.verdict === miss.verdict),
      `miss ${miss.id} must appear in rows`);
});
