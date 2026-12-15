#!/usr/bin/env node
// REST API (node:http, no framework): same engines as SDK/CLI/MCP.
// Read-only Horizon calls; never signs. Run: node src/rest.js [port]
// P2 hardening: stable route schema (GET /v1/schema), argument validation,
// per-IP rate limit, body-size cap, additive error codes. Success bodies
// keep their pre-P2 shape for compatibility; schema version is also sent
// as the X-Preflight-Schema header.
import { createServer } from "node:http";
import { HorizonClient, preflightOne, preflightBatch, summarize } from "./core.js";
import { buildRepairPlan, buildBatchRepairPlan } from "./repair.js";
import { analyzeBatch } from "./intelligence.js";
import { optimizeBatch } from "./batch-optimizer.js";
import { assetIntelligence } from "./asset.js";
import { classifyFailure, parseResultCodes } from "./failure-intelligence.js";
import { validateUnsignedXdr, verifyReceipt, validateToolArguments,
  createRateLimiter } from "./guardian.js";

export const REST_SCHEMA = "stellar-preflight/rest@1";
export const REST_ROUTES = [
  { method: "GET", path: "/health", description: "liveness + version" },
  { method: "GET", path: "/v1/schema", description: "this route schema" },
  { method: "POST", path: "/v1/check", body: "{destination, amount, assetCode?, assetIssuer?, memo?, source?, network?}" },
  { method: "POST", path: "/v1/repair", body: "same as /v1/check -> {result, plan}" },
  { method: "POST", path: "/v1/batch", body: "{payments[<=500], network?} -> {summary, results, repair, intelligence}" },
  { method: "POST", path: "/v1/batch-optimize", body: "{payments[<=500], network?} -> batch optimizer report" },
  { method: "POST", path: "/v1/asset", body: "{assetCode, assetIssuer?, network?}" },
  { method: "POST", path: "/v1/failure-classify", body: "{code} or {extras:{result_codes:{transaction,operations}}}" },
  { method: "POST", path: "/v1/validate-xdr", body: "{xdr, expectedSource?, network?}" },
  { method: "POST", path: "/v1/verify-receipt", body: "{receipt}" },
];
const ROUTE_PATHS = REST_ROUTES.map((r) => r.path);

export function createRestServer(opts = {}) {
  const limiter = opts.rateLimiter || createRateLimiter(
    { maxPerMinute: opts.maxPerMinute ?? 120 });
  const maxBody = opts.maxBodyBytes ?? 1e6;
  return createServer(async (req, res) => {
    const send = (code, obj, headers = {}) => {
      res.writeHead(code, { "content-type": "application/json",
        "x-preflight-schema": REST_SCHEMA, ...headers });
      res.end(JSON.stringify(obj));
    };
    const fail = (code, errorCode, message, extra = {}) =>
      send(code, { error: message, code: errorCode, schema: REST_SCHEMA, ...extra });
    try {
      const url = new URL(req.url, "http://localhost");
      if (req.method === "GET" && url.pathname === "/health")
        return send(200, { ok: true, service: "stellar-preflight",
          version: opts.version || "0.7.0", schema: REST_SCHEMA });
      if (req.method === "GET" && url.pathname === "/v1/schema")
        return send(200, { schema: REST_SCHEMA, routes: REST_ROUTES,
          limits: { maxPaymentsPerBatch: 500, maxBodyBytes: maxBody,
            rateLimitPerMinutePerIp: opts.maxPerMinute ?? 120 },
          note: "Read-only; never signs. Success bodies are stable within rest@1; additive fields may appear." });
      if (req.method !== "POST" || !ROUTE_PATHS.includes(url.pathname))
        return fail(404, "not_found", "not found", { routes: ROUTE_PATHS });
      const rate = limiter.check(req.socket?.remoteAddress || "unknown");
      if (!rate.allowed) return send(429,
        { error: "rate limit exceeded", code: "rate_limited", schema: REST_SCHEMA,
          retryAfterMs: rate.retryAfterMs },
        { "retry-after": String(Math.ceil(rate.retryAfterMs / 1000)) });
      let body = "";
      for await (const c of req) { body += c;
        if (body.length > maxBody) return fail(413, "body_too_large",
          `body exceeds ${maxBody} bytes`); }
      let a;
      try { a = body ? JSON.parse(body) : {}; }
      catch { return fail(400, "invalid_json", "request body is not valid JSON"); }
      if (!a || typeof a !== "object" || Array.isArray(a))
        return fail(400, "invalid_body", "request body must be a JSON object");
      if (a.network && !["mainnet", "testnet"].includes(a.network))
        return fail(400, "invalid_network", "network must be mainnet or testnet");
      const toolForRoute = { "/v1/check": "preflight_check", "/v1/repair": "preflight_repair",
        "/v1/batch": "preflight_batch", "/v1/batch-optimize": "batch_optimize",
        "/v1/asset": "asset_verify", "/v1/failure-classify": "failure_risk",
        "/v1/validate-xdr": "validate_xdr", "/v1/verify-receipt": "verify_receipt" };
      const validation = validateToolArguments(toolForRoute[url.pathname], a);
      if (!validation.valid) return fail(400, "invalid_arguments",
        validation.problems.join("; "), { problems: validation.problems });
      const client = opts.client || new HorizonClient(a.network || "mainnet");
      if (url.pathname === "/v1/check") {
        if (!a.destination || a.amount === undefined)
          return fail(400, "missing_fields", "destination and amount required");
        return send(200, await preflightOne(a, client));
      }
      if (url.pathname === "/v1/repair") {
        if (!a.destination || a.amount === undefined)
          return fail(400, "missing_fields", "destination and amount required");
        const result = await preflightOne(a, client, { includeContext: true });
        const { context, ...pub } = result;
        return send(200, { result: pub, plan: buildRepairPlan(result, a) });
      }
      if (url.pathname === "/v1/batch" || url.pathname === "/v1/batch-optimize") {
        if (!Array.isArray(a.payments))
          return fail(400, "missing_fields", "payments array required");
        const results = await preflightBatch(a.payments, client, { includeContext: true });
        const batch = buildBatchRepairPlan(results, a);
        if (url.pathname === "/v1/batch-optimize")
          return send(200, optimizeBatch(results, batch.plans));
        return send(200, { summary: summarize(results),
          results: results.map(({ context, ...r }) => r), repair: batch,
          intelligence: analyzeBatch(results, batch.plans) });
      }
      if (url.pathname === "/v1/asset") {
        if (!a.assetCode) return fail(400, "missing_fields", "assetCode required");
        return send(200, await assetIntelligence(client, a.assetCode, a.assetIssuer));
      }
      if (url.pathname === "/v1/failure-classify") {
        if (a.extras || a.result_codes) return send(200, { classifications: parseResultCodes(a) });
        return send(200, classifyFailure(String(a.code || "")));
      }
      if (url.pathname === "/v1/validate-xdr") {
        const SDK = await import("@stellar/stellar-sdk");
        return send(200, validateUnsignedXdr(a.xdr, SDK, a.network || "mainnet", a));
      }
      if (url.pathname === "/v1/verify-receipt") return send(200, await verifyReceipt(a.receipt));
      return fail(404, "not_found", "not found", { routes: ROUTE_PATHS });
    } catch (e) { return fail(400, "request_failed", String(e.message || e)); }
  });
}
if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.argv[2] || 8787);
  createRestServer().listen(port, () => console.log(`stellar-preflight REST on :${port}`));
}
