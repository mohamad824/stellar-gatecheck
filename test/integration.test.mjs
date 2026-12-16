import test from "node:test";
import assert from "node:assert/strict";
import { HorizonClient, gatecheckOne, GO_NOT_A_GUARANTEE } from "../src/core.js";
import { simulateSavings } from "../src/savings.js";
import { createProposal, verifyApproval, signingHandoff, confirmTransaction } from "../src/approval.js";
import { parseSdpCsv, sdpRowsToPayments, sdpGate, sdpManifestCsv } from "../src/sdp.js";

const DEST = "GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH";
function mockClient() {
  const fetchFn = async (url) => {
    const ok = (body) => ({ ok: true, status: 200, json: async () => body });
    if (url.includes("/ledgers")) return ok({ _embedded: { records: [{ sequence: 66015530, closed_at: new Date().toISOString(), base_reserve_in_stroops: 5000000 }] } });
    if (url.includes("/fee_stats")) return ok({ fee_charged: { mode: "100", p90: "200" } });
    if (url.includes("/transactions/")) return ok({ successful: true, ledger: 66015531, created_at: "2026-12-16T00:00:05Z", fee_charged: "100" });
    if (url.includes("/accounts/")) return ok({ id: url.split("/accounts/")[1], subentry_count: 0, num_sponsoring: 0, num_sponsored: 0, balances: [{ asset_type: "native", balance: "10.0000000", selling_liabilities: "0.0000000", buying_liabilities: "0.0000000" }], flags: { auth_required: false, auth_revocable: false, auth_immutable: false, auth_clawback_enabled: false }, data: {} });
    return { ok: false, status: 404, json: async () => ({}) };
  };
  return new HorizonClient("mainnet", fetchFn);
}
test("provenance: ledger sequence, timestamp, source, validity + GO warning on verdict and receipt", async () => {
  const r = await gatecheckOne({ destination: DEST, amount: "5", assetCode: "XLM" }, mockClient());
  assert.equal(r.status, "GO");
  assert.equal(r.provenance.ledgerSequence, 66015530);
  assert.ok(Math.abs(Date.parse(r.provenance.ledgerClosedAt)-Date.now())<60000);
  assert.ok(r.provenance.checkedAt && r.provenance.source.includes("Horizon"));
  assert.equal(r.provenance.validity.warning, GO_NOT_A_GUARANTEE);
  assert.equal(r.receipt.ledgerSequence, 66015530);
});
test("provenance: local invalid input states no ledger read", async () => {
  const r = await gatecheckOne({ destination: "bad", amount: "5" }, mockClient());
  assert.equal(r.status, "WILL_FAIL");
  assert.equal(r.provenance.ledgerSequence, null);
  assert.match(r.provenance.source, /local/);
});
test("savings simulation arithmetic + honest labelling", () => {
  const s = simulateSavings({ paymentsPerBatch: 100, batchesPerMonth: 4, preset: "sdp_operator_illustrative" });
  assert.equal(s.kind, "simulation_not_proven_savings");
  assert.equal(s.perMonth.payments, 400);
  assert.equal(s.perMonth.expectedRecipientFailures, 20);
  assert.equal(s.perMonth.failuresAvoided, 18);
  assert.equal(s.perMonth.retryHoursSaved, 4.5);
  assert.match(s.disclaimer, /not proven|No saving is proven/i);
  const floor = simulateSavings({});
  assert.ok(floor.perMonth.expectedRecipientFailures < 1);
  // Brief inputs: monthly volume override, custom failure rate, cost per
  // failure, recovery time, prevention rate -> failures, loss, savings, time.
  const b = simulateSavings({ paymentsPerMonth: 10000, paymentsPerBatch: 500, failureRate: 0.05, costPerFailureUsd: 12, preventionRate: 0.9, retryMinutesPerFailure: 20 });
  assert.equal(b.perMonth.payments, 10000);
  assert.equal(b.perMonth.expectedRecipientFailures, 500);
  assert.equal(b.perMonth.expectedFailuresPerBatch, 25);
  assert.equal(b.perMonth.residualFailures, 50);
  assert.equal(b.perMonth.expectedLossUsd, 6000);
  assert.equal(b.perMonth.residualLossUsd, 600);
  assert.equal(b.perMonth.totalSavingsUsd, 5400);
  assert.equal(b.perMonth.recoveryHoursSaved, 150);
  assert.equal(b.perYear.totalSavingsUsd, 64800);
  assert.ok(b.assumptionLabels.length >= 5);
  assert.equal(simulateSavings({ failureRate: 2, preventionRate: 5 }).assumptions.failureRate, 1);
});
test("approval flow: digest-bound, refuses without/mismatched/expired approval, confirms tx", async () => {
  const client = mockClient();
  const result = await gatecheckOne({ destination: DEST, amount: "5", assetCode: "XLM" }, client);
  const proposal = await createProposal(result, { status: "GO", steps: [] }, "mainnet");
  assert.equal(proposal.status, "PENDING_HUMAN_APPROVAL");
  assert.equal((await signingHandoff(proposal, null)).ok, false);
  const wrong = { decision: "approved", approvedBy: "Zul", approvedAt: new Date().toISOString(), proposalDigest: "0".repeat(64) };
  assert.equal((await verifyApproval(proposal, wrong)).ok, false);
  const tampered = { ...proposal, payment: { ...proposal.payment, amount: "500" } };
  const nowIso = new Date().toISOString();
  const good = { decision: "approved", approvedBy: "Zul", approvedAt: nowIso, proposalDigest: proposal.proposalDigest,
    network: proposal.network, paymentDigest: proposal.paymentDigest, stepsDigest: proposal.stepsDigest, xdrDigest: proposal.xdrDigest, nonce: proposal.nonce,
    hostAttestation: { method: "host_session", attestedBy: "Zul", attestedAt: nowIso } };
  assert.equal((await verifyApproval(tampered, good)).ok, false);
  const h = await signingHandoff(proposal, good, { unsignedSteps: [], network: "mainnet", freshGatecheck: { status: result.status, paymentDigest: proposal.paymentDigest, checkedAt: new Date().toISOString() } });
  assert.equal(h.ok, true); assert.match(h.sep7PayLink, /^web\+stellar:pay/);
  const expired = await createProposal(result, { status: "GO", steps: [] }, "mainnet", { ttlSeconds: -1 });
  assert.equal((await verifyApproval(expired, { ...good, proposalDigest: expired.proposalDigest, nonce: expired.nonce, paymentDigest: expired.paymentDigest, stepsDigest: expired.stepsDigest, xdrDigest: expired.xdrDigest })).ok, false);
  assert.equal((await confirmTransaction(client, "a".repeat(64))).status, "CONFIRMED");
  assert.equal((await confirmTransaction(client, "xyz")).status, "INVALID_HASH");
});
test("SDP adapter: parse documented columns, registration rows held apart, gate + manifest", () => {
  const csv = "email,id,amount,verification,paymentID,walletAddress\n" +
    `a@x.org,1,25,1990-01-01,p1,${DEST}\nb@x.org,2,10,1990-01-01,p2,\n`;
  const rows = parseSdpCsv(csv);
  assert.equal(rows.length, 2); assert.equal(rows[0].walletAddress, DEST);
  const entries = sdpRowsToPayments(rows, { assetCode: "USDC", assetIssuer: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN", source: DEST });
  assert.equal(entries[1].gate, "NEEDS_REGISTRATION");
  const boundInput = { destination: DEST, amount: "25", assetCode: "USDC",
    assetIssuer: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN", source: DEST };
  const fake = { status: "WILL_FAIL", findings: [{ code: "op_no_trust" }],
    checkedAt: new Date().toISOString(), input: boundInput,
    provenance: { ledgerSequence: 66015530, checkedAt: new Date().toISOString(), network: "mainnet" } };
  const gate = sdpGate(entries, [fake, null]);
  assert.equal(gate.decision, "HOLD_DO_NOT_APPROVE_YET");
  assert.equal(gate.rows[0].gate, "HOLD_REPAIRABLE_OR_FIX_DATA");
  assert.match(sdpManifestCsv(gate), /NEEDS_REGISTRATION/);
  const go = sdpGate(entries, [{ status: "GO", findings: [],
    checkedAt: new Date().toISOString(), input: boundInput,
    provenance: fake.provenance }, null]);
  // rc.2: a NEEDS_REGISTRATION row means never a clean APPROVE label.
  assert.equal(go.decision, "ALLOW_READY_WITH_WARNINGS");
});
