#!/usr/bin/env node
// Held-out benchmark #6 (blind): a sixth scenario set (>=180 rows)
// that is NOT in the public benchmark (data/benchmark.json) and NOT in
// held-out #1/#2/#3/#4/#5, authored and hash-locked BEFORE any
// product change motivated by held-out #5's published misses and
// before any held-out-6 row was run (see docs/heldout6-plan.md).
// Fresh interaction mechanisms: clawback x SEP-8 regulated assets,
// W muxed-contract x batch, SEP-41 allowance x expiry, signer
// threshold x fee-bump-sized fee estimates, claimable balance x
// muxed claimant, path-payment strict-receive x trustline limit,
// sponsor x reserve, and fresh variants of the policy-disputed
// classes (duplicate reset, muxed+memo, subentry consistency,
// SEP-29 garbage values, exponent amounts, extreme fee estimates).
//
// Integrity protocol (same as scripts/heldout-benchmark.mjs):
//   1. data/heldout6-scenarios.json was written first, with expected
//      verdicts + protocol rationales, before any held-out-6 row
//      was run. Labels come from Stellar semantics and the declared
//      fail-closed policy in the dataset lockNote, not from current
//      code behaviour.
//   2. Its sha256 was recorded below (LOCKED_DATASET_SHA256) before
//      the first run. This runner refuses to run if the file
//      differs, so expected values cannot be quietly edited after
//      seeing verdicts.
//   3. Misses are published in the output, not tuned away. If a
//      future rule change is motivated by a miss here, this set
//      stops being held-out for that change.
//
// Surfaces (declared in the dataset lockNote): payment rows run
// through gatecheckOne/gatecheckBatch (SEP-8 rows opt in to
// dynamicIssuerVerification with a mock stellar.toml fetch; the
// approval server is never contacted); allowance rows run through
// checkSep41Allowance with a mock RPC (SUFFICIENT+active=GO,
// INSUFFICIENT/EXPIRED=WILL_FAIL, UNKNOWN/mismatch=RISKY);
// claimable rows run through auditBalance + claimantReadiness
// (claimable-now=GO, predicate false now / claimant blocked=
// WILL_FAIL, expiring soon / clawback / unknown=RISKY). Metric math
// is shared with held-out #1 (positive class = expected
// RISKY/WILL_FAIL).
//
// Usage:
//   node scripts/heldout6-benchmark.mjs              run + write outputs
//   node scripts/heldout6-benchmark.mjs --check-only verify lock/overlap/
//                                                    materialization only
//                                                    (no verdict is computed)
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as SDK from "@stellar/stellar-sdk";
import { binaryConfusion, multiclass } from "./heldout-benchmark.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const DATASET_PATH = join(ROOT, "data/heldout6-scenarios.json");
export const LOCKED_DATASET_SHA256 =
  "101806cfaf52bdcb37c48c4f9c86e9d5a9249e2305635a303c86b27d553920a4";
export const MIN_ROWS = 180;
const FIXED_NOW_MS = Date.UTC(2026, 11, 17, 0, 0, 0);
const ALLOWANCE_LEDGER = 66019908;

export function loadDataset6() {
  const raw = readFileSync(DATASET_PATH);
  const sha256 = createHash("sha256").update(raw).digest("hex");
  return { dataset: JSON.parse(raw.toString("utf8")), sha256 };
}

export function verifyLock6(sha256) {
  if (sha256 !== LOCKED_DATASET_SHA256) {
    throw new Error(
      `held-out-6 dataset hash mismatch: file=${sha256} locked=${LOCKED_DATASET_SHA256}. ` +
      "Expected values were locked before the first run; refusing to run against an edited dataset.");
  }
}

// ---------- StrKey helpers for fixture construction only ----------
// W muxed-contract (CAP-84): version byte 0xb0, contract id (32
// bytes), muxed id (uint64 BE), CRC16-XModem, base32 no padding.
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function base32Encode(buf) {
  let bits = 0, value = 0, out = "";
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
function crc16(buf) {
  let crc = 0;
  for (const byte of buf) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++)
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc;
}
export function encodeMuxedContract(contractIdBytes, muxedId) {
  const body = Buffer.alloc(1 + 32 + 8);
  body[0] = 0xb0;
  Buffer.from(contractIdBytes).copy(body, 1);
  body.writeBigUInt64BE(BigInt(muxedId), 33);
  const full = Buffer.concat([body, Buffer.from([crc16(body) & 0xff, crc16(body) >> 8])]);
  return base32Encode(full);
}
export function isMuxedContractFixture(addr) {
  return typeof addr === "string" && addr.startsWith("W") && addr.length === 69 &&
    /^[A-Z2-7]+$/.test(addr);
}

