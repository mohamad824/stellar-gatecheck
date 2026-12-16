// Persistent anti-replay nonce store for approval handoffs (Node only).
//
// The in-memory seenDigests Set protects one process; a restart would
// forget consumed approvals and a still-valid approval (proposal TTL
// <=30 min, approval age <=5 min at handoff) could be replayed. This
// store persists consumed keys to a JSONL file so replay protection
// survives restarts. Hosts with their own database should instead pass
// a host-provided store to signingHandoff/verifyApproval:
//   { has(key) -> boolean|Promise<boolean>,
//     consume(key, {expiresAt}) -> boolean|Promise<boolean> }
// consume MUST be atomic (return false if the key was already present)
// and MUST throw on backend failure: approval.js treats any store
// error as fail-closed (handoff blocked), never as "not seen".
//
// File format: one JSON object per line {key, consumedAt, expiresAt}.
// Expired entries are pruned on consume (a replay after expiry is
// already refused by proposal expiry + approval-age caps). Writes go
// through a temp file + rename + fsync. A corrupt/unreadable file
// throws (fail-closed) instead of silently resetting replay state.
// Single-writer assumption: one process per file. Multi-process or
// multi-host deployments must use a host-provided store with atomic
// consume (e.g. INSERT ... ON CONFLICT DO NOTHING).
import { readFileSync, writeFileSync, renameSync, mkdirSync, openSync, fsyncSync, closeSync } from "node:fs";
import { dirname } from "node:path";

export function createFileNonceStore(path, opts = {}) {
  if (typeof path !== "string" || !path)
    throw new Error("createFileNonceStore: a non-empty file path is required");
  const now = typeof opts.now === "function" ? opts.now : () => Date.now();
  const load = () => {
    let text;
    try { text = readFileSync(path, "utf8"); }
    catch (e) {
      if (e.code === "ENOENT") return [];
      throw new Error(`nonce store unreadable (${path}): ${e.message}`);
    }
    const entries = [];
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      let row;
      try { row = JSON.parse(line); }
      catch { throw new Error(`nonce store corrupt (${path}): unparsable line; refusing to reset replay state`); }
      if (!row || typeof row.key !== "string" || !row.key)
        throw new Error(`nonce store corrupt (${path}): entry without key; refusing to reset replay state`);
      entries.push(row);
    }
    return entries;
  };
  const live = (entries) => entries.filter((e) =>
    !e.expiresAt || Date.parse(e.expiresAt) > now());
  const persist = (entries) => {
    mkdirSync(dirname(path) || ".", { recursive: true });
    const tmp = `${path}.tmp-${process.pid}`;
    writeFileSync(tmp, entries.map((e) => JSON.stringify(e)).join("\n") +
      (entries.length ? "\n" : ""), { mode: 0o600 });
    const fd = openSync(tmp, "r");
    try { fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(tmp, path);
  };
  // Fail fast at construction if an existing store is corrupt, so a
  // misconfigured deployment is loud at startup, not at handoff time.
  load();
  return {
    kind: "file",
    path,
    has(key) { return live(load()).some((e) => e.key === key); },
    consume(key, { expiresAt = null } = {}) {
      const entries = live(load());
      if (entries.some((e) => e.key === key)) return false;
      entries.push({ key, consumedAt: new Date(now()).toISOString(), expiresAt });
      persist(entries);
      return true;
    },
  };
}

// In-memory store with the same interface (tests / single-process
// hosts that prefer the store interface over a raw Set).
export function createMemoryNonceStore() {
  const seen = new Set();
  return {
    kind: "memory",
    has: (key) => seen.has(key),
    consume(key) {
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    },
  };
}
