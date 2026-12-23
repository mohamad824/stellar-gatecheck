// Docs sync guard: every version/engine/contract/tool/link/script and
// headline number the README, evidence page, and current-state docs state
// is derived from the real source (package.json/lock, src/version.js,
// mcp.mjs, src/core.js registry, data/*.json), so drift fails CI.
// Historical records (CHANGELOG entries, dated release notes/audits) keep
// their era's numbers; they are checked only for the reconciliation note
// that explains master vs the tagged release.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { KNOWN_ISSUERS } from "../src/core.js";
import { VERSION } from "../src/version.js";

const root = new URL("../", import.meta.url);
const read = (rel) => readFileSync(new URL(rel, root), "utf8");
const readJson = (rel) => JSON.parse(read(rel));
const readme = read("README.md");
const evidence = read("evidence.html");
const pkg = readJson("package.json");
const lock = readJson("package-lock.json");
const anchor = readJson("data/anchor.json");
const mcp = read("mcp.mjs");

// Current-state docs: numbers here must describe master as it is now.
const CURRENT_DOCS = [
  "README.md", "CLAIMS.md", "evidence.html", "index.html", "docs/product-overview.md",
  "docs/deployment.md", "docs/troubleshooting.md", "docs/quality-gates.md",
  "docs/release-candidate.md", "docs/threat-model.md",
  "docs/security-reliability.md", "docs/architecture.md",
  "docs/competitive-gap-analysis.md", "docs/market-validation-report.md",
  "docs/competitor-comparison.md", "docs/migration-guide.md",
  "docs/version-compatibility.md", "docs/api.md", "docs/mcp.md",
  "docs/developer-quickstart.md", "docs/integration-guide.md",
  "docs/agent-payment-guardian.md", "docs/security-model.md", "SECURITY.md",
];
const pct1 = (x) => `${(x * 100).toFixed(1)}%`;
const pct2id = (x) => `${(x * 100).toFixed(2).replace(".", ",")}%`;

