// Batch Payment Optimizer (P1): pure analysis over gatecheck results +
// repair plans. No network, no keys, never signs. Reuses analyzeBatch
// ordering/dependencies and simulateRepair; adds duplicate groups,
// aggregate sender/destination totals vs capacity, fee + reserve totals,
// signer grouping, per-party actions, and JSON/CSV/manifest export.
import { toStroops, parseInputAmountStroops, fmtStroops, summarize,
  baseAccountOf } from "./core.js";
import { analyzeBatch, responsibleParty, repairability } from "./intelligence.js";
import { simulateRepair } from "./repair-simulation.js";
import { csvEscape } from "./csv.js";

const assetKey = (i) => `${i.assetCode || "XLM"}|${i.assetIssuer || ""}`;
// Reserve units, same rule as core reserveUnits: 2 + subentries +
// sponsoring - sponsored; ZERO is a fully sponsored account (no own
// reserve, whole balance spendable), negative or malformed counts are
// unknown (null) — never a negative reserve inflating spendable, and
// never string-count arithmetic ("1" once concatenated into 210).
function reserveUnitsOf(acct) {
  if (!acct || typeof acct !== "object") return null;
  let units = 2;
  for (const [field, sign] of [["subentry_count", 1],
      ["num_sponsoring", 1], ["num_sponsored", -1]]) {
    const v = acct[field];
    if (v === undefined) continue; // legacy/mock shape: absent = 0
    if (!Number.isSafeInteger(v) || v < 0) return null;
    units += sign * v;
  }
  return units < 0 ? null : units;
}
// Native spendable from a snapshot, or null when any input to the
// formula is unreadable/malformed (unknown, never coerced to 0).
function nativeSpendableOf(acct, balanceEntry, baseReserveStroops) {
  const units = reserveUnitsOf(acct);
  const balance = balanceEntry ? toStroops(balanceEntry.balance) : null;
  const selling = balanceEntry
    ? toStroops(balanceEntry.selling_liabilities || "0") : null;
  if (units === null || balance === null || selling === null ||
      baseReserveStroops == null ||
      !Number.isSafeInteger(Number(baseReserveStroops)) ||
      Number(baseReserveStroops) <= 0) return null;
  return balance - BigInt(units) * BigInt(baseReserveStroops) - selling;
}

