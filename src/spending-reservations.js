// Host-side spending reservation store (Node only): the missing
// cross-call half of agent risk policies (src/policy.js). Policy
// evaluation alone checks ONE intent against host-supplied
// spentToday; two separate propose calls that each fit under the
// daily limit could together exceed it ("splitting") because
// nothing recorded the first call's intended spend. A reservation
// records intended spend at propose time, counts against the daily
// limit for every later call in the same window, commits when
// signing material is handed off, and releases on expiry — so the
// sum of reserved + committed + host base spend can never exceed
// the daily limit the host configured.
//
// Atomicity: tryReserve performs the cap check and the insert as
// one synchronous operation (no await in between), so concurrent
// calls in one process cannot both pass the same headroom. The
// file store persists via temp file + rename + fsync (mode 0600)
// and fails closed on a corrupt/unreadable file (never silently
// resets spend state). Single-writer assumption, same as
// src/nonce-store.js: one process per file. Multi-process or
// multi-host deployments must pass a host-provided store with the
// same interface backed by an atomic transaction (e.g. a DB
// conditional insert); every method may return a Promise and MUST
// throw on backend failure — the policy gate treats any store
// error as fail-closed, never as "zero reserved".
//
// State machine (transitions are guarded; anything else is refused
// with { ok: false, reason } instead of silently succeeding):
//   reserved --commit--> committed   (signing material handed off;
//                                     counts for the rest of the
//                                     window, expiry does NOT free it)
//   reserved --release--> released   (propose failed / host cancel)
//   reserved --expiry--> expired     (lazy sweep on every operation)
//   committed --release(allowCommitted)--> released
//     Host-only rollback, ONLY when the host can prove no signing
//     material was released (handoff refused / errored before
//     producing XDR). The model-facing MCP tools expose no
//     commit/release/rollback surface at all.
// Committed means "handed off for signing", not "confirmed
// on-ledger": if the human never submits, the budget stays spent
// for that window (conservative). Hosts reconcile by window roll
// or an explicit allowCommitted release with their own evidence.
//
// Records carry the destination (a public address) so a handoff can
// be bound to exactly the payment that was reserved; the file is
// host-side only (0600) and policy_status never exposes records,
// only per-asset aggregates.
import { readFileSync, writeFileSync, renameSync, mkdirSync,
  openSync, fsyncSync, closeSync } from "node:fs";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { parseInputAmountStroops, fmtStroops, validateAddress }
  from "./core.js";

export const RESERVATION_SCHEMA = "stellar-gatecheck/spending-reservation@1";
const MAX_RECORDS = 10000;
const RETENTION_MS = 30 * 24 * 3600 * 1000;
const ASSET_KEY_RE = /^[A-Za-z0-9]{1,12}(:G[A-Z2-7]{55})?$/;

function parsePositive(value) {
  // Plain decimal only on this host-config surface: exponent form
  // is for operator payment input, not reservation limits/records.
  if (typeof value !== "string" || value !== value.trim() ||
      /[eE]/.test(value)) return null;
  const s = parseInputAmountStroops(value);
  return s !== null && s > 0n ? s : null;
}
function parseNonNegative(value) {
  if (typeof value !== "string" || value !== value.trim() ||
      /[eE]/.test(value)) return null;
  const s = parseInputAmountStroops(value);
  return s !== null && s >= 0n ? s : null;
}
const publicRecord = (r) => Object.freeze({ ...r });

