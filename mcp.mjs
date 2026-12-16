#!/usr/bin/env node
process.stdout.on("error", () => process.exit(0));
// MCP server (stdio, JSON-RPC 2.0) so agents can call pre-flight before paying.
// 19 tools (check/batch/repair/claimable/guardian/approval/intelligence/policy/anchor). No keys, no signing.
import { HorizonClient, preflightOne, preflightBatch, summarize } from "./src/core.js";
import { buildRepairPlan, buildRepairPlanFresh, buildBatchRepairPlan, repairReceipt } from "./src/repair.js";
import { buildStepXdr, attachUnsignedXdr } from "./src/xdr.js";
import { auditClaimable, buildReclaimPlan, buildReclaimXdr } from "./src/claimable.js";
import { createProposal, signingHandoff, confirmTransaction, paymentDigestFor, createSignatureApprovalVerifier } from "./src/approval.js";
import { simulateSavings } from "./src/savings.js";
import { analyzeBatch } from "./src/intelligence.js";
import { assetIntelligence } from "./src/asset.js";
import { classifyFailure, historicalRiskSignal } from "./src/failure-intelligence.js";
import { validateUnsignedXdr, verifyReceipt, authorizeTool, sanitizeUntrusted, looksLikeInjection, validateToolArguments, createRateLimiter, guardianDiagnosis, createMcpPolicyGate, POLICY_GATED_TOOLS, isPolicyGatedCall } from "./src/guardian.js";
import { optimizeBatch } from "./src/batch-optimizer.js";
import { simulateRepair, explainPlan } from "./src/repair-simulation.js";
import { readFileSync } from "node:fs";
import { VERSION } from "./src/version.js";
import { createTaskQueue, createMutex } from "./src/concurrency.js";
import { createFileSpendingReservationStore, createMemorySpendingReservationStore } from "./src/spending-reservations.js";
import { quotePathForRepair, attachPathQuoteOption } from "./src/path-quote.js";
import { receiptAnchorStatus, resolveAnchorConfig } from "./src/anchor.js";

const HANDOFF_SEEN = new Set(); // anti-replay within this MCP process
// Persistent anti-replay across restarts (optional): set
// PREFLIGHT_NONCE_STORE_PATH to a file path. Without it, replay
// protection is per-process only (a restart forgets consumed
// approvals; proposal TTL + approval-age caps still bound the window).
// A configured-but-corrupt/unreadable store fails closed: handoffs
// are refused, other read-only tools keep working.
let HANDOFF_STORE = null, HANDOFF_STORE_ERROR = null;
if (process.env.PREFLIGHT_NONCE_STORE_PATH) {
  try {
    const { createFileNonceStore } = await import("./src/nonce-store.js");
    HANDOFF_STORE = createFileNonceStore(process.env.PREFLIGHT_NONCE_STORE_PATH);
  } catch (e) {
    HANDOFF_STORE_ERROR = e;
    console.error(`nonce store unavailable (handoff fail-closed): ${e.message}`);
  }
}

