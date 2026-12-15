// Execution tracking for repair plans: unsigned -> submitted -> confirmed.
// Pure state machine + Horizon confirmation lookup. Never signs/submits;
// the user signs in their own wallet and reports the tx hash back.
export function createTracker(plan) {
  return {
    planStatus: plan.status,
    createdAt: new Date().toISOString(),
    steps: plan.steps.map((s) => ({
      id: s.id, kind: s.kind, signerRole: s.signerRole, signer: s.signer,
      status: "unsigned", txHash: null, submittedAt: null, confirmedAt: null,
      reserveLockedXlm: s.reserveLockedXlm, idempotencyKey: s.idempotencyKey,
      params: s.params,
    })),
  };
}
export function markSubmitted(tracker, stepId, txHash) {
  const s = tracker.steps.find((x) => x.id === stepId);
  if (!s) throw new Error(`unknown step ${stepId}`);
  if (!/^[0-9a-fA-F]{64}$/.test(txHash || "")) throw new Error("tx hash must be 64 hex characters");
  if (s.status === "confirmed") throw new Error("step already confirmed; refusing to overwrite (idempotency)");
  s.status = "submitted"; s.txHash = txHash.toLowerCase(); s.submittedAt = new Date().toISOString();
  return s;
}
export async function refreshTracker(tracker, client) {
  for (const s of tracker.steps) {
    if (s.status !== "submitted" || !s.txHash) continue;
    const tx = await client.get(`/transactions/${s.txHash}`).catch(() => undefined);
    if (tx && tx.successful) { s.status = "confirmed"; s.confirmedAt = tx.created_at || new Date().toISOString(); }
    else if (tx && tx.successful === false) { s.status = "failed"; s.confirmedAt = tx.created_at || null; }
    // tx === null (404): not yet in ledger, stays submitted. undefined: Horizon error, stays.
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
  return { counts, allConfirmed: tracker.steps.every((s) => s.status === "confirmed"),
    obligations, claimables };
}