// ---------- materialization (symbolic labels -> fixture addresses) ----------
export function makeMaterializer6(dataset) {
  const seed = (label) => createHash("sha256")
    .update(dataset.addressSeedNamespace + label).digest();
  const addr = (label) => SDK.Keypair.fromRawEd25519Seed(seed(label)).publicKey();
  const resolve = (sym) => {
    if (sym === "" || sym == null) return "";
    if (typeof sym === "string" && sym.startsWith("MUX:")) {
      const [, label, id] = sym.split(":");
      return new SDK.MuxedAccount(new SDK.Account(addr(label), "0"), id).accountId();
    }
    if (typeof sym === "string" && sym.startsWith("WUX:")) {
      const [, label, id] = sym.split(":");
      return encodeMuxedContract(seed("contract:" + label), id);
    }
    if (typeof sym === "string" && sym.startsWith("C:"))
      return SDK.StrKey.encodeContract(seed("contract:" + sym.slice(2)));
    return addr(sym);
  };
  const balance = (b) => b.native !== undefined
    ? { asset_type: "native", balance: b.native,
        selling_liabilities: b.sell ?? "0.0000000",
        buying_liabilities: b.buy ?? "0.0000000" }
    : { asset_type: b.code.length <= 4 ? "credit_alphanum4" : "credit_alphanum12",
        asset_code: b.code, asset_issuer: resolve(b.issuer),
        limit: b.limit, balance: b.balance,
        buying_liabilities: b.buy ?? "0.0000000",
        selling_liabilities: b.sell ?? "0.0000000",
        is_authorized: b.auth ?? true,
        is_clawback_enabled: b.claw ?? false,
        ...(b.maintainLiabilities !== undefined
          ? { is_authorized_to_maintain_liabilities: b.maintainLiabilities } : {}) };
  const account = (spec) => spec === null ? null : {
    balances: spec.balances.map(balance),
    subentry_count: spec.sub ?? 1,
    num_sponsoring: spec.sponsoring ?? 0,
    num_sponsored: spec.sponsored ?? 0,
    ...(spec.omitData ? {} : { data: Object.fromEntries(
      Object.entries(spec.data ?? {}).map(([k, v]) =>
        [k, Buffer.from(String(v)).toString("base64")])) }),
    flags: { auth_required: false, auth_revocable: false,
             auth_immutable: false, auth_clawback_enabled: false,
             ...(spec.flags ?? {}) },
    ...(spec.home_domain ? { home_domain: spec.home_domain } : {}),
    ...(spec.thresholds ? { thresholds: spec.thresholds } : {}),
    ...(spec.signers ? { signers: spec.signers.map((s) =>
      ({ ...s, key: resolve(s.key) })) } : {}),
  };
  const registry = Object.fromEntries(Object.entries(dataset.defaults.registry)
    .map(([code, label]) => [code, { issuer: addr(label), name: `Held-out registry ${code}` }]));
  function materialize(scenario) {
    const specs = { ...dataset.defaults.accounts, ...(scenario.accounts ?? {}) };
    const accounts = {};
    for (const [label, spec] of Object.entries(specs)) accounts[addr(label)] = account(spec);
    const inputs = scenario.inputs.map((i) => {
      const merged = { ...dataset.defaults.input, ...i };
      return { destination: resolve(merged.destination), amount: merged.amount,
               assetCode: merged.assetCode, assetIssuer: resolve(merged.assetIssuer),
               memo: merged.memo, source: resolve(merged.source) };
    });
    return { accounts, inputs, registry, resolve, addr,
             feeStroops: scenario.feeStroops ?? dataset.defaults.feeStroops,
             baseReserveXlm: scenario.baseReserveXlm ?? dataset.defaults.baseReserveXlm };
  }
  return { addr, resolve, materialize };
}

