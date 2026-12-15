// Type declarations for the dependency-free Stellar Pre-Flight core.
export interface PaymentInput {
  destination: string;
  amount: string;
  assetCode?: string;
  assetIssuer?: string;
  memo?: string;
  /** Optional sender G address; enables sender-readiness checks. */
  source?: string;
}
export interface Finding {
  severity: "fail" | "risk" | "info";
  code: string;
  message: string;
  fix: string;
  source: string;
  checkedAt: string;
}
export interface FeeEstimate {
  modeStroops: number;
  p90Stroops: number;
  modeXlm: string;
  p90Xlm: string;
  source: string;
}
export interface VerdictReceipt {
  v: 1;
  network: string;
  checkedAt: string;
  status: VerdictStatus;
  payment: Required<PaymentInput>;
  codes: string[];
  ledgerSequence: number | null;
  ledgerClosedAt: string | null;
  source: string | null;
  /** SHA-256 of the canonical JSON of the receipt body (tamper-evident). */
  digest: string;
}
export interface Provenance {
  network: string; source: string;
  ledgerSequence: number | null; ledgerClosedAt: string | null; checkedAt: string;
  validity: { basis: string; recommendedRecheckAfterSeconds: number; warning: string };
}
export const GO_NOT_A_GUARANTEE: string;
export function buildProvenance(args: { network: string; horizonBase?: string; ledger: { sequence: number; closedAt: string } | null; checkedAt: string; source?: string }): Provenance;
export type VerdictStatus = "GO" | "RISKY" | "WILL_FAIL" | "ERROR";
export interface Verdict {
  status: VerdictStatus;
  input: PaymentInput;
  findings: Finding[];
  checkedAt: string;
  feeEstimate?: FeeEstimate;
  provenance?: Provenance;
  receipt?: VerdictReceipt;
}
export const KNOWN_ISSUERS: Record<string, { issuer: string; name: string }>;
export function lookupKnownIssuer(registry: Record<string, { issuer: string; name: string }>, code: string): { code: string; issuer: string; name: string; exactCase: boolean } | null;
export function aggregateBatchCapacity(results: Verdict[]): Verdict[];
export function flagDuplicatePayments(results: Verdict[]): Verdict[];
export const NETWORKS: Record<string, string>;
export function validateAddress(addr: string): { ok: boolean; kind: "account" | "muxed" | null };
export function muxedBaseAccount(addr: string): string | null;
export function parseCsv(text: string): Required<PaymentInput>[];
export function toStroops(x: unknown): bigint | null;
export function fmtStroops(v: bigint): string;
export function evaluatePayment(input: PaymentInput, ctx: Record<string, unknown>): Verdict;
export class HorizonClient {
  constructor(network?: string, fetchFn?: typeof fetch, opts?: { timeoutMs?: number });
  network: string;
  account(id: string): Promise<Record<string, unknown> | null>;
  baseReserve(): Promise<number>;
  feeStats(): Promise<Record<string, unknown> | null>;
  feeEstimate(): Promise<FeeEstimate | null>;
  latestLedger(): Promise<{ sequence: number; closedAt: string; baseReserveInStroops: number } | null>;
}
export function preflightOne(input: PaymentInput, client: HorizonClient, opts?: Record<string, unknown>): Promise<Verdict>;
export function preflightBatch(inputs: PaymentInput[], client: HorizonClient, opts?: { concurrency?: number; onProgress?: (done: number, total: number) => void }): Promise<Verdict[]>;
export function summarize(results: Verdict[]): Record<string, number>;
export function sep7PayLink(input: PaymentInput): string;
export function canonicalJson(value: unknown): string;
export function sha256Hex(text: string): Promise<string>;
export function verdictReceipt(result: Verdict, network: string): Promise<VerdictReceipt>;
