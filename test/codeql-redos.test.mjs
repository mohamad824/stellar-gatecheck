// Regression: CodeQL js/polynomial-redos alerts (2026-12-16) —
// regexes on attacker-influenced text are now bounded/linear.
import { test } from "node:test";
import assert from "node:assert/strict";
import { redactUrlCredentials } from "../src/rest.js";

test("redactUrlCredentials still redacts userinfo and credential params", () => {
  assert.equal(
    redactUrlCredentials("GET https://user:s3cret@rpc.example.com/x?api_key=abc123 failed"),
    "GET https://[redacted]@rpc.example.com/x?api_key=[redacted] failed");
});

test("redactUrlCredentials is fast on adversarial long input", () => {
  const evil = "a".repeat(200_000) + "://x?token=" + "b".repeat(200_000);
  const t0 = Date.now();
  redactUrlCredentials(evil);
  assert.ok(Date.now() - t0 < 1000, "redaction must stay near-linear");
});