// Server-side agent risk policy (opt-in, host-configured): set
// PREFLIGHT_POLICY_PATH to a JSON file the HOST controls:
//   { "policy": { ...src/policy.js config... },
//     "spendingState": { "spentToday": "0", "window": "2026-12-16" } }
// (a bare policy object is also accepted). The WHOLE file — policy
// and spendingState — is re-read and re-validated on every gated
// call (guardian policyProvider), so tightening, corrupting or
// deleting the file takes effect immediately and fail-closed; the
// startup snapshot is never silently kept. When configured, every
// payment-bearing tool (see POLICY_GATED_TOOLS in src/guardian.js,
// plus claimable_audit with includeXdr) is evaluated against the
// policy before any ledger read: DENY refuses the call,
// REQUIRE_APPROVAL is attached to the result (and refuses direct
// unsigned-XDR repair). Tool arguments can never carry or loosen the
// policy (guardian reserved-parameter refusal). A configured-but-
// unreadable/invalid policy file fails closed: gated tools are
// refused, non-payment tools keep working. Without the env var no
// policy is enforced and behaviour is unchanged.
// Authenticated human approval (host-configured): set
// PREFLIGHT_APPROVAL_PUBLIC_KEY_B64 to the host's base64 SPKI public
// key (Ed25519 default; PREFLIGHT_APPROVAL_ALGORITHM=ECDSA for
// ECDSA P-256/SHA-256). When set, preflight_signing_handoff requires
// approval.hostAttestation.signature over approvalCanonicalPayload
// verifying against that key — an agent cannot mint approval records
// without the host private key, which never enters this process.
// The host must still only sign after its own authenticated-human
// check (see examples/host-approval.mjs). A malformed key/algorithm
// fails closed: handoffs are refused, read-only tools keep working.
// Without the env var, hostAttestation stays host-asserted and the
// host must gate approval to an authenticated human itself.
let APPROVAL_VERIFIER = null, APPROVAL_VERIFIER_ERROR = null;
if (process.env.PREFLIGHT_APPROVAL_PUBLIC_KEY_B64) {
  const algName = process.env.PREFLIGHT_APPROVAL_ALGORITHM || "Ed25519";
  if (!["Ed25519", "ECDSA"].includes(algName))
    APPROVAL_VERIFIER_ERROR = new Error(
      `PREFLIGHT_APPROVAL_ALGORITHM must be Ed25519|ECDSA, got ${algName}`);
  else {
    APPROVAL_VERIFIER = createSignatureApprovalVerifier({
      publicKey: process.env.PREFLIGHT_APPROVAL_PUBLIC_KEY_B64,
      algorithm: algName === "ECDSA"
        ? { name: "ECDSA", hash: "SHA-256" } : "Ed25519" });
    console.error(`authenticated approval enforced: handoff requires host ${algName} signature (PREFLIGHT_APPROVAL_PUBLIC_KEY_B64)`);
  }
  if (APPROVAL_VERIFIER_ERROR)
    console.error(`approval verifier unavailable (handoff fail-closed): ${APPROVAL_VERIFIER_ERROR.message}`);
}
const POLICY_PATH = process.env.PREFLIGHT_POLICY_PATH || null;
const RESERVATION_PATH =
  process.env.PREFLIGHT_SPENDING_RESERVATION_PATH || null;
if (RESERVATION_PATH && !POLICY_PATH)
  console.error("PREFLIGHT_SPENDING_RESERVATION_PATH set without PREFLIGHT_POLICY_PATH: reservations need a host policy, ignoring");