export function duplicateGroups(results) {
  const seen = new Map();
  results.forEach((r, idx) => {
    const i = r.input || {};
    const amt = typeof i.amount === "string"
      ? parseInputAmountStroops(i.amount) : null;
    if (amt === null) return;
    // Same duplicate identity as core flagDuplicatePayments: base
    // source (muxed-source repeat counts), exact destination
    // including muxed id, exact memo.
    const srcBase = typeof i.source === "string" && i.source.trim()
      ? baseAccountOf(i.source.trim()) ?? i.source.trim() : "";
    const k = [srcBase,
      typeof i.destination === "string" ? i.destination.trim() : "",
      String(amt), assetKey(i),
      typeof i.memo === "string" ? i.memo : ""].join("|");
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
    g.rows.push(row); g.totalStroops += parseInputAmountStroops(i.amount) ?? 0n;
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
        ? nativeSpendableOf(ctx.sourceAccount, b, ctx.baseReserveStroops)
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


// ---------------------------------------------------------------------
// P4 sequential batch simulation. Pure analysis over gatecheck results
// (+ optional repair plans for the reserve model); no network, no keys.
//
// Semantics, stated explicitly because they decide the answer:
// - Rows execute in INPUT order (opts.order may name a different
//   execution order as a permutation of 1-based rows). Each row is a
//   separate transaction. Ordering does not change aggregate capacity
//   or the semantics of any row: reordering only changes WHICH row
//   hits an exhausted shared pool first, never the pool total. The
//   optimizer's recommendedOrder is advisory and is NOT applied here;
//   re-run this simulation in the order actually submitted.
// - Shared pools are per account+asset: sender spendable and recipient
//   trustline headroom are consumed sequentially, so a balance/trustline
//   that covers each row alone can still run out mid-batch; later rows
//   then will_fail (capacity provably exceeded) or uncertain (capacity
//   only possibly exceeded). Receiving into an account credits its
//   spendable for later rows where it is the sender, and sending frees
//   its trustline headroom.
// - Pool state is an interval [min,max] per bound. Unknown data (no
//   source, no context, unreadable reserve, conflicting snapshots of
//   the same account across rows) widens the interval instead of being
//   assumed; an uncertain row that may have succeeded widens every pool
//   it touches, so dependent later rows become uncertain too.
// - will_fail rows are assumed NOT submitted: they consume neither
//   amount nor fee. (Submitting a known-fail row would still charge a
//   fee; that is an operator choice outside this model.)
// - Fee model comes only from result data: feeEstimate mode/p90 when
//   present, else context.feeStroops (the p90 the verdict used), else
//   a caller-supplied opts.feeStroopsPerRow / opts.feeEstimate. No fee
//   data -> fee_unknown -> uncertain; no default fee is invented. The
//   mode estimate is deducted on expected_success; headroom that only
//   covers the mode but not p90 is uncertain, not success.
// - Reserve model: native spendable already subtracts the minimum
//   reserve using context.baseReserveStroops; unreadable reserve ->
//   spendable unknown -> uncertain. Repair-step reserve locks are
//   totalled (deduped by idempotency key) but NOT deducted unless
//   opts.applyRepairReserveLocks is set, because this simulation is
//   as-checked, without repair; unknown step reserve stays null.
// - Duplicates: exact duplicate payments can all succeed on-chain
//   (Stellar has no payment idempotency) and are flagged as a warning,
//   not a failure. A repeated input.idempotencyKey is uncertain: the
//   operator system may dedupe it, Stellar will not; the same key with
//   different payment fields is an idempotency_key_conflict.
// Outcomes: expected_success | will_fail | uncertain. expected_success
// is a statement about the checked snapshot, never a guarantee.
const isNativeInput = (i) => (i.assetCode || "XLM") === "XLM" && !i.assetIssuer;
const poolKey = (account, i) => `${account}|${assetKey(i)}`;
const fmtBound = (v) => (v === null ? null : fmtStroops(v));

function feeForRow(r, opts) {
  const pick = (mode, p90, source) => {
    const m = mode == null ? null : BigInt(Math.round(Number(mode)));
    const p = p90 == null ? m : BigInt(Math.round(Number(p90)));
    if (m === null || m < 100n || p === null || p < m) return null; // protocol min fee 100 stroops/op
    return { modeStroops: m, p90Stroops: p, source };
  };
  if (opts.feeStroopsPerRow != null)
    return pick(opts.feeStroopsPerRow, opts.feeP90StroopsPerRow, "caller opts.feeStroopsPerRow");
  if (opts.feeEstimate) return pick(opts.feeEstimate.modeStroops ?? opts.feeEstimate.mode,
    opts.feeEstimate.p90Stroops ?? opts.feeEstimate.p90, "caller opts.feeEstimate");
  const f = r.feeEstimate;
  if (f) {
    const mode = f.modeStroops ?? f.mode ?? (f.modeXlm != null ? Number(toStroops(f.modeXlm) ?? NaN) : null);
    const p90 = f.p90Stroops ?? f.p90 ?? (f.p90Xlm != null ? Number(toStroops(f.p90Xlm) ?? NaN) : null);
    const got = pick(mode, p90, f.source || "result.feeEstimate");
    if (got) return got;
  }
  if (r.context && r.context.feeStroops != null)
    return pick(r.context.feeStroops, r.context.feeStroops, "result.context.feeStroops (verdict p90)");
  return null;
}

export function simulateBatch(results, plans = [], opts = {}) {
  const rowsIn = Array.isArray(results) ? results : [];
  let order = rowsIn.map((_, i) => i + 1);
  if (opts.order !== undefined) {
    const o = opts.order;
    if (!Array.isArray(o) || o.length !== rowsIn.length
      || [...o].sort((a, b) => a - b).some((v, i) => v !== i + 1))
      throw new TypeError("simulateBatch opts.order must be a permutation of 1-based row numbers");
    order = [...o];
  }
  // --- Pre-pass: initialize every account+asset pool from ALL row
  // contexts (pre-batch snapshots), widening on conflicting snapshots.
  const pools = new Map();
  const getPool = (account, i) => {
    const k = poolKey(account, i);
    if (!pools.has(k)) pools.set(k, { account, assetCode: i.assetCode || "XLM",
      assetIssuer: i.assetIssuer || "", spendableMin: null, spendableMax: null,
      headroomMin: null, headroomMax: null, spendableSeen: false, headroomSeen: false,
      spendableUnbounded: false, headroomUnbounded: false, reserveUnknown: false,
      conflicts: [], exhaustedAtRow: null });
    return pools.get(k);
  };
  const observe = (pool, field, value, row, label, force = false) => {
    // value: BigInt exact, null unknown, "unbounded".
    const minK = `${field}Min`, maxK = `${field}Max`, seenK = `${field}Seen`;
    if (value === "unbounded") {
      if (force) { // protocol semantics (issuer), not a snapshot claim
        (pool.forceUnbounded ||= {})[field] = true;
        pool[seenK] = true; pool[`${field}Unbounded`] = true;
        pool[minK] = null; pool[maxK] = null; return;
      }
      if (pool[seenK] && !pool[`${field}Unbounded`]) {
        // Finite snapshot vs unbounded claim: widen to [finiteMin, inf),
        // never silently pick the convenient one.
        pool.conflicts.push(
          `row ${row}: ${label} unbounded here but finite in another snapshot`);
        pool[maxK] = null; return;
      }
      pool[seenK] = true; pool[`${field}Unbounded`] = true;
      pool[minK] = null; pool[maxK] = null; return;
    }
    if (pool[`${field}Unbounded`]) {
      if (value !== null && pool.forceUnbounded?.[field]) return;
      if (value !== null) {
        pool.conflicts.push(
          `row ${row}: ${label} finite here but unbounded in another snapshot`);
        pool[`${field}Unbounded`] = false; pool[minK] = null; pool[maxK] = null;
      }
      return;
    }
    if (!pool[seenK]) { pool[seenK] = true; pool[minK] = value; pool[maxK] = value; return; }
    if (value === null) { // unknown observation widens the low bound
      if (pool[minK] !== null) pool.conflicts.push(
        `row ${row}: ${label} unreadable here but read in another snapshot`);
      pool[minK] = null; return;
    }
    if (pool[maxK] === null && pool[minK] === null) { pool[maxK] = value; return; }
    if (pool[minK] !== null && value < pool[minK]) {
      pool.conflicts.push(`row ${row}: ${label} snapshot ${fmtStroops(value)} below earlier ${fmtStroops(pool[minK])}`);
      pool[minK] = value;
    }
    if (pool[maxK] !== null && value > pool[maxK]) {
      pool.conflicts.push(`row ${row}: ${label} snapshot ${fmtStroops(value)} above earlier ${fmtStroops(pool[maxK])}`);
      pool[maxK] = value;
    }
  };
  const observeAccount = (account, acct, i, ctx, row) => {
    if (!account || !acct || !Array.isArray(acct.balances)) return;
    const native = isNativeInput(i), pool = getPool(account, i);
    if (native) {
      const b = acct.balances.find((x) => x.asset_type === "native");
      if (!b) return;
      const spendable = nativeSpendableOf(acct, b, ctx.baseReserveStroops);
      if (spendable === null) {
        pool.reserveUnknown = true;
        observe(pool, "spendable", null, row,
          "native spendable (base reserve or subentry counts unreadable)");
      } else observe(pool, "spendable", spendable, row, "native spendable");
      observe(pool, "headroom", "unbounded", row, "native headroom");
      return;
    }
    const tl = acct.balances.find((x) => x.asset_code === i.assetCode
      && x.asset_issuer === i.assetIssuer);
    if (!tl) return; // no trustline: original verdict carries that failure
    observe(pool, "spendable", (toStroops(tl.balance) ?? 0n)
      - (toStroops(tl.selling_liabilities || "0") ?? 0n), row, "trustline spendable");
    observe(pool, "headroom", (toStroops(tl.limit) ?? 0n) - (toStroops(tl.balance) ?? 0n)
      - (toStroops(tl.buying_liabilities || "0") ?? 0n), row, "trustline headroom");
  };
  const baseReservesSeen = new Set(), reserveUnknownRows = [];
  rowsIn.forEach((r, idx) => {
    const i = r.input || {}, ctx = r.context || {};
    if (ctx.baseReserveStroops != null) baseReservesSeen.add(String(ctx.baseReserveStroops));
    else if (r.context) reserveUnknownRows.push(idx + 1);
    const source = (i.source || "").trim(), dest = (i.destination || "").trim();
    if (source && ctx.sourceAccount) {
      observeAccount(source, ctx.sourceAccount, i, ctx, idx + 1);
      // Fee payer native pool (same pool when the payment is native).
      observeAccount(source, ctx.sourceAccount, { assetCode: "XLM", assetIssuer: "" }, ctx, idx + 1);
    }
    if (dest && ctx.account) observeAccount(dest, ctx.account, i, ctx, idx + 1);
    // Issuer semantics: issuing/burning is not balance/trustline capped.
    // (An original WILL_FAIL still dominates the row outcome.)
    if (!isNativeInput(i) && i.assetIssuer) {
      if (source === i.assetIssuer) observe(getPool(source, i), "spendable", "unbounded", idx + 1, "issuer spendable", true);
      if (dest === i.assetIssuer) observe(getPool(dest, i), "headroom", "unbounded", idx + 1, "issuer headroom", true);
    }
  });
  // --- Reserve model from repair plans (deduped by idempotency key).
  const reserveSteps = [], seenStep = new Set();
  (plans || []).forEach((p, pi) => (p?.steps || []).forEach((s) => {
    const key = s.idempotencyKey || `${pi}:${s.kind}:${s.signer || ""}`;
    if (seenStep.has(key)) return; seenStep.add(key);
    reserveSteps.push({ row: pi + 1, kind: s.kind, signer: s.signer || null,
      signerRole: s.signerRole || "unknown", idempotencyKey: s.idempotencyKey || null,
      reserveLockedStroops: toStroops(s.reserveLockedXlm) });
  }));
  const reserveUnknownSteps = reserveSteps.filter((s) => s.reserveLockedStroops === null);
  const reserveKnownStroops = reserveSteps.reduce(
    (a, s) => a + (s.reserveLockedStroops ?? 0n), 0n);
  const simulationUncertainty = [];
  if (opts.applyRepairReserveLocks) {
    for (const s of reserveSteps) {
      if (!s.signer) { simulationUncertainty.push(
        `repair step ${s.kind} (row ${s.row}) has no signer; its reserve lock cannot be charged to a pool`); continue; }
      const pool = getPool(s.signer, { assetCode: "XLM", assetIssuer: "" });
      if (s.reserveLockedStroops === null) {
        pool.spendableMin = null;
        simulationUncertainty.push(
          `repair step ${s.kind} (row ${s.row}) reserve is unreadable; signer native spendable is uncertain`);
      } else {
        if (pool.spendableMin !== null) pool.spendableMin -= s.reserveLockedStroops;
        if (pool.spendableMax !== null) pool.spendableMax -= s.reserveLockedStroops;
      }
    }
  }
  // --- Sequential execution.
  const dupByRow = new Map();
  for (const g of duplicateGroups(rowsIn)) for (const row of g.rows) dupByRow.set(row, g.rows);
  const seenIdem = new Map(), idemGroups = new Map();
  const shift = (pool, field, delta) => {
    if (!pool) return;
    if (pool[`${field}Unbounded`]) return;
    if (pool[`${field}Min`] !== null) pool[`${field}Min`] += delta;
    if (pool[`${field}Max`] !== null) pool[`${field}Max`] += delta;
  };
  const widenMin = (pool, field, delta) => {
    if (!pool) return; // may have decreased by delta
    if (pool[`${field}Unbounded`]) return;
    pool[`${field}Min`] = pool[`${field}Min`] === null || delta === null
      ? null : pool[`${field}Min`] - delta;
  };
  const widenMax = (pool, field, delta) => {
    if (!pool) return; // may have increased by delta
    if (pool[`${field}Unbounded`]) return;
    if (pool[`${field}Max`] !== null && delta !== null) pool[`${field}Max`] += delta;
    else if (delta === null) pool[`${field}Max`] = null;
  };
  const snap = (pool) => pool ? { account: pool.account, assetCode: pool.assetCode,
    assetIssuer: pool.assetIssuer,
    spendableMin: pool.spendableUnbounded ? "unbounded" : fmtBound(pool.spendableMin),
    spendableMax: pool.spendableUnbounded ? "unbounded" : fmtBound(pool.spendableMax),
    headroomMin: pool.headroomUnbounded ? "unbounded" : fmtBound(pool.headroomMin),
    headroomMax: pool.headroomUnbounded ? "unbounded" : fmtBound(pool.headroomMax) } : null;
  const outRows = new Array(rowsIn.length);
  let feeKnownTotal = 0n; const feeUnknownRows = [], feeSources = new Set();
  for (const rowNo of order) {
    const r = rowsIn[rowNo - 1] || {}, i = r.input || {};
    const source = (i.source || "").trim(), dest = (i.destination || "").trim();
    const native = isNativeInput(i), amount = parseInputAmountStroops(i.amount);
    const fee = feeForRow(r, opts);
    if (fee) { feeKnownTotal += fee.modeStroops; feeSources.add(fee.source); }
    else feeUnknownRows.push(rowNo);
    const senderPool = source ? getPool(source, i) : null;
    const destPool = dest ? getPool(dest, i) : null;
    const feePool = source ? getPool(source, { assetCode: "XLM", assetIssuer: "" }) : null;
    const before = { sender: snap(senderPool), recipient: snap(destPool),
      feePayer: feePool && feePool !== senderPool ? snap(feePool) : null };
    const reasons = [];
    const fail = (code, message) => reasons.push({ code, severity: "fail", message });
    const uncertain = (code, message) => reasons.push({ code, severity: "uncertain", message });
    const warn = (code, message) => reasons.push({ code, severity: "warning", message });
    if (dupByRow.has(rowNo)) warn("duplicate_payment",
      `Exact duplicate of rows ${dupByRow.get(rowNo).join(", ")}; every copy can succeed on-chain (no Stellar payment idempotency), so this is an intent risk, not an execution failure.`);
    const idemKey = i.idempotencyKey != null && String(i.idempotencyKey) !== ""
      ? String(i.idempotencyKey) : null;
    if (idemKey) {
      const fingerprint = [source, dest, amount === null ? String(i.amount) : String(amount),
        assetKey(i), (i.memo || "").trim()].join("|");
      if (!idemGroups.has(idemKey)) idemGroups.set(idemKey, []);
      idemGroups.get(idemKey).push(rowNo);
      const first = seenIdem.get(idemKey);
      if (!first) seenIdem.set(idemKey, { row: rowNo, fingerprint });
      else if (first.fingerprint === fingerprint) uncertain("duplicate_idempotency_key",
        `idempotencyKey already used by row ${first.row}; an operator system may dedupe this row, Stellar itself will not, so whether it executes is uncertain.`);
      else uncertain("idempotency_key_conflict",
        `idempotencyKey already used by row ${first.row} for a DIFFERENT payment; execution/dedupe behaviour is uncertain.`);
    }
    if (r.status === "WILL_FAIL") fail("original_will_fail",
      `Gatecheck verdict WILL_FAIL (${(r.findings || []).filter((f) => f.severity === "fail").map((f) => f.code).join(", ") || "see findings"}); assumed not submitted, consumes nothing.`);
    else if (r.status === "RISKY") uncertain("original_risky",
      "Gatecheck verdict RISKY: a flagged hazard may or may not fail this row, so its consumption is uncertain.");
    else if (r.status === "ERROR") uncertain("original_error",
      "Gatecheck verdict ERROR: no verdict was reached, so execution outcome is uncertain.");
    else if (r.status !== "GO") uncertain("unknown_status",
      `Gatecheck status ${JSON.stringify(r.status ?? null)} is not GO/RISKY/WILL_FAIL/ERROR; outcome uncertain.`);
    if (amount === null || amount <= 0n) fail("invalid_amount",
      `Amount ${JSON.stringify(i.amount ?? null)} is not a positive decimal; the row cannot execute.`);
    const selfTransfer = Boolean(source && dest && source === dest);
    if (selfTransfer) warn("self_transfer",
      "Source equals destination: amount nets to zero in the shared pool; only the fee is consumed.");
    if (amount !== null && amount > 0n && !selfTransfer) {
      if (!source) uncertain("source_unknown",
        "No source account: sender balance was never checked, so shared-balance consumption cannot be verified.");
      else if (!senderPool.spendableUnbounded) {
        if (senderPool.spendableMax !== null && amount > senderPool.spendableMax) {
          fail("aggregate_op_underfunded",
            `Shared sender pool ${source} ${i.assetCode || "XLM"} has at most ${fmtStroops(senderPool.spendableMax)} spendable left in sequence; amount ${fmtStroops(amount)} exceeds it (balance exhausted by earlier rows).`);
          if (senderPool.exhaustedAtRow === null) senderPool.exhaustedAtRow = rowNo;
        } else if (senderPool.spendableMin === null || amount > senderPool.spendableMin)
          uncertain(senderPool.reserveUnknown && native ? "reserve_unknown" : "sender_capacity_uncertain",
            senderPool.spendableMin === null
              ? `Sender spendable ${i.assetCode || "XLM"} is unknown (${senderPool.reserveUnknown && native ? "base reserve unreadable" : "no usable sender snapshot"}); cannot prove this row is funded in sequence.`
              : `Sender spendable may be as low as ${fmtStroops(senderPool.spendableMin)} after earlier uncertain rows; amount ${fmtStroops(amount)} is not provably funded.`);
      }
      if (!dest) uncertain("destination_unknown", "No destination account on the row.");
      else if (!native && !destPool.headroomUnbounded) {
        if (destPool.headroomMax !== null && amount > destPool.headroomMax) {
          fail("aggregate_op_line_full",
            `Shared recipient trustline ${dest} ${i.assetCode} has at most ${fmtStroops(destPool.headroomMax)} headroom left in sequence; amount ${fmtStroops(amount)} exceeds it (capacity filled by earlier rows).`);
          if (destPool.exhaustedAtRow === null) destPool.exhaustedAtRow = rowNo;
        } else if (destPool.headroomMin === null || amount > destPool.headroomMin)
          uncertain("recipient_capacity_uncertain",
            destPool.headroomMin === null
              ? `Recipient trustline headroom for ${i.assetCode} is unknown (no usable trustline snapshot); cannot prove capacity in sequence.`
              : `Recipient trustline headroom may be as low as ${fmtStroops(destPool.headroomMin)} after earlier uncertain rows; amount ${fmtStroops(amount)} is not provably within capacity.`);
      }
    }
    // Fee headroom (fee payer = source, paid in native XLM).
    if (!fee) uncertain("fee_unknown",
      "No fee estimate in the result data and none supplied by the caller; no default fee is assumed, so fee headroom is uncertain.");
    else if (source && amount !== null && amount > 0n) {
      const neededMin = native && !selfTransfer ? amount + fee.p90Stroops : fee.p90Stroops;
      const pool = feePool;
      if (!pool.spendableUnbounded
        && (pool.spendableMin === null || neededMin > pool.spendableMin)
        && !reasons.some((x) => x.code === "sender_capacity_uncertain" || x.code === "reserve_unknown"))
        uncertain(pool.reserveUnknown ? "reserve_unknown" : "fee_headroom_uncertain",
          pool.spendableMin === null
            ? `Fee payer native spendable is unknown (${pool.reserveUnknown ? "base reserve unreadable" : "no usable native snapshot"}); cannot prove the ${fmtStroops(fee.modeStroops)} XLM mode fee (p90 ${fmtStroops(fee.p90Stroops)}) is covered above reserve.`
            : `Fee payer native spendable may be ${fmtStroops(pool.spendableMin)}, below ${native && !selfTransfer ? "amount + p90 fee" : "p90 fee"} ${fmtStroops(neededMin)}; the actual fee could exceed headroom even if the mode estimate fits.`);
    }
    for (const pool of [senderPool, destPool, feePool])
      if (pool && pool.conflicts.length && !reasons.some((x) => x.code === "snapshot_conflict"))
        warn("snapshot_conflict",
          `Conflicting pre-batch snapshots for ${pool.account} ${pool.assetCode}: ${pool.conflicts.join("; ")}. Bounds were widened, never averaged.`);
    const outcome = reasons.some((x) => x.severity === "fail") ? "will_fail"
      : reasons.some((x) => x.severity === "uncertain") ? "uncertain" : "expected_success";
    // Apply state transition.
    let consumes;
    if (outcome === "expected_success") {
      if (!selfTransfer) {
        shift(senderPool, "spendable", -amount); shift(senderPool, "headroom", amount);
        shift(destPool, "spendable", amount); shift(destPool, "headroom", -amount);
      }
      shift(feePool, "spendable", -fee.modeStroops);
      consumes = { applied: true, amountStroops: String(amount),
        feeStroops: String(fee.modeStroops), feeBasis: "mode estimate deducted" };
    } else if (outcome === "uncertain" && amount !== null && amount > 0n) {
      // May have succeeded: widen every touched bound.
      if (!selfTransfer) {
        widenMin(senderPool, "spendable", amount); widenMax(senderPool, "headroom", amount);
        widenMax(destPool, "spendable", amount); widenMin(destPool, "headroom", amount);
      }
      if (feePool) widenMin(feePool, "spendable", fee ? fee.p90Stroops : null);
      consumes = { applied: "unknown", amountStroops: String(amount),
        feeStroops: fee ? String(fee.modeStroops) : null,
        feeBasis: fee ? "may have paid up to p90 estimate" : "fee unknown; fee-payer bound widened to unknown" };
    } else consumes = { applied: false, amountStroops: amount === null ? null : String(amount),
      feeStroops: "0", feeBasis: "will_fail rows assumed not submitted: no amount, no fee" };
    outRows[rowNo - 1] = { row: rowNo, status: r.status ?? null, outcome,
      codes: reasons.map((x) => x.code), reasons,
      input: { source: source || null, destination: dest || null,
        amount: i.amount ?? null, assetCode: i.assetCode || "XLM",
        assetIssuer: i.assetIssuer || "", memo: i.memo || "",
        idempotencyKey: idemKey },
      selfTransfer, consumes, poolsBefore: before,
      poolsAfter: { sender: snap(senderPool), recipient: snap(destPool),
        feePayer: feePool && feePool !== senderPool ? snap(feePool) : null } };
  }
  const counts = { expected_success: 0, will_fail: 0, uncertain: 0 };
  for (const r of outRows) counts[r.outcome]++;
  return {
    schema: "stellar-gatecheck/batch-simulation@1",
    generatedAt: new Date().toISOString(),
    executionOrder: order,
    ordering: { appliedOrder: order,
      statement: "Simulation runs in the order given (input order unless opts.order names another). Ordering does not change aggregate capacity or any row's semantics; it only changes which row reaches an exhausted shared pool first. The optimizer recommendedOrder is advisory and is not applied here; re-run in the actual submission order." },
    assumptions: [
      "Each row is a separate transaction submitted in executionOrder; no external balance/trustline changes between rows.",
      "will_fail rows are not submitted and consume neither amount nor fee.",
      "As-checked without repair, unless opts.applyRepairReserveLocks charges deduped repair reserve locks first.",
      "expected_success describes the checked snapshot only; GO is not a guarantee and fees/reserve can move before signing."],
    summary: { rows: rowsIn.length, ...counts,
      firstWillFailRow: (outRows.find((r) => r.outcome === "will_fail") || {}).row ?? null,
      firstUncertainRow: (outRows.find((r) => r.outcome === "uncertain") || {}).row ?? null },
    feeModel: { source: [...feeSources],
      rowsWithEstimate: rowsIn.length - feeUnknownRows.length, rowsTotal: rowsIn.length,
      feeUnknownRows,
      totalModeFeeStroops: feeUnknownRows.length ? null : String(feeKnownTotal),
      totalModeFeeXlm: feeUnknownRows.length ? null : fmtStroops(feeKnownTotal),
      knownRowsModeFeeStroops: String(feeKnownTotal),
      note: "Mode fee deducted per expected_success row; p90 used for headroom proof. Total is null when any row fee is unknown (never completed with an assumed fee)." },
    reserveModel: { baseReserveStroopsSeen: [...baseReservesSeen], reserveUnknownRows,
      repairSteps: reserveSteps.map((s) => ({ ...s,
        reserveLockedStroops: s.reserveLockedStroops === null ? null : String(s.reserveLockedStroops),
        reserveLockedXlm: s.reserveLockedStroops === null ? null : fmtStroops(s.reserveLockedStroops) })),
      totalReserveLockedXlm: reserveUnknownSteps.length ? null : fmtStroops(reserveKnownStroops),
      stepsWithUnknownReserve: reserveUnknownSteps.length,
      appliedToSimulation: Boolean(opts.applyRepairReserveLocks),
      note: "Native spendable subtracts (2 + subentries + sponsoring - sponsored) x baseReserveStroops from result context; unreadable reserve makes spendable unknown. Repair reserve locks are deduped by idempotency key and deducted only with opts.applyRepairReserveLocks." },
    duplicates: duplicateGroups(rowsIn),
    idempotency: { keys: [...idemGroups.entries()].map(([key, rows]) => ({ key, rows })),
      duplicateKeys: [...idemGroups.entries()].filter(([, rows]) => rows.length > 1)
        .map(([key, rows]) => ({ key, rows })) },
    simulationUncertainty,
    pools: [...pools.values()].map((p) => ({ ...snap(p), conflicts: p.conflicts,
      exhaustedAtRow: p.exhaustedAtRow })),
    rows: outRows,
    limitations: ["Interval simulation over checked snapshots; it is not on-chain proof and cannot see external changes, sequence/fee-market movement, or issuer actions after the check.",
      "Uncertain is explicit: unknown fee/reserve/capacity or a possibly-executed earlier row widens bounds instead of being assumed away."],
  };
}

export function optimizeBatch(results, plans = [], opts = {}) {
  const analysis = analyzeBatch(results, plans);
  const aggregates = aggregateTotals(results);
  const simulation = simulateBatch(results, plans, opts.simulation || {});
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
      batchSimulation: { outcome: simulation.rows[i].outcome, codes: simulation.rows[i].codes },
      provenance: r.provenance ? { ledgerSequence: r.provenance.ledgerSequence,
        checkedAt: r.provenance.checkedAt, freshness: r.provenance.freshness || null } : null };
  });
  return {
    schema: "stellar-gatecheck/batch-optimizer@1",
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
    simulation,
    dependencies: analysis.dependencies,
    valueAtRisk: analysis.valueAtRisk,
    rows,
    limitations: ["Simulation applies promised repair effects locally; it is not on-chain proof.",
      "Ordering does not change aggregate capacity or row semantics; it only changes which row reaches an exhausted shared pool first. Simulation runs in input order; re-run it in the actual submission order, and re-check after repairs confirm and immediately before signing."],
  };
}

