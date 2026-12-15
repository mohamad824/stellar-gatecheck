// Batch Payment Optimizer (P1): pure analysis over preflight results +
// repair plans. No network, no keys, never signs. Reuses analyzeBatch
// ordering/dependencies and simulateRepair; adds duplicate groups,
// aggregate sender/destination totals vs capacity, fee + reserve totals,
// signer grouping, per-party actions, and JSON/CSV/manifest export.
import { toStroops, fmtStroops, summarize } from "./core.js";
import { analyzeBatch, responsibleParty, repairability } from "./intelligence.js";
import { simulateRepair } from "./repair-simulation.js";

const assetKey = (i) => `${i.assetCode || "XLM"}|${i.assetIssuer || ""}`;
const csvCell = (x) => `"${String(x ?? "").replace(/"/g, '""')}"`;

export function duplicateGroups(results) {
  const seen = new Map();
  results.forEach((r, idx) => {
    const i = r.input || {}, amt = toStroops(i.amount);
    if (amt === null) return;
    const k = [(i.source || "").trim(), (i.destination || "").trim(), String(amt),
      assetKey(i), (i.memo || "").trim()].join("|");
    if (!seen.has(k)) seen.set(k, []);
    seen.get(k).push(idx + 1);
  });
  return [...seen.entries()].filter(([, rows]) => rows.length > 1)
    .map(([key, rows]) => ({ key, rows, copies: rows.length,
      warning: "Stellar has no payment idempotency: every copy can succeed on-chain." }));
}

// Aggregate totals per sender+asset and destination+asset. Capacity is
// read from verdict context when present; unknown capacity stays null
// (never assumed) and headroom is then null too.
export function aggregateTotals(results) {
  const bySender = new Map(), byDest = new Map();
  const add = (map, account, i, row, capacity) => {
    if (!account) return;
    const k = `${account}|${assetKey(i)}`;
    if (!map.has(k)) map.set(k, { account, assetCode: i.assetCode || "XLM",
      assetIssuer: i.assetIssuer || "", rows: [], totalStroops: 0n, capacityStroops: capacity });
    const g = map.get(k);
    g.rows.push(row); g.totalStroops += toStroops(i.amount) ?? 0n;
    if (g.capacityStroops === null && capacity !== null) g.capacityStroops = capacity;
  };
  results.forEach((r, idx) => {
    const i = r.input || {}, ctx = r.context || {};
    const native = (i.assetCode || "XLM") === "XLM" && !i.assetIssuer;
    let senderCap = null, destCap = null;
    if (ctx.sourceAccount) {
      const b = native ? ctx.sourceAccount.balances.find((x) => x.asset_type === "native")
        : ctx.sourceAccount.balances.find((x) => x.asset_code === i.assetCode && x.asset_issuer === i.assetIssuer);
      if (b) senderCap = native
        ? (ctx.baseReserveStroops != null
          ? (toStroops(b.balance) ?? 0n) - BigInt(2 + (ctx.sourceAccount.subentry_count || 0)
              + (ctx.sourceAccount.num_sponsoring || 0) - (ctx.sourceAccount.num_sponsored || 0))
              * BigInt(ctx.baseReserveStroops) - (toStroops(b.selling_liabilities || "0") ?? 0n)
          : null)
        : (toStroops(b.balance) ?? 0n) - (toStroops(b.selling_liabilities || "0") ?? 0n);
    }
    if (!native && ctx.account) {
      const tl = ctx.account.balances.find((x) => x.asset_code === i.assetCode && x.asset_issuer === i.assetIssuer);
      if (tl) destCap = (toStroops(tl.limit) ?? 0n) - (toStroops(tl.balance) ?? 0n)
        - (toStroops(tl.buying_liabilities || "0") ?? 0n);
    }
    add(bySender, (i.source || "").trim(), i, idx + 1, senderCap);
    add(byDest, (i.destination || "").trim(), i, idx + 1, destCap);
  });
  const shape = (map) => [...map.values()].map((g) => ({
    account: g.account, assetCode: g.assetCode, assetIssuer: g.assetIssuer, rows: g.rows,
    total: fmtStroops(g.totalStroops), totalStroops: String(g.totalStroops),
    capacity: g.capacityStroops === null ? null : fmtStroops(g.capacityStroops),
    headroom: g.capacityStroops === null ? null : fmtStroops(g.capacityStroops - g.totalStroops),
    fitsAggregate: g.capacityStroops === null ? null : g.totalStroops <= g.capacityStroops,
  }));
  return { bySenderAsset: shape(bySender), byDestinationAsset: shape(byDest) };
}

