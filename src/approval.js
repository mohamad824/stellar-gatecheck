// Agent approval flow: check -> repair proposal -> HUMAN approval ->
// wallet signing handoff -> confirmation. Stateless and digest-bound:
// the proposal digest binds payment + verdict receipt + repair steps +
// expiry, so an approval cannot be replayed onto a different proposal.
// No custody, no secret: signing always happens in the human's wallet.
// The host application MUST gate the approval step to a human; this module
// verifies the approval record matches the proposal, it cannot prove a
// human (rather than an agent) produced it.
import { canonicalJson, sha256Hex, sep7PayLink } from "./core.js";
import { asProvider } from "./provider.js";

export async function createProposal(result, plan, network, opts = {}) {
  const createdAt = new Date().toISOString();
  const expiresAt = new Date(Date.now() + (opts.ttlSeconds || 900) * 1000).toISOString();
  const body = {
    v: 1, kind: "preflight_proposal", network, createdAt, expiresAt,
    status: "PENDING_HUMAN_APPROVAL",
    payment: result.input, verdictStatus: result.status,
    verdictReceipt: result.receipt || null, provenance: result.provenance || null,
    planStatus: plan ? plan.status : null,
    steps: plan ? plan.steps.map((s) => ({ id: s.id, kind: s.kind, signerRole: s.signerRole, signer: s.signer, title: s.title, idempotencyKey: s.idempotencyKey })) : [],
  };
  return { ...body, proposalDigest: await sha256Hex(canonicalJson(body)) };
}
export async function verifyApproval(proposal, approval, now = new Date()) {
  const errors = [];
  if (!proposal || !proposal.proposalDigest) errors.push("proposal missing digest");
  else {
    const { proposalDigest, ...body } = proposal;
    if (await sha256Hex(canonicalJson(body)) !== proposalDigest) errors.push("proposal digest mismatch: proposal was altered after creation");
  }
  if (!approval) errors.push("human approval record missing");
  else {
    if (approval.decision !== "approved") errors.push("approval decision is not 'approved'");
    if (!approval.approvedBy) errors.push("approval.approvedBy (human identity label) required");
    if (approval.proposalDigest !== (proposal && proposal.proposalDigest)) errors.push("approval does not reference this proposal digest");
    if (!approval.approvedAt || Number.isNaN(Date.parse(approval.approvedAt))) errors.push("approval.approvedAt must be an ISO timestamp");
  }
  if (proposal && Date.parse(proposal.expiresAt) < now.getTime()) errors.push("proposal expired: re-run pre-flight and create a fresh proposal");
  return { ok: errors.length === 0, errors };
}
// Only after a verified approval: hand the human's wallet what to sign.
export async function signingHandoff(proposal, approval, opts = {}) {
  const v = await verifyApproval(proposal, approval);
  if (!v.ok) return { ok: false, status: "BLOCKED_NO_VALID_APPROVAL", errors: v.errors };
  return {
    ok: true, status: "READY_FOR_WALLET_SIGNING",
    proposalDigest: proposal.proposalDigest, approvedBy: approval.approvedBy, approvedAt: approval.approvedAt,
    sep7PayLink: proposal.verdictStatus === "GO" ? sep7PayLink(proposal.payment) : null,
    unsignedSteps: opts.unsignedSteps || [],
    instructions: [
      "Sign in your own wallet (SEP-7 link or unsigned XDR per step, in order). Pre-Flight never holds keys and never signs or submits.",
      "Rebuild any XDR whose source sequence has moved (stale XDR fails tx_bad_seq).",
      "After submitting, report the tx hash to preflight_confirm / confirmation check; re-run pre-flight after each confirmed repair step.",
    ],
  };
}
export async function confirmTransaction(client, txHash) {
  if (!/^[0-9a-fA-F]{64}$/.test(txHash || "")) return { status: "INVALID_HASH" };
  const provider = asProvider(client);
  const tx = await provider.getTransaction(txHash.toLowerCase()).catch(() => undefined);
  if (tx === undefined) return { status: "UNKNOWN", note: "Provider lookup failed; retry." };
  if (tx === null) return { status: "NOT_IN_LEDGER", note: "Not found yet; may still be propagating or never submitted." };
  return { status: tx.successful ? "CONFIRMED" : "FAILED_ON_CHAIN", ledger: tx.ledger, createdAt: tx.createdAt, feeChargedStroops: tx.feeChargedStroops, provider: provider.kind };
}
