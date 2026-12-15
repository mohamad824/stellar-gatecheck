#!/usr/bin/env node
process.stdout.on("error", () => process.exit(0));
// MCP server (stdio, JSON-RPC 2.0) so agents can call pre-flight before paying.
// Tools: preflight_check, preflight_batch. No keys, read-only Horizon calls.
import { createInterface } from "node:readline";
import { HorizonClient, preflightOne, preflightBatch, summarize } from "./src/core.js";

const TOOLS = [
  { name: "preflight_check", description: "Check one Stellar payment destination before sending: trustline, remaining limit, issuer authorization, memo-required (SEP-29), look-alike issuer, freeze/clawback flags, and (with source) sender readiness. Returns GO / RISKY / WILL_FAIL with reasons, fixes, fee estimate, and a SHA-256 verdict receipt.",
    inputSchema: { type: "object", required: ["destination", "amount"], properties: {
      destination: { type: "string" }, amount: { type: "string" },
      assetCode: { type: "string", default: "XLM" }, assetIssuer: { type: "string", default: "" },
      memo: { type: "string", default: "" }, source: { type: "string", default: "", description: "Optional sender G address for sender-readiness checks" }, network: { type: "string", enum: ["mainnet", "testnet"], default: "mainnet" } } } },
  { name: "preflight_batch", description: "Check a batch of Stellar payments (disbursement/payroll CSV rows) before sending. Returns per-row verdicts and a summary.",
    inputSchema: { type: "object", required: ["payments"], properties: {
      payments: { type: "array", items: { type: "object", required: ["destination", "amount"], properties: {
        destination: { type: "string" }, amount: { type: "string" }, assetCode: { type: "string" },
        assetIssuer: { type: "string" }, memo: { type: "string" }, source: { type: "string" } } } },
      network: { type: "string", enum: ["mainnet", "testnet"], default: "mainnet" } } } },
];

async function callTool(name, a) {
  if (name === "preflight_batch" && !Array.isArray(a.payments)) throw new Error("payments must be an array");
  const client = new HorizonClient(a.network || "mainnet");
  if (name === "preflight_check") return preflightOne(a, client);
  if (name === "preflight_batch") {
    const results = await preflightBatch(a.payments, client);
    return { summary: summarize(results), results };
  }
  throw new Error(`unknown tool ${name}`);
}

const rl = createInterface({ input: process.stdin });
for await (const line of rl) {
  if (!line.trim()) continue;
  let msg; try { msg = JSON.parse(line); } catch { continue; }
  const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }) + "\n");
  try {
    if (msg.method === "initialize") reply({ protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "stellar-preflight", version: "0.1.0" } });
    else if (msg.method === "tools/list") reply({ tools: TOOLS });
    else if (msg.method === "tools/call") {
      const out = await callTool(msg.params.name, msg.params.arguments || {});
      reply({ content: [{ type: "text", text: JSON.stringify(out, null, 2) }] });
    } else if (msg.id !== undefined) reply({});
  } catch (e) {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: String(e.message || e) } }) + "\n");
  }
}
