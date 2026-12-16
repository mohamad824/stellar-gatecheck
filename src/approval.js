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
import { canonicalJson, sha256Hex, sep7PayLink, toStroops, parseInputAmountStroops, canonicalInputAmount, muxedBaseAccount, validateAddress, fmtStroops } from "./core.js";
import { validateUnsignedXdr } from "./guardian.js";
import { asProvider } from "./provider.js";

export const HOST_IDENTITY_BOUNDARY =
  "approvedBy label alone never suffices; approval requires a host attestation " +
  "(host_session|host_signature) asserted by the host app or an opts.trustedVerifier " +
  "supplied by the host. Without trustedVerifier the attestation is host-asserted, " +
  "not cryptographically verified here: the host must gate approval to an " +
  "authenticated human and must not let an agent create attestation records.";

const FUTURE_SKEW_MS = 5 * 60 * 1000; // approvedAt/attestedAt future tolerance
const FRESH_PREFLIGHT_MAX_AGE_MS = 120 * 1000;
export const MAX_PROPOSAL_TTL_SECONDS = 30 * 60; // proposal TTL cap
export const MAX_APPROVAL_AGE_MS = 5 * 60 * 1000; // approval age cap at handoff
const STATUS_RANK = { GO: 0, RISKY: 1, WILL_FAIL: 2 };
const nonBlank = (v) => typeof v === "string" && v.trim().length > 0;
const parseTime = (v) => (typeof v === "string" ? Date.parse(v) : NaN);
function toNow(v) {
  if (v instanceof Date) return v;
  if (typeof v === "number" || typeof v === "string") { const d = new Date(v); if (!Number.isNaN(d.getTime())) return d; }
  return new Date();
}
// Anti-replay keys: proposal digest alone and digest:nonce. A
// nonceStore (host-provided or createFileNonceStore from
// src/nonce-store.js) makes consumption survive process restarts;
// seenDigests (a Set) is the legacy in-process equivalent. Any store
// error is fail-closed: "cannot check" never means "not replayed".
export function replayKeysFor(proposal, approval) {
  if (!proposal?.proposalDigest) return [];
  const keys = [proposal.proposalDigest];
  if (nonBlank(approval?.nonce)) keys.push(`${proposal.proposalDigest}:${approval.nonce}`);
  return keys;
}
function validNonceStore(store) {
  return store && typeof store === "object" &&
    typeof store.has === "function" && typeof store.consume === "function";
}
export async function paymentDigestFor(network, payment) {
  // Digest over the canonical amount spelling, so "5."/"+5"/"5.50"
  // and the verdict's canonical "5"/"5.5" are the same payment.
  const canonical = payment && typeof payment === "object" &&
      !Array.isArray(payment) && canonicalInputAmount(payment.amount) !== null
    ? { ...payment, amount: canonicalInputAmount(payment.amount) }
    : payment ?? null;
  return sha256Hex(canonicalJson({ network, payment: canonical }));
}
export async function stepsDigestFor(steps) {
  return sha256Hex(canonicalJson(steps ?? []));
}
// Exact-XDR binding (v0.8.1): each proposal step may carry the SHA-256
// of the exact unsigned XDR the human approved; xdrDigest binds the
// ordered [{id, xdrDigest}] list (null = no XDR bound for that step,
// e.g. XDR rebuilt at handoff time from the approved payment/steps —
// that rebuilt XDR is then NOT the exact approved bytes and hosts
// wanting exact-byte approval must pass opts.unsignedSteps to
// createProposal so the digests are bound before approval).
export async function xdrDigestFor(steps) {
  // Defensive: malformed steps (non-array, null/non-object entries)
  // digest as empty/null fields instead of throwing; verifyApproval
  // rejects such proposals structurally below.
  const list = Array.isArray(steps) ? steps : [];
  return sha256Hex(canonicalJson(list.map((s) =>
    ({ id: s && typeof s === "object" ? s.id ?? null : null,
       xdrDigest: s && typeof s === "object" ? s.xdrDigest ?? null : null }))));
}
export async function xdrBytesDigest(xdr) {
  return typeof xdr === "string" && xdr ? sha256Hex(xdr) : null;
}
// Canonical payload a host/wallet signs to approve. Deterministic;
// includes every bound field so a signature cannot be transplanted to
// another proposal, network, payment, step set, XDR set or expiry.
export function approvalCanonicalPayload(proposal, approval) {
  return canonicalJson({
    kind: "preflight_approval", v: 1,
    proposalDigest: proposal?.proposalDigest ?? null,
    network: proposal?.network ?? null,
    paymentDigest: proposal?.paymentDigest ?? null,
    stepsDigest: proposal?.stepsDigest ?? null,
    xdrDigest: proposal?.xdrDigest ?? null,
    nonce: proposal?.nonce ?? null,
    expiresAt: proposal?.expiresAt ?? null,
    decision: approval?.decision ?? null,
    approvedBy: approval?.approvedBy ?? null,
    approvedAt: approval?.approvedAt ?? null,
  });
}
const b64ToBytes = (s) => {
  if (typeof s !== "string" || !s) return null;
  try {
    const bin = typeof atob === "function" ? atob(s)
      : Buffer.from(s, "base64").toString("binary");
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch { return null; }
};
// Host-verifiable cryptographic approval: returns an opts.trustedVerifier
// that checks approval.hostAttestation.signature (base64) over
// approvalCanonicalPayload with a host-held public key. The private key
// never enters Pre-Flight. algorithm: "Ed25519" (default) or
// {name:"ECDSA", hash:"SHA-256"}. publicKey: CryptoKey or base64 SPKI DER.
// This proves the holder of that key signed this exact approval; whether
// that key belongs to an authenticated human is the host's responsibility.
export function createSignatureApprovalVerifier({ publicKey, algorithm = "Ed25519" } = {}) {
  const alg = typeof algorithm === "string" ? { name: algorithm } : algorithm;
  let keyPromise = null;
  const loadKey = () => {
    if (!keyPromise) keyPromise = (async () => {
      if (publicKey && typeof publicKey === "object" && publicKey.type === "public")
        return publicKey;
      const der = b64ToBytes(publicKey);
      if (!der) throw new Error("publicKey must be a CryptoKey or base64 SPKI DER");
      return globalThis.crypto.subtle.importKey("spki", der, alg, false, ["verify"]);
    })();
    return keyPromise;
  };
  return async (proposal, approval) => {
    const sig = b64ToBytes(approval?.hostAttestation?.signature);
    if (!sig) return { ok: false, reason: "approval carries no base64 hostAttestation.signature" };
    try {
      const key = await loadKey();
      const data = new TextEncoder().encode(approvalCanonicalPayload(proposal, approval));
      const ok = await globalThis.crypto.subtle.verify(alg, key, sig, data);
      return ok ? true : { ok: false, reason: "approval signature does not verify for this proposal/approval" };
    } catch (e) { return { ok: false, reason: `signature verification failed: ${e.message}` }; }
  };
}

export async function createProposal(result, plan, network, opts = {}) {
  const now = toNow(opts.now);
  const createdAt = now.toISOString();
  const ttlRaw = Number(opts.ttlSeconds ?? 900);
  const ttlSeconds = Number.isFinite(ttlRaw)
    ? Math.min(ttlRaw, MAX_PROPOSAL_TTL_SECONDS) : 900;
  const expiresAt = new Date(now.getTime() + ttlSeconds * 1000).toISOString();
  const boundXdr = new Map((opts.unsignedSteps ?? []).map((s) =>
    [s.step ?? s.id, s.unsignedXdr ?? s.xdr ?? null]));
  const steps = [];
  for (const s of plan ? plan.steps : []) {
    const xdr = s.xdr ?? s.unsignedXdr ?? boundXdr.get(s.id) ?? null;
    steps.push({ id: s.id, kind: s.kind, signerRole: s.signerRole, signer: s.signer,
      title: s.title, idempotencyKey: s.idempotencyKey,
      // Step params + exclusive-execution model are digest-bound so
      // the handoff can validate rebuilt XDR against the exact
      // approved destination/asset/amount per step (replace-issuer
      // target asset, memo-correction muxed destination, sponsored
      // co-signer, claimable window) and can refuse material for
      // both a primary step and its exclusive alternative.
      params: s.params && typeof s.params === "object" && !Array.isArray(s.params)
        ? s.params : {},
      execution: s.execution === "alternative" ? "alternative" : "primary",
      exclusiveGroup: typeof s.exclusiveGroup === "string" ? s.exclusiveGroup : null,
      xdrDigest: await xdrBytesDigest(xdr) });
  }
  // Repair options that shaped the plan (preferClaimable, sponsor,
  // correctedMemo, ...) are bound into the proposal so a handoff
  // rebuild uses the same options instead of silently rebuilding a
  // different plan. Whitelisted scalar fields only.
  const repairOptions = {};
  const rawRepairOptions = opts.repairOptions ?? plan?.repairOptions ?? {};
  if (rawRepairOptions && typeof rawRepairOptions === "object" &&
      !Array.isArray(rawRepairOptions)) {
    for (const k of ["sponsor", "correctedMemo", "muxedDestination",
        "trustlineLimit"])
      if (nonBlank(rawRepairOptions[k])) repairOptions[k] = rawRepairOptions[k];
    for (const k of ["claimableWindowDays", "claimableWindowSeconds"])
      if (Number.isFinite(Number(rawRepairOptions[k])) &&
          Number(rawRepairOptions[k]) > 0)
        repairOptions[k] = Number(rawRepairOptions[k]);
    if (rawRepairOptions.preferClaimable === true)
      repairOptions.preferClaimable = true;
    if (rawRepairOptions.maxLimit === true) repairOptions.maxLimit = true;
  }
  // Explicit approved TOTAL outflow cap, only when the host set it
  // before human approval (e.g. create-account plans whose 1 XLM
  // starting balance + remainder exceeds the payment amount). It is
  // never derived from the step list: deriving it would legitimize
  // primary+alternative double-pay material. Default cap is the
  // approved payment amount itself.
  const approvedTotalAmount = opts.approvedTotalAmount !== undefined
    ? canonicalInputAmount(opts.approvedTotalAmount) : null;
  if (opts.approvedTotalAmount !== undefined &&
      (approvedTotalAmount === null ||
       parseInputAmountStroops(approvedTotalAmount) <= 0n))
    throw new Error("opts.approvedTotalAmount must be a positive Stellar amount");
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
    repairOptions,
    ...(approvedTotalAmount !== null ? { approvedTotalAmount } : {}),
    steps,
    paymentDigest: await paymentDigestFor(network, payment),
    stepsDigest: await stepsDigestFor(steps),
    xdrDigest: await xdrDigestFor(steps),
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
  const isRecord = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
  if (!isRecord(proposal) || !proposal.proposalDigest) errors.push("proposal missing digest");
  else {
    const { proposalDigest, ...body } = proposal;
    // Structural shape (fail-closed, never throws): a reforged
    // proposal with recomputed digests but a malformed body — steps
    // not an array of step records, payment not a record, wrong
    // kind/status/verdict — is not a proposal createProposal issued.
    if (proposal.kind !== "preflight_proposal")
      errors.push("proposal.kind must be preflight_proposal");
    if (proposal.status !== "PENDING_HUMAN_APPROVAL")
      errors.push("proposal.status must be PENDING_HUMAN_APPROVAL");
    if (proposal.verdictStatus !== undefined && proposal.verdictStatus !== null &&
        !(proposal.verdictStatus in STATUS_RANK))
      errors.push(`proposal.verdictStatus must be GO|RISKY|WILL_FAIL, got ${proposal.verdictStatus}`);
    if (!isRecord(proposal.payment))
      errors.push("proposal.payment must be a payment record");
    if (!Array.isArray(proposal.steps))
      errors.push("proposal.steps must be an array of step records");
    else proposal.steps.forEach((s, i) => {
      if (!isRecord(s) || !nonBlank(s.id) || !nonBlank(s.kind))
        errors.push(`proposal.steps[${i}] must be a step record with non-blank id and kind`);
      else if (s.xdrDigest !== undefined && s.xdrDigest !== null &&
          !/^[0-9a-f]{64}$/.test(s.xdrDigest))
        errors.push(`proposal.steps[${i}].xdrDigest must be null or a SHA-256 hex digest`);
      if (isRecord(s)) {
        if (s.execution !== undefined &&
            !["primary", "alternative"].includes(s.execution))
          errors.push(`proposal.steps[${i}].execution must be primary|alternative`);
        if (s.exclusiveGroup !== undefined && s.exclusiveGroup !== null &&
            !nonBlank(s.exclusiveGroup))
          errors.push(`proposal.steps[${i}].exclusiveGroup must be null or a non-blank string`);
        if (s.params !== undefined && !isRecord(s.params))
          errors.push(`proposal.steps[${i}].params must be a record`);
      }
    });
    if (proposal.repairOptions !== undefined &&
        !isRecord(proposal.repairOptions))
      errors.push("proposal.repairOptions must be a record");
    if (proposal.approvedTotalAmount !== undefined &&
        (canonicalInputAmount(proposal.approvedTotalAmount) === null ||
         parseInputAmountStroops(proposal.approvedTotalAmount) <= 0n))
      errors.push("proposal.approvedTotalAmount must be a positive Stellar amount");
    try {
      if (await sha256Hex(canonicalJson(body)) !== proposalDigest)
        errors.push("proposal digest mismatch: proposal was altered after creation");
    } catch { errors.push("proposal body is not canonicalizable (circular or unreadable)"); }
    if (![1, 2].includes(proposal.v)) errors.push(`unsupported proposal version ${proposal.v}`);
    if (!nonBlank(proposal.network)) errors.push("proposal.network required");
    const created = parseTime(proposal.createdAt), expires = parseTime(proposal.expiresAt);
    if (Number.isNaN(created)) errors.push("proposal.createdAt must be an ISO timestamp");
    if (Number.isNaN(expires)) errors.push("proposal.expiresAt must be an ISO timestamp");
    if (!Number.isNaN(created) && !Number.isNaN(expires) && expires <= created)
      errors.push("proposal expiresAt must be after createdAt");
    if (!Number.isNaN(created) && !Number.isNaN(expires) &&
        expires - created > MAX_PROPOSAL_TTL_SECONDS * 1000)
      errors.push(`proposal TTL exceeds ${MAX_PROPOSAL_TTL_SECONDS / 60} minutes: re-run pre-flight and create a fresh proposal`);
    if (proposal.v === 2) {
      if (!nonBlank(proposal.nonce)) errors.push("proposal v2 missing nonce");
      try {
        if (proposal.paymentDigest !== await paymentDigestFor(proposal.network, proposal.payment))
          errors.push("proposal paymentDigest mismatch: payment/network altered after creation");
        if (proposal.stepsDigest !== await stepsDigestFor(proposal.steps))
          errors.push("proposal stepsDigest mismatch: steps altered after creation");
        if (proposal.xdrDigest !== undefined &&
            proposal.xdrDigest !== await xdrDigestFor(proposal.steps))
          errors.push("proposal xdrDigest mismatch: bound XDR altered after creation");
      } catch { errors.push("proposal payment/steps are not canonicalizable (circular or unreadable)"); }
    }
    if (!Number.isNaN(expires) && expires < now.getTime())
      errors.push("proposal expired: re-run pre-flight and create a fresh proposal");
  }
  if (!isRecord(approval)) errors.push("human approval record missing");
  else {
    if (approval.decision !== "approved") errors.push("approval decision is not 'approved'");
    if (!nonBlank(approval.approvedBy)) errors.push("approval.approvedBy (human identity label) must be a non-blank string");
    else if (/[\u0000-\u001f\u007f]/.test(approval.approvedBy)) errors.push("approval.approvedBy contains control characters");
    if (approval.proposalDigest !== (proposal && proposal.proposalDigest))
      errors.push("approval does not reference this proposal digest");
    // Binding: network + payment digest + steps digest.
    let expectedPaymentDigest = null, expectedStepsDigest = null;
    try {
      expectedPaymentDigest = proposal ? await paymentDigestFor(proposal.network, proposal.payment) : null;
      expectedStepsDigest = proposal ? await stepsDigestFor(proposal.steps) : null;
    } catch { errors.push("proposal payment/steps are not canonicalizable (circular or unreadable)"); }
    const bind = (field, expected) => {
      if (proposal?.v === 2 && approval[field] === undefined)
        errors.push(`approval.${field} required for v2 proposal (approval must bind ${field})`);
      else if (approval[field] !== undefined && approval[field] !== expected)
        errors.push(`approval.${field} does not match this proposal`);
    };
    bind("network", proposal?.network);
    bind("paymentDigest", expectedPaymentDigest);
    bind("stepsDigest", expectedStepsDigest);
    if (proposal?.xdrDigest !== undefined) bind("xdrDigest", proposal.xdrDigest);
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
    if (opts.nonceStore !== undefined) {
      if (!validNonceStore(opts.nonceStore))
        errors.push("opts.nonceStore must provide has(key) and consume(key) functions (fail-closed)");
      else {
        try {
          for (const key of replayKeysFor(proposal, approval))
            if (await opts.nonceStore.has(key)) {
              errors.push("approval replay: this proposal digest/nonce was already consumed (nonce store)");
              break;
            }
        } catch (e) {
          errors.push(`nonce store check failed (fail-closed): ${e.message}`);
        }
      }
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
    // An attestation record, when present, must be internally consistent
    // on either path: attestedBy must equal approvedBy, and a
    // host_signature attestation must actually carry a signature.
    {
      const att = approval.hostAttestation;
      if (att && typeof att === "object" && !Array.isArray(att)) {
        if (nonBlank(att.attestedBy) && nonBlank(approval.approvedBy) &&
            att.attestedBy.trim() !== approval.approvedBy.trim())
          errors.push("hostAttestation.attestedBy does not match approvedBy");
        if (att.method === "host_signature" && !nonBlank(att.signature))
          errors.push("host_signature attestation must carry a non-blank signature value");
      }
    }
    if (opts.trustedVerifier !== undefined) {
      if (typeof opts.trustedVerifier !== "function") errors.push("opts.trustedVerifier must be a function");
      else {
        let verdict;
        try { verdict = await opts.trustedVerifier(proposal, approval); }
        catch (e) { errors.push(`trustedVerifier threw: ${e.message}`); }
        const ok = verdict === true || (verdict && typeof verdict === "object" && verdict.ok === true);
        // Fail-closed (v0.9.1): undefined/null/any non-affirmative verifier
        // result rejects. A verifier that forgets to return must never pass.
        if (!ok)
          errors.push("trustedVerifier rejected this approval" +
            (verdict && verdict.reason ? `: ${verdict.reason}` : ""));
      }
    } else {
      const att = approval.hostAttestation;
      if (!att || typeof att !== "object" || Array.isArray(att))
        errors.push("approval.hostAttestation required: an approvedBy label alone is not accepted " +
          "(provide hostAttestation {method, attestedBy, attestedAt} or opts.trustedVerifier)");
      else {
        if (!["host_session", "host_signature"].includes(att.method))
          errors.push("hostAttestation.method must be host_session|host_signature");
        if (!nonBlank(att.attestedBy)) errors.push("hostAttestation.attestedBy must be a non-blank string");
        const attestedAt = parseTime(att.attestedAt);
        if (Number.isNaN(attestedAt)) errors.push("hostAttestation.attestedAt must be an ISO timestamp");
        else {
          if (attestedAt > now.getTime() + FUTURE_SKEW_MS)
            errors.push("hostAttestation.attestedAt is more than 5 minutes in the future");
          const created = parseTime(proposal?.createdAt);
          if (!Number.isNaN(created) && attestedAt < created - FUTURE_SKEW_MS)
            errors.push("hostAttestation.attestedAt is before the proposal was created");
        }
        // host_signature without a signature value is an error (checked
        // above for both paths); with a value but no trustedVerifier it
        // remains host-asserted, not verified here.
        if (att.method === "host_signature" && nonBlank(att.signature))
          warnings.push("host_signature signature present but not verified here without opts.trustedVerifier; host-asserted only");
      }
    }
  }
  return { ok: errors.length === 0, errors, warnings, hostIdentityBoundary: HOST_IDENTITY_BOUNDARY };
}

// Only after a verified approval: hand the human's wallet what to sign.
// Required opts: network (must equal proposal.network), freshPreflight
// {status, checkedAt, paymentDigest} no older than 120s, no worse than
// the proposal verdict, paymentDigest bound to the proposal payment;
// unsignedSteps matching proposal step id/kind in order; opts.sdk
// whenever any step carries XDR (always validated, digest or not).
// Optional: trustedVerifier, seenDigests / nonceStore (consumed on
// success unless opts.consumeReplay === false, e.g. for a pre-check
// call; nonceStore consumption is atomic and fail-closed, so two
// concurrent handoffs of one approval cannot both succeed), now.
export async function signingHandoff(proposal, approval, opts = {}) {
  const now = toNow(opts.now);
  const v = await verifyApproval(proposal, approval,
    { now, trustedVerifier: opts.trustedVerifier, seenDigests: opts.seenDigests,
      nonceStore: opts.nonceStore });
  const errors = [...v.errors];
  // Approval freshness at handoff: an approval older than 5 minutes must
  // be re-confirmed by the human against fresh state, even inside the
  // proposal TTL.
  const approvedAtMs = parseTime(approval?.approvedAt);
  if (!Number.isNaN(approvedAtMs) && now.getTime() - approvedAtMs > MAX_APPROVAL_AGE_MS)
    errors.push(`approval is stale (${Math.round((now.getTime() - approvedAtMs) / 1000)}s old, max ${MAX_APPROVAL_AGE_MS / 1000}s at handoff): obtain a fresh human approval`);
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
    // The fresh re-check must provably be about THIS payment: its
    // paymentDigest is required and must match the proposal's.
    const expectedDigest = proposal?.paymentDigest
      ?? (proposal ? await paymentDigestFor(proposal.network, proposal.payment) : null);
    if (!nonBlank(fresh.paymentDigest))
      errors.push("freshPreflight.paymentDigest required: the fresh pre-flight must be bound to the proposal payment (paymentDigestFor(network, payment))");
    else if (expectedDigest && fresh.paymentDigest !== expectedDigest)
      errors.push("freshPreflight.paymentDigest does not match proposal payment");
  }
  const proposalSteps = Array.isArray(proposal?.steps) ? proposal.steps : [];
  const unsignedSteps = opts.unsignedSteps ?? [];
  if (!Array.isArray(unsignedSteps)) errors.push("opts.unsignedSteps must be an array");
  else {
    if (unsignedSteps.length !== proposalSteps.length)
      errors.push(`unsignedSteps (${unsignedSteps.length}) must match proposal steps (${proposalSteps.length}) one-for-one`);
    unsignedSteps.forEach((s, i) => {
      const want = proposalSteps[i];
      if (!s || typeof s !== "object" || Array.isArray(s)) {
        errors.push(`unsignedSteps[${i}] must be a step record`); return;
      }
      if (!want) return;
      const id = s.step ?? s.id;
      if (id !== want.id) errors.push(`unsignedSteps[${i}] id ${id} != proposal step id ${want.id}`);
      if (s.kind !== want.kind) errors.push(`unsignedSteps[${i}] kind ${s.kind} != proposal step kind ${want.kind}`);
      if (s.signer !== undefined && want.signer !== undefined && s.signer !== want.signer)
        errors.push(`unsignedSteps[${i}] signer does not match proposal step signer`);
    });
  }
  // XDR validation ALWAYS runs on any XDR handed off — not only when
  // a digest was bound at proposal time. Unsigned + allowlisted ops
  // (guardian validator), operation types matching the approved step
  // kind, and TOTAL fund movement across every payment-like
  // operation in every step bounded by the approved total (the
  // payment amount, or an explicit proposal.approvedTotalAmount the
  // human approved). Per-operation caps alone allowed split 10 +
  // payment 25 against a 25 approval, and one XDR carrying 3x25;
  // the total cap rejects both. Exclusive alternative steps
  // (claimable fallback / split tranches) must not carry material
  // alongside the primary delivery step in the same group: signing
  // both pays twice, so an ambiguous handoff fails closed even when
  // each tranche is small. opts.sdk is required to validate;
  // without it an XDR-bearing handoff fails closed. Steps with no
  // XDR (instruction-only / withheld alternative) carry no material.
  let handoffTotalStroops = 0n;
  let approvedTotalStroops = null;
  if (Array.isArray(unsignedSteps)) {
    const payment = proposal?.payment && typeof proposal.payment === "object"
      ? proposal.payment : null;
    const payDest = payment ? String(payment.destination || "").trim() : "";
    const payDestBase = validateAddress(payDest).kind === "muxed"
      ? muxedBaseAccount(payDest) : payDest;
    const paySource = payment ? String(payment.source || "").trim() : "";
    approvedTotalStroops = proposal?.approvedTotalAmount !== undefined
      ? parseInputAmountStroops(proposal.approvedTotalAmount)
      : payment ? parseInputAmountStroops(payment.amount) : null;
    const payCode = payment ? String(payment.assetCode || "XLM").trim() || "XLM" : null;
    const payIssuer = payment ? String(payment.assetIssuer || "").trim() : "";
    const OPS_BY_KIND = {
      create_account: ["createAccount"],
      payment: ["payment"], memo_correction: ["payment"],
      replace_issuer: ["payment"], split_payment: ["payment"],
      fee_bump: ["payment"],
      change_trust: ["changeTrust"], raise_limit: ["changeTrust"],
      sponsored_create_trustline: ["beginSponsoringFutureReserves",
        "createAccount", "changeTrust", "endSponsoringFutureReserves"],
      issuer_authorize: ["setTrustLineFlags"],
      claimable_fallback: ["createClaimableBalance"],
      claim_balance: ["claimClaimableBalance"],
      top_up_sender: [],
    };
    // Exclusive-group material tracking. Legacy proposals without
    // execution fields infer alternatives from the step title the
    // repair engine has always used ("Alternative: ...").
    const executionOf = (st) => st?.execution === "alternative" ||
        (st?.execution === undefined &&
         typeof st?.title === "string" && st.title.startsWith("Alternative:"))
      ? "alternative" : "primary";
    const groupOf = (st) => nonBlank(st?.exclusiveGroup)
      ? st.exclusiveGroup
      : executionOf(st) === "alternative" ||
          proposalSteps.some((x) => executionOf(x) === "alternative")
        ? "payment-delivery" : null;
    const materialByGroup = new Map();
    for (let i = 0; i < unsignedSteps.length; i++) {
      const want = proposalSteps[i], s = unsignedSteps[i];
      if (!s || typeof s !== "object") continue;
      const xdr = s.unsignedXdr ?? s.xdr ?? null;
      if (want?.xdrDigest) {
        const got = await xdrBytesDigest(xdr);
        if (got !== want.xdrDigest)
          errors.push(`unsignedSteps[${i}] XDR does not match the exact XDR approved in the proposal (xdrDigest mismatch)`);
      }
      if (xdr === null || xdr === undefined || xdr === "") continue;
      if (want && groupOf(want)) {
        const g = groupOf(want);
        if (!materialByGroup.has(g)) materialByGroup.set(g, []);
        materialByGroup.get(g).push({ i, execution: executionOf(want),
          kind: want.kind });
      }
      if (!opts.sdk) {
        errors.push(`unsignedSteps[${i}] carries XDR but opts.sdk was not supplied: XDR cannot be validated (unsigned/allowlist/payment match), refusing handoff`);
        continue;
      }
      const params = want?.params && typeof want.params === "object"
        ? want.params : {};
      // Sponsored co-sign: the new account (approved destination)
      // legitimately sources changeTrust/endSponsoring ops. It is
      // the ONLY extra op source allowed, and only for that kind;
      // the exact op sequence is verified below.
      const sponsoredDest = want?.kind === "sponsored_create_trustline"
        ? String(params.destination || payDestBase || "").trim() : "";
      const allowedOpSources = [...new Set([
        ...proposalSteps.map((st) => st.signer).filter((v) => nonBlank(v)),
        ...(sponsoredDest ? [sponsoredDest] : []),
      ])];
      const check = validateUnsignedXdr(xdr, opts.sdk,
        proposal?.network || opts.network,
        { expectedSource: want?.signer || s.signer || undefined,
          allowedOpSources, now: now.getTime() });
      if (!check.valid)
        errors.push(`unsignedSteps[${i}] XDR failed validation: ${check.problems.join("; ")}`);
      if (!check.summary) continue;
      const ops = check.summary.operations;
      const expectedOps = want ? OPS_BY_KIND[want.kind] : undefined;
      if (expectedOps &&
          JSON.stringify(ops.map((o) => o.type)) !== JSON.stringify(expectedOps))
        errors.push(`unsignedSteps[${i}] XDR operations [${ops.map((o) => o.type).join(",")}] do not match approved step kind ${want.kind} (expected [${expectedOps.join(",")}])`);
      if (!payment) continue;
      // Expected destination/asset for THIS step: bound step params
      // win (replace-issuer target asset, memo-correction muxed
      // destination, claimable/split destination); otherwise the
      // approved payment. A replace-issuer step without bound params
      // (legacy proposal) cannot prove which issuer was approved,
      // so its XDR asset will mismatch the look-alike payment asset
      // and fail closed — re-propose with current createProposal.
      const stepDest = String(params.destination || params.innerDestination ||
        payDest).trim();
      const stepDestBase = validateAddress(stepDest).kind === "muxed"
        ? muxedBaseAccount(stepDest) : stepDest;
      const stepCode = String(params.assetCode || payCode).trim() || payCode;
      const stepIssuer = params.assetCode !== undefined
        ? String(params.assetIssuer || "").trim() : payIssuer;
      const assetMatches = (asset) => asset &&
        asset.code === stepCode &&
        (stepCode === "XLM" ? !asset.issuer : asset.issuer === stepIssuer);
      const destMatches = (d) => d === stepDest || d === stepDestBase ||
        d === payDest || d === payDestBase;
      for (const op of ops) {
        const label = `unsignedSteps[${i}] XDR ${op.type}`;
        if (op.type === "payment" || op.type === "createClaimableBalance" ||
            op.type === "createAccount") {
          // Sponsored setup createAccount(0) inside the exact
          // sponsored sequence is reserve setup, not payment
          // outflow; it is validated structurally below and never
          // counted (a non-zero one is rejected there).
          const sponsoredSetup = want?.kind === "sponsored_create_trustline" &&
            op.type === "createAccount";
          if (op.type === "createClaimableBalance") {
            const claimants = (op.claimants || []).map((c) =>
              typeof c === "string" ? c : c?.destination);
            if (!claimants.some((d) => destMatches(d)))
              errors.push(`${label} claimants [${claimants.join(",")}] do not include approved destination ${stepDest}`);
            // Only the recipient and the sender (reclaim after the
            // window) may be claimants; a third-party claimant is
            // an unapproved payee.
            const allowedClaimants = new Set([stepDest, stepDestBase,
              payDest, payDestBase, paySource, want?.signer].filter(Boolean));
            for (const d of claimants)
              if (!allowedClaimants.has(d))
                errors.push(`${label} claimant ${d} is neither the approved destination nor the sender (unapproved payee)`);
          } else if (!destMatches(op.destination)) {
            errors.push(`${label} destination ${op.destination} does not match approved destination ${stepDest}`);
          }
          // createAccount carries startingBalance, not amount
          // (reading op.amount made every create-account handoff
          // fail on "amount undefined"); its asset is native XLM.
          const amountValue = op.type === "createAccount"
            ? op.startingBalance : op.amount;
          const opStroops = toStroops(amountValue);
          if (opStroops === null || opStroops < 0n)
            errors.push(`${label} amount ${amountValue} is not a valid Stellar amount`);
          else if (!sponsoredSetup) handoffTotalStroops += opStroops;
          if (op.type === "createAccount") {
            if (!sponsoredSetup && stepCode !== "XLM")
              errors.push(`${label} creates a native-XLM account but the approved asset is ${stepCode}:${stepIssuer}`);
          } else if (!assetMatches(op.asset)) {
            errors.push(`${label} asset ${op.asset?.code}:${op.asset?.issuer} does not match approved asset ${stepCode}:${stepIssuer}`);
          }
        } else if (op.type === "pathPaymentStrictReceive" ||
            op.type === "pathPaymentStrictSend") {
          // Path payments spend a source asset to deliver a dest
          // asset. Only the same-asset form is modelled against the
          // approved total; spending a different asset than the one
          // approved fails closed (advisory quotes never become
          // handoff material without a bound approval for them).
          if (!destMatches(op.destination))
            errors.push(`${label} destination ${op.destination} does not match approved destination ${stepDest}`);
          if (!assetMatches(op.destAsset))
            errors.push(`${label} dest asset ${op.destAsset?.code}:${op.destAsset?.issuer} does not match approved asset ${stepCode}:${stepIssuer}`);
          if (!assetMatches(op.sendAsset))
            errors.push(`${label} spends ${op.sendAsset?.code}:${op.sendAsset?.issuer}, not the approved asset ${stepCode}:${stepIssuer}; path payments spending another asset are not modelled in handoff (fail-closed)`);
          const bound = op.type === "pathPaymentStrictReceive"
            ? op.sendMax : op.sendAmount;
          const boundStroops = toStroops(bound);
          if (boundStroops === null || boundStroops < 0n)
            errors.push(`${label} send bound ${bound} is not a valid Stellar amount`);
          else handoffTotalStroops += boundStroops;
        } else if (op.type === "changeTrust") {
          if (op.asset && !assetMatches(op.asset))
            errors.push(`${label} asset ${op.asset.code}:${op.asset.issuer} does not match approved asset ${stepCode}:${stepIssuer}`);
        } else if (op.type === "setTrustLineFlags") {
          if (op.asset && !assetMatches(op.asset))
            errors.push(`${label} asset ${op.asset.code}:${op.asset.issuer} does not match approved asset ${stepCode}:${stepIssuer}`);
          const trustor = String(params.trustor || "").trim();
          if (trustor && op.trustor !== trustor)
            errors.push(`${label} trustor ${op.trustor} does not match approved trustor ${trustor}`);
        }
      }
      if (want?.kind === "sponsored_create_trustline" && ops.length === 4) {
        const [begin, create, trust, end] = ops;
        if (begin.sponsoredId !== sponsoredDest ||
            create.destination !== sponsoredDest ||
            toStroops(create.startingBalance) !== 0n ||
            trust.explicitSource !== sponsoredDest ||
            end.explicitSource !== sponsoredDest)
          errors.push(`unsignedSteps[${i}] sponsored sequence must be begin/create(0)/changeTrust/end for exactly the approved destination ${sponsoredDest}, co-signed by it`);
      }
    }
    for (const [group, material] of materialByGroup) {
      const kinds = new Set(material.map((m) => m.execution));
      if (material.length > 1 && kinds.size > 1)
        errors.push(`ambiguous exclusive handoff: material for both primary and alternative steps in group "${group}" (${material.map((m) => `step ${m.i} ${m.kind}/${m.execution}`).join(", ")}); sign one delivery path only — withholding the alternative (or the primary) is required, signing both pays twice`);
      else if (material.filter((m) => m.execution === "alternative").length > 1)
        errors.push(`ambiguous exclusive handoff: material for multiple alternative steps in group "${group}"; choose exactly one delivery path`);
    }
    if (approvedTotalStroops !== null &&
        handoffTotalStroops > approvedTotalStroops)
      errors.push(`total payment-like outflow in handed-off XDR is ${fmtStroops(handoffTotalStroops)} ${payCode}, exceeding the approved total ${fmtStroops(approvedTotalStroops)} ${payCode} (sum of all payment/createAccount/claimable/path operations across all steps); refusing double-pay material`);
    if (payment && approvedTotalStroops === null)
      errors.push("approved payment amount is not parseable; cannot bound handoff total (fail-closed)");
  }
  if (errors.length)
    return { ok: false, status: "BLOCKED_NO_VALID_APPROVAL", errors, warnings: v.warnings,
      hostIdentityBoundary: HOST_IDENTITY_BOUNDARY };
  // Consume replay keys only once every other check passed, so a
  // refused handoff never burns a still-valid approval. Store consume
  // is the atomic gate: a concurrent/restarted replay loses here even
  // if it passed the earlier has() check.
  if (opts.consumeReplay !== false) {
    if (opts.nonceStore !== undefined) {
      try {
        for (const key of replayKeysFor(proposal, approval)) {
          const consumed = await opts.nonceStore.consume(key,
            { expiresAt: proposal.expiresAt ?? null });
          if (consumed !== true)
            return { ok: false, status: "BLOCKED_NO_VALID_APPROVAL",
              errors: ["approval replay: this proposal digest/nonce was already consumed (nonce store)"],
              warnings: v.warnings, hostIdentityBoundary: HOST_IDENTITY_BOUNDARY };
        }
      } catch (e) {
        return { ok: false, status: "BLOCKED_NO_VALID_APPROVAL",
          errors: [`nonce store consume failed (fail-closed): ${e.message}`],
          warnings: v.warnings, hostIdentityBoundary: HOST_IDENTITY_BOUNDARY };
      }
    }
    if (opts.seenDigests instanceof Set) {
      opts.seenDigests.add(proposal.proposalDigest);
      opts.seenDigests.add(`${proposal.proposalDigest}:${approval.nonce}`);
    }
  }
  return {
    ok: true, status: "READY_FOR_WALLET_SIGNING",
    proposalDigest: proposal.proposalDigest,
    paymentDigest: proposal.paymentDigest ?? await paymentDigestFor(proposal.network, proposal.payment),
    stepsDigest: proposal.stepsDigest ?? await stepsDigestFor(proposal.steps),
    xdrDigest: proposal.xdrDigest ?? null,
    network: proposal.network, nonce: approval.nonce,
    approvedTotalAmount: proposal.approvedTotalAmount ??
      canonicalInputAmount(proposal.payment?.amount),
    handoffTotalAmount: fmtStroops(handoffTotalStroops),
    approvedBy: approval.approvedBy, approvedAt: approval.approvedAt,
    warnings: v.warnings, hostIdentityBoundary: HOST_IDENTITY_BOUNDARY,
    sep7PayLink: proposal.verdictStatus === "GO" ? sep7PayLink(proposal.payment) : null,
    // Present only when the host asked for it (opts.anchorInfo):
    // read-only receipt-anchor status, sanitized; never auto-anchoring.
    ...(opts.anchorInfo !== undefined
      ? { anchorInfo: sanitizeAnchorInfo(opts.anchorInfo) } : {}),
    unsignedSteps,
    instructions: [
      "Sign in your own wallet (SEP-7 link or unsigned XDR per step, in order). Pre-Flight never holds keys and never signs or submits.",
      "Rebuild any XDR whose source sequence has moved (stale XDR fails tx_bad_seq).",
      "After submitting, report the tx hash to preflight_confirm / confirmation check; re-run pre-flight after each confirmed repair step.",
    ],
  };
}
// Optional anchor info for the handoff (host-fetched, read-only:
// src/anchor.js receiptAnchorStatus). Only whitelisted fields are
// carried, safetyLabel is forced null, and a malformed value becomes
// an explicit UNKNOWN instead of blocking or silently vanishing —
// anchoring is evidence about a digest's existence, never a gate on
// signing and never a correctness/safety claim. Nothing here builds,
// signs, or submits an anchor transaction.
const ANCHOR_INFO_FIELDS = ["state", "reason", "detail", "digest",
  "anchorNetwork", "contractId", "configured", "anchorer", "verdict",
  "verdictCode", "ledger", "timestamp", "anchoredAt", "note"];
export function sanitizeAnchorInfo(info) {
  if (!info || typeof info !== "object" || Array.isArray(info) ||
      !["ANCHORED", "NOT_ANCHORED", "UNKNOWN"].includes(info.state))
    return { state: "UNKNOWN", reason: "malformed_anchor_info",
      safetyLabel: null,
      note: "host supplied malformed anchor info; treated as UNKNOWN, handoff unaffected" };
  const out = {};
  for (const k of ANCHOR_INFO_FIELDS)
    if (info[k] !== undefined &&
        (typeof info[k] === "string" || typeof info[k] === "number" ||
         typeof info[k] === "boolean" || info[k] === null))
      out[k] = typeof info[k] === "string" ? info[k].slice(0, 512) : info[k];
  return { ...out, safetyLabel: null,
    signing: "none: anchor info is read-only status; no anchor transaction was built, signed, or submitted" };
}

export async function confirmTransaction(client, txHash) {
  if (!/^[0-9a-fA-F]{64}$/.test(txHash || "")) return { status: "INVALID_HASH" };
  const provider = asProvider(client);
  const tx = await provider.getTransaction(txHash.toLowerCase()).catch(() => undefined);
  if (tx === undefined) return { status: "UNKNOWN", note: "Provider lookup failed; retry." };
  if (tx === null) return { status: "NOT_IN_LEDGER", note: "Not found yet; may still be propagating or never submitted." };
  return { status: tx.successful ? "CONFIRMED" : "FAILED_ON_CHAIN", ledger: tx.ledger, createdAt: tx.createdAt, feeChargedStroops: tx.feeChargedStroops, provider: provider.kind };
}
