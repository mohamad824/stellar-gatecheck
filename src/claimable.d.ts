import type { LedgerProvider } from "./core.js";
export function parsePredicate(node: unknown, depth?: number, budget?: { n: number }): Record<string, unknown> | null;
export function analyzePredicate(predicateJson: unknown, opts: { now: number; anchorMax?: number; createdAt?: number }): {
  malformed: boolean; anchorKnown: boolean;
  trueNow: boolean | "unknown"; everTrue: boolean | "unknown"; alwaysTrue: boolean | "unknown";
  firstTrueAt: number | null; trueUntil: number | null; tree?: unknown;
};
export function describePredicate(node: unknown): string;
export function claimantReadiness(balance: Record<string, unknown>, account: Record<string, unknown> | null | undefined):
  { state: "ready" | "blocked" | "unknown"; blockers: string[] };
export interface ClaimableRow {
  id: string; asset: string; amount: string; sponsor: string;
  clawbackEnabled: boolean; reserveLockedXlm: number | null; reserveLockedStroops: string | null;
  lastModifiedLedger: number | null; class: string; reasons: string[];
  expiresAt: number | null; sponsorCanReclaimNow: boolean;
  claimants: Record<string, unknown>[];
}
export function auditBalance(balance: Record<string, unknown>, ctx: {
  now: number; baseReserveXlm?: number; baseReserveStroops?: number;
  claimantAccounts?: Map<string, unknown>;
}): ClaimableRow;
export function summarizeAudit(rows: ClaimableRow[]): {
  total: number; byClass: Record<string, number>;
  reserveLockedXlm: number | null; reserveLockedStroops: string | null;
  provablyDeadReserveXlm: number | null; provablyDeadReserveStroops: string | null;
};
export function auditClaimable(client: LedgerProvider | Record<string, unknown>, opts?: {
  sponsor?: string; claimant?: string; limit?: number; withReadiness?: boolean;
}): Promise<{
  network: string; provider: string; sponsor: string | null; claimant: string | null;
  ledgerCloseTime: string; ledger: number; baseReserveXlm: number | null;
  baseReserveStroops: number | null; truncated: boolean;
  readinessComplete: boolean; readinessChecked: number; readinessUnavailable: number;
  summary: ReturnType<typeof summarizeAudit>; rows: ClaimableRow[];
}>;
export function buildReclaimPlan(rows: ClaimableRow[], signer: string): {
  signer: string; eligibleCount: number; reserveRecoveredXlm: number | null;
  balanceIds: string[]; chunks: string[][]; note: string;
};
export function buildReclaimXdr(balanceIds: string[], signer: string,
  client: LedgerProvider | Record<string, unknown>, SDK: unknown,
  opts?: { feeStroops?: number; timeoutSeconds?: number; networkPassphrase?: string }): Promise<string>;