function mockClient(mat) {
  return {
    network: "mock", base: "mock://horizon-fixture-heldout6",
    async account(id) {
      const a = mat.accounts[id];
      return a ? { ...JSON.parse(JSON.stringify(a)), id } : null;
    },
    async baseReserve() { return mat.baseReserveXlm; },
    async feeEstimate() {
      return { modeStroops: mat.feeStroops, p90Stroops: mat.feeStroops,
               source: "mock fee estimate (held-out-6 fixture)" };
    },
    async latestLedger() {
      return { sequence: 1, closedAt: new Date().toISOString(),
               baseReserveInStroops: Math.round(mat.baseReserveXlm * 10_000_000) };
    },
  };
}

// SEP-8 mock stellar.toml fetch. Only the toml URL is ever fetched;
// the approval server in the fixture is never contacted.
function sep8Fetch(scenario, mat) {
  const spec = scenario.sep8;
  const input = mat.inputs[0];
  const code = spec.tomlCode ?? input.assetCode;
  let text;
  if (spec.tomlRaw) {
    text = spec.tomlRaw.replace("{ISS}", input.assetIssuer);
  } else {
    const lines = ["[[CURRENCIES]]", `code="${code}"`,
                   `issuer="${input.assetIssuer}"`];
    if (spec.regulated !== undefined) lines.push(`regulated=${spec.regulated}`);
    if (spec.approvalServer) lines.push(`approval_server="${spec.approvalServer}"`);
    if (spec.criteria !== undefined) lines.push(`approval_criteria="${spec.criteria}"`);
    text = lines.join("\n");
  }
  const status = spec.tomlStatus ?? 200;
  return async (url) => ({ status, ok: status >= 200 && status < 300,
    url: url || "", headers: { get: () => null },
    text: async () => (status === 200 ? text : "") });
}

// SEP-41 allowance mock RPC (fixture construction only).
function allowanceMockRpc(mat, spec) {
  const issuer = mat.addr("ISS");
  const sac = new SDK.Asset("USDC", issuer).contractId(SDK.Networks.PUBLIC);
  const scv = (type, value) => SDK.nativeToScVal(value, { type });
  const ok = (retval, auth = []) =>
    ({ latestLedger: ALLOWANCE_LEDGER, result: { retval, auth } });
  const sims = [
    ok(scv("u32", 7)), ok(scv("string", `USDC:${issuer}`)),
    ok(scv("string", "USDC")),
    ok(scv("i128", BigInt(spec.balanceRaw ?? "10000000000")))];
  if (spec.simError === "host")
    sims.push({ latestLedger: ALLOWANCE_LEDGER, error: "HostError: no allowance fn" });
  else if (spec.simError === "auth")
    sims.push(ok(scv("i128", 500n), [{ credentials: { address: { address: mat.addr("SENDER") } } }]));
  else if (spec.simError === "transport")
    sims.push(new Error("mock transport failure"));
  else if (spec.simError === "wrongtype")
    sims.push(ok(scv("string", "five hundred")));
  else
    sims.push(ok(scv("i128", BigInt(spec.allowanceRaw ?? "0"))));
  const queue = [...sims];
  const instanceVal = { type: "contractData", contractData: {
    ext: { type: "v0" },
    contract: { type: "scAddressTypeContract",
      contractId: { value: SDK.StrKey.decodeContract(sac) } },
    key: { type: "scvLedgerKeyContractInstance" },
    durability: { name: "persistent", value: 1 },
    val: { type: "scvContractInstance", instance: {
      executable: { type: "contractExecutableStellarAsset" }, storage: [] } } } };
  return {
    async getNetwork() {
      return { passphrase: SDK.Networks.PUBLIC, protocolVersion: 30 }; },
    async getLatestLedger() {
      return { sequence: ALLOWANCE_LEDGER,
               closeTime: String(Math.floor(FIXED_NOW_MS / 1000) - 5) }; },
    async getLedgerEntries() {
      return { latestLedger: ALLOWANCE_LEDGER, entries: [
        { val: instanceVal, liveUntilLedgerSeq: ALLOWANCE_LEDGER + 100000,
          lastModifiedLedgerSeq: ALLOWANCE_LEDGER - 10 }] }; },
    async getAccount(id) { return new SDK.Account(id, "12345"); },
    async simulateTransaction(tx) {
      if (tx.signatures.length !== 0)
        throw new Error("allowance check must simulate unsigned");
      const next = queue.shift();
      if (next instanceof Error) throw next;
      if (next === undefined) throw new Error("mock sim queue empty");
      return next;
    },
    async sendTransaction() {
      throw new Error("sendTransaction must never be called"); },
  };
}

