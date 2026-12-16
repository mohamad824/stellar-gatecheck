// rc.5 regression: MCP propose -> approval -> signing handoff must
// complete end-to-end. createProposal embeds verdict provenance
// (provenance.provider = "horizon"|"rpc") inside the digest-bound
// proposal body; the guardian reserved-key scan refused that key at
// any depth, so every real handoff round-trip failed validation.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createProposal } from "../src/approval.js";
import { buildProvenance } from "../src/core.js";
import { validateToolArguments } from "../src/guardian.js";

const DEST = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

async function proposalWithProvenance(provider = "horizon") {
  const now = new Date().toISOString();
  const result = {
    input: { destination: DEST, amount: "5", assetCode: "XLM",
      assetIssuer: "", memo: "", source: "" },
    status: "GO", receipt: { digest: "x" },
    provenance: buildProvenance({ network: "testnet",
      ledger: { sequence: 123, closedAt: now }, checkedAt: now,
      provider }),
  };
  return createProposal(result, { status: "READY", steps: [] }, "testnet");
}
const approvalFor = (p) => ({ decision: "approved", approvedBy: "Zul",
  approvedAt: new Date().toISOString(), proposalDigest: p.proposalDigest,
  network: p.network, paymentDigest: p.paymentDigest,
  stepsDigest: p.stepsDigest, xdrDigest: p.xdrDigest, nonce: p.nonce,
  hostAttestation: { method: "host_session", attestedBy: "Zul",
    attestedAt: new Date().toISOString() } });

test("rc5: handoff args carrying proposal.provenance.provider validate", async () => {
  for (const provider of ["horizon", "rpc"]) {
    const proposal = await proposalWithProvenance(provider);
    assert.equal(proposal.provenance.provider, provider);
    const v = validateToolArguments("preflight_signing_handoff",
      { proposal, approval: approvalFor(proposal), network: "testnet" });
    assert.deepEqual(v, { valid: true, problems: [] });
  }
});

test("rc5: provider exemption is exact-path + exact-enum only", async () => {
  const proposal = await proposalWithProvenance();
  const approval = approvalFor(proposal);
  const refused = (args) =>
    validateToolArguments("preflight_signing_handoff", args).valid === false;
  // Other values at the exempt path are still host-only knobs.
  for (const bad of ["https://evil.example", {}, ["horizon"], 1, null]) {
    const p = structuredClone(proposal);
    p.provenance.provider = bad;
    assert.ok(refused({ proposal: p, approval, network: "testnet" }),
      `provenance.provider=${JSON.stringify(bad)} must be refused`);
  }
  // The same key anywhere else stays refused.
  assert.ok(refused({ proposal, approval, network: "testnet",
    provider: "horizon" }));
  const p2 = structuredClone(proposal);
  p2.provider = "horizon";
  assert.ok(refused({ proposal: p2, approval, network: "testnet" }));
  const p3 = structuredClone(proposal);
  p3.provenance.failover = { provider: "horizon" };
  assert.ok(refused({ proposal: p3, approval, network: "testnet" }));
  // And on other tools the provenance path does not exist to exempt.
  assert.equal(validateToolArguments("preflight_check",
    { destination: DEST, amount: "5", provider: "horizon" }).valid, false);
});

test("rc5: MCP propose -> approval -> handoff completes end-to-end",
  async () => {
    const child = spawn(process.execPath, ["mcp.mjs"], {
      cwd: new URL("..", import.meta.url).pathname,
      stdio: ["pipe", "pipe", "pipe"] });
    const pending = new Map();
    let buf = "";
    child.stdout.on("data", (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        if (!line.trim()) continue;
        const msg = JSON.parse(line);
        if (pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
      }
    });
    let seq = 0;
    const call = (name, args) => new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(
        () => reject(new Error(`mcp ${name} timeout`)), 20000);
      pending.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id,
        method: "tools/call",
        params: { name, arguments: args } }) + "\n");
    });
    try {
      // Locally-invalid destination: deterministic, no network read,
      // but the proposal still embeds provenance.provider="horizon".
      const proposed = await call("preflight_propose",
        { destination: "not-an-address", amount: "5", network: "testnet" });
      assert.equal(proposed.error, undefined, JSON.stringify(proposed));
      const { proposal } = JSON.parse(proposed.result.content[0].text);
      assert.equal(proposal.provenance.provider, "horizon");
      assert.equal(proposal.status, "PENDING_HUMAN_APPROVAL");
      const handed = await call("preflight_signing_handoff",
        { proposal, approval: approvalFor(proposal), network: "testnet" });
      assert.equal(handed.error, undefined, JSON.stringify(handed));
      const out = JSON.parse(handed.result.content[0].text);
      assert.equal(out.ok, true, JSON.stringify(out));
      assert.equal(out.status, "READY_FOR_WALLET_SIGNING");
      assert.equal(out.proposalDigest, proposal.proposalDigest);
    } finally {
      child.stdin.end();
      child.kill();
    }
  });
