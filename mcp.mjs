#!/usr/bin/env node
process.stdout.on("error", () => process.exit(0));
// MCP server (stdio, JSON-RPC 2.0) so agents can call pre-flight before paying.
// Tools: preflight_check, preflight_batch. No keys, read-only Horizon calls.
import { createInterface } from "node:readline";
import { HorizonClient, preflightOne, preflightBatch, summarize } from "./src/core.js";
import { buildRepairPlan, buildBatchRepairPlan, repairReceipt } from "./src/repair.js";
import { buildStepXdr } from "./src/xdr.js";
import { auditClaimable, buildReclaimPlan, buildReclaimXdr } from "./src/claimable.js";
import { createProposal, signingHandoff, confirmTransaction } from "./src/approval.js";
import { simulateSavings } from "./src/savings.js";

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
  { name: "preflight_propose", description: "Agent flow step 1-2: check + repair plan -> digest-bound proposal PENDING_HUMAN_APPROVAL (expires 15 min). The agent must show this to a human; it must not approve its own proposal.",
    inputSchema: { type: "object", required: ["destination", "amount"], properties: {
      destination: { type: "string" }, amount: { type: "string" }, assetCode: { type: "string", default: "XLM" },
      assetIssuer: { type: "string", default: "" }, memo: { type: "string", default: "" }, source: { type: "string", default: "" },
      sponsor: { type: "string", default: "" }, preferClaimable: { type: "boolean", default: false },
      network: { type: "string", enum: ["mainnet", "testnet"], default: "mainnet" } } } },
  { name: "preflight_signing_handoff", description: "Agent flow step 3-4: verify a HUMAN approval record {decision:'approved', approvedBy, approvedAt, proposalDigest} against the proposal digest/expiry, then return SEP-7 link + unsigned XDR per repair step for the human's wallet to sign. Refuses without valid approval. Never signs; host must gate approval to a human.",
    inputSchema: { type: "object", required: ["proposal", "approval"], properties: {
      proposal: { type: "object" }, approval: { type: "object" },
      network: { type: "string", enum: ["mainnet", "testnet"], default: "mainnet" } } } },
  { name: "preflight_confirm", description: "Agent flow step 5: confirm a submitted tx hash on Horizon (CONFIRMED / FAILED_ON_CHAIN / NOT_IN_LEDGER / UNKNOWN) with ledger sequence.",
    inputSchema: { type: "object", required: ["txHash"], properties: {
      txHash: { type: "string" }, network: { type: "string", enum: ["mainnet", "testnet"], default: "mainnet" } } } },
  { name: "savings_simulation", description: "Honest cost-saving SIMULATION on stated assumptions (failure-rate presets incl. measured mainnet floor, prevention rate, retry minutes, operator cost). Not proven savings.",
    inputSchema: { type: "object", properties: {
      paymentsPerBatch: { type: "number" }, batchesPerMonth: { type: "number" }, paymentsPerMonth: { type: "number", description: "monthly volume; overrides batch x batches" }, costPerFailureUsd: { type: "number", description: "all-in USD cost of one failed payment (assumption)" },
      preset: { type: "string", enum: ["measured_sample_floor", "sdp_operator_illustrative", "new_recipient_batch"] },
      failureRate: { type: "number" }, preventionRate: { type: "number" },
      retryMinutesPerFailure: { type: "number" }, operatorCostPerHourUsd: { type: "number" }, xlmPriceUsd: { type: "number" } } } },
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
  if (name === "preflight_propose") {
    const result = await preflightOne(a, client, { includeContext: true });
    const plan = buildRepairPlan(result, a);
    const proposal = await createProposal(result, plan, client.network);
    const { context, ...pub } = result;
    return { result: pub, plan, proposal, next: "Show proposal to a human. Only a human approval record unlocks preflight_signing_handoff." };
  }
  if (name === "preflight_signing_handoff") {
    const proposal = a.proposal;
    // Rebuild unsigned XDR for approved steps from the proposal payment.
    const unsignedSteps = [];
    const check = await signingHandoff(proposal, a.approval, {});
    if (!check.ok) return check;
    const result = await preflightOne(proposal.payment, client, { includeContext: true });
    const plan = buildRepairPlan(result, {});
    const SDK = await import("@stellar/stellar-sdk");
    for (const st of plan.steps) {
      if (!st.signer || st.kind === "top_up_sender") { unsignedSteps.push({ step: st.id, kind: st.kind, signerRole: st.signerRole, unsignedXdr: null, note: "instruction only / signer unknown" }); continue; }
      try { unsignedSteps.push({ step: st.id, kind: st.kind, signerRole: st.signerRole, signer: st.signer, unsignedXdr: await buildStepXdr(st, result.input, client, SDK) }); }
      catch (e) { unsignedSteps.push({ step: st.id, kind: st.kind, signerRole: st.signerRole, unsignedXdr: null, xdrError: String(e.message || e) }); }
    }
    return signingHandoff(proposal, a.approval, { unsignedSteps });
  }
  if (name === "preflight_confirm") return confirmTransaction(client, a.txHash);
  if (name === "savings_simulation") return simulateSavings(a);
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