export function batchOptimizerCsv(opt) {
  const head = ["row", "status", "repairability", "predicted_without_repair",
    "simulated_after_repair", "destination", "amount", "asset_code", "asset_issuer",
    "source", "ledger_sequence", "checked_at", "batch_simulation_outcome", "batch_simulation_codes"];
  const lines = [head.join(",")];
  for (const r of opt.rows) lines.push([r.row, r.status, r.repairability,
    r.predictedWithoutRepair, r.simulationAfterRepair?.afterStatus || "",
    r.input?.destination || "", r.input?.amount ?? "", r.input?.assetCode || "XLM",
    r.input?.assetIssuer || "", r.input?.source || "",
    r.provenance?.ledgerSequence ?? "", r.provenance?.checkedAt || "",
    r.batchSimulation?.outcome || "", (r.batchSimulation?.codes || []).join(";")].map((v) => csvEscape(v)).join(","));
  return lines.join("\n") + "\n";
}
export function batchManifest(opt) {
  return { schema: "stellar-gatecheck/batch-manifest@1", generatedAt: opt.generatedAt,
    summary: opt.summary, ordering: opt.ordering.recommendedOrder,
    duplicates: opt.duplicates, fees: opt.fees, reserves: opt.reserves,
    signerGroups: opt.signerGroups.map(({ steps, ...g }) => g),
    aggregates: opt.aggregates,
    simulation: opt.simulation ? { schema: opt.simulation.schema,
      summary: opt.simulation.summary, feeModel: opt.simulation.feeModel,
      reserveModel: { totalReserveLockedXlm: opt.simulation.reserveModel.totalReserveLockedXlm,
        stepsWithUnknownReserve: opt.simulation.reserveModel.stepsWithUnknownReserve,
        appliedToSimulation: opt.simulation.reserveModel.appliedToSimulation },
      ordering: opt.simulation.ordering.statement } : null,
    rows: opt.rows.map((r) => ({ row: r.row, status: r.status,
      repairability: r.repairability, destination: r.input?.destination || null,
      amount: r.input?.amount ?? null, assetCode: r.input?.assetCode || "XLM",
      assetIssuer: r.input?.assetIssuer || "", source: r.input?.source || "",
      batchSimulationOutcome: r.batchSimulation?.outcome || null,
      batchSimulationCodes: r.batchSimulation?.codes || [],
      ledgerSequence: r.provenance?.ledgerSequence ?? null })) };
}
