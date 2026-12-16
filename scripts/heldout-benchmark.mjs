#!/usr/bin/env node
// Held-out benchmark: scenarios that are NOT in the public benchmark
// (scripts/benchmark.mjs / data/benchmark.json / data/benchmark-v2.json)
// and were never used to tune verdict rules.
//
// Integrity protocol:
//   1. data/heldout-scenarios.json was written first, with expected
//      verdicts + protocol rationales, before any held-out row was run.
//   2. Its sha256 was recorded below (LOCKED_DATASET_SHA256) before the
//      first run. This runner refuses to run if the file differs, so
//      expected values cannot be quietly edited after seeing verdicts.
//   3. No verdict rule was changed for this dataset. Misses are
//      published in the output, not tuned away. If a future rule change
//      is motivated by a miss here, this set stops being held-out for
//      that change and a new set must be authored.
//
// Evidence tier: mock fixtures shaped like Horizon account JSON, run
// through the real preflightOne/preflightBatch code path. Ground truth
// is the designed protocol outcome recorded in the dataset, NOT a live
// testnet/mainnet attempt. See docs/heldout-benchmark.md limitations.
//
// Usage:
//   node scripts/heldout-benchmark.mjs              run + write outputs
//   node scripts/heldout-benchmark.mjs --check-only verify lock/overlap/
//                                                   materialization only
//                                                   (no verdict is computed)
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as SDK from "@stellar/stellar-sdk";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const DATASET_PATH = join(ROOT, "data/heldout-scenarios.json");
export const LOCKED_DATASET_SHA256 =
  "d4c5b0c60330db79a2217f0def9756c77a39b5f6fd4a666041b10d5c9f230618";

export function loadDataset() {
  const raw = readFileSync(DATASET_PATH);
  const sha256 = createHash("sha256").update(raw).digest("hex");
  return { dataset: JSON.parse(raw.toString("utf8")), sha256 };
}

export function verifyLock(sha256) {
  if (sha256 !== LOCKED_DATASET_SHA256) {
    throw new Error(
      `held-out dataset hash mismatch: file=${sha256} locked=${LOCKED_DATASET_SHA256}. ` +
      "Expected values were locked before the first run; refusing to run against an edited dataset.");
  }
}

// ---------- materialization (symbolic labels -> fixture addresses) ----------
export function makeMaterializer(dataset) {
  const addr = (label) => SDK.Keypair.fromRawEd25519Seed(
    createHash("sha256").update(dataset.addressSeedNamespace + label).digest()).publicKey();
  const resolve = (sym) => {
    if (sym === "" || sym == null) return "";
    if (typeof sym === "string" && sym.startsWith("MUX:")) {
      const [, label, id] = sym.split(":");
      return new SDK.MuxedAccount(new SDK.Account(addr(label), "0"), id).accountId();
    }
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
    return { accounts, inputs, registry,
             feeStroops: scenario.feeStroops ?? dataset.defaults.feeStroops,
             baseReserveXlm: scenario.baseReserveXlm ?? dataset.defaults.baseReserveXlm };
  }
  return { addr, resolve, materialize };
}

function mockClient(mat) {
  return {
    network: "mock", base: "mock://horizon-fixture-heldout",
    async account(id) {
      const a = mat.accounts[id];
      return a ? { ...JSON.parse(JSON.stringify(a)), id } : null;
    },
    async baseReserve() { return mat.baseReserveXlm; },
    async feeEstimate() {
      return { modeStroops: mat.feeStroops, p90Stroops: mat.feeStroops,
               source: "mock fee estimate (held-out fixture)" };
    },
    async latestLedger() {
      return { sequence: 1, closedAt: new Date().toISOString(),
               baseReserveInStroops: Math.round(mat.baseReserveXlm * 10_000_000) };
    },
  };
}

// ---------- metrics ----------
const round4 = (x) => x == null ? null : Math.round(x * 10000) / 10000;
const ratio = (a, b) => b ? a / b : null;

// Binary view, same convention as the public benchmark: positive class =
// expected hazard/failure (RISKY or WILL_FAIL), negative = expected GO;
// predicted positive = verdict != GO.
export function binaryConfusion(rows) {
  let tp = 0, fp = 0, tn = 0, fn = 0;
  for (const r of rows) {
    const pos = r.expected !== "GO", pred = r.verdict !== "GO";
    if (pos && pred) tp++; else if (!pos && pred) fp++;
    else if (!pos && !pred) tn++; else fn++;
  }
  const precision = ratio(tp, tp + fp), recall = ratio(tp, tp + fn);
  return { n: rows.length, tp, fp, tn, fn,
    accuracy: round4(ratio(tp + tn, rows.length)),
    precision: round4(precision), recall: round4(recall),
    f1: round4(precision != null && recall != null && precision + recall > 0
      ? 2 * precision * recall / (precision + recall) : null),
    falsePositiveRate: round4(ratio(fp, fp + tn)),
    falseNegativeRate: round4(ratio(fn, fn + tp)) };
}