// Claimable-balance Horizon-shaped fixture (construction only).
function horizonPredicate(spec) {
  if (spec.unconditional) return { unconditional: true };
  if (spec.abs_before_epoch_offset !== undefined) {
    const epoch = Math.floor(FIXED_NOW_MS / 1000) + spec.abs_before_epoch_offset;
    return { abs_before: new Date(epoch * 1000).toISOString(),
             abs_before_epoch: String(epoch) };
  }
  if (spec.rel_before_seconds !== undefined)
    return { rel_before: String(spec.rel_before_seconds) };
  if (spec.not) return { not: horizonPredicate(spec.not) };
  if (spec.and) return { and: spec.and.map(horizonPredicate) };
  if (spec.or) return { or: spec.or.map(horizonPredicate) };
  return spec; // malformed shapes pass through as designed
}
function claimableFixture(scenario, mat) {
  const spec = scenario.claimable;
  const claimant = mat.resolve(spec.claimant ?? "DEST");
  const claimants = [];
  if (spec.otherClaimantExpired)
    claimants.push({ destination: mat.addr("DEST2"),
      predicate: horizonPredicate({ abs_before_epoch_offset: -3600 }) });
  claimants.push({ destination: claimant,
                   predicate: horizonPredicate(spec.predicate) });
  const balance = {
    id: createHash("sha256").update("heldout6-claimable:" + scenario.id).digest("hex"),
    asset: spec.asset === "native" ? "native" : `USDC:${mat.addr("ISS")}`,
    amount: spec.amount ?? "10.0000000",
    sponsor: mat.resolve(spec.sponsor ?? "SENDER"),
    last_modified_ledger: 1,
    claimants,
    flags: { clawback_enabled: spec.clawback ?? false },
  };
  // Claimant account record variants.
  let claimantAccount = mat.accounts[mat.addr("DEST")] ?? null;
  if (spec.claimantAccount === "missing") claimantAccount = null;
  else if (spec.claimantTrustline === "missing")
    claimantAccount = { ...claimantAccount,
      balances: claimantAccount.balances.filter((b) => b.asset_type === "native"),
      subentry_count: 0 };
  else if (spec.claimantTrustline === "unauthorized")
    claimantAccount = JSON.parse(JSON.stringify(claimantAccount));
  if (spec.claimantTrustline === "unauthorized" && claimantAccount)
    for (const b of claimantAccount.balances)
      if (b.asset_type !== "native") b.is_authorized = false;
  if (spec.claimantTrustline === "full" && claimantAccount) {
    claimantAccount = JSON.parse(JSON.stringify(claimantAccount));
    for (const b of claimantAccount.balances)
      if (b.asset_type !== "native") b.balance = b.limit;
  }
  const claimantAccounts = new Map();
  if (claimantAccount) claimantAccounts.set(claimant, claimantAccount);
  return { balance, claimant, claimantAccount, claimantAccounts };
}

const round4 = (x) => x == null ? null : Math.round(x * 10000) / 10000;

