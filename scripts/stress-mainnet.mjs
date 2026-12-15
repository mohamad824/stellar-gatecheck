#!/usr/bin/env node
// Repeated mainnet read-only checks: verdict consistency (5x, fresh client
// each time so cache cannot mask drift) and a 50-row mixed batch with
// timing. Writes data/stress.json. No keys, no signing.
import { writeFileSync } from "node:fs";
import { HorizonClient, preflightOne, preflightBatch, summarize, KNOWN_ISSUERS } from "../src/core.js";

const USDC = KNOWN_ISSUERS.USDC.issuer, EURC = KNOWN_ISSUERS.EURC.issuer,
  PYUSD = KNOWN_ISSUERS.PYUSD.issuer, AQUA = KNOWN_ISSUERS.AQUA.issuer;
const HOLDER = "GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH";
const FAKE_USDC_ISSUER = "GAVU7F5JQFKGWNJXAEML466TBS6J6APVWRWOVN5KWOTPBPMRFJF2NX5Y";
const ROOT = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const inp = (destination, amount, assetCode, assetIssuer, memo = "") => ({ destination, amount, assetCode, assetIssuer, memo });

// 1) Same checks 5 times, fresh client each round.
const probes = [
  inp(HOLDER, "25", "USDC", USDC),
  inp(HOLDER, "25", "USDC", FAKE_USDC_ISSUER),
  inp(ROOT, "5", "XLM", ""),
  inp(USDC, "10", "EURC", EURC),
  inp(HOLDER, "10", "PYUSD", PYUSD),
  inp(HOLDER, "10", "AQUA", AQUA),
  inp(HOLDER, "-3", "USDC", USDC),
  inp("GXXX", "10", "USDC", USDC),
];
const rounds = [];
for (let r = 0; r < 5; r++) {
  const client = new HorizonClient("mainnet");
  const verdicts = [];
  for (const p of probes) verdicts.push((await preflightOne(p, client)).status);
  rounds.push(verdicts);
  console.log(`round ${r + 1}: ${verdicts.join(" ")}`);
}
const consistent = rounds.every((v) => JSON.stringify(v) === JSON.stringify(rounds[0]));

// 2) 50-row mixed batch: repeats (dedupe/cache), invalid rows, varied assets.
const batch = [];
for (let i = 0; i < 10; i++) batch.push(inp(HOLDER, String(10 + i), "USDC", USDC));
for (let i = 0; i < 10; i++) batch.push(inp(HOLDER, "25", "USDC", FAKE_USDC_ISSUER));
for (let i = 0; i < 10; i++) batch.push(inp(ROOT, "5", "XLM", ""));
for (let i = 0; i < 5; i++) batch.push(inp(USDC, "10", "EURC", EURC));
for (let i = 0; i < 5; i++) batch.push(inp(HOLDER, "10", "PYUSD", PYUSD));
for (let i = 0; i < 5; i++) batch.push(inp(HOLDER, "0", "USDC", USDC));
for (let i = 0; i < 5; i++) batch.push(inp("GINVALID" + i, "10", "USDC", USDC));
const t0 = Date.now();
const results = await preflightBatch(batch, new HorizonClient("mainnet"));
const elapsedMs = Date.now() - t0;
const summary = summarize(results);
console.log(`batch 50: ${JSON.stringify(summary)} in ${elapsedMs}ms`);

const out = { generatedAt: new Date().toISOString(), network: "mainnet",
  consistency: { rounds: rounds.length, probes: probes.length, verdictsPerRound: rounds, consistent },
  batch50: { summary, elapsedMs, rows: batch.length },
  note: "Fresh HorizonClient per consistency round; batch uses one client (dedupe/cache). Read-only." };
writeFileSync(new URL("../data/stress.json", import.meta.url), JSON.stringify(out, null, 2));
console.log(`stress -> data/stress.json consistent=${consistent}`);
if (!consistent || summary.ERROR > 0) process.exitCode = 1;
