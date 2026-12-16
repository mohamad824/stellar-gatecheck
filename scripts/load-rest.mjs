#!/usr/bin/env node
// Offline REST load smoke: in-process server + injected mock provider
// (no network, no Horizon). Measures throughput/latency/error mix of
// the REST layer itself under concurrency, including the concurrency
// cap. This is NOT a hosted-load or provider-latency claim.
//   node scripts/load-rest.mjs [--requests 500] [--concurrency 25]
import { createRestServer } from "../src/rest.js";

const arg = (name, dflt) => {
  const i = process.argv.indexOf(name);
  const v = i >= 0 ? Number(process.argv[i + 1]) : NaN;
  return Number.isFinite(v) && v > 0 ? Math.floor(v) : dflt;
};
const requests = Math.min(20000, arg("--requests", 500));
const concurrency = Math.min(200, arg("--concurrency", 25));
const DEST = "GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH";
const acct = { id: DEST, balances: [{ asset_type: "native",
  balance: "100.0000000", buying_liabilities: "0", selling_liabilities: "0" }],
  subentry_count: 0, num_sponsoring: 0, num_sponsored: 0, data: {},
  flags: { auth_required: false, auth_revocable: false,
    auth_immutable: false, auth_clawback_enabled: false } };
const provider = { kind: "horizon", network: "mainnet",
  capabilities: { account: true, latestLedger: true, baseReserve: true, feeEstimate: true },
  getAccount: async () => acct,
  getLatestLedger: async () => ({ sequence: 66000000,
    closedAt: new Date().toISOString(), baseReserveInStroops: 5000000 }),
  getBaseReserveStroops: async () => 5000000,
  getFeeEstimate: async () => ({ modeStroops: 100, p90Stroops: 200,
    source: "mock" }) };
const srv = createRestServer({ provider, maxPerMinute: 1000000,
  maxUpstreamPerMinute: 1000000, maxConcurrentRequests: 64 });
await new Promise((r) => srv.listen(0, r));
const port = srv.address().port;
const latencies = [];
const statuses = {};
let next = 0;
const started = Date.now();
async function worker() {
  while (next < requests) {
    next++;
    const t0 = performance.now();
    try {
      const res = await fetch(`http://127.0.0.1:${port}/v1/check`,
        { method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ destination: DEST, amount: "5",
            assetCode: "XLM", source: DEST }) });
      await res.json();
      statuses[res.status] = (statuses[res.status] || 0) + 1;
    } catch { statuses.network_error = (statuses.network_error || 0) + 1; }
    latencies.push(performance.now() - t0);
  }
}
await Promise.all(Array.from({ length: concurrency }, worker));
srv.close();
latencies.sort((a, b) => a - b);
const pct = (q) => +latencies[Math.min(latencies.length - 1,
  Math.floor(q * latencies.length))].toFixed(2);
console.log(JSON.stringify({ note: "offline mock-provider REST load smoke; not hosted/provider latency",
  requests, concurrency, wallMs: Date.now() - started,
  rps: Math.round(requests / ((Date.now() - started) / 1000)),
  latencyMs: { p50: pct(0.5), p95: pct(0.95), p99: pct(0.99),
    max: +latencies[latencies.length - 1].toFixed(2) },
  statuses }, null, 2));
