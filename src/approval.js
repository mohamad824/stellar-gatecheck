// Agent approval flow: check -> repair proposal -> HUMAN approval ->
// wallet signing handoff -> confirmation. Stateless and digest-bound.
//
// HOST IDENTITY BOUNDARY (explicit): this module cannot prove a human
// approved anything. An `approvedBy` label alone is NEVER sufficient and
// is rejected. Approval is accepted only with (a) a host attestation
// record {method: "host_session"|"host_signature", attestedBy, attestedAt}
// asserted by the host application, or (b) an opts.trustedVerifier
// function supplied by the host that returns truthy for (proposal,
// approval) — the only path where identity can be checked
// cryptographically (e.g. verifying a host signature against a known key).
// Without a trustedVerifier, hostAttestation is a host assertion, not a
// proof this module verified: the host MUST gate the approval step to an
// authenticated human session/signature and must not let an agent mint
// attestation records. Digests bind consistency (approval <-> exact
// proposal/payment/steps/network); they are not signatures and anyone can
// recompute them, so they never substitute for host gating.
// No custody, no secret: signing always happens in the human's wallet.
import { canonicalJson, sha256Hex, sep7PayLink } from "./core.js";
import { asProvider } from "./provider.js";

export const HOST_IDENTITY_BOUNDARY =
  "approvedBy label alone never suffices; approval requires a host attestation " +
  "(host_session|host_signature) asserted by the host app or an opts.trustedVerifier " +
  "supplied by the host. Without trustedVerifier the attestation is host-asserted, " +
  "not cryptographically verified here: the host must gate approval to an " +
  "authenticated human and must not let an agent create attestation records.";

const FUTURE_SKEW_MS = 5 * 60 * 1000; // approvedAt/attestedAt future tolerance
const FRESH_PREFLIGHT_MAX_AGE_MS = 120 * 1000;
const STATUS_RANK = { GO: 0, RISKY: 1, WILL_FAIL: 2 };
const nonBlank = (v) => typeof v === "string" && v.trim().length > 0;
const parseTime = (v) => (typeof v === "string" ? Date.parse(v) : NaN);
function toNow(v) {
  if (v instanceof Date) return v;
  if (typeof v === "number" || typeof v === "string") { const d = new Date(v); if (!Number.isNaN(d.getTime())) return d; }
  return new Date();
}
export async function paymentDigestFor(network, payment) {
  return sha256Hex(canonicalJson({ network, payment: payment ?? null }));
}
export async function stepsDigestFor(steps) {
  return sha256Hex(canonicalJson(steps ?? []));
}

export async function createProposal(result, plan, network, opts = {}) {
  const now = toNow(opts.now);
  const createdAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + (opts.ttlSeconds ?? 900) * 1000).toISOString();
  const steps = plan ? plan.steps.map((s) => ({ id: s.id, kind: s.kind, signerRole: s.signerRole, signer: s.signer, title: s.title, idempotencyKey: s.idempotencyKey })) : [];
  const payment = result ? result.input : null;
  const body = {
    v: 2, kind: "preflight_proposal", network, createdAt, expiresAt,
    status: "PENDING_HUMAN_APPROVAL",
    // Single-use nonce: the approval must echo it, and hosts pass a
    // seenDigests Set to verifyApproval/signingHandoff for replay checks.
    nonce: nonBlank(opts.nonce) ? opts.nonce : (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : await sha256Hex(createdAt + Math.random())),
    payment, verdictStatus: result ? result.status : null,
    verdictReceipt: result?.receipt || null, provenance: result?.provenance || null,
    planStatus: plan ? plan.status : null,
    steps,
    paymentDigest: await paymentDigestFor(network, payment),
    stepsDigest: await stepsDigestFor(steps),
  };
  return { ...body, proposalDigest: await sha256Hex(canonicalJson(body)) };
}

