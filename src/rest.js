#!/usr/bin/env node
// REST API (node:http, no framework): same engines as SDK/CLI/MCP.
// Read-only Horizon calls; never signs. Run: node src/rest.js [port]
import { createServer } from "node:http";
import { HorizonClient, preflightOne, preflightBatch, summarize } from "./core.js";
import { buildRepairPlan, buildBatchRepairPlan } from "./repair.js";
import { analyzeBatch } from "./intelligence.js";
import { assetIntelligence } from "./asset.js";
import { classifyFailure } from "./failure-intelligence.js";
import { validateUnsignedXdr, verifyReceipt } from "./guardian.js";

export function createRestServer() {
  return createServer(async (req, res) => {
    const send = (code, obj) => { res.writeHead(code, { "content-type": "application/json" });
      res.end(JSON.stringify(obj)); };
    try {
      const url = new URL(req.url, "http://localhost");
      if (req.method === "GET" && url.pathname === "/health")
        return send(200, { ok: true, service: "stellar-preflight", version: "0.6.0" });
      if (req.method !== "POST") return send(404, { error: "not found", routes: ["/health", "/v1/check", "/v1/repair", "/v1/batch", "/v1/asset", "/v1/failure-classify", "/v1/validate-xdr", "/v1/verify-receipt"] });
      let body = ""; for await (const c of req) { body += c; if (body.length > 1e6) throw new Error("body too large"); }
      const a = body ? JSON.parse(body) : {};
      if (a.network && !["mainnet", "testnet"].includes(a.network)) return send(400, { error: "network must be mainnet or testnet" });
      const client = new HorizonClient(a.network || "mainnet");
      if (url.pathname === "/v1/check") return send(200, await preflightOne(a, client));
      if (url.pathname === "/v1/repair") {
        const result = await preflightOne(a, client, { includeContext: true });
        const { context, ...pub } = result;
        return send(200, { result: pub, plan: buildRepairPlan(result, a) });
      }
      if (url.pathname === "/v1/batch") {
        if (!Array.isArray(a.payments)) return send(400, { error: "payments array required" });
        const results = await preflightBatch(a.payments, client, { includeContext: true });
        const batch = buildBatchRepairPlan(results, a);
        return send(200, { summary: summarize(results),
          results: results.map(({ context, ...r }) => r), repair: batch,
          intelligence: analyzeBatch(results, batch.plans) });
      }
      if (url.pathname === "/v1/asset") return send(200, await assetIntelligence(client, a.assetCode, a.assetIssuer));
      if (url.pathname === "/v1/failure-classify") return send(200, classifyFailure(String(a.code || "")));
      if (url.pathname === "/v1/validate-xdr") {
        const SDK = await import("@stellar/stellar-sdk");
        return send(200, validateUnsignedXdr(a.xdr, SDK, a.network || "mainnet", a));
      }
      if (url.pathname === "/v1/verify-receipt") return send(200, await verifyReceipt(a.receipt));
      return send(404, { error: "not found", routes: ["/health", "/v1/check", "/v1/repair", "/v1/batch", "/v1/asset", "/v1/failure-classify", "/v1/validate-xdr", "/v1/verify-receipt"] });
    } catch (e) { return send(400, { error: String(e.message || e) }); }
  });
}
if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.argv[2] || 8787);
  createRestServer().listen(port, () => console.log(`stellar-preflight REST on :${port}`));
}