export function multiclass(rows) {
  const labels = ["GO", "RISKY", "WILL_FAIL"];
  const matrix = Object.fromEntries(labels.map((e) =>
    [e, Object.fromEntries(labels.map((v) => [v, 0]))]));
  for (const r of rows) matrix[r.expected][r.verdict]++;
  const perClass = {};
  for (const label of labels) {
    const tp = matrix[label][label];
    const fp = labels.reduce((s, e) => s + (e === label ? 0 : matrix[e][label]), 0);
    const fn = labels.reduce((s, v) => s + (v === label ? 0 : matrix[label][v]), 0);
    const precision = ratio(tp, tp + fp), recall = ratio(tp, tp + fn);
    perClass[label] = { support: tp + fn, tp, fp, fn,
      precision: round4(precision), recall: round4(recall),
      f1: round4(precision != null && recall != null && precision + recall > 0
        ? 2 * precision * recall / (precision + recall) : null) };
  }
  const exact = rows.filter((r) => r.verdict === r.expected).length;
  return { labels, matrix, perClass,
           exactVerdictMatch: round4(ratio(exact, rows.length)), exactCount: exact };
}

export function checkOnly(dataset) {
  const bench = JSON.parse(readFileSync(join(ROOT, "data/benchmark.json"), "utf8"));
  const benchNames = new Set(bench.rows.map((r) => r.name.toLowerCase()));
  const overlap = dataset.scenarios.filter((s) => benchNames.has(s.name.toLowerCase()));
  if (overlap.length) throw new Error(
    "held-out scenario names overlap benchmark.json: " + overlap.map((s) => s.id).join(","));
  const { materialize } = makeMaterializer(dataset);
  let rowCount = 0;
  for (const s of dataset.scenarios) {
    if (s.expected.length !== s.inputs.length)
      throw new Error(`${s.id}: expected/inputs length mismatch`);
    const mat = materialize(s); // throws on malformed symbolic addresses
    for (const input of mat.inputs) {
      for (const field of ["destination", "source", "assetIssuer"]) {
        const v = input[field];
        if (v && !SDK.StrKey.isValidEd25519PublicKey(v) && !SDK.StrKey.isValidMed25519PublicKey(v))
          throw new Error(`${s.id}: materialized ${field} is not a valid StrKey: ${v}`);
      }
    }
    rowCount += s.inputs.length;
  }
  return { scenarios: dataset.scenarios.length, rows: rowCount, nameOverlap: 0 };
}

export async function runHeldout() {
  const { dataset, sha256 } = loadDataset();
  verifyLock(sha256);
  const check = checkOnly(dataset);
  const { preflightOne, preflightBatch } = await import("../src/core.js");
  const { materialize } = makeMaterializer(dataset);
  const rows = [];
  for (const sc of dataset.scenarios) {
    const mat = materialize(sc);
    const client = mockClient(mat);
    const t0 = performance.now();
    const results = mat.inputs.length === 1
      ? [await preflightOne(mat.inputs[0], client, { registry: mat.registry })]
      : await preflightBatch(mat.inputs, client, { registry: mat.registry });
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
    schema: "stellar-preflight/heldout-benchmark@1",
    generatedAt: new Date().toISOString(),
    reproducibility: {
      packageVersion: pkg.version, nodeVersion: process.version,
      command: "node scripts/heldout-benchmark.mjs",
      dataset: "data/heldout-scenarios.json", datasetSha256: sha256,
      datasetLockedAt: dataset.lockedAt,
      note: "Expected verdicts locked by hash before the first run; no verdict rule was changed for this dataset.",
    },
    methodology: {
      evidenceTier: "mock Horizon-shaped fixtures through preflightOne/preflightBatch; ground truth = designed protocol outcome in the locked dataset, not a live attempt",
      separation: dataset.separationNote,
      positiveClass: "expected RISKY or WILL_FAIL; negative = expected GO; predicted positive = verdict != GO (same convention as docs/benchmark.md)",
      batchSemantics: "rows in a group are one preflightBatch call; expected values assume sequential submission in row order, as in the public benchmark",
      check,
    },
    expectedCounts: rows.reduce((m, r) => ((m[r.expected] = (m[r.expected] || 0) + 1), m), {}),
    binary, multiclass: multi, byCategory, misses, rows,
    limitations: [
      "Designed mock scenarios, not wild-account sampling and not live attempts: rates describe this held-out suite only.",
      "Ground truth encodes the dataset author's reading of Stellar protocol semantics; a miss can be a detector gap, a scope boundary (e.g. signer readiness), or a disputed expectation — each miss is published with its rationale for adjudication.",
      "Held-out means not in the public benchmark and never used for tuning; the author had read product documentation, so this is not a blinded evaluation.",
      "The seeded registry (USDC/EURC fixture issuers) mirrors the public benchmark setup; issuer-identity detection is only as good as the registry supplied.",
      "Once a miss here motivates a rule change, this set is no longer held-out for that change; a fresh set must be authored and locked before re-measuring.",
    ],
  };
  mkdirSync(join(ROOT, "data"), { recursive: true });
  mkdirSync(join(ROOT, "docs"), { recursive: true });
  writeFileSync(join(ROOT, "data/heldout-benchmark.json"), JSON.stringify(out, null, 2) + "\n");
  writeFileSync(join(ROOT, "docs/heldout-benchmark.md"), renderDoc(out));
  return out;
}

