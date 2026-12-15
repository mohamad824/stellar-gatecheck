import type { RepairPlan, RepairStep } from "./repair.js";
import type { LedgerProvider } from "./core.js";
export interface TrackerStep extends Record<string, unknown> {
  id: string; kind: string; signerRole: string; signer: string | null;
  status: "unsigned" | "submitted" | "confirmed" | "failed" | "mismatch";
  txHash: string | null; submittedAt: string | null; confirmedAt: string | null;
  previousTxHashes: string[]; verification: string | null; lastCheckError: string | null;
  reserveLockedXlm: string | null; idempotencyKey: string | null;
  params: Record<string, unknown>;
}
export interface Tracker { planStatus: string; createdAt: string; steps: TrackerStep[] }
export function createTracker(plan: RepairPlan): Tracker;
export function markSubmitted(tracker: Tracker, stepId: string, txHash: string): TrackerStep;
export function operationMatchesStep(step: { kind: string }, ops: { type: string }[]): boolean | null;
export function refreshTracker(tracker: Tracker, client: LedgerProvider | Record<string, unknown>,
  opts?: { allowSuccessfulOnly?: boolean }): Promise<Tracker>;
export function trackerSummary(tracker: Tracker): {
  counts: Record<string, number>; totalSteps: number; confirmedSteps: number;
  allConfirmed: boolean;
  obligations: { kind: string; reserveLockedXlm: string; signer: string | null; note: string }[];
  claimables: Record<string, unknown>[];
};
