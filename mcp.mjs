#!/usr/bin/env node
process.stdout.on("error", () => process.exit(0));
// MCP server (stdio, JSON-RPC 2.0) so agents can call pre-flight before paying.
// Tools: preflight_check, preflight_batch. No keys, read-only Horizon calls.
import { createInterface } from "node:readline";
import { HorizonClient, preflightOne, preflightBatch, summarize } from "./src/core.js";
import { buildRepairPlan, buildBatchRepairPlan, repairReceipt } from "./src/repair.js";
import { buildStepXdr } from "./src/xdr.js";
import { auditClaimable, buildReclaimPlan, buildReclaimXdr } from "./src/claimable.js";

const TOOLS = [
  { name: "preflight_check", description: "Check one Stellar payment destination before sending: trustline, remaining limit, issuer authorization, memo-required (SEP-29), look-alike issuer, freeze/clawback flags, and (with source) sender readiness. Returns GO / RISKY / WILL_FAIL with reasons, fixes, fee estimate, and a SHA-256 verdict receipt.",
    inputSchema: { type: "object", required: ["destination", "amount"], properties: {
      destination: { type: "string" }, amount: { type: "string" },
      assetCode: { type: "string", default: "XLM" }, assetIssuer: { type: "string", default: "" },
      memo: { type: "string", default: "" }, source: { type: "string", default: "", description: "Optional sender G address for sender-readiness checks" }, network: { type: "string", enum: ["mainnet", "testnet"], default: "mainnet" } } } },
  { name: "preflight_repair", description: "Pre-flight one Stellar payment AND return an ordered Repair Plan: signer-labelled steps (claimable fallback with recovery predicate, recipient changeTrust/raise-limit, sponsored create+trustline, issuer authorize, memo correction, look-alike replacement, split tranches, fee-bump), conditional status GO_AFTER_REPAIR / BLOCKED_ON_RECIPIENT / BLOCKED_ON_ISSUER / WILL_FAIL_NO_REPAIR, unsigned XDR per step on request, and a plan receipt digest. Never signs or executes.",
    inputSchema: { type: "object", required: ["destination", "amount"], properties: {
      destination: { type: "string" }, amount: { type: "string" }, assetCode: { type: "string", default: "XLM" },
      assetIssuer: { type: "string", default: "" }, memo: { type: "string", default: "" }, source: { type: "string", default: "" },
      sponsor: { type: "string", default: "" }, correctedMemo: { type: "string", default: "" }, muxedDestination: { type: "string", default: "" },
      preferClaimable: { type: "boolean", default: false }, claimableWindowDays: { type: "number", default: 30 },
      includeXdr: { type: "boolean", default: false }, network: { type: "string", enum: ["mainnet", "testnet"], default: "mainnet" } } } },
  { name: "preflight_batch_repair", description: "Pre-flight a batch with shared-capacity aggregation (rows to one destination share trustline capacity) and return deduped repair steps grouped by signer plus per-row plans.",
    inputSchema: { type: "object", required: ["payments"], properties: {
      payments: { type: "array", items: { type: "object", required: ["destination", "amount"], properties: {
        destination: { type: "string" }, amount: { type: "string" }, assetCode: { type: "string" },
        assetIssuer: { type: "string" }, memo: { type: "string" }, source: { type: "string" } } } },
      sponsor: { type: "string", default: "" }, preferClaimable: { type: "boolean", default: false },
      network: { type: "string", enum: ["mainnet", "testnet"], default: "mainnet" } } } },
  { name: "preflight_batch", description: "Check a batch of Stellar payments (disbursement/payroll CSV rows) before sending. Returns per-row verdicts and a summary.",
    inputSchema: { type: "object", required: ["payments"], properties: {
      payments: { type: "array", items: { type: "object", required: ["destination", "amount"], properties: {
        destination: { type: "string" }, amount: { type: "string" }, assetCode: { type: "string" },
        assetIssuer: { type: "string" }, memo: { type: "string" }, source: { type: "string" } } } },
      network: { type: "string", enum: ["mainnet", "testnet"], default: "mainnet" } } } },
  { name: "claimable_audit", description: "Audit claimable balances for a sponsor or claimant address: conservative stranded classification (PROVABLY_DEAD only when every claimant predicate is provably unsatisfiable forever under every creation anchor and clawback is disabled; otherwise CLAIMABLE_NOW / RECOVERABLE_BY_SPONSOR / RECOVERABLE_BY_ISSUER / AT_RISK / UNKNOWN), reserve locked, claimant readiness blockers, and a reclaim plan with unsigned XDR on request. Never signs.",
    inputSchema: { type: "object", required: ["address"], properties: {
      address: { type: "string" }, role: { type: "string", enum: ["sponsor", "claimant"], default: "sponsor" },
      limit: { type: "number", default: 200 }, includeXdr: { type: "boolean", default: false },
      network: { type: "string", enum: ["mainnet", "testnet"], default: "mainnet" } } } },
];

async function callTool(name, a) {
  if (name === "preflight_batch" && !Array.isArray(a.payments)) throw new Error("payments must be an array");
  const client = new HorizonClient(a.network || "mainnet");
  if (name === "preflight_check") return preflightOne(a, client);
  if (name === "preflight_repair") {
    const result = await preflightOne(a, client, { includeContext: true });
    const plan = buildRepairPlan(result, a);
    if (a.includeXdr) {
      const SDK = await import("@stellar/stellar-sdk");
      for (const st of plan.steps) {
        if (!st.signer || st.kind === "top_up_sender") continue;
        try { st.unsignedXdr = await buildStepXdr(st, result.input, client, SDK); }
        catch (e) { st.xdrError = String(e.message || e); }
      }
    }
    const { context, ...pub } = result;
    return { result: pub, plan, planReceipt: await repairReceipt(plan, client.network) };
  }
  if (name === "preflight_batch_repair") {
    if (!Array.isArray(a.payments)) throw new Error("payments must be an array");
    const results = await preflightBatch(a.payments, client, { includeContext: true });
    const batch = buildBatchRepairPlan(results, a);
    return { summary: summarize(results), results: results.map(({ context, ...r }) => r), repair: batch };
  }
  if (name === "preflight_batch") {
    const results = await preflightBatch(a.payments, client);
    return { summary: summarize(results), results };
  }
  if (name === "claimable_audit") {
    const role = a.role || "sponsor";
    const audit = await auditClaimable(client, { [role]: a.address, limit: a.limit || 200 });
    const plan = buildReclaimPlan(audit.rows, a.address);
    let reclaimXdr = null;
    if (a.includeXdr && plan.chunks.length) {
      const SDK = await import("@stellar/stellar-sdk");
      reclaimXdr = await buildReclaimXdr(plan.chunks[0], a.address, client, SDK);
    }
    return { audit, reclaimPlan: plan, reclaimXdr };
  }
  throw new Error(`unknown tool ${name}`);
}

const rl = createInterface({ input: process.stdin });
for await (const line of rl) {
  if (!line.trim()) continue;
  let msg; try { msg = JSON.parse(line); } catch { continue; }
  const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }) + "\n");
  try {
    if (msg.method === "initialize") reply({ protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "stellar-preflight", version: "0.3.0" } });
    else if (msg.method === "tools/list") reply({ tools: TOOLS });
    else if (msg.method === "tools/call") {
      const out = await callTool(msg.params.name, msg.params.arguments || {});
      reply({ content: [{ type: "text", text: JSON.stringify(out, null, 2) }] });
    } else if (msg.id !== undefined) reply({});
  } catch (e) {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: String(e.message || e) } }) + "\n");
  }
}
