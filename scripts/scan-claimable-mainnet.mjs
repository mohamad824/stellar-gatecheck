#!/usr/bin/env node
// Mainnet claimable-balance scan with the conservative classifier.
// Method (stated in output): oldest N + newest M entries from Horizon
// /claimable_balances (order asc/desc), classified at the latest ledger
// close time. PROVABLY_DEAD requires proof for every claimant under every
// creation anchor; asset values are NOT priced — counts and locked reserve
// only, so the numbers cannot be read as economic value.
import { writeFileSync } from "node:fs";
import { HorizonClient } from "../src/core.js";
import { auditBalance, summarizeAudit } from "../src/claimable.js";

const client = new HorizonClient("mainnet");
const ledger = (await client.get("/ledgers?order=desc&limit=1"))._embedded.records[0];
const now = Math.floor(Date.parse(ledger.closed_at) / 1000);
const baseReserveXlm = ledger.base_reserve_in_stroops / 1e7;

async function fetchN(order, n) {
  const out = [];
  let path = `/claimable_balances?limit=200&order=${order}`;
  while (path && out.length < n) {
    const page = await client.get(path);
    const recs = page?._embedded?.records || [];
    out.push(...recs);
    const next = page?._links?.next?.href;
    path = next && recs.length ? next.replace(/^https?:\/\/[^/]+/, "") : null;
  }
  return out.slice(0, n);
}

async function scan(order, n, label) {
  const records = await fetchN(order, n);
  const rows = records.map((b) => auditBalance(b, { now, baseReserveXlm }));
  const summary = summarizeAudit(rows);
  const deadAssets = {};
  for (const r of rows) if (r.class === "PROVABLY_DEAD") {
    const code = r.asset.split(":")[0];
    deadAssets[code] = (deadAssets[code] || 0) + 1;
  }
  const topDeadAssets = Object.entries(deadAssets).sort((a, b) => b[1] - a[1]).slice(0, 10)
    .map(([code, count]) => ({ code, count }));
  console.log(`${label}: ${JSON.stringify(summary)} topDead=${JSON.stringify(topDeadAssets)}`);
  return {
    label, order, requested: n, scanned: records.length,
    ledgerRange: records.length ? [records[0].last_modified_ledger, records[records.length - 1].last_modified_ledger] : [],
    summary, topDeadAssets,
    clawbackEnabled: records.filter((b) => b.flags?.clawback_enabled).length,
  };
}

const result = {
  network: "mainnet", scannedAt: new Date().toISOString(),
  ledger: ledger.sequence, ledgerCloseTime: ledger.closed_at, baseReserveXlm,
  method: "Oldest 5000 + newest 1000 Horizon /claimable_balances entries, classified by src/claimable.js at latest ledger close. PROVABLY_DEAD = every claimant predicate provably unsatisfiable forever under every creation-time anchor consistent with last_modified_time, clawback disabled. Counts + locked reserve only; asset values not priced.",
  oldest: await scan("asc", 5000, "oldest5000"),
  newest: await scan("desc", 1000, "newest1000"),
};
writeFileSync(new URL("../data/claimable-scan.json", import.meta.url), JSON.stringify(result, null, 2));
console.log("wrote data/claimable-scan.json");