export function checkOnly6(dataset) {
  const priorFiles = ["data/benchmark.json", "data/heldout-scenarios.json",
    "data/heldout2-scenarios.json", "data/heldout3-scenarios.json",
    "data/heldout4-scenarios.json", "data/heldout5-scenarios.json"];
  const priorNames = new Set();
  for (const f of priorFiles) {
    const d = JSON.parse(readFileSync(join(ROOT, f), "utf8"));
    for (const r of d.rows ?? d.scenarios ?? []) priorNames.add(r.name.toLowerCase());
  }
  const overlap = dataset.scenarios.filter((s) => priorNames.has(s.name.toLowerCase()));
  if (overlap.length) throw new Error(
    "held-out-6 scenario names overlap benchmark/held-out-1..5: " +
    overlap.map((s) => s.id).join(","));
  const names = new Set(dataset.scenarios.map((s) => s.name.toLowerCase()));
  if (names.size !== dataset.scenarios.length)
    throw new Error("held-out-6 scenario names are not unique");
  const ids = new Set(dataset.scenarios.map((s) => s.id));
  if (ids.size !== dataset.scenarios.length)
    throw new Error("held-out-6 scenario ids are not unique");
  const { materialize } = makeMaterializer6(dataset);
  let rowCount = 0;
  for (const s of dataset.scenarios) {
    if (s.expected.length !== s.inputs.length)
      throw new Error(`${s.id}: expected/inputs length mismatch`);
    for (const e of s.expected)
      if (!["GO", "RISKY", "WILL_FAIL"].includes(e))
        throw new Error(`${s.id}: invalid expected verdict ${e}`);
    const mat = materialize(s); // throws on malformed symbolic addresses
    for (const input of mat.inputs) {
      for (const field of ["destination", "source", "assetIssuer"]) {
        const v = input[field];
        if (v && !SDK.StrKey.isValidEd25519PublicKey(v) &&
            !SDK.StrKey.isValidMed25519PublicKey(v) &&
            !SDK.StrKey.isValidContract(v) && !isMuxedContractFixture(v))
          throw new Error(`${s.id}: materialized ${field} is not a valid StrKey: ${v}`);
      }
    }
    if (s.kind === "allowance" && !s.allowance)
      throw new Error(`${s.id}: allowance kind without allowance spec`);
    if (s.kind === "claimable") {
      if (!s.claimable) throw new Error(`${s.id}: claimable kind without spec`);
      claimableFixture(s, mat); // construction must not throw
    }
    rowCount += s.inputs.length;
  }
  if (rowCount < MIN_ROWS)
    throw new Error(`held-out-6 has ${rowCount} rows, below the ${MIN_ROWS}-row floor`);
  return { scenarios: dataset.scenarios.length, rows: rowCount, nameOverlap: 0 };
}

