import type { LedgerProvider, PaymentInput } from "./core.js";
import type { RepairStep } from "./repair.js";
export { NETWORKS } from "./provider.js";
export function memoText(memo: { type: string; value?: unknown } | null | undefined): string;
export function validateBuiltXdr(xdr: string, SDK: unknown, networkPassphrase: string, expect?: {
  source?: string; operationTypes?: string[]; memo?: string;
  payment?: { destination?: string; amount?: string; assetCode?: string; assetIssuer?: string };
}): { source: string; fee: string; memo: string; operations: { type: string; source: string }[] };
export function buildStepXdr(step: RepairStep, input: PaymentInput,
  client: LedgerProvider | Record<string, unknown>, SDK: unknown,
  opts?: { feeStroops?: number; timeoutSeconds?: number; trancheIndex?: number;
    balanceId?: string; networkPassphrase?: string }): Promise<string>;
export function decodeXdrSummary(xdr: string, SDK: unknown, network: string,
  opts?: { networkPassphrase?: string }): {
  feeBump: boolean; source: string; fee: string;
  operations: { type: string; source: string }[]; memo: string;
};
export function wrapFeeBump(signedInnerXdr: string, sponsor: string, SDK: unknown,
  network?: string, feeStroops?: number, opts?: { networkPassphrase?: string }): string;
