// Execution tracking for repair plans: unsigned -> submitted -> confirmed.
// Pure state machine + provider confirmation lookup. Never signs/submits;
// the user signs in their own wallet and reports the tx hash back.
//
// P0 confirmation rules:
// - markSubmitted never silently overwrites a submitted/confirmed hash
//   with a different one (same hash = idempotent no-op; a failed step
//   may be resubmitted and keeps its previous hashes).
// - "confirmed" requires tx.successful AND, when operations are
//   readable, at least one operation matching the step kind. A
//   successful tx whose operations do not match is "mismatch", never
//   confirmed. When operations cannot be read (provider limitation),
//   the step stays submitted with verification:"unverified" unless the
//   caller explicitly opts into successful-only confirmation.
// - allConfirmed is false for an empty plan (vacuous truth once read as
//   "everything done" for a plan with no steps).
import { asProvider } from "./provider.js";

export function createTracker(plan) {
  return {
    planStatus: plan.status,
    createdAt: new Date().toISOString(),
    steps: plan.steps.map((s) => ({
      id: s.id, kind: s.kind, signerRole: s.signerRole, signer: s.signer,
      status: "unsigned", txHash: null, submittedAt: null, confirmedAt: null,
      previousTxHashes: [], verification: null, lastCheckError: null,
      reserveLockedXlm: s.reserveLockedXlm, idempotencyKey: s.idempotencyKey,
      params: s.params,
    })),
  };
}
export function markSubmitted(tracker, stepId, txHash) {
  const s = tracker.steps.find((x) => x.id === stepId);
  if (!s) throw new Error(`unknown step ${stepId}`);
  if (!/^[0-9a-fA-F]{64}$/.test(txHash || "")) throw new Error("tx hash must be 64 hex characters");
  const hash = txHash.toLowerCase();
  if (s.status === "confirmed")
    throw new Error("step already confirmed; refusing to overwrite (idempotency)");
  if (s.status === "submitted" && s.txHash && s.txHash !== hash)
    throw new Error(`step already submitted with tx ${s.txHash}; refusing to overwrite with a different hash (wait for confirmation/failure, or create a new tracker)`);
  if (s.status === "submitted" && s.txHash === hash) return s; // idempotent
  if (s.txHash && s.txHash !== hash) (s.previousTxHashes ||= []).push(s.txHash);
  s.status = "submitted"; s.txHash = hash; s.submittedAt = new Date().toISOString();
  s.verification = null; s.lastCheckError = null;
  return s;
}
// Step kind -> Horizon operation types that prove the step executed.
const STEP_OPS = {
  create_account: ["create_account"],
  payment: ["payment"],
  memo_correction: ["payment"],
  replace_issuer: ["payment"],
  split_payment: ["payment"],
  fee_bump: ["payment"],
  change_trust: ["change_trust"],
  raise_limit: ["change_trust"],
  sponsored_create_trustline: ["begin_sponsoring_future_reserves", "create_account", "change_trust"],
  issuer_authorize: ["set_trust_line_flags", "allow_trust"],
  claimable_fallback: ["create_claimable_balance"],
  claim_balance: ["claim_claimable_balance"],
};
export function operationMatchesStep(step, ops) {
  const expected = STEP_OPS[step.kind];
  if (!expected) return null; // instruction-only step: cannot verify by op
  return ops.some((op) => expected.includes(op.type));
}
export async function refreshTracker(tracker, client, opts = {}) {
  const provider = asProvider(client);
  for (const s of tracker.steps) {
    if (s.status !== "submitted" || !s.txHash) continue;
    let tx;
    try { tx = await provider.getTransaction(s.txHash); }
    catch (e) { s.lastCheckError = String(e.message || e); continue; }
    if (!tx) continue; // not yet in ledger, stays submitted
    if (tx.successful === false) {
      s.status = "failed"; s.confirmedAt = tx.createdAt || null;
      s.verification = "failed_on_chain"; continue;
    }
    if (tx.successful !== true) { s.verification = "unverified"; continue; }
    let ops = null;
    try { ops = await provider.getTransactionOperations(s.txHash); }
    catch (e) { s.lastCheckError = String(e.message || e); }
    if (ops === null || ops === undefined) {
      if (opts.allowSuccessfulOnly) {
        s.status = "confirmed"; s.confirmedAt = tx.createdAt || new Date().toISOString();
        s.verification = "successful_only_unverified_ops";
      } else {
        s.verification = "unverified";
        s.lastCheckError = s.lastCheckError || "operations unreadable via this provider; not confirming on tx.successful alone";
      }
      continue;
    }
    const match = operationMatchesStep(s, ops);
    if (match === true) {
      s.status = "confirmed"; s.confirmedAt = tx.createdAt || new Date().toISOString();
      s.verification = "operation_matched"; s.lastCheckError = null;
    } else if (match === false && (ops.truncated === true || ops.truncated === null)) {
      // A truncated (or completeness-unknown) operation list cannot
      // prove mismatch: the matching op may be in the unread tail.
      s.verification = "unverified";
      s.lastCheckError = `tx ${s.txHash} succeeded but its operation list is ${ops.truncated ? "truncated" : "of unknown completeness"}; cannot prove mismatch for step kind ${s.kind} from a partial list`;
    } else if (match === false) {
      s.status = "mismatch"; s.verification = "operation_mismatch";
      s.lastCheckError = `tx ${s.txHash} succeeded but contains no operation matching step kind ${s.kind} (found: ${ops.map((o) => o.type).join(", ") || "none"})`;
    } else {
      s.verification = "unverified";
      s.lastCheckError = `step kind ${s.kind} has no operation mapping; cannot confirm by operation`;
    }
  }
  return tracker;
}
export function trackerSummary(tracker) {
  const counts = {};
  for (const s of tracker.steps) counts[s.status] = (counts[s.status] || 0) + 1;
  const obligations = tracker.steps
    .filter((s) => s.status === "confirmed" && Number(s.reserveLockedXlm) > 0)
    .map((s) => ({ kind: s.kind, reserveLockedXlm: s.reserveLockedXlm, signer: s.signer,
      note: s.kind === "claimable_fallback" ? "Reserve frees when claimed or reclaimed after the predicate window."
        : s.kind === "sponsored_create_trustline" ? "Sponsor reserve locked until sponsorship revoked (account must hold enough XLM first)."
        : "Reserve locked by this subentry." }));
  const claimables = tracker.steps.filter((s) => s.kind === "claimable_fallback")
    .map((s) => ({ status: s.status, destination: s.params.destination, amount: s.params.amount,
      assetCode: s.params.assetCode, windowDays: s.params.windowDays,
      reclaimAfter: s.confirmedAt ? new Date(Date.parse(s.confirmedAt) + s.params.windowDays * 86400000).toISOString() : null }));
  return { counts, totalSteps: tracker.steps.length,
    confirmedSteps: counts.confirmed || 0,
    allConfirmed: tracker.steps.length > 0 && tracker.steps.every((s) => s.status === "confirmed"),
    obligations, claimables };
}