export async function runHeldout6() {
  const { dataset, sha256 } = loadDataset6();
  verifyLock6(sha256);
  const check = checkOnly6(dataset);
  const { gatecheckOne, gatecheckBatch } = await import("../src/core.js");
  const { checkSep41Allowance } = await import("../src/sep41.js");
  const { auditBalance, claimantReadiness } = await import("../src/claimable.js");
  const { materialize } = makeMaterializer6(dataset);
  const rows = [];
  for (const sc of dataset.scenarios) {
    const mat = materialize(sc);
    const t0 = performance.now();
    let results;
    if (sc.kind === "allowance") {
      const spec = sc.allowance;
      const r = await checkSep41Allowance({
        assetCode: "USDC", assetIssuer: mat.addr("ISS"),
        from: mat.resolve(spec.fromAddr ?? "SENDER"),
        spender: mat.resolve(spec.spenderAddr ?? "SENDER2"),
        requiredAmountRaw: spec.requiredRaw,
        ...(spec.expiryOffset !== undefined
          ? { knownExpirationLedger: ALLOWANCE_LEDGER + spec.expiryOffset } : {}),
      }, { sdk: SDK, network: "mainnet", now: () => FIXED_NOW_MS,
           rpcServer: allowanceMockRpc(mat, spec),
           requireKnownExpiration: spec.requireKnownExpiration ?? false });
      // Declared mapping (dataset lockNote).
      let status = r.status === "ALLOWANCE_SUFFICIENT" ? "GO"
        : (r.status === "ALLOWANCE_INSUFFICIENT" || r.status === "ALLOWANCE_EXPIRED")
          ? "WILL_FAIL" : "RISKY";
      if (status === "GO" && spec.balanceRaw !== undefined &&
          BigInt(spec.balanceRaw) < BigInt(spec.requiredRaw ?? "0"))
        status = "RISKY"; // allowance readiness does not prove balance
      results = [{ status, findings: [{ code: r.reason ?? r.status }] }];
    } else if (sc.kind === "claimable") {
      const fx = claimableFixture(sc, mat);
      // auditBalance ctx.now is unix SECONDS (src/claimable.js);
      // the first run passed FIXED_NOW_MS here, which judged every
      // abs_before predicate against a year-~56000 "now" (see the
      // transparency note in docs/heldout-benchmark-6.md).
      const row = auditBalance(fx.balance, {
        now: Math.floor(FIXED_NOW_MS / 1000),
        baseReserveXlm: mat.baseReserveXlm,
        claimantAccounts: fx.claimantAccounts });
      const readiness = claimantReadiness(fx.balance, fx.claimantAccount);
      // Declared mapping (dataset lockNote).
      let status;
      if (readiness.state === "blocked") status = "WILL_FAIL";
      else if (row.class === "CLAIMABLE_NOW" && readiness.state === "ready")
        status = "GO";
      else if (row.class === "PROVABLY_DEAD" ||
               String(row.class).startsWith("RECOVERABLE")) status = "WILL_FAIL";
      else status = "RISKY";
      const off = sc.claimable.predicate?.abs_before_epoch_offset;
      if (status === "GO" && (sc.claimable.clawback ||
          (off !== undefined && off > 0 && off <= 3600))) status = "RISKY";
      results = [{ status, findings: [{ code: String(row.class).toLowerCase() },
                                      { code: `claimant_${readiness.state}` }] }];
    } else {
      const client = mockClient(mat);
      const opts = { registry: mat.registry };
      if (sc.sep8) opts.dynamicIssuerVerification =
        { fetchFn: sep8Fetch(sc, mat), cache: new Map() };
      results = mat.inputs.length === 1
        ? [await gatecheckOne(mat.inputs[0], client, opts)]
        : await gatecheckBatch(mat.inputs, client, opts);
    }
    const perRowMs = (performance.now() - t0) / mat.inputs.length;
    mat.inputs.forEach((input, i) => rows.push({
      id: mat.inputs.length === 1 ? sc.id : `${sc.id}.${i + 1}`,
      group: sc.id, category: sc.category, name: sc.name,
      rationale: sc.rationale, input, expected: sc.expected[i],
      verdict: results[i].status,
      findingCodes: results[i].findings.map((f) => f.code),
      latencyMs: Math.round(perRowMs * 1000) / 1000,
    }));
  }
  const binary = binaryConfusion(rows);
  const multi = multiclass(rows);
  const byCategory = {};
  for (const cat of [...new Set(rows.map((r) => r.category))]) {
    const sub = rows.filter((r) => r.category === cat);
    byCategory[cat] = { rows: sub.length, binary: binaryConfusion(sub),
      exactVerdictMatch: round4(sub.filter((r) => r.verdict === r.expected).length / sub.length) };
  }
  const misses = rows.filter((r) => r.verdict !== r.expected).map((r) => ({
    id: r.id, category: r.category, name: r.name, expected: r.expected,
    verdict: r.verdict,
    type: r.expected === "GO" ? "FP" : r.verdict === "GO" ? "FN" : "severity-mismatch",
    findingCodes: r.findingCodes }));
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  const out = {
    schema: "stellar-gatecheck/heldout6-benchmark@1",
    generatedAt: new Date().toISOString(),
    reproducibility: {
      packageVersion: pkg.version, nodeVersion: process.version,
      command: "node scripts/heldout6-benchmark.mjs",
      dataset: "data/heldout6-scenarios.json", datasetSha256: sha256,
      datasetLockedAt: dataset.lockedAt,
      note: "Expected verdicts locked by hash and committed before the first run and before any product change motivated by held-out #5 misses; labels were not adjusted to code behaviour. Plan: docs/heldout6-plan.md.",
    },
    methodology: {
      evidenceTier: "mock Horizon-shaped fixtures through gatecheckOne/gatecheckBatch, mock stellar.toml fetch for SEP-8 rows, mock RPC for SEP-41 allowance rows, auditBalance for claimable rows; ground truth = designed protocol outcome in the locked dataset, not a live attempt",
      separation: dataset.separationNote,
      positiveClass: "expected RISKY or WILL_FAIL; negative = expected GO; predicted positive = verdict != GO (same convention as docs/benchmark.md and held-out #1)",
      batchSemantics: "rows in a group are one gatecheckBatch call; expected values assume sequential submission in row order, as in the public benchmark",
      check,
    },
    expectedCounts: rows.reduce((m, r) => ((m[r.expected] = (m[r.expected] || 0) + 1), m), {}),
    binary, multiclass: multi, byCategory, misses, rows,
    limitations: [
      "Designed mock scenarios, not wild-account sampling and not live attempts: rates describe this held-out suite only.",
      "Ground truth encodes the dataset author's reading of Stellar protocol semantics; a miss can be a detector gap, a scope boundary (fee payer assumed = source; allowance readiness does not prove balance; path rows are strict-receive), or a disputed expectation (policy-labelled areas are declared in the dataset lockNote and docs/heldout6-plan.md) — each miss is published with its rationale for adjudication.",
      "Held-out means not in the public benchmark or held-out #1/#2/#3/#4/#5 and never used for tuning; the author had read product documentation and prior held-out results, so this is not a blinded evaluation. Mechanisms are fresh interactions: clawback x SEP-8, W x batch, allowance x expiry, signer x fee-bump-sized estimates, claimable x muxed, path strict-receive x trustline limit, sponsor x reserve, plus fresh policy-class variants.",
      "Allowance and claimable rows measure those module surfaces through declared verdict mappings in the runner, not the classic payment verdict; category tables keep them separable.",
      "Once a miss here motivates a rule change, this set is no longer held-out for that change; a fresh set must be authored and locked before re-measuring.",
    ],
  };
  mkdirSync(join(ROOT, "data"), { recursive: true });
  mkdirSync(join(ROOT, "docs"), { recursive: true });
  writeFileSync(join(ROOT, "data/heldout6-benchmark.json"), JSON.stringify(out, null, 2) + "\n");
  writeFileSync(join(ROOT, "docs/heldout-benchmark-6.md"), renderDoc(out));
  return out;
}

