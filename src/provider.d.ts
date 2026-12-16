// Type declarations for the LedgerProvider abstraction (src/provider.js).
export const NETWORKS: Record<string, string>;
export const RPC_NETWORKS: Record<string, string>;
export const NETWORK_PASSPHRASES: Record<string, string>;
export function resolveNetworkPassphrase(network: string, opts?: { networkPassphrase?: string }): string;
export class ProviderError extends Error {
  code: "PROVIDER_UNAVAILABLE" | "CAPABILITY_UNAVAILABLE" | "INVALID_NETWORK";
  cause?: unknown;
}
export const PROVIDER_CAPABILITIES: Record<"horizon" | "rpc", Record<string, boolean | string>>;
export type UncertaintyState = "FRESH" | "STALE" | "INSUFFICIENT_DATA" | "PROVIDER_UNAVAILABLE";
export const UNCERTAINTY: Record<UncertaintyState, UncertaintyState>;
export interface Freshness { state: UncertaintyState; ageSeconds: number | null; maxAgeSeconds: number; reason: string | null }
export interface LedgerInfo { sequence: number; closedAt: string; baseReserveInStroops: number | null }
export function assessFreshness(ledger: LedgerInfo | null, checkedAt: string, opts?: { maxAgeSeconds?: number }): Freshness;
export interface FeeEstimate { modeStroops: number; p90Stroops: number; modeXlm: string; p90Xlm: string; source: string }
export interface AccountBalance {
  asset_type: string; asset_code?: string; asset_issuer?: string;
  balance: string; limit?: string; buying_liabilities?: string; selling_liabilities?: string;
  is_authorized?: boolean; is_authorized_to_maintain_liabilities?: boolean; is_clawback_enabled?: boolean;
}
export interface AccountRecord {
  id?: string; account_id?: string; sequence: string; subentry_count: number;
  num_sponsoring?: number; num_sponsored?: number; home_domain?: string | null;
  flags?: Record<string, boolean>; data?: Record<string, string>;
  balances: AccountBalance[]; balancesComplete?: boolean;
  [key: string]: unknown;
}
export interface TransactionRecord {
  hash: string; successful: boolean | null; ledger: number | null;
  createdAt: string | null; feeChargedStroops: string | null;
  sourceAccount: string | null; operationCount: number | null; raw: unknown;
}
export interface OperationRecord {
  type: string; sourceAccount: string | null; destination: string | null;
  assetCode: string | null; assetIssuer: string; amount: string | null; raw: unknown;
}
export interface LedgerProvider {
  kind: string; network: string; base: string;
  capabilities: Record<string, boolean | string> | null;
  clearCache(): void;
  describeSource(): string;
  getAccount(id: string, opts?: { asset?: { code: string; issuer: string }; fresh?: boolean }): Promise<AccountRecord | null>;
  account(id: string, opts?: { asset?: { code: string; issuer: string }; fresh?: boolean }): Promise<AccountRecord | null>;
  getLatestLedger(opts?: { fresh?: boolean }): Promise<LedgerInfo | null>;
  latestLedger(opts?: { fresh?: boolean }): Promise<LedgerInfo | null>;
  getBaseReserveStroops(): Promise<number | null>;
  baseReserve(): Promise<number | null>;
  getFeeEstimate(): Promise<FeeEstimate | null>;
  feeEstimate(): Promise<FeeEstimate | null>;
  getTransaction(hash: string): Promise<TransactionRecord | null>;
  getTransactionOperations(hash: string): Promise<OperationRecord[] | null>;
  listClaimableBalances(q: { sponsor?: string; claimant?: string; limit?: number }): Promise<{ records: unknown[]; truncated: boolean }>;
  getAssetStats(code: string, issuer: string): Promise<Record<string, unknown> | null>;
  listAssetsByCode(code: string, limit?: number): Promise<Record<string, unknown>[]>;
}
export interface HorizonProviderOpts { timeoutMs?: number; cacheTtlMs?: number; nowFn?: () => number }
export class HorizonProvider implements LedgerProvider {
  constructor(network?: string, fetchFn?: typeof fetch, opts?: HorizonProviderOpts);
  kind: "horizon"; network: string; base: string; cacheTtlMs: number;
  capabilities: Record<string, boolean | string>;
  clearCache(): void; describeSource(): string;
  get(path: string, opts?: { fresh?: boolean }): Promise<unknown>;
  getAccount(id: string, opts?: { fresh?: boolean }): Promise<AccountRecord | null>;
  account(id: string, opts?: { fresh?: boolean }): Promise<AccountRecord | null>;
  getLatestLedger(opts?: { fresh?: boolean }): Promise<LedgerInfo | null>;
  latestLedger(opts?: { fresh?: boolean }): Promise<LedgerInfo | null>;
  getBaseReserveStroops(): Promise<number | null>;
  baseReserve(): Promise<number | null>;
  feeStats(): Promise<unknown>;
  getFeeEstimate(): Promise<FeeEstimate | null>;
  feeEstimate(): Promise<FeeEstimate | null>;
  getTransaction(hash: string): Promise<TransactionRecord | null>;
  getTransactionOperations(hash: string): Promise<OperationRecord[] | null>;
  listClaimableBalances(q: { sponsor?: string; claimant?: string; limit?: number }): Promise<{ records: unknown[]; truncated: boolean }>;
  getAssetStats(code: string, issuer: string): Promise<Record<string, unknown> | null>;
  listAssetsByCode(code: string, limit?: number): Promise<Record<string, unknown>[]>;
}
export interface RpcProviderOpts {
  sdk?: unknown; rpcServer?: unknown; url?: string;
  cacheTtlMs?: number; nowFn?: () => number;
}
export class RpcProvider implements LedgerProvider {
  constructor(network?: string, opts?: RpcProviderOpts);
  kind: "rpc"; network: string; base: string; cacheTtlMs: number;
  capabilities: Record<string, boolean | string>;
  clearCache(): void; describeSource(): string;
  getAccount(id: string, opts?: { asset?: { code: string; issuer: string }; fresh?: boolean }): Promise<AccountRecord | null>;
  account(id: string, opts?: { asset?: { code: string; issuer: string }; fresh?: boolean }): Promise<AccountRecord | null>;
  getLatestLedger(opts?: { fresh?: boolean }): Promise<LedgerInfo | null>;
  latestLedger(opts?: { fresh?: boolean }): Promise<LedgerInfo | null>;
  getBaseReserveStroops(): Promise<number | null>;
  baseReserve(): Promise<number | null>;
  getFeeEstimate(): Promise<FeeEstimate | null>;
  feeEstimate(): Promise<FeeEstimate | null>;
  getTransaction(hash: string): Promise<TransactionRecord | null>;
  getTransactionOperations(hash: string): Promise<OperationRecord[] | null>;
  listClaimableBalances(q: { sponsor?: string; claimant?: string; limit?: number }): Promise<{ records: unknown[]; truncated: boolean }>;
  getClaimableBalance(id: string): Promise<unknown>;
  getAssetStats(code: string, issuer: string): Promise<Record<string, unknown> | null>;
  listAssetsByCode(code: string, limit?: number): Promise<Record<string, unknown>[]>;
  preflightPayment(request: unknown): Promise<unknown>;
}
export class FailoverProvider implements LedgerProvider {
  constructor(providers: LedgerProvider[], opts?: { cooldownMs?: number; nowFn?: () => number });
  kind: string; network: string; base: string; activeIndex: number;
  capabilities: Record<string, boolean | string> | null;
  clearCache(): void; describeSource(): string;
  statsSnapshot(): Record<string, unknown>;
  getAccount(id: string, opts?: { fresh?: boolean }): Promise<AccountRecord | null>;
  account(id: string, opts?: { fresh?: boolean }): Promise<AccountRecord | null>;
  getLatestLedger(opts?: { fresh?: boolean }): Promise<LedgerInfo | null>;
  latestLedger(opts?: { fresh?: boolean }): Promise<LedgerInfo | null>;
  getBaseReserveStroops(): Promise<number | null>;
  baseReserve(): Promise<number | null>;
  getFeeEstimate(): Promise<FeeEstimate | null>;
  feeEstimate(): Promise<FeeEstimate | null>;
  getTransaction(hash: string): Promise<TransactionRecord | null>;
  getTransactionOperations(hash: string): Promise<OperationRecord[] | null>;
  listClaimableBalances(q: { sponsor?: string; claimant?: string; limit?: number }): Promise<{ records: unknown[]; truncated: boolean }>;
  getClaimableBalance(id: string): Promise<unknown>;
  getAssetStats(code: string, issuer: string): Promise<Record<string, unknown> | null>;
  listAssetsByCode(code: string, limit?: number): Promise<Record<string, unknown>[]>;
}
export function createProvider(opts?: { kind?: "horizon" | "rpc"; provider?: string; network?: string; fetchFn?: typeof fetch } & HorizonProviderOpts & RpcProviderOpts): LedgerProvider;
export function asProvider(client: LedgerProvider | Record<string, unknown>): LedgerProvider;
