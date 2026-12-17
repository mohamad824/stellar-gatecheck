import type { PaymentInput, Verdict, LedgerProvider } from "./core.js";
export interface RepairStep {
  id: string; kind: string; signerRole: string; signer: string | null;
  title: string; detail: string; status: string;
  reserveLockedXlm: string | null; feePayer: string;
  prerequisites: string[]; params: Record<string, unknown>;
  warning: string | null; idempotencyKey: string | null;
  execution: "primary" | "alternative"; exclusiveGroup: string | null;
  unsignedXdr?: string | null; xdrError?: string; xdrWithheld?: string;
}
export type RepairStatus = "GO" | "GO_AFTER_REPAIR" | "BLOCKED_ON_RECIPIENT" | "BLOCKED_ON_ISSUER" | "WILL_FAIL_NO_REPAIR";
export interface RankedRepairOption {
  id: string; kind: "primary" | "alternative" | "no_repair"; title: string;
  stepIds: string[]; stepCount: number; signerRoles: string[];
  externalSigners: number; estimatedFeeStroops: number;
  reserveLockedXlm: number | null; riskScore: number; score: number;
  rank: number; recommended: boolean; reasons: string[];
}
export interface RepairRecommendation {
  optionId: string; title: string; why: string; caution: string;
}
export interface RepairPlan {
  status: RepairStatus; verdictStatus: string; input: PaymentInput;
  steps: RepairStep[]; blockers: string[]; note: string;
  alternatives: RepairStep[]; executionNote?: string;
  rankedOptions: RankedRepairOption[];
  recommendation: RepairRecommendation | null;
  signerSummary: Record<string, number>; createdAt: string;
  advisoryOptions: Array<{ kind: string; advisory: true;
    executionGuaranteed: false; accepted: boolean;
    rejectionReason: string | null; quote: unknown;
    prerequisites: string[]; nextStep: string }>;
  repairOptions?: Record<string, unknown>;
  verdictCheckedAt: string | null; verdictLedgerSequence: number | null;
  revalidation?: { revalidated: boolean; previousStatus: string | null; freshStatus: string;
    ledgerSequence: number | null; freshness: unknown; checkedAt: string };
  freshResult?: Verdict;
}
export interface RepairOpts {
  source?: string; sponsor?: string; correctedMemo?: string; muxedDestination?: string;
  preferClaimable?: boolean; claimableWindowDays?: number; claimableWindowSeconds?: number;
  trustlineLimit?: string; maxLimit?: boolean; aggregateExtraStroops?: string | bigint;
  registry?: Record<string, { issuer: string; name: string }>;
  maxVerdictAgeSeconds?: number; allowStaleVerdict?: boolean;
  pathQuote?: unknown; now?: Date | number | string;
}
export function buildRepairPlan(result: Verdict, opts?: RepairOpts): RepairPlan;
export function buildRepairPlanFresh(resultOrInput: Verdict | PaymentInput, client: LedgerProvider | Record<string, unknown>, opts?: RepairOpts): Promise<RepairPlan>;
export function buildBatchRepairPlan(results: Verdict[], opts?: RepairOpts): {
  plans: RepairPlan[]; groupedBySigner: Record<string, RepairStep[]>;
  alternativeSteps: RepairStep[];
  dedupedSteps: number; counts: Record<string, number>; summary: string;
};
export function summarizeSigners(steps: RepairStep[]): Record<string, number>;
export function repairReceipt(plan: RepairPlan, network: string): Promise<Record<string, unknown> & { digest: string }>;
export function repairManifestCsv(batch: { plans: RepairPlan[] }): string;