function validateReserveInput(input, nowMs) {
  const problems = [];
  if (!input || typeof input !== "object" || Array.isArray(input))
    return ["reservation input must be an object"];
  if (typeof input.policyId !== "string" || !input.policyId ||
      input.policyId.length > 64) problems.push("policyId required (<=64 chars)");
  if (typeof input.window !== "string" || !input.window ||
      input.window.length > 64) problems.push("window required (<=64 chars)");
  if (typeof input.assetKey !== "string" || !ASSET_KEY_RE.test(input.assetKey))
    problems.push('assetKey must be "XLM" or "CODE:ISSUER"');
  else if (input.assetKey.includes(":") &&
      validateAddress(input.assetKey.split(":")[1]).kind !== "account")
    problems.push("assetKey issuer is not a valid G address");
  else if (!input.assetKey.includes(":") && input.assetKey !== "XLM")
    problems.push("non-native assetKey requires CODE:ISSUER (a code alone identifies nothing)");
  if (parsePositive(input.amount) === null)
    problems.push("amount must be a plain positive decimal string");
  if (parsePositive(input.dailyLimit) === null)
    problems.push("dailyLimit must be a plain positive decimal string");
  if (parseNonNegative(input.baseSpent ?? "0") === null)
    problems.push("baseSpent must be a plain non-negative decimal string");
  if (input.destination !== undefined && input.destination !== null &&
      (typeof input.destination !== "string" ||
       !validateAddress(input.destination).ok))
    problems.push("destination must be a valid Stellar G/M address");
  if (input.network !== undefined && input.network !== null &&
      !["mainnet", "testnet"].includes(input.network))
    problems.push('network must be "mainnet" or "testnet"');
  const expiresMs = Date.parse(input.expiresAt ?? "");
  if (!Number.isFinite(expiresMs) || expiresMs <= nowMs)
    problems.push("expiresAt must be a future ISO timestamp");
  else if (expiresMs - nowMs > 24 * 3600 * 1000)
    problems.push("expiresAt must be within 24h (reservations are short-lived)");
  return problems;
}

