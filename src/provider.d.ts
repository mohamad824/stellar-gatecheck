// Type declarations for the LedgerProvider abstraction (src/provider.js).
export const NETWORKS: Record<string, string>;
export const RPC_NETWORKS: Record<string, string>;
export const NETWORK_PASSPHRASES: Record<string, string>;
export function resolveNetworkPassphrase(network: string, opts?: { networkPassphrase?: string }): string;
export const PROVIDER_ERROR_CODES: readonly ["PROVIDER_UNAVAILABLE", "CAPABILITY_UNAVAILABLE", "INVALID_NETWORK"];
export class ProviderError extends Error {
  code: "PROVIDER_UNAVAILABLE" | "CAPABILITY_UNAVAILABLE" | "INVALID_NETWORK";
  cause?: unknown; status?: number; retryable?: boolean;
  provider?: string; operation?: string;
}
export function normalizeProviderError(e: unknown, opts?: { provider?: string; operation?: string }): ProviderError;
export interface PaginationMeta {
  truncated: boolean | null; truncationReason: string | null;
  returnedCount: number; limit: number | null; pagesFetched: number | null;
  complete: boolean | null;
}
export type PaginatedArray<T> = T[] & { truncated: boolean | null; pagination: PaginationMeta };
export function attachPagination<T>(records: T[], meta: Partial<PaginationMeta> & { truncated: boolean | null }): PaginatedArray<T>;
export function paginatePages(getPage: (path: string) => Promise<unknown>, firstPath: string, prefix: string, opts: { limit: number; pageSize: number; provider?: string }): Promise<{ records: unknown[] } & PaginationMeta>;
export function isContractAddress(addr: string): boolean;
export function isAccountAddress(addr: string): boolean;
export function isMuxedAddress(addr: string): boolean;
export function isMuxedContractAddress(addr: string): boolean;
export interface MuxedContractAddress {
  /** Full W... StrKey, verbatim. */
  address: string;
  /** Base contract id (C...). */
  contractId: string;
  /** uint64 muxed id as a decimal string. */
  muxedId: string;
}
export function decodeMuxedContractAddress(addr: string): MuxedContractAddress | null;
export function encodeMuxedContractAddress(contractId: string, muxedId: bigint | string | number): string | null;
export interface SacContractId {
  contractId: string; assetCode: string; assetIssuer: string | null;
  networkPassphrase: string; kind: "stellar_asset_contract";
  sep41: { interface: string; verifiedOnChain: false; note: string };
  source: string;
}
export function deriveSacContractId(sdk: unknown, asset: { code: string; issuer?: string }, networkPassphrase: string): SacContractId;
export interface FederationResult {
  found: boolean; name: string; domain: string; stellarAddress: string;
  accountId: string | null; memoType: string | null; memo: string | null;
  federationServer: string | null; tomlUrl: string | null;
  reason?: string; note?: string; source: string;
}
export function parseFederationAddress(address: string): { name: string; domain: string; stellarAddress: string } | null;
export function resolveFederationAddress(address: string, opts?: { fetchFn?: typeof fetch; timeoutMs?: number; federationServerUrl?: string; allowHttp?: boolean; allowedPorts?: number[] }): Promise<FederationResult>;
export interface AccountLookup {
  account: AccountRecord | null; notFound: boolean;
  cached: boolean | null; dedupedInFlight?: boolean | null;
  negative?: boolean; cacheAgeMs: number | null; ttlMs: number | null;
  negativeCacheTtlMs: number | null; fetchedAt: string | null;
  cachedAtLedger: number | null; cachedAtLedgerClosedAt?: string | null;
  source: string;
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
  getAccountLookup(id: string, opts?: { asset?: { code: string; issuer: string }; fresh?: boolean }): Promise<AccountLookup>;
  resolveFederationAddress(address: string, opts?: { fetchFn?: typeof fetch; timeoutMs?: number }): Promise<FederationResult>;
  deriveSacContractId(asset: { code: string; issuer?: string }, opts?: { sdk?: unknown; networkPassphrase?: string }): SacContractId;
  account(id: string, opts?: { asset?: { code: string; issuer: string }; fresh?: boolean }): Promise<AccountRecord | null>;
  getLatestLedger(opts?: { fresh?: boolean }): Promise<LedgerInfo | null>;
  latestLedger(opts?: { fresh?: boolean }): Promise<LedgerInfo | null>;
  getBaseReserveStroops(): Promise<number | null>;
  baseReserve(): Promise<number | null>;
  getFeeEstimate(): Promise<FeeEstimate | null>;
  feeEstimate(): Promise<FeeEstimate | null>;
  getTransaction(hash: string): Promise<TransactionRecord | null>;
  getTransactionOperations(hash: string): Promise<PaginatedArray<OperationRecord> | null>;
  listClaimableBalances(q: { sponsor?: string; claimant?: string; limit?: number }): Promise<{ records: unknown[] } & PaginationMeta>;
  getAssetStats(code: string, issuer: string): Promise<Record<string, unknown> | null>;
  listAssetsByCode(code: string, limit?: number): Promise<PaginatedArray<Record<string, unknown>>>;
}
export interface HorizonProviderOpts { timeoutMs?: number; cacheTtlMs?: number; negativeCacheTtlMs?: number; nowFn?: () => number }
export class HorizonProvider implements LedgerProvider {
  constructor(network?: string, fetchFn?: typeof fetch, opts?: HorizonProviderOpts);
  kind: "horizon"; network: string; base: string; cacheTtlMs: number;
  capabilities: Record<string, boolean | string>;
  clearCache(): void; describeSource(): string;
  get(path: string, opts?: { fresh?: boolean }): Promise<unknown>;
  getAccount(id: string, opts?: { fresh?: boolean }): Promise<AccountRecord | null>;
  getAccountLookup(id: string, opts?: { fresh?: boolean }): Promise<AccountLookup>;
  resolveFederationAddress(address: string, opts?: { fetchFn?: typeof fetch; timeoutMs?: number }): Promise<FederationResult>;
  deriveSacContractId(asset: { code: string; issuer?: string }, opts?: { sdk?: unknown; networkPassphrase?: string }): SacContractId;
  account(id: string, opts?: { fresh?: boolean }): Promise<AccountRecord | null>;
  getLatestLedger(opts?: { fresh?: boolean }): Promise<LedgerInfo | null>;
  latestLedger(opts?: { fresh?: boolean }): Promise<LedgerInfo | null>;
  getBaseReserveStroops(): Promise<number | null>;
  baseReserve(): Promise<number | null>;
  feeStats(): Promise<unknown>;
  getClaimableBalance(id: string): Promise<unknown>;
  paginate(firstPath: string, prefix: string, opts: { limit: number; pageSize: number }): Promise<{ records: unknown[] } & PaginationMeta>;
  getFeeEstimate(): Promise<FeeEstimate | null>;
  feeEstimate(): Promise<FeeEstimate | null>;
  getTransaction(hash: string): Promise<TransactionRecord | null>;
  getTransactionOperations(hash: string): Promise<PaginatedArray<OperationRecord> | null>;
  listClaimableBalances(q: { sponsor?: string; claimant?: string; limit?: number }): Promise<{ records: unknown[] } & PaginationMeta>;
  getAssetStats(code: string, issuer: string): Promise<Record<string, unknown> | null>;
  listAssetsByCode(code: string, limit?: number): Promise<PaginatedArray<Record<string, unknown>>>;
}
export interface RpcProviderOpts {
  sdk?: unknown; rpcServer?: unknown; url?: string; fetchFn?: typeof fetch;
  cacheTtlMs?: number; negativeCacheTtlMs?: number; nowFn?: () => number;
}
export class RpcProvider implements LedgerProvider {
  constructor(network?: string, opts?: RpcProviderOpts);
  kind: "rpc"; network: string; base: string; cacheTtlMs: number;
  capabilities: Record<string, boolean | string>;
  clearCache(): void; describeSource(): string;
  getAccount(id: string, opts?: { asset?: { code: string; issuer: string }; fresh?: boolean }): Promise<AccountRecord | null>;
  getAccountLookup(id: string, opts?: { asset?: { code: string; issuer: string }; fresh?: boolean }): Promise<AccountLookup>;
  resolveFederationAddress(address: string, opts?: { fetchFn?: typeof fetch; timeoutMs?: number }): Promise<FederationResult>;
  deriveSacContractId(asset: { code: string; issuer?: string }, opts?: { sdk?: unknown; networkPassphrase?: string }): SacContractId;
  account(id: string, opts?: { asset?: { code: string; issuer: string }; fresh?: boolean }): Promise<AccountRecord | null>;
  getLatestLedger(opts?: { fresh?: boolean }): Promise<LedgerInfo | null>;
  latestLedger(opts?: { fresh?: boolean }): Promise<LedgerInfo | null>;
  getBaseReserveStroops(): Promise<number | null>;
  baseReserve(): Promise<number | null>;
  getFeeEstimate(): Promise<FeeEstimate | null>;
  feeEstimate(): Promise<FeeEstimate | null>;
  getTransaction(hash: string): Promise<TransactionRecord | null>;
  getTransactionOperations(hash: string): Promise<PaginatedArray<OperationRecord> | null>;
  listClaimableBalances(q: { sponsor?: string; claimant?: string; limit?: number }): Promise<{ records: unknown[] } & PaginationMeta>;
  getClaimableBalance(id: string): Promise<unknown>;
  getAssetStats(code: string, issuer: string): Promise<Record<string, unknown> | null>;
  listAssetsByCode(code: string, limit?: number): Promise<PaginatedArray<Record<string, unknown>>>;
  preflightPayment(request: unknown): Promise<unknown>;
}
export class FailoverProvider implements LedgerProvider {
  constructor(providers: LedgerProvider[], opts?: { cooldownMs?: number; nowFn?: () => number });
  kind: string; network: string; base: string; activeIndex: number;
  capabilities: Record<string, boolean | string> | null;
  clearCache(): void; describeSource(): string;
  statsSnapshot(): Record<string, unknown>;
  getAccount(id: string, opts?: { fresh?: boolean }): Promise<AccountRecord | null>;
  getAccountLookup(id: string, opts?: { fresh?: boolean }): Promise<AccountLookup>;
  resolveFederationAddress(address: string, opts?: { fetchFn?: typeof fetch; timeoutMs?: number }): Promise<FederationResult>;
  deriveSacContractId(asset: { code: string; issuer?: string }, opts?: { sdk?: unknown; networkPassphrase?: string }): SacContractId;
  account(id: string, opts?: { fresh?: boolean }): Promise<AccountRecord | null>;
  getLatestLedger(opts?: { fresh?: boolean }): Promise<LedgerInfo | null>;
  latestLedger(opts?: { fresh?: boolean }): Promise<LedgerInfo | null>;
  getBaseReserveStroops(): Promise<number | null>;
  baseReserve(): Promise<number | null>;
  getFeeEstimate(): Promise<FeeEstimate | null>;
  feeEstimate(): Promise<FeeEstimate | null>;
  getTransaction(hash: string): Promise<TransactionRecord | null>;
  getTransactionOperations(hash: string): Promise<PaginatedArray<OperationRecord> | null>;
  listClaimableBalances(q: { sponsor?: string; claimant?: string; limit?: number }): Promise<{ records: unknown[] } & PaginationMeta>;
  getClaimableBalance(id: string): Promise<unknown>;
  getAssetStats(code: string, issuer: string): Promise<Record<string, unknown> | null>;
  listAssetsByCode(code: string, limit?: number): Promise<PaginatedArray<Record<string, unknown>>>;
}
export function createProvider(opts?: { kind?: "horizon" | "rpc"; provider?: string; network?: string; fetchFn?: typeof fetch } & HorizonProviderOpts & RpcProviderOpts): LedgerProvider;
export function asProvider(client: LedgerProvider | Record<string, unknown>): LedgerProvider;

// Declared for completeness (runtime exports added after the typed core):
export declare function buildPathsPath(...args: any[]): any;
export declare function computeRetryDelayMs(...args: any[]): any;
export declare function createCircuitBreaker(...args: any[]): any;
export declare function parseClosedAt(...args: any[]): any;
export declare function parseLedgerSequence(...args: any[]): any;
export declare function parseRetryAfterMs(...args: any[]): any;
export declare function parseStroopsInt(...args: any[]): any;
export declare function validateFeeEstimate(...args: any[]): any;