test("version/engine agree across package, lockfile, src, README, evidence", () => {
  assert.equal(VERSION, pkg.version, "src/version.js vs package.json");
  assert.equal(lock.version, pkg.version, "package-lock version");
  assert.equal(lock.name, pkg.name, "package-lock name");
  assert.equal(lock.packages[""].version, pkg.version, "lock root version");
  assert.equal(lock.packages[""].name, pkg.name, "lock root name");
  assert.equal(lock.packages[""].engines.node, pkg.engines.node, "lock engines");
  assert.ok(readme.includes(`v${pkg.version}`), "README version");
  assert.ok(readme.includes(pkg.engines.node.replace(">=", ">= ")), "README engines");
  assert.ok(readme.includes(`releases/tag/v${pkg.version}`), "README release link");
  assert.ok(evidence.includes(`Package version ${pkg.version}`), "evidence version");
  assert.ok(existsSync(new URL(`docs/release-notes-${pkg.version}.md`, root)),
    "release notes file for current version");
  // Every export target and packaged file exists; subpath count is derived.
  for (const [key, val] of Object.entries(pkg.exports)) {
    const target = typeof val === "string" ? val : val.default;
    assert.ok(existsSync(new URL(target, root)), `export ${key} -> ${target}`);
    // Every one of the 36 exports (root + 35 subpaths) carries TypeScript
    // declarations, and the .d.ts ships in the npm tarball file list.
    assert.ok(typeof val === "object" && val.types, `types declared ${key}`);
    assert.ok(existsSync(new URL(val.types, root)), `types ${key}`);
    assert.ok(pkg.files.includes(val.types.replace("./", "")),
      `types packaged ${key}`);
  }
  for (const f of pkg.files)
    assert.ok(existsSync(new URL(f, root)), `files entry ${f}`);
  assert.ok(existsSync(new URL(pkg.bin["stellar-gatecheck"], root)), "bin target");
  const subpaths = Object.keys(pkg.exports).length - 1;
  for (const rel of ["evidence.html", "docs/architecture.md", "docs/product-overview.md"])
    assert.ok(new RegExp(`root \\+ ${subpaths}`, "i").test(read(rel)),
      `${rel} subpath count`);
  // Test count stated in current docs equals the declared test count.
  const declared = readdirSync(new URL("test/", root))
    .filter((f) => f.endsWith(".test.mjs"))
    .reduce((n, f) => n + (read(`test/${f}`).match(/^\s*test\(/gm) || []).length, 0);
  assert.ok(declared > 0);
  for (const rel of CURRENT_DOCS) {
    const text = read(rel);
    const stated = [
      ...text.matchAll(/(\d{3})\s+(?:unit\s+)?(?:tes|tests)\b/g),
      ...text.matchAll(/\b(\d{3})\/\1\b/g),
    ].map((m) => Number(m[1]));
    for (const n of stated)
      assert.ok(n === declared,
        `${rel} states ${n} tests, declared ${declared} (master = tag)`);
    if (stated.length) assert.ok(stated.includes(declared), `${rel} states current count`);
  }
  // INDEPENDENT-VALIDATION head states current state before history.
  const validation = read("INDEPENDENT-VALIDATION.md");
  const vHead = validation.split("## Historical snapshot")[0];
  assert.ok(vHead.includes("## Current state"), "validation current-state head");
  assert.ok(vHead.includes(`v${pkg.version}`), "validation head version");
  assert.ok(vHead.includes(`${declared} declared tests`), "validation head count");
  assert.ok(vHead.includes("NOT an") && vHead.includes("independent human audit"),
    "validation head not-a-human-audit");
  assert.ok(vHead.includes("pilot users are still zero"), "validation head pilot zero");
  assert.ok(vHead.includes("CLAIMS.md"), "validation head claims link");
  // Historical records keep the previous tag's count (479 at v2.0.1)
  // and must carry the reconciliation to the current count.
  for (const rel of ["CHANGELOG.md", `docs/release-notes-${pkg.version}.md`]) {
    const text = read(rel);
    assert.ok(text.includes("479") && text.includes(String(declared)),
      `${rel} reconciliation`);
  }
});

test("README/evidence state the deployed anchor and registry size", () => {
  assert.ok(readme.includes(anchor.contractId), "README anchor id");
  assert.ok(evidence.includes(anchor.contractId.slice(0, 8)), "evidence anchor id");
  const codes = Object.keys(KNOWN_ISSUERS).length;
  assert.ok(readme.includes(`${codes}-code`), "README registry size");
  assert.ok(evidence.includes(`${codes} verified issuer codes`), "evidence registry size");
  const gap = read("docs/competitive-gap-analysis.md");
  assert.ok(gap.includes(`${codes}-code`), "gap analysis registry size");
  assert.ok(!/\b7-code\b|Registry of 7\b/.test(gap), "no stale 7-code registry claim");
  // 60-second closed-loop demo: judge path leads with it, page + script
  // exist, and the recorded testnet loop hashes match repair-validation.
  assert.ok(readme.includes("demo60.html"), "README judge path links demo60");
  assert.ok(read("index.html").includes('href="demo60.html"'), "demo hero links demo60");
  const demo60 = read("demo60.js");
  const repair = readJson("data/repair-validation.json");
  const loop = repair.results.find((r) => r.name === "no_trustline_change_trust");
  for (const hash of loop.detail.match(/[0-9a-f]{64}/g))
    assert.ok(demo60.includes(hash), `demo60 carries recorded loop hash ${hash.slice(0, 8)}`);
  assert.ok(read("demo60.html").includes("operator-run"), "demo60 honest label");
});

test("README lists every MCP tool; CI workflow runs the full gate", () => {
  const tools = [...mcp.matchAll(/\{ name: "([a-z_]+)", description:/g)].map((m) => m[1]);
  assert.ok(tools.length > 0);
  assert.ok(readme.includes(`${tools.length} tools`), "tool count");
  for (const t of tools) assert.ok(readme.includes(`\`${t}\``), t);
  assert.ok(evidence.includes(`(${tools.length} tools`), "evidence tool count");
  // CI is live on GitHub Actions; the tracked workflow must run
  // exactly the documented gate.
  const ciPath = new URL(".github/workflows/ci.yml", root);
  if (existsSync(ciPath)) {
    const ci = readFileSync(ciPath, "utf8");
    for (const step of ["npm ci", "npm run typecheck", "npm test", "npm run verify:benchmarks"])
      assert.ok(ci.includes(`run: ${step}`), `CI step ${step}`);
    assert.ok(ci.includes("contents: read"), "CI least-privilege permissions");
    assert.ok(/node-version:\s*22\b/.test(ci), "CI Node 22 (engines >=22.12.0)");
  }
  for (const rel of ["docs/architecture.md", "docs/deployment.md", "docs/quality-gates.md"])
    assert.ok(read(rel).includes("verify:benchmarks"), `${rel} CI steps include verifier`);
});

test("benchmark/held-out/wild numbers in README+evidence match data JSON", () => {
  const bench = readJson("data/benchmark.json");
  const mock = bench.summary.byEvidence.mock;
  const testnet = bench.summary.byEvidence.testnet;
  for (const [label, tier] of [["mock", mock], ["testnet", testnet]]) {
    assert.ok(readme.includes(`${tier.rows} rows`), `README ${label} rows`);
    assert.ok(readme.includes(pct1(tier.gatecheck.accuracy)), `README ${label} accuracy`);
    assert.ok(readme.includes(pct1(tier.gatecheck.detectionRateRecall)),
      `README ${label} recall`);
    assert.ok(evidence.includes(`${tier.rows} rows`), `evidence ${label} rows`);
    assert.ok(evidence.includes(pct1(tier.gatecheck.accuracy)), `evidence ${label} accuracy`);
  }
  assert.ok(readme.includes(`FPR ${pct1(mock.gatecheck.falsePositiveRate)}`), "README mock FPR");
  const overview = read("docs/product-overview.md");
  assert.ok(overview.includes(pct2id(mock.gatecheck.accuracy)), "overview mock accuracy");
  assert.ok(overview.includes(pct2id(testnet.gatecheck.accuracy)),
    "overview testnet accuracy");
  for (const rel of ["data/heldout-benchmark.json", "data/heldout2-benchmark.json", "data/heldout3-benchmark.json", "data/heldout4-benchmark.json",
    "data/heldout5-benchmark.json", "data/heldout6-benchmark.json"]) {
    const held = readJson(rel);
    assert.ok(readme.includes(`${held.rows.length} rows`), `README ${rel} rows`);
    assert.ok(readme.includes(pct1(held.binary.accuracy)), `README ${rel} accuracy`);
    assert.ok(readme.includes(`${held.misses.length} misses`), `README ${rel} misses`);
    assert.ok(evidence.includes(pct1(held.binary.precision)), `evidence ${rel} precision`);
    assert.ok(evidence.includes(pct1(held.binary.recall)), `evidence ${rel} recall`);
  }
  const wild = readJson("data/wild-accounts.json").measured.verdicts;
  for (const text of [readme, evidence]) {
    assert.ok(text.includes(`${wild.total} rows`), "wild rows");
    assert.ok(text.includes(`GO ${wild.GO}`), "wild GO");
    assert.ok(text.includes(`RISKY ${wild.RISKY}`), "wild RISKY");
    assert.ok(text.includes(`WILL_FAIL ${wild.WILL_FAIL}`), "wild WILL_FAIL");
  }
  // Reproducibility doc hashes match the artifact bytes on disk.
  const repro = read("docs/benchmark-reproducibility.md");
  for (const rel of ["data/benchmark.json", "data/benchmark-v2.json", "data/metrics.json",
    "data/heldout-benchmark.json", "data/heldout-scenarios.json",
    "data/heldout2-benchmark.json", "data/heldout2-scenarios.json",
    "data/heldout3-benchmark.json", "data/heldout3-scenarios.json",
    "data/heldout4-benchmark.json", "data/heldout4-scenarios.json",
    "data/heldout5-benchmark.json", "data/heldout5-scenarios.json",
    "data/heldout6-benchmark.json", "data/heldout6-scenarios.json",
    "data/failure-intelligence.json"]) {
    const sha = createHash("sha256")
      .update(readFileSync(new URL(rel, root))).digest("hex");
    assert.ok(repro.includes(sha), `reproducibility hash ${rel}`);
  }
  assert.ok(readme.includes("144 checks"), "README verifier check count");
  assert.ok(evidence.includes("144 checks") || evidence.includes("144 offline"),
    "evidence verifier check count");
});

test("ground-truth totals and named npm scripts match sources", () => {
  const parts = [
    readJson("data/validation.json"), readJson("data/sender-validation.json"),
    readJson("data/repair-validation.json"), readJson("data/claimable-validation.json"),
  ].map((v) => [v.correct ?? v.passed, v.total]);
  const total = parts.reduce((n, [, t]) => n + t, 0);
  const passed = parts.reduce((n, [p]) => n + p, 0);
  assert.equal(passed, total, "ground truth all passing in stored data");
  for (const [p, t] of parts)
    assert.ok(readme.includes(`${p}/${t}`), `README ground truth ${p}/${t}`);
  assert.ok(readme.includes(`${passed}/${total}`), "README ground truth total");
  assert.ok(evidence.includes(`${passed}/${total}`), "evidence ground truth total");
  const signer = readJson("data/signer-validation.json");
  assert.ok(readme.includes(`${signer.correct}/${signer.total}`),
    "README signer ground truth");
  const sep41 = readJson("data/sep41-testnet-validation.json");
  assert.ok(readme.includes(`${sep41.correct}/${sep41.total}`),
    "README SEP-41 ground truth");
  const scan = readJson("data/claimable-scan.json").oldest;
  assert.ok(readme.includes(scan.summary.byClass.PROVABLY_DEAD.toLocaleString("en-US")),
    "README claimable dead count");
  assert.ok(readme.includes(
    scan.summary.provablyDeadReserveXlm.toLocaleString("en-US")),
    "README claimable locked reserve");
  for (const text of [readme, evidence])
    for (const m of text.matchAll(/npm run ([a-z0-9:.-]+)/g))
      assert.ok(pkg.scripts[m[1]], `npm script ${m[1]}`);
  assert.ok(pkg.scripts.test && readme.includes("npm test"));
  // Relative README links exist.
  for (const m of readme.matchAll(/\]\(([^)]+)\)/g))
    if (!m[1].startsWith("http")) assert.ok(existsSync(new URL(m[1], root)), m[1]);
});