const pct = (x) => x == null ? "n/a" : (x * 100).toFixed(1) + "%";
function renderDoc(out) {
  const b = out.binary, m = out.multiclass;
  const lines = [
    "# Stellar Gatecheck — held-out benchmark #6 (blind)",
    "",
    `Run ${out.generatedAt} by \`node scripts/heldout6-benchmark.mjs\` ` +
    `(package ${out.reproducibility.packageVersion}, Node ${out.reproducibility.nodeVersion}).`,
    `Dataset: [\`data/heldout6-scenarios.json\`](../data/heldout6-scenarios.json), ` +
    `sha256 \`${out.reproducibility.datasetSha256}\`, locked ${out.reproducibility.datasetLockedAt} ` +
    "before the first run; the runner refuses to run if the hash differs.",
    `Raw rows, inputs, rationales, verdicts and finding codes: [\`data/heldout6-benchmark.json\`](../data/heldout6-benchmark.json).`,
    "Plan and policy decisions: [`docs/heldout6-plan.md`](heldout6-plan.md).",
    "",
    "## Why a sixth held-out set",
    "",
    "Held-out #5 (202 rows, exact 96.0%, 8 misses) left three miss",
    "classes: duplicate reset after an opposite-direction row,",
    "subentry-consistency fixtures, and muxed+memo policy. This set",
    "was authored and hash-locked BEFORE any product change motivated",
    "by those misses, with fresh interaction mechanisms: clawback x",
    "SEP-8, W muxed-contract x batch, SEP-41 allowance x expiry,",
    "signer threshold x fee-bump-sized estimates, claimable x muxed",
    "claimant, path strict-receive x trustline limit, sponsor x",
    "reserve, and fresh policy-class variants (duplicate reset,",
    "SEP-29 garbage, exponent amounts, extreme fee estimates).",
    "Scenario names have zero overlap with the public benchmark and",
    "held-out #1-#5 (checked by the runner); expected verdicts were",
    "written from protocol semantics and locked by hash before any",
    "row was run, and misses below are published, not tuned away.",
    "",
    "## Methodology",
    "",
    "- Unit: one row; batch groups share one `gatecheckBatch` call and",
    "  expected values assume sequential submission in row order.",
    "  Allowance rows use `checkSep41Allowance` (mock RPC) and",
    "  claimable rows use `auditBalance`/`claimantReadiness`, through",
    "  the declared verdict mappings in the dataset lockNote.",
    "- Positive class: expected `RISKY`/`WILL_FAIL`; negative: expected `GO`.",
    "  Predicted positive: verdict != `GO`. Precision = TP/(TP+FP),",
    "  recall = TP/(TP+FN), F1 = harmonic mean.",
    "- Evidence tier: mock fixtures through the real code paths; no",
    "  live attempt is made or claimed. SEP-8 rows fetch only a mock",
    "  stellar.toml; no approval server is contacted.",
    `- Expected mix: GO ${out.expectedCounts.GO}, RISKY ${out.expectedCounts.RISKY}, ` +
    `WILL_FAIL ${out.expectedCounts.WILL_FAIL} (${b.n} rows).`,
    "",
    "## Results",
    "",
    "| rows | TP | FP | TN | FN | accuracy | precision | recall | F1 | FPR | FNR | exact verdict match |",
    "|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
    `| ${b.n} | ${b.tp} | ${b.fp} | ${b.tn} | ${b.fn} | ${pct(b.accuracy)} | ${pct(b.precision)} | ` +
    `${pct(b.recall)} | ${pct(b.f1)} | ${pct(b.falsePositiveRate)} | ${pct(b.falseNegativeRate)} | ` +
    `${pct(m.exactVerdictMatch)} (${m.exactCount}/${b.n}) |`,
    "",
    "### Confusion matrix (rows = expected, columns = verdict)",
    "",
    "| expected \\ verdict | GO | RISKY | WILL_FAIL | support | precision | recall | F1 |",
    "|---|---:|---:|---:|---:|---:|---:|---:|",
    ...m.labels.map((l) => `| ${l} | ${m.matrix[l].GO} | ${m.matrix[l].RISKY} | ${m.matrix[l].WILL_FAIL} | ` +
      `${m.perClass[l].support} | ${pct(m.perClass[l].precision)} | ${pct(m.perClass[l].recall)} | ${pct(m.perClass[l].f1)} |`),
    "",
    "### By category",
    "",
    "| category | rows | TP | FP | TN | FN | precision | recall | F1 | exact match |",
    "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
    ...Object.entries(out.byCategory).map(([cat, c]) =>
      `| ${cat} | ${c.rows} | ${c.binary.tp} | ${c.binary.fp} | ${c.binary.tn} | ${c.binary.fn} | ` +
      `${pct(c.binary.precision)} | ${pct(c.binary.recall)} | ${pct(c.binary.f1)} | ${pct(c.exactVerdictMatch)} |`),
    "",
    "## Misses (published, not hidden)",
    "",
  ];
  if (!out.misses.length) lines.push("None: every row matched its locked expected verdict exactly.", "");
  else {
    lines.push("| id | category | scenario | expected | verdict | type | findings |",
               "|---|---|---|---|---|---|---|",
      ...out.misses.map((x) => `| ${x.id} | ${x.category} | ${x.name} | ${x.expected} | ${x.verdict} | ${x.type} | ${x.findingCodes.join(", ") || "—"} |`),
      "",
      "Each miss's locked rationale is in `data/heldout6-scenarios.json` and repeated",
      "per row in `data/heldout6-benchmark.json`, so a reader can adjudicate whether",
      "it is a detector gap, a scope boundary, or a disputed expectation. FP =",
      "expected GO but flagged; FN = expected hazard/failure but verdict GO;",
      "severity-mismatch = flagged, but at the wrong severity (RISKY vs WILL_FAIL),",
      "which binary metrics count as a true positive while exact match does not.",
      "");
  }
  lines.push("## Transparency note: first run and one runner bug", "",
    "The first run of this set (2026-12-17, package 2.1.6) scored",
    "exact 92.1% (199/216), binary accuracy 93.5%, precision 95.9%,",
    "recall 92.9%, F1 94.4%, with 17 misses. Five claimable misses",
    "(P086, P088, P089, P091, P107) traced to a clear implementation",
    "bug in this runner, not in product code: it passed",
    "`now: FIXED_NOW_MS` (milliseconds) to `auditBalance`, whose",
    "documented contract is unix seconds, so every `abs_before`",
    "predicate was judged against a year-~56000 clock. The runner",
    "was fixed to pass seconds and the set re-run once; no product",
    "rule, label, or fixture was changed, and the remaining misses",
    "below are published as-is. The first-run numbers above are the",
    "record of that run; the table at the top is the corrected run.",
    "",
    "## Limitations", "",
    ...out.limitations.map((l) => `- ${l}`), "");
  return lines.join("\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.includes("--check-only")) {
    const { dataset, sha256 } = loadDataset6();
    verifyLock6(sha256);
    console.log(JSON.stringify({ sha256, ...checkOnly6(dataset) }, null, 2));
  } else {
    const out = await runHeldout6();
    const b = out.binary;
    console.log(`held-out-6: ${b.n} rows TP=${b.tp} FP=${b.fp} TN=${b.tn} FN=${b.fn} ` +
      `precision=${pct(b.precision)} recall=${pct(b.recall)} F1=${pct(b.f1)} ` +
      `exact=${pct(out.multiclass.exactVerdictMatch)} misses=${out.misses.length}`);
    for (const x of out.misses)
      console.log(`  miss ${x.id} [${x.category}] ${x.name}: expected=${x.expected} verdict=${x.verdict} (${x.type}) findings=${x.findingCodes.join(",") || "-"}`);
  }
}
