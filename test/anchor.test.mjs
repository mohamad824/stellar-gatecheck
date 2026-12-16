import test from "node:test";
import assert from "node:assert/strict";
import { verdictCode, isReceiptDigest, verifyAnchor, buildAnchorXdr } from "../src/anchor.js";

const DIGEST = "e018c026742f5559c470a41c7be5aba9a4a1f70a98b405a89bc240ba15460cc5";
const CONTRACT = "CDOVYVW55L2LN2CGDDLBKI2YMK34R7ASFLHDPANUGSD7PCLIFUYGG2KC";
const SOURCE = "GDC7SZZBCCFMVMAX34WZE27GQFKZNSFESRTG4CFSMMK3IRBQHSZF5QKB";

test("verdict codes and digest validation", () => {
  assert.equal(verdictCode("GO"), 0);
  assert.equal(verdictCode("WILL_FAIL"), 2);
  assert.equal(verdictCode("NOPE"), null);
  assert.equal(isReceiptDigest(DIGEST), true);
  assert.equal(isReceiptDigest("xyz"), false);
  assert.equal(isReceiptDigest(DIGEST.toUpperCase()), false);
});

test("verifyAnchor fail-closed UNKNOWN without evidence", async () => {
  assert.equal((await verifyAnchor({ digest: "bad" })).state, "UNKNOWN");
  assert.equal((await verifyAnchor({ digest: DIGEST, contractId: CONTRACT })).state, "UNKNOWN");
  const noSource = await verifyAnchor({
    digest: DIGEST, contractId: CONTRACT, sdk: {}, networkPassphrase: "x",
    rpcServer: {},
  });
  assert.equal(noSource.state, "UNKNOWN");
  assert.equal(noSource.reason, "source_account_required_for_simulation");
  assert.equal(noSource.safetyLabel, null);
});

test("verifyAnchor RPC failure is UNKNOWN, never NOT_ANCHORED", async () => {
  const sdk = { rpc: { Api: { isSimulationError: () => false } } };
  const rpcServer = { getAccount: async () => { throw new Error("boom"); } };
  const r = await verifyAnchor({
    digest: DIGEST, contractId: CONTRACT, sdk, rpcServer,
    networkPassphrase: "Test SDF Network ; September 2015", sourceAccount: SOURCE,
  });
  assert.equal(r.state, "UNKNOWN");
  assert.equal(r.reason, "rpc_failure");
});

test("buildAnchorXdr refuses invalid inputs before any RPC", async () => {
  await assert.rejects(() => buildAnchorXdr({}), /injected opts\.sdk/);
  await assert.rejects(
    () => buildAnchorXdr({ sdk: {}, contractId: "bad", anchorer: SOURCE, digest: DIGEST, status: "GO", networkPassphrase: "x" }),
    /contractId/);
  await assert.rejects(
    () => buildAnchorXdr({ sdk: {}, contractId: CONTRACT, anchorer: SOURCE, digest: DIGEST, status: "MAYBE", networkPassphrase: "x" }),
    /unknown verdict/);
});
