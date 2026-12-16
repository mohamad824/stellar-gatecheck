import type { LedgerProvider, PaymentInput } from "./core.js";
import type { RepairStep } from "./repair.js";
export { NETWORKS } from "./provider.js";
export function memoText(memo: { type: string; value?: unknown } | null | undefined): string;
export function validateBuiltXdr(xdr: string, SDK: unknown, networkPassphrase: string, expect?: {
  source?: string; feeSource?: string; fee?: string; innerFee?: string;
  operationTypes?: string[]; memo?: string;
  payment?: { destination?: string; amount?: string; assetCode?: string; assetIssuer?: string };
}): { feeBump: boolean; source: string; feeSource: string | null;
  innerSource: string | null; fee: string; innerFee: string | null;
  memo: string; operations: Record<string, unknown>[] };
export function buildStepXdr(step: RepairStep, input: PaymentInput,
  client: LedgerProvider | Record<string, unknown>, SDK: unknown,
  opts?: { feeStroops?: number; timeoutSeconds?: number; trancheIndex?: number;
    balanceId?: string; networkPassphrase?: string }): Promise<string>;
export function attachUnsignedXdr(plan: { steps: RepairStep[] },
  input: PaymentInput, client: LedgerProvider | Record<string, unknown>,
  SDK: unknown): Promise<{ steps: RepairStep[] }>;
export function decodeXdrSummary(xdr: string, SDK: unknown, network: string,
  opts?: { networkPassphrase?: string }): {
  feeBump: boolean; source: string; feeSource: string | null;
  innerSource: string | null; fee: string; innerFee: string | null;
  operations: Record<string, unknown>[]; memo: string;
};
export function wrapFeeBump(signedInnerXdr: string, sponsor: string, SDK: unknown,
  network?: string, feeStroops?: number, opts?: { networkPassphrase?: string }): string;
export declare function summarizeOperation(...args: any[]): any;
export declare function summarizeTransaction(...args: any[]): any;