// Shared engine over a load/persist pair. All operations are
// synchronous: load -> sweep -> check -> mutate -> persist with no
// await, which is what makes tryReserve atomic in-process.
function createEngine({ load, persist, now, kind, path = null }) {
  const sweep = (records, nowMs) => {
    let changed = false;
    for (const r of records)
      if (r.state === "reserved" && Date.parse(r.expiresAt) <= nowMs) {
        r.state = "expired";
        r.updatedAt = new Date(nowMs).toISOString();
        r.releaseReason = "expired";
        changed = true;
      }
    // Retention: terminal records older than 30d are pruned so the
    // store cannot grow without bound. Live reservations and recent
    // commits (the current window's spend) are never pruned early:
    // a commit only becomes prunable 30d after it committed, long
    // past any daily window it could count against.
    const kept = records.filter((r) =>
      r.state === "reserved" ||
      nowMs - Date.parse(r.updatedAt) < RETENTION_MS);
    if (kept.length !== records.length) changed = true;
    return { records: kept, changed };
  };
  const loadSwept = () => {
    const nowMs = now();
    const { records, changed } = sweep(load(), nowMs);
    if (changed) persist(records);
    return { records, nowMs };
  };
  const activeStroops = (records, { policyId, window, assetKey }) => {
    let reserved = 0n, committed = 0n;
    for (const r of records) {
      if (r.policyId !== policyId || r.window !== window ||
          r.assetKey !== assetKey) continue;
      const s = parsePositive(r.amount);
      if (s === null) continue; // validated on write; unreachable
      if (r.state === "reserved") reserved += s;
      else if (r.state === "committed") committed += s;
    }
    return { reserved, committed, total: reserved + committed };
  };

  return {
    kind, path,
    schema: RESERVATION_SCHEMA,

    /** Atomically check baseSpent + active + amount <= dailyLimit
     *  and insert a "reserved" record. Returns { ok: true,
     *  reservation } or { ok: false, reason: "daily_limit_exceeded",
     *  activeTotal, projectedTotal, dailyLimit } / { ok: false,
     *  reason: "invalid_reservation", problems }. Throws only on
     *  backend failure (corrupt/unreadable store). */
    tryReserve(input) {
      const nowMs = now();
      const problems = validateReserveInput(input, nowMs);
      if (problems.length)
        return { ok: false, reason: "invalid_reservation", problems };
      const { records } = loadSwept();
      if (records.length >= MAX_RECORDS)
        return { ok: false, reason: "store_full",
          problems: [`reservation store holds ${MAX_RECORDS} records; refusing new reservations fail-closed`] };
      const amount = parsePositive(input.amount);
      const dailyLimit = parsePositive(input.dailyLimit);
      const baseSpent = parseNonNegative(input.baseSpent ?? "0");
      const active = activeStroops(records, input);
      const projected = baseSpent + active.total + amount;
      if (projected > dailyLimit)
        return { ok: false, reason: "daily_limit_exceeded",
          activeTotal: fmtStroops(active.total),
          reservedTotal: fmtStroops(active.reserved),
          committedTotal: fmtStroops(active.committed),
          projectedTotal: fmtStroops(projected),
          dailyLimit: fmtStroops(dailyLimit) };
      const ts = new Date(nowMs).toISOString();
      const record = {
        id: randomUUID(),
        policyId: input.policyId, window: input.window,
        assetKey: input.assetKey, amount: fmtStroops(amount),
        destination: input.destination ?? null,
        network: input.network ?? null,
        state: "reserved", binding: null,
        createdAt: ts, updatedAt: ts,
        expiresAt: new Date(Date.parse(input.expiresAt)).toISOString(),
        committedAt: null, releaseReason: null,
      };
      records.push(record);
      persist(records);
      return { ok: true, reservation: publicRecord(record),
        activeTotal: fmtStroops(active.total + amount) };
    },

    /** Bind a live reservation to a proposal digest (once; the same
     *  digest again is idempotent, a different one is refused) and
     *  optionally align expiry with the proposal's. */
    bind(id, binding, expiresAt) {
      const { records, nowMs } = loadSwept();
      const r = records.find((x) => x.id === id);
      if (!r) return { ok: false, reason: "not_found" };
      if (r.state !== "reserved")
        return { ok: false, reason: `not_reserved:${r.state}` };
      if (typeof binding !== "string" || !binding || binding.length > 256)
        return { ok: false, reason: "invalid_binding" };
      if (r.binding && r.binding !== binding)
        return { ok: false, reason: "already_bound" };
      if (expiresAt !== undefined) {
        const ms = Date.parse(expiresAt ?? "");
        if (!Number.isFinite(ms) || ms <= nowMs ||
            ms - nowMs > 24 * 3600 * 1000)
          return { ok: false, reason: "invalid_expiry" };
        r.expiresAt = new Date(ms).toISOString();
      }
      r.binding = binding;
      r.updatedAt = new Date(nowMs).toISOString();
      persist(records);
      return { ok: true, reservation: publicRecord(r) };
    },

    get(id) {
      const { records } = loadSwept();
      const r = records.find((x) => x.id === id);
      return r ? publicRecord(r) : null;
    },
    getByBinding(binding) {
      if (typeof binding !== "string" || !binding) return null;
      const { records } = loadSwept();
      const r = records.find((x) => x.binding === binding);
      return r ? publicRecord(r) : null;
    },

    /** reserved -> committed. Idempotent for an already-committed
     *  record (reported, not double-counted: the amount was counted
     *  from the moment it was reserved). */
    commit(id) {
      const { records, nowMs } = loadSwept();
      const r = records.find((x) => x.id === id);
      if (!r) return { ok: false, reason: "not_found" };
      if (r.state === "committed")
        return { ok: true, alreadyCommitted: true,
          reservation: publicRecord(r) };
      if (r.state !== "reserved")
        return { ok: false, reason: `not_reserved:${r.state}` };
      r.state = "committed";
      r.committedAt = new Date(nowMs).toISOString();
      r.updatedAt = r.committedAt;
      persist(records);
      return { ok: true, reservation: publicRecord(r) };
    },

    /** reserved -> released. A committed record is refused unless
     *  the host passes allowCommitted (rollback with proof that no
     *  signing material was released). Releasing an already
     *  released/expired record is idempotent-ok. */
    release(id, { reason = "released", allowCommitted = false } = {}) {
      const { records, nowMs } = loadSwept();
      const r = records.find((x) => x.id === id);
      if (!r) return { ok: false, reason: "not_found" };
      if (r.state === "released" || r.state === "expired")
        return { ok: true, alreadyReleased: true,
          reservation: publicRecord(r) };
      if (r.state === "committed" && !allowCommitted)
        return { ok: false, reason: "already_committed" };
      r.state = "released";
      r.releaseReason = String(reason).slice(0, 128);
      r.updatedAt = new Date(nowMs).toISOString();
      persist(records);
      return { ok: true, reservation: publicRecord(r) };
    },

    /** Per-asset aggregates for one policy+window:
     *  { [assetKey]: { reserved, committed, total, activeCount } }
     *  as decimal strings. Aggregates only — never records. */
    totals({ policyId, window } = {}) {
      const { records } = loadSwept();
      const out = {};
      for (const r of records) {
        if (r.policyId !== policyId || r.window !== window) continue;
        if (r.state !== "reserved" && r.state !== "committed") continue;
        const s = parsePositive(r.amount);
        if (s === null) continue;
        const bucket = out[r.assetKey] ??=
          { reserved: 0n, committed: 0n, activeCount: 0 };
        bucket[r.state] += s;
        bucket.activeCount += 1;
      }
      return Object.fromEntries(Object.entries(out).map(([k, b]) => [k, {
        reserved: fmtStroops(b.reserved),
        committed: fmtStroops(b.committed),
        total: fmtStroops(b.reserved + b.committed),
        activeCount: b.activeCount,
      }]));
    },

    /** Force an expiry sweep (also done lazily on every operation). */
    sweepExpired() {
      const before = load().filter((r) => r.state === "reserved").length;
      const { records } = loadSwept();
      const after = records.filter((r) => r.state === "reserved").length;
      return { expired: Math.max(0, before - after) };
    },
  };
}

