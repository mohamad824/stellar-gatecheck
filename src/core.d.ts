// Type declarations for the dependency-free Stellar Gatecheck core.
import type { LedgerProvider, HorizonProvider, FeeEstimate, Freshness,
  UncertaintyState, AccountRecord } from "./provider.js";
export type { LedgerProvider, FeeEstimate, Freshness, UncertaintyState,
  AccountRecord, AccountBalance, LedgerInfo, TransactionRecord,
  OperationRecord, PaginationMeta, PaginatedArray, AccountLookup,
  SacContractId, FederationResult } from "./provider.js";
export { NETWORKS, RPC_NETWORKS, NETWORK_PASSPHRASES, PROVIDER_CAPABILITIES,
  PROVIDER_ERROR_CODES, normalizeProviderError,
  UNCERTAINTY, HorizonProvider, RpcProvider, FailoverProvider, createProvider, asProvider,
  ProviderError, resolveNetworkPassphrase, assessFreshness,
  isContractAddress, isAccountAddress, isMuxedAddress,
  isMuxedContractAddress,
  decodeMuxedContractAddress, encodeMuxedContractAddress,
  deriveSacContractId,
  parseFederationAddress, resolveFederationAddress } from "./provider.js";
export type { MuxedContractAddress } from "./provider.js";
import type { MuxedContractAddress } from "./provider.js";
export const HorizonClient: typeof HorizonProvider;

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
  /** Internal uncertainty state when the finding is about unread/stale data. */
  uncertainty?: UncertaintyState;
}
export interface Sep8RegulatedAsset {
  regulated: boolean;
  approvalRequired: boolean;
  approvalServer: string | null;
  approvalServerValid: boolean;
  approvalCriteria: string | null;
  source: string;
  note: string;
}
export interface VerdictReceipt {
  v: 1;
  network: string;
  checkedAt: string;
  status: VerdictStatus;
  payment: Required<PaymentInput>;
  /** Present only for a W... muxed-contract destination. */
  destinationMuxedContract?: MuxedContractAddress;
  /** Present only when the verdict judged a SEP-8 regulated asset. */
  sep8?: { regulated: true; approvalServer: string | null;
    approvalServerValid: boolean };
  codes: string[];
  ledgerSequence: number | null;
  ledgerClosedAt: string | null;
  source: string | null;
  /** SHA-256 of the canonical JSON of the receipt body (tamper-evident). */
  digest: string;
}
export interface SnapshotWindow {
  ledgerBefore: number | null; ledgerAfter: number | null;
  spanLedgers: number | null; consistent: boolean;
}
export interface ProvenanceFailoverProvider {
  index: number; kind: string; base: string; source: string;
  servedCalls: number; failedCalls: number;
}
export interface ProvenanceFailover {
  /** Failover chain members and which served most recently. */
  activeIndex: number;
  providers: ProvenanceFailoverProvider[];
  lastServed: { index: number; kind: string; base: string;
    source: string; method: string; at: string } | null;
  failovers: number; capabilityFallbacks: number;
  /** Provider-wide served-call deltas over this verdict's window
   * (upper bound, not exact per-read attribution). */
  servedDuringVerdict: Array<{ index: number; kind: string;
    source: string; calls: number }>;
  note: string;
  [key: string]: unknown;
}
export interface ProvenanceNotFoundRead {
  role: "destination" | "issuer" | "source";
  accountId: string;
  /** true = cached 404, false = fresh 404, null = provenance unknown. */
  cached: boolean | null;
  cacheAgeMs: number | null;
  ttlMs: number | null;
  negativeCacheTtlMs: number | null;
  fetchedAt: string | null;
  cachedAtLedger: number | null;
  source: string | null;
}
export interface Provenance {
  network: string; source: string; provider: string;
  ledgerSequence: number | null; ledgerClosedAt: string | null; checkedAt: string;
  freshness: Freshness; snapshot: SnapshotWindow | null;
  uncertainty: UncertaintyState[];
  validity: { basis: string; recommendedRecheckAfterSeconds: number; warning: string };
  /** Present only when reads went through a FailoverProvider chain. */
  failover?: ProvenanceFailover;
  /** Present only when a role account read returned 404; states
   * whether that 404 was fresh or served from the negative cache. */
  notFoundReads?: ProvenanceNotFoundRead[];
}
export const GO_NOT_A_GUARANTEE: string;
export function buildProvenance(args: {
  network: string; horizonBase?: string;
  ledger: { sequence: number; closedAt: string } | null;
  checkedAt: string; source?: string; provider?: string;
  freshness?: Freshness; snapshot?: SnapshotWindow | null;
  uncertainty?: UncertaintyState[]; failover?: ProvenanceFailover | null;
}): Provenance;
export type VerdictStatus = "GO" | "RISKY" | "WILL_FAIL" | "ERROR";
export interface VerdictContext {
  account: AccountRecord | null;
  issuerAccount?: AccountRecord | null;
  sourceAccount?: AccountRecord | null;
  baseReserve: number | null;
  baseReserveStroops: number | null;
  feeStroops: number | null;
  network: string;
}
export interface Verdict {
  status: VerdictStatus;
  input: PaymentInput;
  findings: Finding[];
  checkedAt: string;
  feeEstimate?: FeeEstimate;
  provenance?: Provenance;
  receipt?: VerdictReceipt;
  context?: VerdictContext;
  /** Present only for a W... muxed-contract destination. */
  destinationMuxedContract?: MuxedContractAddress;
  /** Present only when the SEP-1/SEP-8 check was requested. */
  issuerVerification?: unknown;
  regulatedAsset?: Sep8RegulatedAsset | null;
}
export interface EvaluateContext {
  account: AccountRecord | null;
  issuerAccount?: AccountRecord | null;
  issuerFlagsUnavailable?: boolean;
  sourceAccount?: AccountRecord | null;
  sourceUnavailable?: boolean;
  /** null/absent = unread: sender fee checks become RISKY, never assumed. */
  feeStroops?: number | bigint | null;
  baseReserve?: number | null;
  baseReserveStroops?: number | bigint | null;
  network: string;
  providerLabel?: string;
  checkedAt?: string;
  registry?: Record<string, { issuer: string; name: string }>;
  ledgerUnavailable?: boolean;
  freshness?: Freshness;
  snapshotInconsistent?: { from: number; to: number } | null;
  /** SEP-8: result of verifyIssuerIdentity, or its regulatedAsset
   * summary. Presence requests the regulated-asset finding:
   * regulated = RISKY, unproven = RISKY, proven non-regulated =
   * no finding. */
  issuerVerification?: { status: string; reason: string;
    regulatedAsset?: Sep8RegulatedAsset | null } | null;
  regulatedAsset?: Sep8RegulatedAsset | null;
  sep8CheckRequested?: boolean;
}
export interface GatecheckOpts {
  registry?: Record<string, { issuer: string; name: string }>;
  includeContext?: boolean;
  maxLedgerAgeSeconds?: number;
  maxSnapshotSpanLedgers?: number;
  /** Opt-in SEP-1 stellar.toml read (incl. SEP-8 detection) via
   * the issuer home_domain; nothing is sent to an approval server. */
  dynamicIssuerVerification?: boolean | {
    fetchFn?: typeof fetch; cache?: Map<string, unknown>;
    ttlMs?: number; timeoutMs?: number; now?: () => number };
  fetchFn?: typeof fetch;
}
export interface KnownIssuer {
  issuer: string; name: string;
  /** Issuer account home_domain at verification (null = none set). */
  homeDomain?: string | null;
  /** Authorized holders of this issuer vs runner-up, Horizon snapshot. */
  holders?: number; nextHolders?: number; verifiedAt?: string;
}
export const KNOWN_ISSUERS: Record<string, KnownIssuer>;
export function lookupKnownIssuer(registry: Record<string, { issuer: string; name: string }>, code: string): { code: string; issuer: string; name: string; exactCase: boolean } | null;
export function aggregateBatchCapacity(results: Verdict[]): Verdict[];
export function flagDuplicatePayments(results: Verdict[]): Verdict[];
/** Classic G.../M... only; C.../W... are not ok here (see decodeMuxedContractAddress). */
export function validateAddress(addr: string): { ok: boolean; kind: "account" | "muxed" | null };
export function muxedBaseAccount(addr: string): string | null;
export function parseCsv(text: string): Required<PaymentInput>[];
export function toStroops(x: unknown): bigint | null;
/** User-input amount parser: like toStroops plus leading "+" / trailing "." and exact-BigInt exponent notation (whole stroops within int64, |exponent| <= 40, length/digit caps), canonicalized to plain decimal. Provider data must use toStroops (strict plain-decimal). */
export function parseInputAmountStroops(x: unknown): bigint | null;
export function canonicalInputAmount(x: unknown): string | null;
export function fmtStroops(v: bigint): string;
export function evaluatePayment(input: PaymentInput, ctx: EvaluateContext): Verdict;
export function gatecheckOne(input: PaymentInput, client: LedgerProvider | Record<string, unknown>, opts?: GatecheckOpts): Promise<Verdict>;
export function gatecheckBatch(inputs: PaymentInput[], client: LedgerProvider | Record<string, unknown>,
  opts?: GatecheckOpts & { concurrency?: number;
    onProgress?: (done: number, total: number) => void;
    signal?: AbortSignal; snapshotChunkSize?: number; chunkSize?: number;
    /** Default true. False judges rows independently (no sequential
     * capacity pools / duplicate flagging across rows) while keeping
     * snapshot windows and dedupe — for payments that are not one batch. */
    aggregateCapacity?: boolean }): Promise<Verdict[]>;
export function summarize(results: Verdict[]): Record<string, number>;
export function sep7PayLink(input: PaymentInput): string;
export function canonicalJson(value: unknown): string;
export function sha256Hex(text: string): Promise<string>;
export function verdictReceipt(result: Verdict, network: string): Promise<VerdictReceipt>;

// Declared for completeness (runtime exports added after the typed core):
export declare function computeRetryDelayMs(...args: any[]): any;
export declare function createCircuitBreaker(...args: any[]): any;
export declare function parseLedgerSequence(...args: any[]): any;
export declare function parseRetryAfterMs(...args: any[]): any;
export declare function sanitizeVerdictInput(...args: any[]): any;
export declare function scrubSecrets(...args: any[]): any;
export declare function untrustedInputFields(...args: any[]): any;
