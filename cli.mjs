#!/usr/bin/env node
// Stellar Gatecheck CLI. One command judges can run:
//   node cli.mjs check <destination> <amount> [CODE:ISSUER] [--memo TEXT] [--from G...] [--testnet]
//   node cli.mjs batch payments.csv [--testnet] [--json]
//   node cli.mjs audit-claimable <G...> [--role sponsor|claimant] [--limit N] [--xdr] [--json] [--testnet]
//   node cli.mjs demo
import { readFileSync } from "node:fs";
import { HorizonClient, gatecheckOne, gatecheckBatch, parseCsv, summarize, sep7PayLink, KNOWN_ISSUERS } from "./src/core.js";
import { buildRepairPlan, buildRepairPlanFresh, buildBatchRepairPlan, repairManifestCsv, repairReceipt } from "./src/repair.js";
import { attachUnsignedXdr } from "./src/xdr.js";
import { VERSION } from "./src/version.js";
import { auditClaimable, buildReclaimPlan, buildReclaimXdr } from "./src/claimable.js";

const args = process.argv.slice(2);
if (args[0] === "--version" || args[0] === "version") { console.log(VERSION); process.exit(0); }
const testnet = args.includes("--testnet");
const json = args.includes("--json");
const client = new HorizonClient(testnet ? "testnet" : "mainnet");

function print(results) {
  if (json) { console.log(JSON.stringify({ summary: summarize(results), results }, null, 2)); return; }
  for (const r of results) {
    const i = r.input;
    console.log(`\n${r.status}  ${i.amount} ${i.assetCode} -> ${i.destination}`);
    for (const f of r.findings) console.log(`  [${f.severity}] ${f.code}: ${f.message}\n         fix: ${f.fix}\n         source: ${f.source} @ ${f.checkedAt}`);
    if (r.feeEstimate) console.log(`  fee estimate: mode ${r.feeEstimate.modeXlm} XLM, p90 ${r.feeEstimate.p90Xlm} XLM (${r.feeEstimate.source})`);
    if (r.provenance) console.log(`  provenance: ledger ${r.provenance.ledgerSequence ?? "n/a (local)"} closed ${r.provenance.ledgerClosedAt ?? "-"} · checked ${r.provenance.checkedAt} · source ${r.provenance.source}\n  validity: re-check after ${r.provenance.validity.recommendedRecheckAfterSeconds}s — ${r.provenance.validity.warning}`);
    if (r.receipt) console.log(`  receipt: sha256:${r.receipt.digest}`);
    if (r.status === "GO") console.log(`  SEP-7: ${sep7PayLink(i)}`);
  }
  const s = summarize(results);
  console.log(`\nSummary: ${s.total} checked, ${s.GO} GO, ${s.RISKY} RISKY, ${s.WILL_FAIL} WILL_FAIL, ${s.ERROR} ERROR`);
}