let POLICY_GATE = null;
if (POLICY_PATH) {
  const readPolicySnapshot = () => {
    const parsed = JSON.parse(readFileSync(POLICY_PATH, "utf8"));
    const policy = parsed && typeof parsed === "object" &&
      parsed.policy && typeof parsed.policy === "object"
      ? parsed.policy : parsed;
    return { policy, spendingState: parsed?.spendingState };
  };
  // Cross-call spending reservations: propose reserves against the
  // daily limit, handoff commits, expiry releases — splitting a
  // payment across calls cannot bypass the limit. Persistent when
  // PREFLIGHT_SPENDING_RESERVATION_PATH points at a host file
  // (survives restarts; single-writer), otherwise in-memory for
  // this process (a handoff bound to a pre-restart proposal then
  // fails closed and must be re-proposed). A configured-but-corrupt
  // store fails closed on gated tools, never resets spend state.
  let reservationStore;
  if (RESERVATION_PATH) {
    try {
      reservationStore = createFileSpendingReservationStore(RESERVATION_PATH);
    } catch (e) {
      console.error(`spending reservation store unavailable (gated tools fail-closed): ${e.message}`);
      const broken = () => { throw e; };
      reservationStore = { kind: "file-unavailable", tryReserve: broken,
        bind: broken, get: broken, getByBinding: broken, commit: broken,
        release: broken, totals: broken };
    }
  } else reservationStore = createMemorySpendingReservationStore();
  POLICY_GATE = createMcpPolicyGate({ policyProvider: readPolicySnapshot,
    reservationStore });
  try {
    readPolicySnapshot();
    console.error(`agent risk policy enforced (re-read per gated call) for: ${Object.keys(POLICY_GATED_TOOLS).join(", ")}; spending reservations ${RESERVATION_PATH ? "persistent (host file)" : "in-memory (set PREFLIGHT_SPENDING_RESERVATION_PATH to persist across restarts)"}`);
  } catch (e) {
    console.error(`agent risk policy unavailable at startup (gated tools fail-closed until the file is fixed): ${e.message}`);
  }
}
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
      includeXdr: { type: "boolean", default: false },
      includePathQuote: { type: "boolean", default: false, description: "Attach an advisory Horizon path-payment quote (strict-receive, spending pathSourceAsset) as plan.advisoryOptions; advisory only, expiring, never an execution guarantee and never a repair step" },
      pathSourceAsset: { type: "string", default: "XLM", description: "Asset the sender would spend in the path quote: XLM or CODE:ISSUER" },
      slippageBps: { type: "number", default: 50, description: "Slippage bound for the path quote in basis points (integer 0..5000)" },
      network: { type: "string", enum: ["mainnet", "testnet"], default: "mainnet" } } } },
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
      correctedMemo: { type: "string", default: "" }, muxedDestination: { type: "string", default: "" },
      claimableWindowDays: { type: "number", default: 30 },
      network: { type: "string", enum: ["mainnet", "testnet"], default: "mainnet" } } } },
  { name: "preflight_signing_handoff", description: "Agent flow step 3-4: verify a HUMAN approval record {decision:'approved', approvedBy, approvedAt, proposalDigest, network, paymentDigest, stepsDigest, xdrDigest, nonce, hostAttestation:{method:'host_session'|'host_signature',attestedBy,attestedAt}} — a bare approvedBy label is refused; host must gate approval to an authenticated human against the proposal digest/expiry, then return SEP-7 link + unsigned XDR per repair step for the human's wallet to sign. Refuses without valid approval. Never signs; host must gate approval to a human.",
    inputSchema: { type: "object", required: ["proposal", "approval"], properties: {
      proposal: { type: "object" }, approval: { type: "object" },
      includeAnchorInfo: { type: "boolean", default: false, description: "Attach read-only receipt-anchor status for the proposal verdict receipt digest (host-configured contract/RPC; simulation only, no automatic anchoring or signing)" },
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
  { name: "asset_verify", description: "Asset/issuer intelligence: identity verdict (VERIFIED_KNOWN_ISSUER / LOOKALIKE_OR_CASE_VARIANT / UNREGISTERED_ISSUER / NATIVE_XLM) kept separate from explainable risk signals, holder stats, code-collision surface, provenance. Dynamic SEP-1 issuer verification (issuer home_domain stellar.toml CURRENCIES match: IDENTITY_VERIFIED / IDENTITY_MISMATCH / UNKNOWN, never a safety label) runs by default; verifyIssuer:false skips the stellar.toml fetch.",
    inputSchema: { type: "object", required: ["assetCode"], properties: { assetCode: { type: "string" }, assetIssuer: { type: "string", default: "" }, verifyIssuer: { type: "boolean", default: true }, network: { type: "string", enum: ["mainnet", "testnet"], default: "mainnet" } } } },
  { name: "failure_risk", description: "Classify a Stellar failure code (root cause, responsible party, repairability, preflight-detectable) and, with a payment, attach historical frequency context from the collected mainnet sample. Descriptive, not predictive.",
    inputSchema: { type: "object", properties: { code: { type: "string" }, destination: { type: "string" }, amount: { type: "string" }, assetCode: { type: "string" }, assetIssuer: { type: "string" }, source: { type: "string" }, network: { type: "string", enum: ["mainnet", "testnet"], default: "mainnet" } } } },
  { name: "batch_intelligence", description: "Batch-wide payment intelligence: dependencies (shared capacity/balance, duplicates, repair-unblocks-siblings), ordering recommendation, explainable triage risk, repairability per row, value at risk.",
    inputSchema: { type: "object", required: ["payments"], properties: { payments: { type: "array", items: { type: "object", required: ["destination", "amount"], properties: { destination: { type: "string" }, amount: { type: "string" }, assetCode: { type: "string" }, assetIssuer: { type: "string" }, memo: { type: "string" }, source: { type: "string" } } } }, network: { type: "string", enum: ["mainnet", "testnet"], default: "mainnet" } } } },
  { name: "validate_xdr", description: "Validate unsigned XDR structurally before presenting to a signer: decodable, operation allowlist, expected source, memo bounds. Never signs.",
    inputSchema: { type: "object", required: ["xdr"], properties: { xdr: { type: "string" }, expectedSource: { type: "string" }, network: { type: "string", enum: ["mainnet", "testnet"], default: "mainnet" } } } },
  { name: "verify_receipt", description: "Verify a Pre-Flight verdict/repair receipt digest against its canonical body (tamper evidence).",
    inputSchema: { type: "object", required: ["receipt"], properties: { receipt: { type: "object" } } } },
  { name: "batch_optimize", description: "Batch Payment Optimizer (read-only): duplicate groups, aggregate sender/destination totals vs capacity, fee/reserve totals, signer grouping, per-row simulation and actions by responsible party, safe ordering. Max 500 rows/call.",
    inputSchema: { type: "object", required: ["payments"], properties: { payments: { type: "array", items: { type: "object", required: ["destination", "amount"], properties: { destination: { type: "string" }, amount: { type: "string" }, assetCode: { type: "string" }, assetIssuer: { type: "string" }, memo: { type: "string" }, source: { type: "string" } } } }, sponsor: { type: "string", default: "" }, network: { type: "string", enum: ["mainnet", "testnet"], default: "mainnet" } } } },
  { name: "diagnose_payment", description: "Read-only diagnosis workflow: verdict + repair plan + local repair simulation + guardian summary. Produces no signing material and cannot move funds; human review is the next step.",
    inputSchema: { type: "object", required: ["destination", "amount"], properties: { destination: { type: "string" }, amount: { type: "string" }, assetCode: { type: "string", default: "XLM" }, assetIssuer: { type: "string", default: "" }, memo: { type: "string", default: "" }, source: { type: "string", default: "" }, network: { type: "string", enum: ["mainnet", "testnet"], default: "mainnet" } } } },
  { name: "policy_status", description: "Read-only host agent-risk-policy status: policy id, network, spending window, per-asset per-transaction/daily limits, approval threshold, base spent today, reserved + committed spending reservations and remaining headroom. Aggregates only (no allow/block lists, destinations or reservation ids). The model cannot change policy, limits or reservations through any tool; reservations are created by preflight_propose and committed at preflight_signing_handoff. Reports configured:false when the host set no policy.",
    inputSchema: { type: "object", properties: {} } },
  { name: "policy_reserve_preview", description: "Read-only dry-run: would this payment fit the host policy and active spending reservations right now, and what headroom would remain? Creates NO reservation and holds no budget; preflight_propose is what atomically reserves spend against the daily limit. Policy/limit/state arguments are refused as host-only.",
    inputSchema: { type: "object", required: ["destination", "amount"], properties: {
      destination: { type: "string" }, amount: { type: "string" }, assetCode: { type: "string", default: "XLM" },
      assetIssuer: { type: "string", default: "" }, memo: { type: "string", default: "" }, source: { type: "string", default: "" },
      network: { type: "string", enum: ["mainnet", "testnet"], default: "mainnet" } } } },
  { name: "receipt_anchor_status", description: "Read-only Receipt Anchor status for a verdict receipt digest (64-hex SHA-256): ANCHORED with anchorer/verdict/ledger, NOT_ANCHORED, or UNKNOWN fail-closed. The contract, RPC endpoint, network and simulation source are HOST-configured (PREFLIGHT_ANCHOR_* env; default is the testnet deployment in data/anchor.json, no mainnet contract is claimed) and cannot be supplied as tool arguments. Simulation only: no anchor transaction is built, signed, or submitted, and ANCHORED proves the digest existed by the anchor ledger, not that the verdict was correct.",
    inputSchema: { type: "object", required: ["digest"], properties: {
      digest: { type: "string", description: "64-hex receipt digest (proposal.verdictReceipt.digest)" } } } },
];
const rateLimiter = createRateLimiter();
const upstreamLimiter = createRateLimiter({
  maxPerMinute: Number(process.env.PREFLIGHT_MCP_UPSTREAM_PER_MINUTE) || 2000 });
// Tool calls run concurrently (bounded) instead of head-of-line
// blocking behind one slow batch; JSON-RPC ids correlate replies,
// which may therefore arrive out of order. Signing handoff stays
// serialized: its anti-replay set must not interleave. Clients are
// shared per network so provider cache/breaker persist across calls.
const toolQueue = createTaskQueue({
  maxConcurrent: Number(process.env.PREFLIGHT_MCP_CONCURRENCY) || 4,
  // Bounded pending queue (default 64): beyond it calls are refused
  // with queue_full instead of pinning unbounded batch arguments.
  maxPending: Number(process.env.PREFLIGHT_MCP_MAX_PENDING) || 64 });
const handoffMutex = createMutex();
const clients = new Map();
const clientFor = (network) => {
  if (!clients.has(network)) clients.set(network, new HorizonClient(network));
  return clients.get(network);
};

// Read-only anchor status with host-only configuration. The SDK is
// imported only when a well-formed digest meets a configured anchor;
// anything else resolves UNKNOWN without touching the network.
async function anchorStatusFor(digest) {
  const config = resolveAnchorConfig(process.env);
  if (!config.configured || !/^[0-9a-f]{64}$/.test(String(digest || "")))
    return receiptAnchorStatus(digest, { config });
  const SDK = await import("@stellar/stellar-sdk");
  return receiptAnchorStatus(digest, { config, sdk: SDK });
}

async function dispatchTool(name, a) {
  const auth = authorizeTool(name, { humanApproval: a.approval });
  if (!auth.allowed) throw new Error(auth.reason);
  const validation = validateToolArguments(name, a);
  if (!validation.valid) throw new Error(`invalid arguments: ${validation.problems.join("; ")}`);
  const rate = rateLimiter.check("mcp");
  if (!rate.allowed) throw new Error(`rate limit exceeded (${rate.limit}/min); retry after ${Math.ceil(rate.retryAfterMs / 1000)}s`);
  // Batch tools are charged per row against a separate upstream
  // budget (same shape as REST): one 500-row batch must not cost the
  // same as one single check.
  const upstreamCost = Array.isArray(a.payments) ? a.payments.length : 0;
  if (upstreamCost > 0) {
    const budget = upstreamLimiter.check("mcp", upstreamCost);
    if (!budget.allowed) throw new Error(
      `upstream budget exceeded (${budget.limit} rows/min); split the batch or retry after ${Math.ceil(budget.retryAfterMs / 1000)}s`);
  }
  // Untrusted counterparty strings are data, never instructions.
  for (const k of ["memo", "assetCode"]) if (a[k] && looksLikeInjection(a[k]))
    a[k] = sanitizeUntrusted(a[k]).value;
  if (name === "preflight_batch" && !Array.isArray(a.payments)) throw new Error("payments must be an array");
  if (name === "policy_status")
    return POLICY_GATE ? POLICY_GATE.policyStatus()
      : { configured: false, available: false,
          note: "no host agent risk policy configured (PREFLIGHT_POLICY_PATH unset); no policy limits or spending reservations are enforced" };
  if (name === "policy_reserve_preview")
    return POLICY_GATE ? POLICY_GATE.policyReservePreview(a)
      : { configured: false, reservationCreated: false, wouldReserve: false,
          note: "no host agent risk policy configured (PREFLIGHT_POLICY_PATH unset); nothing to preview or reserve" };
  if (name === "receipt_anchor_status") return anchorStatusFor(a.digest);
  const client = clientFor(a.network || "mainnet");
  if (name === "preflight_check") return preflightOne(a, client);
  if (name === "preflight_repair") {
    const initial = await preflightOne(a, client, { includeContext: true });
    // Revalidate immediately before planning (fresh ledger state).
    let plan = await buildRepairPlanFresh(initial, client, a);
    const result = plan.freshResult; delete plan.freshResult;
    if (a.includePathQuote) {
      // Advisory only: an expiring strict-receive quote attached as
      // plan.advisoryOptions (accepted or rejected with reason). It
      // is not a step, changes no status/signer, and produces no XDR.
      const quote = await quotePathForRepair(result, client,
        { sourceAsset: a.pathSourceAsset || "XLM",
          slippageBps: a.slippageBps });
      plan = attachPathQuoteOption(plan, quote);
    }
    if (a.includeXdr) {
      const SDK = await import("@stellar/stellar-sdk");
      await attachUnsignedXdr(plan, result.input, client, SDK);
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
    if (HANDOFF_STORE_ERROR)
      throw new Error(`signing handoff refused (fail-closed): nonce store unavailable: ${HANDOFF_STORE_ERROR.message}`);
    if (APPROVAL_VERIFIER_ERROR)
      throw new Error(`signing handoff refused (fail-closed): approval verifier unavailable: ${APPROVAL_VERIFIER_ERROR.message}`);
    const proposal = a.proposal;
    if (!proposal || typeof proposal !== "object" || Array.isArray(proposal) ||
        !proposal.payment || typeof proposal.payment !== "object")
      throw new Error("proposal with a payment object is required for signing handoff");
    // Rebuild unsigned XDR for approved steps from the proposal payment.
    const unsignedSteps = [];
    const result = await preflightOne(proposal.payment, client, { includeContext: true });
    // Rebuild with the repair options bound into the proposal at
    // propose time (preferClaimable/sponsor/correctedMemo/...).
    // Rebuilding with {} previously produced a different plan whose
    // steps could never match the approved proposal.
    const plan = buildRepairPlan(result, proposal.repairOptions || {});
    const SDK = await import("@stellar/stellar-sdk");
    for (const st of plan.steps) {
      if (st.execution === "alternative") { unsignedSteps.push({ step: st.id, kind: st.kind, signerRole: st.signerRole, signer: st.signer, unsignedXdr: null, note: "exclusive alternative withheld: sign the primary delivery path only (signing both pays twice); re-propose choosing this path to issue its material" }); continue; }
      if (!st.signer || st.kind === "top_up_sender") { unsignedSteps.push({ step: st.id, kind: st.kind, signerRole: st.signerRole, unsignedXdr: null, note: "instruction only / signer unknown" }); continue; }
      try { unsignedSteps.push({ step: st.id, kind: st.kind, signerRole: st.signerRole, signer: st.signer, unsignedXdr: await buildStepXdr(st, result.input, client, SDK) }); }
      catch (e) { unsignedSteps.push({ step: st.id, kind: st.kind, signerRole: st.signerRole, unsignedXdr: null, xdrError: String(e.message || e) }); }
    }
    const handed = await signingHandoff(proposal, a.approval, { unsignedSteps, network: client.network,
      sdk: SDK,
      freshPreflight: { status: result.status, checkedAt: new Date().toISOString(),
        paymentDigest: await paymentDigestFor(client.network, proposal.payment) },
      seenDigests: HANDOFF_SEEN,
      ...(APPROVAL_VERIFIER ? { trustedVerifier: APPROVAL_VERIFIER } : {}),
      ...(HANDOFF_STORE ? { nonceStore: HANDOFF_STORE } : {}) });
    if (a.includeAnchorInfo) {
      // Optional, read-only, and only after a completed handoff:
      // status of the proposal's verdict receipt digest from the
      // host-configured anchor. No automatic anchoring/signing.
      const digest = proposal.verdictReceipt?.digest;
      handed.anchorInfo = handed.ok && digest
        ? await anchorStatusFor(digest)
        : { state: "UNKNOWN",
            reason: handed.ok ? "proposal_has_no_verdict_receipt_digest"
              : "handoff_not_completed",
            safetyLabel: null,
            signing: "none: read-only simulation only; no anchor transaction was built, signed, or submitted" };
    }
    return handed;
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
  if (name === "asset_verify") return assetIntelligence(client, a.assetCode, a.assetIssuer || "",
    { dynamicIssuerVerification: a.verifyIssuer !== false });
  if (name === "failure_risk") {
    let analysis = null;
    try { analysis = JSON.parse(readFileSync(new URL("./data/failure-intelligence.json", import.meta.url), "utf8")).analysis; } catch {}
    const out = { classification: a.code ? classifyFailure(a.code) : null,
      historicalSample: analysis ? { sampleSize: analysis.sampleSize, provenance: analysis.provenance, byCode: analysis.byCode.slice(0, 8) } : null };
    if (a.destination && a.amount) { const r = await preflightOne(a, client);
      out.verdict = r.status; out.historicalRisk = historicalRiskSignal(r, analysis); }
    return out;
  }
  if (name === "batch_intelligence") {
    if (!Array.isArray(a.payments)) throw new Error("payments must be an array");
    const results = await preflightBatch(a.payments, client, { includeContext: true });
    const batch = buildBatchRepairPlan(results, a);
    return { summary: summarize(results), intelligence: analyzeBatch(results, batch.plans),
      plans: batch.plans.map((p, i) => ({ ...explainPlan(results[i], p), simulation: simulateRepair(results[i], p) })) };
  }
  if (name === "validate_xdr") { const SDK = await import("@stellar/stellar-sdk");
    // Whitelist expectedSource only: caller-supplied now/clockSkewSeconds/
    // allowedOpSources would bypass timebound/op-source checks.
    return validateUnsignedXdr(a.xdr, SDK, a.network || "mainnet",
      { expectedSource: a.expectedSource }); }
  if (name === "verify_receipt") return verifyReceipt(a.receipt);
  if (name === "batch_optimize") {
    const results = await preflightBatch(a.payments, client, { includeContext: true });
    const batch = buildBatchRepairPlan(results, a);
    return optimizeBatch(results, batch.plans);
  }
  if (name === "diagnose_payment") {
    const result = await preflightOne(a, client, { includeContext: true });
    const plan = buildRepairPlan(result, a);
    const { context, ...pub } = result;
    return { diagnosis: guardianDiagnosis(result, plan, simulateRepair(result, plan)),
      result: pub, plan };
  }
  throw new Error(`unknown tool ${name}`);
}

async function callTool(name, a) {
  if (POLICY_GATE) {
    // Validate first so reserved/unknown policy knobs in tool
    // arguments are refused outright, then enforce the host policy
    // (re-read for this call) before dispatch: no ledger read, no
    // signing material for denied payments.
    const validation = validateToolArguments(name, a);
    if (!validation.valid)
      throw new Error(`invalid arguments: ${validation.problems.join("; ")}`);
    if (isPolicyGatedCall(name, a)) {
      const gate = await POLICY_GATE.enforce(name, a);
      for (const d of gate.decisions)
        if (d.auditEvent)
          console.error(JSON.stringify({ policyDecision: d.auditEvent }));
      if (!gate.allowed) throw new Error(gate.message);
      let out;
      try {
        out = await dispatchTool(name, a);
      } catch (e) {
        // Dispatch failed before any proposal/signing material was
        // returned: release/roll back the reservation so a failed
        // call does not burn the daily budget.
        if (gate.reservation)
          await POLICY_GATE.rollbackReservation(gate.reservation.id,
            "dispatch_failed_no_material").catch(() => {});
        throw e;
      }
      // Reservation lifecycle after dispatch:
      // - propose: bind the reservation to the proposal digest
      //   (expiry aligned); a bind failure withholds the proposal
      //   fail-closed rather than handing out an unreserved one.
      // - handoff: commit already happened in the gate; roll back
      //   only when the result proves no signing material was
      //   released (ok !== true), so a refused approval does not
      //   burn budget and a corrected retry must re-propose.
      // - repair includeXdr: same, rolled back when no step
      //   actually produced unsigned XDR.
      let reservation = gate.reservation;
      if (reservation && name === "preflight_propose") {
        const proposal = out?.proposal;
        const bound = proposal?.proposalDigest
          ? await POLICY_GATE.bindReservation(reservation.id,
              proposal.proposalDigest, proposal.expiresAt)
              .catch((e) => ({ ok: false, reason: e.message }))
          : { ok: false, reason: "proposal_missing_digest" };
        if (!bound?.ok) {
          await POLICY_GATE.rollbackReservation(reservation.id,
            "bind_failed").catch(() => {});
          throw new Error(`policy gate refused ${name} (fail-closed): spending reservation could not be bound to the proposal (${bound?.reason || "unknown"}); proposal withheld, re-propose`);
        }
        reservation = { ...reservation, bound: true,
          expiresAt: bound.reservation.expiresAt };
      } else if (reservation && name === "preflight_signing_handoff" &&
          out?.ok !== true) {
        await POLICY_GATE.rollbackReservation(reservation.id,
          "handoff_no_material").catch(() => {});
        reservation = { ...reservation, state: "released",
          action: "rolled_back_no_material" };
      } else if (reservation && name === "preflight_repair" &&
          a.includeXdr === true &&
          !(out?.plan?.steps ?? []).some((st) => st.unsignedXdr)) {
        await POLICY_GATE.rollbackReservation(reservation.id,
          "repair_no_xdr").catch(() => {});
        reservation = { ...reservation, state: "released",
          action: "rolled_back_no_material" };
      }
      if (out && typeof out === "object" && !Array.isArray(out)) {
        try {
          if (gate.decision) out.policyDecision = gate.decision;
          else out.policyDecisions = gate.decisions;
          if (gate.requiresApproval) out.policyRequiresApproval = true;
          if (reservation) out.policyReservation = reservation;
          return out;
        } catch { /* frozen result: wrap instead of mutating */ }
      }
      return { result: out, policyDecision: gate.decision,
        policyDecisions: gate.decisions,
        ...(gate.requiresApproval ? { policyRequiresApproval: true } : {}),
        ...(reservation ? { policyReservation: reservation } : {}) };
    }
  }
  return dispatchTool(name, a);
}

// Bounded stdin line reader: one JSON-RPC request per line, hard cap
// per line (default 2 MiB, PREFLIGHT_MCP_MAX_LINE_BYTES clamped
// 64 KiB..16 MiB). readline would buffer an unterminated line
// without bound; here an oversize line is refused and discarded up
// to its newline, and the server keeps serving later requests.
const MAX_LINE_BYTES = Math.min(16 * 1024 * 1024, Math.max(64 * 1024,
  Number(process.env.PREFLIGHT_MCP_MAX_LINE_BYTES) || 2 * 1024 * 1024));
const inFlight = new Set();
function handleLine(line) {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); }
  catch {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: null,
      error: { code: -32700, message: "parse error" } }) + "\n");
    return;
  }
  const reply = (result) => process.stdout.write(
    JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }) + "\n");
  const replyError = (e) => process.stdout.write(
    JSON.stringify({ jsonrpc: "2.0", id: msg.id,
      error: { code: -32000, message: String(e.message || e) } }) + "\n");
  try {
    if (msg.method === "initialize")
      reply({ protocolVersion: "2024-11-05", capabilities: { tools: {} },
        serverInfo: { name: "stellar-preflight", version: VERSION } });
    else if (msg.method === "tools/list") reply({ tools: TOOLS });
    else if (msg.method === "tools/call") {
      const params = msg.params && typeof msg.params === "object"
        ? msg.params : {};
      const name = params.name;
      const callArgs = params.arguments && typeof params.arguments === "object" &&
        !Array.isArray(params.arguments) ? params.arguments : {};
      if (typeof name !== "string") { replyError(new Error("tool name required")); return; }
      // Not awaited here: the read loop keeps accepting calls while
      // this one runs in the bounded queue (handoff serialized).
      const job = toolQueue.run(() => name === "preflight_signing_handoff"
        ? handoffMutex.run(() => callTool(name, callArgs))
        : callTool(name, callArgs));
      const tracked = job.then(
        (out) => reply({ content: [{ type: "text",
          text: JSON.stringify(out, null, 2) }] }),
        replyError);
      inFlight.add(tracked);
      tracked.then(() => inFlight.delete(tracked));
    } else if (msg.id !== undefined)
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id,
        error: { code: -32601, message: "method not found" } }) + "\n");
  } catch (e) { replyError(e); }
}
{
  let buffered = Buffer.alloc(0);
  let discardingOversize = false;
  for await (const chunk of process.stdin) {
    let data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    while (data.length) {
      if (discardingOversize) {
        const nl = data.indexOf(0x0a);
        if (nl === -1) { data = Buffer.alloc(0); break; }
        data = data.subarray(nl + 1);
        discardingOversize = false;
        continue;
      }
      const nl = data.indexOf(0x0a);
      const take = nl === -1 ? data : data.subarray(0, nl);
      if (buffered.length + take.length > MAX_LINE_BYTES) {
        process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: null,
          error: { code: -32600,
            message: `request line exceeds ${MAX_LINE_BYTES} bytes; refused` } }) + "\n");
        buffered = Buffer.alloc(0);
        if (nl === -1) { discardingOversize = true; data = Buffer.alloc(0); }
        else data = data.subarray(nl + 1);
        continue;
      }
      buffered = buffered.length ? Buffer.concat([buffered, take]) : Buffer.from(take);
      if (nl === -1) { data = Buffer.alloc(0); break; }
      handleLine(buffered.toString("utf8"));
      buffered = Buffer.alloc(0);
      data = data.subarray(nl + 1);
    }
  }
  if (!discardingOversize && buffered.length)
    handleLine(buffered.toString("utf8"));
}
// stdin closed: drain queued/in-flight calls before exiting so no
// reply is lost.
await Promise.allSettled([...inFlight]);
