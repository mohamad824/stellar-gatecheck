#!/usr/bin/env node
// Held-out benchmark #2: a second, larger scenario set (>=150 rows)
// that is NOT in the public benchmark (data/benchmark.json) and NOT in
// held-out #1 (data/heldout-scenarios.json), and was never used to tune
// verdict rules.
//
// Integrity protocol (same as scripts/heldout-benchmark.mjs):
//   1. data/heldout2-scenarios.json was written first, with expected
//      verdicts + protocol rationales, before any held-out-2 row was run.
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
// testnet/mainnet attempt. See docs/heldout-benchmark-2.md limitations.
// Materialization and metric math are reused from
// scripts/heldout-benchmark.mjs so both held-out sets are measured
// identically (positive class = expected RISKY/WILL_FAIL).
//
// Usage:
//   node scripts/heldout2-benchmark.mjs              run + write outputs
//   node scripts/heldout2-benchmark.mjs --check-only verify lock/overlap/
//                                                    materialization only
//                                                    (no verdict is computed)
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as SDK from "@stellar/stellar-sdk";
import { makeMaterializer, binaryConfusion, multiclass }
  from "./heldout-benchmark.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const DATASET_PATH = join(ROOT, "data/heldout2-scenarios.json");
export const LOCKED_DATASET_SHA256 =
  "4c2b88de82580ee72c02c9d2acc8c8cc94b5b9d8945582db841b82dcbe4a1712";
export const MIN_ROWS = 150;

export function loadDataset2() {
  const raw = readFileSync(DATASET_PATH);
  const sha256 = createHash("sha256").update(raw).digest("hex");
  return { dataset: JSON.parse(raw.toString("utf8")), sha256 };
}

export function verifyLock2(sha256) {
  if (sha256 !== LOCKED_DATASET_SHA256) {
    throw new Error(
      `held-out-2 dataset hash mismatch: file=${sha256} locked=${LOCKED_DATASET_SHA256}. ` +
      "Expected values were locked before the first run; refusing to run against an edited dataset.");
  }
}

function mockClient(mat) {
  return {
    network: "mock", base: "mock://horizon-fixture-heldout2",
    async account(id) {
      const a = mat.accounts[id];
      return a ? { ...JSON.parse(JSON.stringify(a)), id } : null;
    },
    async baseReserve() { return mat.baseReserveXlm; },
    async feeEstimate() {
      return { modeStroops: mat.feeStroops, p90Stroops: mat.feeStroops,
               source: "mock fee estimate (held-out-2 fixture)" };
    },
    async latestLedger() {
      return { sequence: 1, closedAt: new Date().toISOString(),
               baseReserveInStroops: Math.round(mat.baseReserveXlm * 10_000_000) };
    },
  };
}

const round4 = (x) => x == null ? null : Math.round(x * 10000) / 10000;

export function checkOnly2(dataset) {
  const bench = JSON.parse(readFileSync(join(ROOT, "data/benchmark.json"), "utf8"));
  const held1 = JSON.parse(readFileSync(join(ROOT, "data/heldout-scenarios.json"), "utf8"));
  const priorNames = new Set([
    ...bench.rows.map((r) => r.name.toLowerCase()),
    ...held1.scenarios.map((s) => s.name.toLowerCase())]);
  const overlap = dataset.scenarios.filter((s) => priorNames.has(s.name.toLowerCase()));
  if (overlap.length) throw new Error(
    "held-out-2 scenario names overlap benchmark/held-out-1: " +
    overlap.map((s) => s.id).join(","));
  const ids = new Set(dataset.scenarios.map((s) => s.id));
  if (ids.size !== dataset.scenarios.length)
    throw new Error("held-out-2 scenario ids are not unique");
  const { materialize } = makeMaterializer(dataset);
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
            !SDK.StrKey.isValidMed25519PublicKey(v))
          throw new Error(`${s.id}: materialized ${field} is not a valid StrKey: ${v}`);
      }
    }
    rowCount += s.inputs.length;
  }
  if (rowCount < MIN_ROWS)
    throw new Error(`held-out-2 has ${rowCount} rows, below the ${MIN_ROWS}-row floor`);
  return { scenarios: dataset.scenarios.length, rows: rowCount, nameOverlap: 0 };
}

