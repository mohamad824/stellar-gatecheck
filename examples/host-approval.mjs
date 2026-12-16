// Authenticated human approval, host side: the host owns identity.
// This example generates a host Ed25519 keypair (in a real host the
// private key lives in the host's auth system / HSM, never here),
// signs approvalCanonicalPayload after its own authenticated-human
// check, and Pre-Flight verifies it via createSignatureApprovalVerifier.
// An agent that forges approvedBy/hostAttestation without the host
// key is rejected. Offline; no ledger access, nothing signed on-chain.
//   node examples/host-approval.mjs
import { createProposal, verifyApproval, approvalCanonicalPayload,
  createSignatureApprovalVerifier } from "../src/approval.js";

const DEST = "GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH";
const now = new Date();
const result = { status: "GO", receipt: null, provenance: null,
  input: { destination: DEST, amount: "25", assetCode: "XLM",
    assetIssuer: "", memo: "", source: "" } };
const plan = { status: "GO_AFTER_REPAIR", steps: [
  { id: "s1", kind: "payment", signerRole: "sender", signer: DEST,
    title: "Pay", params: {}, execution: "primary" }] };
const proposal = await createProposal(result, plan, "testnet", { now });

// Host: authenticated human session established OUTSIDE Pre-Flight;
// only then does the host sign the canonical approval payload.
const { publicKey, privateKey } =
  await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]);
const approval = {
  decision: "approved", approvedBy: "operator@example.com",
  approvedAt: now.toISOString(), proposalDigest: proposal.proposalDigest,
  network: proposal.network, paymentDigest: proposal.paymentDigest,
  stepsDigest: proposal.stepsDigest, xdrDigest: proposal.xdrDigest,
  nonce: proposal.nonce,
  hostAttestation: { method: "host_signature",
    attestedBy: "operator@example.com", attestedAt: now.toISOString() },
};
const sig = await crypto.subtle.sign("Ed25519", privateKey,
  new TextEncoder().encode(approvalCanonicalPayload(proposal, approval)));
approval.hostAttestation.signature =
  Buffer.from(sig).toString("base64");

const spki = Buffer.from(
  await crypto.subtle.exportKey("spki", publicKey)).toString("base64");
console.log("host public key (configure MCP with this):");
console.log(`  PREFLIGHT_APPROVAL_PUBLIC_KEY_B64=${spki}`);
const trustedVerifier = createSignatureApprovalVerifier({ publicKey: spki });

const ok = await verifyApproval(proposal, approval, { now, trustedVerifier });
console.log(`signed approval: ok=${ok.ok} errors=${JSON.stringify(ok.errors)}`);

// Agent forgery: same record, signature stripped or transplanted.
const forged = structuredClone(approval);
forged.hostAttestation.signature =
  Buffer.from(new Uint8Array(64)).toString("base64");
const bad = await verifyApproval(proposal, forged, { now, trustedVerifier });
console.log(`forged approval: ok=${bad.ok} errors=${JSON.stringify(bad.errors)}`);
if (!ok.ok || bad.ok) process.exit(1);
console.log("host approval OK: signature binds proposal+payment+steps+nonce");