// verifyApproval(proposal, approval, nowOrOpts)
// nowOrOpts: Date (legacy) or {now, trustedVerifier, seenDigests}.
// v2 proposals require approval bound to proposalDigest + network +
// paymentDigest + stepsDigest + nonce. Legacy v1 proposals are still
// accepted, but the attestation/nonce/time rules apply unchanged and any
// binding fields present on the approval must match recomputed values.
export async function verifyApproval(proposal, approval, nowOrOpts = {}) {
  const opts = nowOrOpts instanceof Date ? { now: nowOrOpts } : (nowOrOpts || {});
  const now = toNow(opts.now);
  const errors = [], warnings = [];
  if (!proposal || typeof proposal !== "object" || !proposal.proposalDigest) errors.push("proposal missing digest");
  else {
    const { proposalDigest, ...body } = proposal;
    if (await sha256Hex(canonicalJson(body)) !== proposalDigest)
      errors.push("proposal digest mismatch: proposal was altered after creation");
    if (![1, 2].includes(proposal.v)) errors.push(`unsupported proposal version ${proposal.v}`);
    if (!nonBlank(proposal.network)) errors.push("proposal.network required");
    const created = parseTime(proposal.createdAt), expires = parseTime(proposal.expiresAt);
    if (Number.isNaN(created)) errors.push("proposal.createdAt must be an ISO timestamp");
    if (Number.isNaN(expires)) errors.push("proposal.expiresAt must be an ISO timestamp");
    if (!Number.isNaN(created) && !Number.isNaN(expires) && expires <= created)
      errors.push("proposal expiresAt must be after createdAt");
    if (proposal.v === 2) {
      if (!nonBlank(proposal.nonce)) errors.push("proposal v2 missing nonce");
      if (proposal.paymentDigest !== await paymentDigestFor(proposal.network, proposal.payment))
        errors.push("proposal paymentDigest mismatch: payment/network altered after creation");
      if (proposal.stepsDigest !== await stepsDigestFor(proposal.steps))
        errors.push("proposal stepsDigest mismatch: steps altered after creation");
    }
    if (!Number.isNaN(expires) && expires < now.getTime())
      errors.push("proposal expired: re-run pre-flight and create a fresh proposal");
  }
  if (!approval || typeof approval !== "object") errors.push("human approval record missing");
  else {
    if (approval.decision !== "approved") errors.push("approval decision is not 'approved'");
    if (!nonBlank(approval.approvedBy)) errors.push("approval.approvedBy (human identity label) must be a non-blank string");
    else if (/[\u0000-\u001f\u007f]/.test(approval.approvedBy)) errors.push("approval.approvedBy contains control characters");
    if (approval.proposalDigest !== (proposal && proposal.proposalDigest))
      errors.push("approval does not reference this proposal digest");
    // Binding: network + payment digest + steps digest.
    const expectedPaymentDigest = proposal ? await paymentDigestFor(proposal.network, proposal.payment) : null;
    const expectedStepsDigest = proposal ? await stepsDigestFor(proposal.steps) : null;
    const bind = (field, expected) => {
      if (proposal?.v === 2 && approval[field] === undefined)
        errors.push(`approval.${field} required for v2 proposal (approval must bind ${field})`);
      else if (approval[field] !== undefined && approval[field] !== expected)
        errors.push(`approval.${field} does not match this proposal`);
    };
    bind("network", proposal?.network);
    bind("paymentDigest", expectedPaymentDigest);
    bind("stepsDigest", expectedStepsDigest);
    // Anti-replay nonce.
    if (!nonBlank(approval.nonce)) errors.push("approval.nonce required (single-use anti-replay nonce)");
    else if (proposal?.v === 2 && approval.nonce !== proposal.nonce)
      errors.push("approval.nonce does not match proposal nonce");
    if (opts.seenDigests !== undefined) {
      if (!(opts.seenDigests instanceof Set)) errors.push("opts.seenDigests must be a Set");
      else if (proposal?.proposalDigest &&
        (opts.seenDigests.has(proposal.proposalDigest) ||
         opts.seenDigests.has(`${proposal.proposalDigest}:${approval.nonce}`)))
        errors.push("approval replay: this proposal digest/nonce was already consumed");
    }
    // Timing.
    const approvedAt = parseTime(approval.approvedAt);
    if (Number.isNaN(approvedAt)) errors.push("approval.approvedAt must be an ISO timestamp");
    else {
      if (approvedAt > now.getTime() + FUTURE_SKEW_MS)
        errors.push("approval.approvedAt is more than 5 minutes in the future");
      const created = parseTime(proposal?.createdAt), expires = parseTime(proposal?.expiresAt);
      if (!Number.isNaN(created) && approvedAt < created)
        errors.push("approval.approvedAt is before the proposal was created");
      if (!Number.isNaN(expires) && approvedAt > expires)
        errors.push("approval.approvedAt is after proposal expiry");
    }
    // Host identity: attestation record OR host-supplied trustedVerifier.
    if (opts.trustedVerifier !== undefined) {
      if (typeof opts.trustedVerifier !== "function") errors.push("opts.trustedVerifier must be a function");
      else {
        let verdict;
        try { verdict = await opts.trustedVerifier(proposal, approval); }
        catch (e) { errors.push(`trustedVerifier threw: ${e.message}`); }
        const ok = verdict === true || (verdict && typeof verdict === "object" && verdict.ok === true);
        if (verdict !== undefined && !ok)
          errors.push("trustedVerifier rejected this approval" +
            (verdict && verdict.reason ? `: ${verdict.reason}` : ""));
      }
    } else {
      const att = approval.hostAttestation;
      if (!att || typeof att !== "object")
        errors.push("approval.hostAttestation required: an approvedBy label alone is not accepted " +
          "(provide hostAttestation {method, attestedBy, attestedAt} or opts.trustedVerifier)");
      else {
        if (!["host_session", "host_signature"].includes(att.method))
          errors.push("hostAttestation.method must be host_session|host_signature");
        if (!nonBlank(att.attestedBy)) errors.push("hostAttestation.attestedBy must be a non-blank string");
        else if (nonBlank(approval.approvedBy) && att.attestedBy.trim() !== approval.approvedBy.trim())
          warnings.push("hostAttestation.attestedBy differs from approvedBy label");
        const attestedAt = parseTime(att.attestedAt);
        if (Number.isNaN(attestedAt)) errors.push("hostAttestation.attestedAt must be an ISO timestamp");
        else {
          if (attestedAt > now.getTime() + FUTURE_SKEW_MS)
            errors.push("hostAttestation.attestedAt is more than 5 minutes in the future");
          const created = parseTime(proposal?.createdAt);
          if (!Number.isNaN(created) && attestedAt < created - FUTURE_SKEW_MS)
            errors.push("hostAttestation.attestedAt is before the proposal was created");
        }
        if (att.method === "host_signature" && att.signature !== undefined && !nonBlank(att.signature))
          errors.push("hostAttestation.signature, when present, must be a non-blank string");
        if (att.method === "host_signature" && att.signature === undefined)
          warnings.push("host_signature attestation carries no signature value; without opts.trustedVerifier it is host-asserted only");
      }
    }
  }
  return { ok: errors.length === 0, errors, warnings, hostIdentityBoundary: HOST_IDENTITY_BOUNDARY };
}