export async function runHeldout2() {
  const { dataset, sha256 } = loadDataset2();
  verifyLock2(sha256);
  const check = checkOnly2(dataset);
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
    schema: "stellar-preflight/heldout2-benchmark@1",
    generatedAt: new Date().toISOString(),
    reproducibility: {
      packageVersion: pkg.version, nodeVersion: process.version,
      command: "node scripts/heldout2-benchmark.mjs",
      dataset: "data/heldout2-scenarios.json", datasetSha256: sha256,
      datasetLockedAt: dataset.lockedAt,
      note: "Expected verdicts locked by hash before the first run; no verdict rule was changed for this dataset.",
    },
    methodology: {
      evidenceTier: "mock Horizon-shaped fixtures through preflightOne/preflightBatch; ground truth = designed protocol outcome in the locked dataset, not a live attempt",
      separation: dataset.separationNote,
      positiveClass: "expected RISKY or WILL_FAIL; negative = expected GO; predicted positive = verdict != GO (same convention as docs/benchmark.md and held-out #1)",
      batchSemantics: "rows in a group are one preflightBatch call; expected values assume sequential submission in row order, as in the public benchmark",
      check,
    },
    expectedCounts: rows.reduce((m, r) => ((m[r.expected] = (m[r.expected] || 0) + 1), m), {}),
    binary, multiclass: multi, byCategory, misses, rows,
    limitations: [
      "Designed mock scenarios, not wild-account sampling and not live attempts: rates describe this held-out suite only.",
      "Ground truth encodes the dataset author's reading of Stellar protocol semantics; a miss can be a detector gap, a scope boundary, or a disputed expectation (e.g. SEP-29 data values other than '1', unreadable-but-irrelevant provider fields, native self-payment) — each miss is published with its rationale for adjudication.",
      "Held-out means not in the public benchmark or held-out #1 and never used for tuning; the author had read product documentation and held-out #1 results, so this is not a blinded evaluation, and known held-out-#1 miss mechanisms were deliberately not re-probed as tuning targets.",
      "The seeded registry (USDC/EURC fixture issuers) mirrors the public benchmark setup; issuer-identity detection is only as good as the registry supplied.",
      "Once a miss here motivates a rule change, this set is no longer held-out for that change; a fresh set must be authored and locked before re-measuring.",
    ],
  };
  mkdirSync(join(ROOT, "data"), { recursive: true });
  mkdirSync(join(ROOT, "docs"), { recursive: true });
  writeFileSync(join(ROOT, "data/heldout2-benchmark.json"), JSON.stringify(out, null, 2) + "\n");
  writeFileSync(join(ROOT, "docs/heldout-benchmark-2.md"), renderDoc(out));
  return out;
}

const pct = (x) => x == null ? "n/a" : (x * 100).toFixed(1) + "%";
function renderDoc(out) {
  const b = out.binary, m = out.multiclass;
  const lines = [
    "# Stellar Pre-Flight — held-out benchmark #2",
    "",
    `Run ${out.generatedAt} by \`node scripts/heldout2-benchmark.mjs\` ` +
    `(package ${out.reproducibility.packageVersion}, Node ${out.reproducibility.nodeVersion}).`,
    `Dataset: [\`data/heldout2-scenarios.json\`](../data/heldout2-scenarios.json), ` +
    `sha256 \`${out.reproducibility.datasetSha256}\`, locked ${out.reproducibility.datasetLockedAt} ` +
    "before the first run; the runner refuses to run if the hash differs.",
    `Raw rows, inputs, rationales, verdicts and finding codes: [\`data/heldout2-benchmark.json\`](../data/heldout2-benchmark.json).`,
    "",
    "## Why a second held-out set",
    "",
    "Held-out #1 (`docs/heldout-benchmark.md`, 93 rows) is now published, so a",
    "larger fresh set is needed to keep measuring without tuning on it. This",
    "set has 198 rows across combined hazards, boundary sweeps, mixed-asset /",
    "multi-sender / multi-destination batches, SEP-29 data-value variants,",
    "issuer-flag combinations, malformed provider records, issuer-identity",
    "variants, amount representations, and self/issuer-role payments. Scenario",
    "names have zero overlap with the public benchmark and held-out #1",
    "(checked by the runner), expected verdicts were written from protocol",
    "semantics and locked by hash before any row was run, no verdict rule was",
    "changed for this dataset, and misses below are published, not tuned away.",
    "Known held-out-#1 miss mechanisms were deliberately not re-probed as",
    "tuning targets. Once a miss motivates a rule change, this set stops",
    "being held-out for that change.",
    "",
    "## Methodology",
    "",
    "- Unit: one payment row; batch groups share one `preflightBatch` call and",
    "  expected values assume sequential submission in row order (public-benchmark",
    "  convention). Materialization and metric math are shared with held-out #1",
    "  (`scripts/heldout-benchmark.mjs`).",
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
      "Each miss's locked rationale is in `data/heldout2-scenarios.json` and repeated",
      "per row in `data/heldout2-benchmark.json`, so a reader can adjudicate whether",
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
    const { dataset, sha256 } = loadDataset2();
    verifyLock2(sha256);
    console.log(JSON.stringify({ sha256, ...checkOnly2(dataset) }, null, 2));
  } else {
    const out = await runHeldout2();
    const b = out.binary;
    console.log(`held-out-2: ${b.n} rows TP=${b.tp} FP=${b.fp} TN=${b.tn} FN=${b.fn} ` +
      `precision=${pct(b.precision)} recall=${pct(b.recall)} F1=${pct(b.f1)} ` +
      `exact=${pct(out.multiclass.exactVerdictMatch)} misses=${out.misses.length}`);
    for (const x of out.misses)
      console.log(`  miss ${x.id} [${x.category}] ${x.name}: expected=${x.expected} verdict=${x.verdict} (${x.type}) findings=${x.findingCodes.join(",") || "-"}`);
  }
}