export function optimizeBatch(results, plans = [], opts = {}) {
  const analysis = analyzeBatch(results, plans);
  const aggregates = aggregateTotals(results);
  // Fee total: per-row fee estimate (mode) when the provider supplied one.
  let feeStroops = 0n, feeRows = 0;
  for (const r of results) {
    const m = r.feeEstimate && (r.feeEstimate.modeStroops ?? r.feeEstimate.mode);
    const v = m != null ? BigInt(Math.round(Number(m))) : toStroops(r.feeEstimate?.modeXlm);
    if (v !== null && v !== undefined) { feeStroops += v; feeRows++; }
  }
  // Reserve locked by deduped repair steps + signer grouping.
  const signerGroups = {}; let reserveStroops = 0n, reserveUnknown = 0;
  const seenStep = new Set();
  plans.forEach((p, i) => (p?.steps || []).forEach((s) => {
    const key = s.idempotencyKey || `${i}:${s.kind}:${s.signer || ""}`;
    if (seenStep.has(key)) return; seenStep.add(key);
    const role = s.signerRole || "unknown";
    (signerGroups[role] ||= { signerRole: role, signers: new Set(), steps: [] });
    if (s.signer) signerGroups[role].signers.add(s.signer);
    signerGroups[role].steps.push({ row: i + 1, kind: s.kind, signer: s.signer || null,
      reserveLockedXlm: s.reserveLockedXlm ?? null, idempotencyKey: s.idempotencyKey || null });
    const rv = toStroops(s.reserveLockedXlm);
    if (rv === null) reserveUnknown++; else reserveStroops += rv;
  }));
  // Per-row simulation + actions split by responsible party.
  const rows = results.map((r, i) => {
    const plan = plans[i] || null;
    const sim = plan ? simulateRepair(r, plan) : { simulated: false, reason: "no repair plan" };
    const actions = { sender: [], recipient: [], issuer: [], operator: [], infrastructure: [], unknown: [] };
    for (const f of r.findings || []) {
      if (f.severity === "info") continue;
      const party = responsibleParty(f.code);
      (actions[party] || actions.unknown).push({ code: f.code, fix: f.fix });
    }
    for (const s of plan?.steps || [])
      (actions[s.signerRole] || actions.unknown).push({ code: `repair:${s.kind}`, fix: s.title });
    return { row: i + 1, status: r.status, input: r.input,
      repairability: repairability(r, plan).class,
      predictedWithoutRepair: r.status === "GO" ? "expected_success_at_checked_ledger"
        : r.status === "WILL_FAIL" ? "expected_failure" : r.status === "RISKY"
        ? "may_succeed_with_flagged_hazard" : "unknown_retry",
      simulationAfterRepair: sim, actionsByParty: actions,
      provenance: r.provenance ? { ledgerSequence: r.provenance.ledgerSequence,
        checkedAt: r.provenance.checkedAt, freshness: r.provenance.freshness || null } : null };
  });
  return {
    schema: "stellar-preflight/batch-optimizer@1",
    generatedAt: new Date().toISOString(),
    summary: summarize(results),
    duplicates: duplicateGroups(results),
    aggregates,
    fees: { rowsWithEstimate: feeRows, rowsTotal: results.length,
      totalModeFeeStroops: feeRows ? String(feeStroops) : null,
      totalModeFeeXlm: feeRows ? fmtStroops(feeStroops) : null,
      note: "Sum of per-row mode fee estimates at check time; actual inclusion fee can differ. Null when no estimate was read." },
    reserves: { uniqueRepairSteps: seenStep.size,
      totalReserveLockedXlm: reserveUnknown ? null : fmtStroops(reserveStroops),
      stepsWithUnknownReserve: reserveUnknown,
      note: "Reserve locked by deduped repair steps (trustlines/claimable/sponsorship). Null total if any step reserve was unreadable." },
    signerGroups: Object.values(signerGroups).map((g) => ({ signerRole: g.signerRole,
      signers: [...g.signers], stepCount: g.steps.length, steps: g.steps })),
    ordering: analysis.ordering,
    dependencies: analysis.dependencies,
    valueAtRisk: analysis.valueAtRisk,
    rows,
    limitations: ["Simulation applies promised repair effects locally; it is not on-chain proof.",
      "Ordering does not change aggregate capacity; re-pre-flight after repairs confirm and immediately before signing."],
  };
}

export function batchOptimizerCsv(opt) {
  const head = ["row", "status", "repairability", "predicted_without_repair",
    "simulated_after_repair", "destination", "amount", "asset_code", "asset_issuer",
    "source", "ledger_sequence", "checked_at"];
  const lines = [head.join(",")];
  for (const r of opt.rows) lines.push([r.row, r.status, r.repairability,
    r.predictedWithoutRepair, r.simulationAfterRepair?.afterStatus || "",
    r.input?.destination || "", r.input?.amount ?? "", r.input?.assetCode || "XLM",
    r.input?.assetIssuer || "", r.input?.source || "",
    r.provenance?.ledgerSequence ?? "", r.provenance?.checkedAt || ""].map(csvCell).join(","));
  return lines.join("\n") + "\n";
}
export function batchManifest(opt) {
  return { schema: "stellar-preflight/batch-manifest@1", generatedAt: opt.generatedAt,
    summary: opt.summary, ordering: opt.ordering.recommendedOrder,
    duplicates: opt.duplicates, fees: opt.fees, reserves: opt.reserves,
    signerGroups: opt.signerGroups.map(({ steps, ...g }) => g),
    aggregates: opt.aggregates,
    rows: opt.rows.map((r) => ({ row: r.row, status: r.status,
      repairability: r.repairability, destination: r.input?.destination || null,
      amount: r.input?.amount ?? null, assetCode: r.input?.assetCode || "XLM",
      assetIssuer: r.input?.assetIssuer || "", source: r.input?.source || "",
      ledgerSequence: r.provenance?.ledgerSequence ?? null })) };
}