const pct = (x) => x == null ? "n/a" : (x * 100).toFixed(1) + "%";
function renderDoc(out) {
  const b = out.binary, m = out.multiclass;
  const lines = [
    "# Stellar Pre-Flight — held-out benchmark",
    "",
    `Run ${out.generatedAt} by \`node scripts/heldout-benchmark.mjs\` ` +
    `(package ${out.reproducibility.packageVersion}, Node ${out.reproducibility.nodeVersion}).`,
    `Dataset: [\`data/heldout-scenarios.json\`](../data/heldout-scenarios.json), ` +
    `sha256 \`${out.reproducibility.datasetSha256}\`, locked ${out.reproducibility.datasetLockedAt} ` +
    "before the first run; the runner refuses to run if the hash differs.",
    `Raw rows, inputs, rationales, verdicts and finding codes: [\`data/heldout-benchmark.json\`](../data/heldout-benchmark.json).`,
    "",
    "## Why held-out",
    "",
    "The public benchmark (`docs/benchmark.md`, 128 mock + 26 preserved testnet rows)",
    "is the suite the verdict rules were developed against, so its accuracy is an",
    "in-sample figure. This set is separate: scenario mechanisms that do not appear",
    "in that benchmark (issuer mint/burn and ghost-issuer circulation, partial",
    "authorization, liabilities on the opposite side, reserve combinations, SEP-29",
    "value variants, sequential batch recovery after a failed middle row, duplicate",
    "detection across amount representations and muxed ids, malformed provider",
    "records), with expected verdicts written from protocol semantics and locked by",
    "hash before any row was run. No verdict rule was changed for this dataset, and",
    "misses below are published, not tuned away. Once a miss motivates a rule",
    "change, this set stops being held-out for that change.",
    "",
    "## Methodology",
    "",
    "- Unit: one payment row; batch groups share one `preflightBatch` call and",
    "  expected values assume sequential submission in row order (public-benchmark",
    "  convention).",
    "- Positive class: expected `RISKY`/`WILL_FAIL`; negative: expected `GO`.",
    "  Predicted positive: verdict != `GO`. Precision = TP/(TP+FP),",
    "  recall = TP/(TP+FN), F1 = harmonic mean.",
    "- Evidence tier: mock Horizon-shaped fixtures through the real",
    "  `preflightOne`/`preflightBatch` path, seeded USDC/EURC registry like the",
    "  public benchmark. No live attempt is made or claimed.",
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
      "Each miss's locked rationale is in `data/heldout-scenarios.json` and repeated",
      "per row in `data/heldout-benchmark.json`, so a reader can adjudicate whether",
      "it is a detector gap, a scope boundary, or a disputed expectation. FP =",
      "expected GO but flagged; FN = expected hazard/failure but verdict GO;",
      "severity-mismatch = flagged, but at the wrong severity (RISKY vs WILL_FAIL),",
      "which binary metrics count as a true positive while exact match does not.",
      "");
  }
  lines.push("## Limitations", "",
    ...out.limitations.map((l) => `- ${l}`), "");
  return lines.join("\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.includes("--check-only")) {
    const { dataset, sha256 } = loadDataset();
    verifyLock(sha256);
    console.log(JSON.stringify({ sha256, ...checkOnly(dataset) }, null, 2));
  } else {
    const out = await runHeldout();
    const b = out.binary;
    console.log(`held-out: ${b.n} rows TP=${b.tp} FP=${b.fp} TN=${b.tn} FN=${b.fn} ` +
      `precision=${pct(b.precision)} recall=${pct(b.recall)} F1=${pct(b.f1)} ` +
      `exact=${pct(out.multiclass.exactVerdictMatch)} misses=${out.misses.length}`);
    for (const x of out.misses)
      console.log(`  miss ${x.id} [${x.category}] ${x.name}: expected=${x.expected} verdict=${x.verdict} (${x.type}) findings=${x.findingCodes.join(",") || "-"}`);
  }
}