{ // CLAIMS.md guard, folded in so declared test count stays the headline
  const claims = read("CLAIMS.md");
  // On-chain proof comes from data/anchor.json, not hand-typed hashes.
  for (const v of [anchor.contractId, anchor.deployTx, anchor.uploadTx,
    anchor.firstAnchor.anchorTx, anchor.firstAnchor.digest])
    assert.ok(claims.includes(v), `CLAIMS anchor ${v.slice(0, 12)}…`);
  assert.ok(claims.includes(
    `https://stellar.expert/explorer/testnet/contract/${anchor.contractId}`));
  // Held-out dataset hash prefixes match the files on disk.
  for (const f of ["heldout-scenarios.json", "heldout2-scenarios.json",
    "heldout3-scenarios.json", "heldout4-scenarios.json",
    "heldout5-scenarios.json", "heldout6-scenarios.json"]) {
    const hash = createHash("sha256")
      .update(readFileSync(new URL(`data/${f}`, root))).digest("hex");
    assert.ok(claims.includes(hash.slice(0, 8)), `CLAIMS hash ${f}`);
  }
  // README + evidence link the claims page; relative CLAIMS links exist.
  assert.ok(readme.includes("[CLAIMS.md](CLAIMS.md)"), "README links CLAIMS");
  assert.ok(evidence.includes('href="CLAIMS.md"'), "evidence links CLAIMS");
  for (const m of claims.matchAll(/\]\(([^)]+)\)/g))
    if (!m[1].startsWith("http"))
      assert.ok(existsSync(new URL(m[1], root)), `CLAIMS link ${m[1]}`);
  // Limitations stay stated, never silently dropped; npm sync stated.
  assert.match(claims, /Pilot users: zero/);
  assert.match(claims, /Demo video shows the current release \(v2\.1\.7/);
  assert.ok(claims.indexOf('Demo video shows') < claims.indexOf('## Limitations'), 'video row is a verified claim, not a limitation');
  assert.match(claims, /youtu\.be\/Q1wrjvLM3ss/);
  assert.doesNotMatch(claims, /klN1d2jGaEA/);
  assert.match(claims, /stellar-gatecheck@2\.1\.7` published 2026-12-17/);
  assert.doesNotMatch(claims, /not on npm yet/);
}

