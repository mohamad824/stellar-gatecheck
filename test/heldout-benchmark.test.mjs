// Held-out benchmark integrity: the dataset lock, separation from the
// public benchmark, and metric math. Deliberately does NOT assert any
// verdict accuracy — held-out rows must never become a tuning target
// that a test then enforces.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  loadDataset, verifyLock, checkOnly, binaryConfusion, multiclass,
  LOCKED_DATASET_SHA256,
} from "../scripts/heldout-benchmark.mjs";

test("held-out dataset matches the hash locked before the first run", () => {
  const { sha256 } = loadDataset();
  assert.equal(sha256, LOCKED_DATASET_SHA256);
  verifyLock(sha256); // must not throw
  assert.throws(() => verifyLock("0".repeat(64)), /hash mismatch/);
});

test("held-out scenarios do not overlap the public benchmark by name", () => {
  const { dataset } = loadDataset();
  const check = checkOnly(dataset);
  assert.equal(check.nameOverlap, 0);
  assert.ok(check.scenarios >= 50 && check.rows >= check.scenarios);
});

test("binary confusion precision/recall/F1 math", () => {
  const rows = [
    { expected: "WILL_FAIL", verdict: "WILL_FAIL" }, // TP
    { expected: "RISKY", verdict: "GO" },            // FN
    { expected: "GO", verdict: "RISKY" },            // FP
    { expected: "GO", verdict: "GO" },               // TN
    { expected: "RISKY", verdict: "WILL_FAIL" },     // TP, severity mismatch
  ];
  const b = binaryConfusion(rows);
  assert.deepEqual([b.tp, b.fp, b.tn, b.fn], [2, 1, 1, 1]);
  assert.equal(b.precision, 0.6667);
  assert.equal(b.recall, 0.6667);
  assert.equal(b.f1, 0.6667);
  assert.equal(b.accuracy, 0.6);
});

test("multiclass matrix counts severity mismatches off-diagonal", () => {
  const rows = [
    { expected: "RISKY", verdict: "WILL_FAIL" },
    { expected: "GO", verdict: "GO" },
    { expected: "WILL_FAIL", verdict: "WILL_FAIL" },
  ];
  const m = multiclass(rows);
  assert.equal(m.matrix.RISKY.WILL_FAIL, 1);
  assert.equal(m.exactCount, 2);
  assert.equal(m.perClass.RISKY.recall, 0);
  assert.equal(m.perClass.WILL_FAIL.precision, 0.5);
});