// Only after a verified approval: hand the human's wallet what to sign.
// Required opts: network (must equal proposal.network), freshPreflight
// {status, checkedAt} no older than 120s and no worse than the proposal
// verdict, unsignedSteps matching proposal step id/kind in order.
// Optional: trustedVerifier, seenDigests (consumed on success unless
// opts.consumeReplay === false, e.g. for a pre-check call), now.
export async function signingHandoff(proposal, approval, opts = {}) {
  const now = toNow(opts.now);
  const v = await verifyApproval(proposal, approval,
    { now, trustedVerifier: opts.trustedVerifier, seenDigests: opts.seenDigests });
  const errors = [...v.errors];
  if (!nonBlank(opts.network)) errors.push("opts.network required for signing handoff");
  else if (proposal && opts.network !== proposal.network)
    errors.push(`opts.network ${opts.network} does not match proposal network ${proposal.network}`);
  const fresh = opts.freshPreflight;
  if (!fresh || typeof fresh !== "object") errors.push("opts.freshPreflight {status, checkedAt} required: re-run pre-flight before signing");
  else {
    if (!(fresh.status in STATUS_RANK)) errors.push(`freshPreflight.status must be GO|RISKY|WILL_FAIL, got ${fresh.status}`);
    else if (proposal && proposal.verdictStatus in STATUS_RANK &&
             STATUS_RANK[fresh.status] > STATUS_RANK[proposal.verdictStatus])
      errors.push(`fresh pre-flight status ${fresh.status} is worse than proposal verdict ${proposal.verdictStatus}: re-propose and re-approve`);
    const checkedAt = parseTime(fresh.checkedAt);
    if (Number.isNaN(checkedAt)) errors.push("freshPreflight.checkedAt must be an ISO timestamp");
    else {
      const age = now.getTime() - checkedAt;
      if (age > FRESH_PREFLIGHT_MAX_AGE_MS)
        errors.push(`fresh pre-flight is stale (${Math.round(age / 1000)}s old, max 120s): re-run pre-flight`);
      if (age < -30 * 1000) errors.push("freshPreflight.checkedAt is in the future");
    }
    if (fresh.network !== undefined && proposal && fresh.network !== proposal.network)
      errors.push("freshPreflight.network does not match proposal network");
    if (fresh.paymentDigest !== undefined && proposal?.v === 2 && fresh.paymentDigest !== proposal.paymentDigest)
      errors.push("freshPreflight.paymentDigest does not match proposal payment");
  }
  const proposalSteps = Array.isArray(proposal?.steps) ? proposal.steps : [];
  const unsignedSteps = opts.unsignedSteps ?? [];
  if (!Array.isArray(unsignedSteps)) errors.push("opts.unsignedSteps must be an array");
  else {
    if (unsignedSteps.length !== proposalSteps.length)
      errors.push(`unsignedSteps (${unsignedSteps.length}) must match proposal steps (${proposalSteps.length}) one-for-one`);
    unsignedSteps.forEach((s, i) => {
      const want = proposalSteps[i]; if (!want || !s || typeof s !== "object") return;
      const id = s.step ?? s.id;
      if (id !== want.id) errors.push(`unsignedSteps[${i}] id ${id} != proposal step id ${want.id}`);
      if (s.kind !== want.kind) errors.push(`unsignedSteps[${i}] kind ${s.kind} != proposal step kind ${want.kind}`);
      if (s.signer !== undefined && want.signer !== undefined && s.signer !== want.signer)
        errors.push(`unsignedSteps[${i}] signer does not match proposal step signer`);
    });
  }
  if (errors.length)
    return { ok: false, status: "BLOCKED_NO_VALID_APPROVAL", errors, warnings: v.warnings,
      hostIdentityBoundary: HOST_IDENTITY_BOUNDARY };
  if (opts.seenDigests instanceof Set && opts.consumeReplay !== false) {
    opts.seenDigests.add(proposal.proposalDigest);
    opts.seenDigests.add(`${proposal.proposalDigest}:${approval.nonce}`);
  }
  return {
    ok: true, status: "READY_FOR_WALLET_SIGNING",
    proposalDigest: proposal.proposalDigest,
    paymentDigest: proposal.paymentDigest ?? await paymentDigestFor(proposal.network, proposal.payment),
    stepsDigest: proposal.stepsDigest ?? await stepsDigestFor(proposal.steps),
    network: proposal.network, nonce: approval.nonce,
    approvedBy: approval.approvedBy, approvedAt: approval.approvedAt,
    warnings: v.warnings, hostIdentityBoundary: HOST_IDENTITY_BOUNDARY,
    sep7PayLink: proposal.verdictStatus === "GO" ? sep7PayLink(proposal.payment) : null,
    unsignedSteps,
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