function validateRecord(row, path) {
  const bad = (why) => {
    throw new Error(`spending reservation store corrupt (${path}): ${why}; refusing to reset spend state`);
  };
  if (!row || typeof row !== "object" || Array.isArray(row)) bad("entry is not an object");
  for (const k of ["id", "policyId", "window", "assetKey", "amount",
      "state", "createdAt", "updatedAt", "expiresAt"])
    if (typeof row[k] !== "string" || !row[k]) bad(`entry missing ${k}`);
  if (!["reserved", "committed", "released", "expired"].includes(row.state))
    bad(`unknown state "${row.state}"`);
  if (parsePositive(row.amount) === null) bad("entry amount is not a plain positive decimal");
  if (!ASSET_KEY_RE.test(row.assetKey)) bad("entry assetKey is malformed");
  if (!Number.isFinite(Date.parse(row.expiresAt))) bad("entry expiresAt is unparseable");
  return row;
}

/** Persistent file store. JSON document { schema, records } written
 *  atomically (temp + rename + fsync, mode 0600). A missing file is
 *  an empty store; a corrupt/unreadable one throws (fail-closed) at
 *  construction and on every later operation. */
export function createFileSpendingReservationStore(path, opts = {}) {
  if (typeof path !== "string" || !path)
    throw new Error("createFileSpendingReservationStore: a non-empty file path is required");
  const now = typeof opts.now === "function" ? opts.now : () => Date.now();
  const load = () => {
    let text;
    try { text = readFileSync(path, "utf8"); }
    catch (e) {
      if (e.code === "ENOENT") return [];
      throw new Error(`spending reservation store unreadable (${path}): ${e.message}`);
    }
    let parsed;
    try { parsed = JSON.parse(text); }
    catch { throw new Error(`spending reservation store corrupt (${path}): unparsable JSON; refusing to reset spend state`); }
    if (!parsed || parsed.schema !== RESERVATION_SCHEMA ||
        !Array.isArray(parsed.records))
      throw new Error(`spending reservation store corrupt (${path}): unexpected shape; refusing to reset spend state`);
    return parsed.records.map((r) => validateRecord(r, path));
  };
  const persist = (records) => {
    mkdirSync(dirname(path) || ".", { recursive: true });
    const tmp = `${path}.tmp-${process.pid}`;
    writeFileSync(tmp, JSON.stringify(
      { schema: RESERVATION_SCHEMA, records }, null, 2) + "\n",
      { mode: 0o600 });
    const fd = openSync(tmp, "r");
    try { fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(tmp, path);
  };
  load(); // fail fast at startup, like the nonce store
  return createEngine({ load, persist, now, kind: "file", path });
}

/** In-memory store, same interface (single process; a restart
 *  forgets reservations, so a handoff bound to a pre-restart
 *  proposal is refused fail-closed and must be re-proposed). */
export function createMemorySpendingReservationStore(opts = {}) {
  const now = typeof opts.now === "function" ? opts.now : () => Date.now();
  let records = [];
  return createEngine({
    load: () => records.map((r) => ({ ...r })),
    persist: (next) => { records = next.map((r) => ({ ...r })); },
    now, kind: "memory",
  });
}