const repairOpts = () => ({ sponsor: opt("--sponsor"), correctedMemo: opt("--corrected-memo"), muxedDestination: opt("--muxed"), preferClaimable: args.includes("--claimable"), claimableWindowDays: Number(opt("--claimable-days")) || 30, maxLimit: args.includes("--max-limit") });
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] || "" : ""; };
async function printPlan(result, plan) {
  console.log(`\nRepair plan: ${plan.status} — ${plan.note}`);
  for (const b of plan.blockers) console.log(`  BLOCKER: ${b}`);
  for (const [j, st] of plan.steps.entries()) {
    console.log(`  ${j + 1}. [${st.signerRole}] ${st.title}\n     ${st.detail}`);
    if (st.warning) console.log(`     warning: ${st.warning}`);
    // XDR material is attached before output (attachUnsignedXdr) so
    // text and --json present exactly the same unsigned XDR.
    if (st.unsignedXdr) console.log(`     unsigned XDR: ${st.unsignedXdr}`);
    else if (st.xdrWithheld)
      console.log("     unsigned XDR withheld: exclusive alternative step (sign instead of the primary payment, never in addition; re-run choosing this path to issue its material)");
    else if (st.xdrError) console.log(`     XDR unavailable: ${st.xdrError}`);
  }
  if (plan.executionNote) console.log(`  ${plan.executionNote}`);
  if (plan.recommendation) {
    console.log(`  Recommended repair: ${plan.recommendation.title}`);
    console.log(`     why: ${plan.recommendation.why}`);
    console.log(`     caution: ${plan.recommendation.caution}`);
  }
  if (plan.rankedOptions?.length) {
    console.log("  Ranked repair options:");
    for (const o of plan.rankedOptions)
      console.log(`    ${o.rank}. [${o.kind}] ${o.title} — score ${o.score}, risk ${o.riskScore}, ${o.stepCount} step(s), ${o.externalSigners} external signer(s)${o.signerRoles.length ? `, signers: ${o.signerRoles.join(", ")}` : ""}, fee ${o.estimatedFeeStroops} stroops, reserve ${o.reserveLockedXlm === null ? "unknown" : o.reserveLockedXlm.toFixed(7) + " XLM"}${o.recommended ? " (recommended)" : ""}`);
  }
  for (const o of plan.advisoryOptions || []) {
    const q = o.quote || {};
    console.log(`  advisory option [${o.kind}] accepted=${o.accepted}${o.rejectionReason ? ` (${o.rejectionReason})` : ""}: ${o.label}`);
    if (q.state === "QUOTED")
      console.log(`     ${q.mode} spend ${q.sourceAmount} ${q.sourceAsset.code} -> receive ${q.destinationAmount} ${q.destinationAsset.code}; bound ${q.bound.kind}=${q.bound.amount} (slippage ${q.bound.slippageBps}bps); path ${q.path.map((h) => h.code).join(" -> ") || "(direct)"}; quoted ${q.quotedAt} expires ${q.expiresAt} @ ledger ${q.provenance?.ledgerSequence}`);
    else console.log(`     quote UNKNOWN (${q.reason || "missing"}): no advisory route claimed`);
  }
  console.log(`  plan receipt: sha256:${(await repairReceipt(plan, client.network)).digest}`);
}
const cmd = args[0];
if (cmd === "check") {
  // Asset is optional: a flag in its position (e.g. --testnet with no
  // asset) is a flag, never an asset code.
  const [, destination, amount] = args;
  const asset = args[3] && !args[3].startsWith("--") ? args[3] : undefined;
  if (!destination || !amount) { console.error("usage: node cli.mjs check <destination> <amount> [CODE:ISSUER] [--memo TEXT] [--from G...] [--testnet]"); process.exit(2); }
  const memoIdx = args.indexOf("--memo"); const fromIdx = args.indexOf("--from");
  const [assetCode, assetIssuer] = asset ? asset.split(":") : ["XLM", ""];
  try {
    const results = [await gatecheckOne({ destination, amount, assetCode, assetIssuer: assetIssuer || "", memo: memoIdx >= 0 ? args[memoIdx + 1] || "" : "", source: fromIdx >= 0 ? args[fromIdx + 1] || "" : "" }, client, { includeContext: true })];
    const { context, ...pub } = results[0];
    // --xdr asks for signing material, which only exists on a repair
    // plan; it implies --repair instead of being silently dropped.
    if (args.includes("--repair") || args.includes("--xdr")) {
      // Revalidate against fresh ledger state immediately before planning.
      let plan = await buildRepairPlanFresh(results[0], client, repairOpts());
      const { freshResult } = plan;
      if (opt("--path-from-asset")) {
        const { quotePathForRepair, attachPathQuoteOption } =
          await import("./src/path-quote.js");
        const quote = await quotePathForRepair(freshResult, client,
          { sourceAsset: opt("--path-from-asset"),
            slippageBps: opt("--slippage-bps")
              ? Number(opt("--slippage-bps")) : undefined });
        plan = attachPathQuoteOption(plan, quote);
      }
      if (args.includes("--xdr")) {
        const SDK = await import("@stellar/stellar-sdk");
        await attachUnsignedXdr(plan, freshResult.input, client, SDK);
      }
      const { freshResult: _fr, ...planPub } = plan;
      if (json) console.log(JSON.stringify({ result: pub, plan: planPub, planReceipt: await repairReceipt(plan, client.network) }, null, 2));
      else { print([pub]); await printPlan(freshResult, plan); }
    } else if (opt("--explain")) { const { explainVerdict } = await import("./src/intelligence.js");
      const ex = explainVerdict(pub, { lang: opt("--explain") });
      if (json) console.log(JSON.stringify({ result: pub, explanation: ex }, null, 2));
      else { print([pub]); console.log(`\n${ex.headline}`); for (const par of ex.paragraphs) console.log(`  ${par}`); console.log(`  next: ${ex.nextAction}`); }
    } else print([pub]);
    process.exitCode = results[0].status === "GO" || results[0].status === "RISKY" ? 0 : 1;
  } catch (e) {
    console.error(`ERROR: ${e.message} — no verdict reached; do not send on this result.`);
    process.exitCode = 1;
  }
} else if (cmd === "batch") {
  if (!args[1]) { console.error("usage: node cli.mjs batch payments.csv [--testnet] [--json]"); process.exit(2); }
  let inputs;
  try { inputs = parseCsv(readFileSync(args[1], "utf8")); }
  catch (e) { console.error(`ERROR: cannot read ${args[1]}: ${e.message}`); process.exit(2); }
  if (!inputs.length) { console.error("ERROR: no payment rows parsed from CSV."); process.exit(2); }
  const results = await gatecheckBatch(inputs, client, { includeContext: true, onProgress: (d, t) => process.stderr.write(`\rchecked ${d}/${t}`) });
  process.stderr.write("\n");
  if (args.includes("--repair") || args.includes("--xdr")) {
    const batch = buildBatchRepairPlan(results, repairOpts());
    if (args.includes("--xdr")) {
      const SDK = await import("@stellar/stellar-sdk");
      for (const plan of batch.plans)
        await attachUnsignedXdr(plan, plan.input, client, SDK);
    }
    if (opt("--manifest")) { const { writeFileSync } = await import("node:fs"); writeFileSync(opt("--manifest"), opt("--manifest").endsWith(".csv") ? repairManifestCsv(batch) : JSON.stringify(batch, null, 2)); console.error(`manifest written: ${opt("--manifest")}`); }
    if (json) console.log(JSON.stringify({ summary: summarize(results), repair: batch }, null, 2));
    else { print(results.map(({ context, ...r }) => r)); console.log(`\nBatch repair: ${batch.summary}`); for (const [role, steps] of Object.entries(batch.groupedBySigner)) { console.log(`  ${role}: ${steps.length} unique steps`); for (const st of steps) { if (st.unsignedXdr) console.log(`    [${st.kind}] unsigned XDR: ${st.unsignedXdr}`); else if (st.xdrError) console.log(`    [${st.kind}] XDR unavailable: ${st.xdrError}`); } } }
  } else print(results.map(({ context, ...r }) => r));
  process.exitCode = results.some((r) => r.status === "WILL_FAIL" || r.status === "ERROR") ? 1 : 0;
} else if (cmd === "audit-claimable") {
  const address = args[1];
  if (!address) { console.error("usage: node cli.mjs audit-claimable <G...> [--role sponsor|claimant] [--limit N] [--xdr] [--json] [--testnet]"); process.exit(2); }
  const role = opt("--role") || "sponsor";
  const audit = await auditClaimable(client, { [role]: address, limit: Number(opt("--limit")) || 200 });
  const plan = buildReclaimPlan(audit.rows, address);
  let xdr = null;
  if (args.includes("--xdr") && plan.chunks.length) {
    const SDK = await import("@stellar/stellar-sdk");
    xdr = await buildReclaimXdr(plan.chunks[0], address, client, SDK);
  }
  if (json) console.log(JSON.stringify({ audit, reclaimPlan: plan, reclaimXdr: xdr }, null, 2));
  else {
    console.log(`Claimable audit (${role} ${address}, ${client.network}, ledger ${audit.ledger} @ ${audit.ledgerCloseTime})`);
    for (const r of audit.rows) console.log(`  ${r.class}  ${r.amount} ${r.asset}  reserve ${r.reserveLockedXlm} XLM  id ${r.id.slice(0,12)}…\n    ${r.reasons.join("; ")}`);
    console.log(`Summary: ${JSON.stringify(audit.summary.byClass)} total ${audit.summary.total}, reserve locked ${audit.summary.reserveLockedXlm} XLM, provably dead reserve ${audit.summary.provablyDeadReserveXlm} XLM`);
    console.log(`Reclaimable by ${address} now: ${plan.eligibleCount} balances, ${plan.reserveRecoveredXlm} XLM reserve recovered`);
    if (xdr) console.log(`Unsigned reclaim XDR (chunk 1/${plan.chunks.length}): ${xdr}`);
  }
  process.exitCode = audit.rows.some((r) => r.class === "PROVABLY_DEAD") ? 1 : 0;
} else if (cmd === "demo") {
  // Live mainnet read-only demo rows: known-issuer USDC to its issuer account
  // (trustline exists), a look-alike USDC issuer, and XLM to a known account.
  const usdc = KNOWN_ISSUERS.USDC.issuer;
  const rows = [
    { destination: "GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH", amount: "25", assetCode: "USDC", assetIssuer: usdc, memo: "" },
    { destination: "GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH", amount: "25", assetCode: "USDC", assetIssuer: "GAVU7F5JQFKGWNJXAEML466TBS6J6APVWRWOVN5KWOTPBPMRFJF2NX5Y", memo: "" },
    { destination: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF", amount: "5", assetCode: "XLM", assetIssuer: "", memo: "" },
  ];
  const demoResults = await gatecheckBatch(rows, new HorizonClient("mainnet"));
  print(demoResults);
  process.exitCode = demoResults.some((r) => r.status === "WILL_FAIL" || r.status === "ERROR") ? 1 : 0;
} else if (cmd === "path-quote") {
  // Advisory Horizon path payment quote (strict-receive default:
  // --amount is what the recipient receives; strict-send: --amount
  // is what the sender spends). Exit 0 QUOTED, 1 UNKNOWN, 2 usage.
  const { quotePathPayment } = await import("./src/path-quote.js");
  const fromAsset = opt("--from-asset"), toAsset = opt("--to-asset");
  const amount = opt("--amount");
  const mode = (opt("--mode") || "strict-receive").replace("-", "_");
  if (!fromAsset || !toAsset || !amount ||
      !["strict_receive", "strict_send"].includes(mode)) {
    console.error("usage: node cli.mjs path-quote --from-asset XLM|CODE:ISSUER --to-asset CODE:ISSUER --amount N [--mode strict-receive|strict-send] [--source G...] [--destination G...] [--slippage-bps 50] [--ttl-seconds 30] [--testnet] [--json]");
    process.exit(2);
  }
  const quote = await quotePathPayment(client, {
    mode, sourceAsset: fromAsset, destinationAsset: toAsset,
    sourceAccount: opt("--source") || undefined,
    destinationAccount: opt("--destination") || undefined,
    destinationAmount: mode === "strict_receive" ? amount : undefined,
    sourceAmount: mode === "strict_send" ? amount : undefined,
    slippageBps: opt("--slippage-bps")
      ? Number(opt("--slippage-bps")) : undefined,
  }, { ttlSeconds: opt("--ttl-seconds")
    ? Number(opt("--ttl-seconds")) : undefined });
  if (json) console.log(JSON.stringify(quote, null, 2));
  else if (quote.state === "QUOTED") {
    console.log(`QUOTED (advisory, not an execution guarantee) ${quote.mode}: spend ${quote.sourceAmount} ${quote.sourceAsset.code} -> receive ${quote.destinationAmount} ${quote.destinationAsset.code}`);
    console.log(`  bound: ${quote.bound.kind} = ${quote.bound.amount} (slippage ${quote.bound.slippageBps}bps) — ${quote.bound.meaning}`);
    console.log(`  path: ${quote.path.map((h) => h.code).join(" -> ") || "(direct)"}; alternatives considered ${quote.alternativesConsidered}`);
    console.log(`  quoted ${quote.quotedAt} @ ledger ${quote.provenance.ledgerSequence}, expires ${quote.expiresAt} (${quote.ttlSeconds}s TTL) — re-quote after expiry`);
    for (const p of quote.prerequisites) console.log(`  prerequisite: ${p}`);
  } else console.log(`UNKNOWN (${quote.reason}): no advisory route claimed. ${quote.detail || (quote.problems || []).join("; ")}`);
  process.exitCode = quote.state === "QUOTED" ? 0 : 1;
} else if (cmd === "simulate-savings") {
  const { simulateSavings } = await import("./src/savings.js");
  console.log(JSON.stringify(simulateSavings({ paymentsPerBatch: Number(opt("--payments")) || 100, batchesPerMonth: Number(opt("--batches")) || 4,
    paymentsPerMonth: opt("--monthly-volume") ? Number(opt("--monthly-volume")) : undefined, costPerFailureUsd: opt("--cost-per-failure") ? Number(opt("--cost-per-failure")) : undefined, preset: opt("--preset") || undefined, failureRate: opt("--failure-rate") ? Number(opt("--failure-rate")) : undefined,
    preventionRate: opt("--prevention") ? Number(opt("--prevention")) : undefined,
    retryMinutesPerFailure: opt("--retry-minutes") ? Number(opt("--retry-minutes")) : undefined,
    operatorCostPerHourUsd: opt("--operator-usd") ? Number(opt("--operator-usd")) : undefined }), null, 2));
} else if (cmd === "sdp-gate") {
  const { parseSdpCsv, sdpRowsToPayments, sdpGate, sdpManifestCsv, sdpWorkflowState, sdpMiddlewareDecision, SDP_POLICIES, SDP_DEFAULT_POLICY } = await import("./src/sdp.js");
  const [file, asset] = [args[1], args[2] && !args[2].startsWith("--") ? args[2] : undefined];
  if (!file) { console.error("usage: node cli.mjs sdp-gate disbursement.csv [CODE:ISSUER] [--source G...] [--manifest out.csv] [--testnet]"); process.exit(2); }
  const [assetCode, assetIssuer] = asset ? asset.split(":") : ["XLM", ""];
  // --policy accepts "--policy strict" and "--policy=strict". A bare
  // --policy with no value (or an empty =) must fail closed, never
  // silently degrade to "balanced".
  const policyEq = args.find((a) => a.startsWith("--policy="));
  let policyName = SDP_DEFAULT_POLICY;
  if (policyEq !== undefined) policyName = policyEq.slice("--policy=".length);
  else if (args.includes("--policy")) {
    const v = args[args.indexOf("--policy") + 1];
    if (!v || v.startsWith("--")) { console.error("ERROR: --policy requires a value (strict|balanced|warn_only); failing closed."); process.exit(2); }
    policyName = v;
  }
  if (!SDP_POLICIES[policyName]) { console.error(`ERROR: unknown --policy "${policyName}" (strict|balanced|warn_only); failing closed.`); process.exit(2); }
  const sdpRows = parseSdpCsv(readFileSync(file, "utf8"));
  if (!sdpRows.length) { console.error("ERROR: empty disbursement CSV; failing closed (HOLD_EMPTY_BATCH)."); process.exit(2); }
  const entries = sdpRowsToPayments(sdpRows, { assetCode, assetIssuer: assetIssuer || "", source: opt("--source"), network: testnet ? "testnet" : "mainnet" });
  const payable = entries.filter((e) => e.payment);
  const results = await gatecheckBatch(payable.map((e) => e.payment), client, { includeContext: true });
  let i = 0; const gate = sdpGate(entries, entries.map((e) => e.payment ? results[i++] : null), { ...SDP_POLICIES[policyName], network: testnet ? "testnet" : "mainnet", holdOnNeedsRegistration: args.includes("--hold-unregistered") || SDP_POLICIES[policyName].holdOnNeedsRegistration });
  const repair = buildBatchRepairPlan(results, repairOpts());
  if (opt("--manifest")) { const { writeFileSync } = await import("node:fs"); writeFileSync(opt("--manifest"), sdpManifestCsv(gate)); console.error(`manifest written: ${opt("--manifest")}`); }
  const workflow = sdpWorkflowState(entries, gate,
    Object.fromEntries(Object.entries(repair.groupedBySigner).map(([k, v]) => [k, v.length])),
    policyName);
  const policyDecision = sdpMiddlewareDecision(gate, policyName);
  // Top-level label stays aligned with policyDecision and the gate:
  // APPROVE_TO_SEND only when policy allows AND every row is READY
  // (gate.decision already downgrades NEEDS_REGISTRATION/warning rows
  // to ALLOW_READY_WITH_WARNINGS).
  console.log(JSON.stringify({ decision: policyDecision.action === "HOLD_DO_NOT_CALL_READY" ? "HOLD_DO_NOT_APPROVE_YET"
      : gate.rows.every((r) => r.gate === "READY") ? "APPROVE_TO_SEND"
      : "ALLOW_READY_WITH_WARNINGS",
    policyDecision, summary: gate.summary, rows: gate.rows, payableRows: gate.payableRows, heldRows: gate.heldRows, binding: gate.binding, manifestHash: gate.manifestHash, generatedAt: gate.generatedAt, expiresAt: gate.expiresAt, workflow,
    repairGroupedBySigner: Object.fromEntries(Object.entries(repair.groupedBySigner).map(([k, v]) => [k, v.length])), operatorNote: gate.operatorNote }, null, 2));
  process.exitCode = policyDecision.action.startsWith("HOLD") ? 1 : 0;
} else if (cmd === "asset") {
  const { assetIntelligence } = await import("./src/asset.js");
  const [code, issuer] = (args[1] || "").split(":");
  if (!code) { console.error("usage: node cli.mjs asset CODE:ISSUER [--testnet] [--no-verify-issuer]"); process.exit(2); }
  // Dynamic SEP-1 issuer verification on by default here (local
  // operator surface); --no-verify-issuer skips the stellar.toml
  // fetch to the issuer's home_domain.
  console.log(JSON.stringify(await assetIntelligence(client, code, issuer || "",
    { dynamicIssuerVerification: !args.includes("--no-verify-issuer") }), null, 2));
} else if (cmd === "intelligence") {
  const { analyzeBatch, batchIntelligenceCsv, explainVerdict } = await import("./src/intelligence.js");
  if (!args[1]) { console.error("usage: node cli.mjs intelligence payments.csv [--testnet] [--export-csv f] [--explain en|id]"); process.exit(2); }
  const inputs = parseCsv(readFileSync(args[1], "utf8"));
  const results = await gatecheckBatch(inputs, client, { includeContext: true });
  const batch = buildBatchRepairPlan(results, repairOpts());
  const intelligence = analyzeBatch(results, batch.plans);
  if (opt("--export-csv")) { const { writeFileSync } = await import("node:fs"); writeFileSync(opt("--export-csv"), batchIntelligenceCsv(intelligence)); console.error(`intelligence CSV written: ${opt("--export-csv")}`); }
  const explainLang = opt("--explain");
  console.log(JSON.stringify({ summary: summarize(results), intelligence, repairCounts: batch.counts,
    ...(explainLang ? { explanations: results.map((r) => explainVerdict(r, { lang: explainLang })) } : {}) }, null, 2));
  process.exitCode = results.some((r) => r.status === "WILL_FAIL") ? 1 : 0;
} else if (cmd === "optimize") {
  const { optimizeBatch, batchOptimizerCsv, batchManifest } = await import("./src/batch-optimizer.js");
  if (!args[1]) { console.error("usage: node cli.mjs optimize payments.csv [--testnet] [--export-json out.json] [--export-csv out.csv] [--manifest out.json]"); process.exit(2); }
  const inputs = parseCsv(readFileSync(args[1], "utf8"));
  if (!inputs.length) { console.error("ERROR: no payment rows parsed from CSV."); process.exit(2); }
  const results = await gatecheckBatch(inputs, client, { includeContext: true });
  const batch = buildBatchRepairPlan(results, repairOpts());
  const optResult = optimizeBatch(results, batch.plans);
  const { writeFileSync } = await import("node:fs");
  if (opt("--export-json")) writeFileSync(opt("--export-json"), JSON.stringify(optResult, null, 2));
  if (opt("--export-csv")) writeFileSync(opt("--export-csv"), batchOptimizerCsv(optResult));
  if (opt("--manifest")) writeFileSync(opt("--manifest"), JSON.stringify(batchManifest(optResult), null, 2));
  console.log(JSON.stringify(optResult, null, 2));
  process.exitCode = results.some((r) => r.status === "WILL_FAIL" || r.status === "ERROR") ? 1 : 0;
} else if (cmd === "failures") {
  const data = JSON.parse(readFileSync(new URL("./data/failure-intelligence.json", import.meta.url), "utf8"));
  console.log(JSON.stringify(data.analysis, null, 2));
} else if (cmd === "rest") {
  const { createRestServer } = await import("./src/rest.js");
  const port = Number(args[1] || 8787);
  const host = process.env.HOST || "127.0.0.1";
  try {
    createRestServer({ host, authToken: process.env.GATECHECK_AUTH_TOKEN || null })
      .listen(port, host, () => console.log(`stellar-gatecheck REST on ${host}:${port} (POST /v1/check|repair|batch|asset|failure-classify|validate-xdr|verify-receipt)`));
  } catch (e) { console.error(String(e.message || e)); process.exitCode = 1; }
} else {
  console.log(`Stellar Gatecheck — check a payment before you send it.

  node cli.mjs check <destination> <amount> [CODE:ISSUER] [--memo TEXT] [--from G...] [--testnet] [--repair] [--xdr] [--sponsor G...] [--corrected-memo TEXT] [--muxed M...] [--claimable] [--claimable-days N] [--max-limit] [--path-from-asset XLM|CODE:ISSUER] [--slippage-bps N]
  node cli.mjs path-quote --from-asset XLM|CODE:ISSUER --to-asset CODE:ISSUER --amount N [--mode strict-receive|strict-send] [--source G...] [--destination G...] [--slippage-bps 50] [--ttl-seconds 30] [--testnet] [--json]
  node cli.mjs batch payments.csv [--testnet] [--json] [--repair] [--manifest repair.json|repair.csv]
  node cli.mjs audit-claimable <G...> [--role sponsor|claimant] [--limit N] [--xdr] [--json] [--testnet]
  node cli.mjs demo
  node cli.mjs simulate-savings [--preset measured_sample_floor|sdp_operator_illustrative|new_recipient_batch_illustrative] [--failure-rate 0.05]
  node cli.mjs sdp-gate disbursement.csv [CODE:ISSUER] [--source G...] [--manifest out.csv]
  node cli.mjs asset CODE:ISSUER [--no-verify-issuer] | intelligence payments.csv [--export-csv f] [--explain en|id] | optimize payments.csv [--export-json f] [--export-csv f] [--manifest f] | failures | rest [port]

CSV columns: destination,asset_code,asset_issuer,amount,memo,source (source optional)
No keys, no signing, no custody. Ledger reads are keyless (Horizon provider; Stellar RPC via SDK).`);
  if (cmd && cmd !== "--help" && cmd !== "help") process.exitCode = 2;
}
