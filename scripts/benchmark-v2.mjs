#!/usr/bin/env node
// Benchmark v2: rebuild data/benchmark-v2.json from recorded evidence with
// provenance separated (mock / testnet / mainnet observational / baselines).
import { readFileSync, writeFileSync } from "node:fs";
import * as SDK from "@stellar/stellar-sdk";
import { buildBenchmarkV2 } from "../src/benchmark-v2.js";
const read = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8"));
const out = buildBenchmarkV2({
  benchmark: read("../data/benchmark.json"),
  failures: read("../data/failure-intelligence.json"),
  sdk: SDK,
  sdkVersion: read("../node_modules/@stellar/stellar-sdk/package.json").version,
  nodeVersion: process.version,
});
writeFileSync(new URL("../data/benchmark-v2.json", import.meta.url),
  JSON.stringify(out, null, 2) + "\n");
console.log(JSON.stringify({ mock: out.mockFixtures.preflight,
  testnet: out.testnetGroundTruth.preflight,
  rpcPreflightBaseline: out.rpcPreflightBaseline }, null, 2));
