// v0.9.1 independent security hardening regressions.
// Findings from the Phase 0-10 audit of v0.9.0 (docs/security-v091.md):
// fail-open trustedVerifier, wrong median definition, memo-guard baseline
// definition drift, lost mainnet provenance, unencoded provider queries.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createProposal, verifyApproval } from "../src/approval.js";
import { buildBenchmarkV2, latencyStats } from "../src/benchmark-v2.js";
import { latencyMetrics } from "../src/metrics.js";
import { HorizonProvider } from "../src/provider.js";
import { VERSION } from "../src/version.js";

const DEST = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
async function proposalAndApproval() {
  const result = { input: { destination: DEST, amount: "5", assetCode: "XLM" },
    status: "GO", receipt: null, provenance: null };
  const plan = { status: "GO", steps: [{ id: "pay", kind: "payment",
    signerRole: "sender", signer: DEST, title: "pay", idempotencyKey: "k" }] };
  const p = await createProposal(result, plan, "testnet");
  const approval = { decision: "approved", approvedBy: "alice",
    approvedAt: new Date().toISOString(), proposalDigest: p.proposalDigest,
    network: p.network, paymentDigest: p.paymentDigest,
    stepsDigest: p.stepsDigest, xdrDigest: p.xdrDigest, nonce: p.nonce };
  return { p, approval };
}

test("v091 approval: trustedVerifier non-affirmative results fail closed", async () => {
  const { p, approval } = await proposalAndApproval();
  for (const verdict of [undefined, null, 0, "", "yes", {}, { ok: false }]) {
    const v = await verifyApproval(p, approval, { trustedVerifier: async () => verdict });
    assert.equal(v.ok, false, `verdict ${String(verdict)} must reject`);
  }
  assert.equal((await verifyApproval(p, approval,
    { trustedVerifier: async () => true })).ok, true);
  assert.equal((await verifyApproval(p, approval,
    { trustedVerifier: async () => ({ ok: true }) })).ok, true);
});

test("v091 benchmark: median is the true median for even n", () => {
  assert.equal(latencyStats([1, 2, 3, 100]).medianMs, 2.5);
  assert.equal(latencyMetrics([1, 2, 3, 100]).medianMs, 2.5);
  assert.equal(latencyStats([1, 2, 9]).medianMs, 2);
});

test("v091 benchmark v2: memo-guard baseline = sdkBuild OR memo guard; mainnet provenance carried", () => {
  const rows = [
    { evidence: "testnet", expected: "WILL_FAIL", verdict: "WILL_FAIL",
      sdkBuildDetected: true, sdkMemoGuardDetected: false },
    { evidence: "testnet", expected: "WILL_FAIL", verdict: "WILL_FAIL",
      sdkBuildDetected: false, sdkMemoGuardDetected: true },
    { evidence: "testnet", expected: "GO", verdict: "GO",
      sdkBuildDetected: false, sdkMemoGuardDetected: false },
  ];
  const failures = { analysis: { sampleSize: 1292, byCode: [],
    preflightDetectable: { count: 511, sharePct: 39.6 },
    provenance: { transactionsScanned: 3000, failedTransactions: 702,
      ledgerRange: [66016295, 66016307], collectedAt: "2026-12-15T22:14:09.336Z",
      method: "recent txs" } } };
  const out = buildBenchmarkV2({ benchmark: { rows }, failures, sdk: {} });
  assert.equal(out.testnetGroundTruth.sdkMemoGuardBaseline.tp, 2);
  assert.equal(out.testnetGroundTruth.sdkMemoGuardBaseline.fn, 0);
  assert.equal(out.mainnetObservational.preflightDetectableSharePct, 39.6);
  assert.equal(out.mainnetObservational.scannedTransactions, 3000);
  assert.deepEqual(out.mainnetObservational.ledgerRange, [66016295, 66016307]);
});

test("v091 provider: claimable/tx query parameters are URL-encoded, limit clamped", async () => {
  const seen = [];
  const fetchFn = async (url) => { seen.push(String(url));
    return { ok: true, status: 200,
      json: async () => ({ _embedded: { records: [] }, _links: {} }),
      headers: { get: () => null } }; };
  const provider = new HorizonProvider("testnet", fetchFn);
  await provider.listClaimableBalances({ sponsor: "GABC&limit=1#x", limit: 99999 });
  assert.ok(seen[0].includes("sponsor=GABC%26limit%3D1%23x"), seen[0]);
  await provider.getTransaction("../../accounts/evil").catch(() => null);
  assert.ok(!seen.some((u) => u.includes("/accounts/evil")), seen.join(" "));
});

test("v091 version consistency: all surfaces at 0.9.1, engines match SDK", () => {
  assert.equal(VERSION, "1.0.0-rc.2");
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const lock = JSON.parse(readFileSync(new URL("../package-lock.json", import.meta.url), "utf8"));
  assert.equal(pkg.version, "1.0.0-rc.2");
  assert.equal(lock.version, "1.0.0-rc.2");
  assert.equal(lock.packages[""].version, "1.0.0-rc.2");
  assert.equal(pkg.engines.node, ">=22.12.0");
  for (const f of ["README.md", "CHANGELOG.md", "evidence.html", "SECURITY.md"]) {
    const text = readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
    assert.ok(text.includes("1.0.0-rc.2"), `${f} must mention 1.0.0-rc.2`);
  }
});
