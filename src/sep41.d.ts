// Types for src/sep41.js — minimal SEP-41/SAC verification via
// Stellar RPC. Isolated module; not yet wired into core/CLI/MCP/REST
// or package exports (coordinator integration step).
export type Sep41VerificationStatus =
  | "INTERFACE_VERIFIED_MINIMAL"
  | "INTERFACE_MISMATCH"
  | "NOT_DEPLOYED"
  | "UNKNOWN";

export const SEP41_VERIFICATION_STATUSES: readonly Sep41VerificationStatus[];
export const SEP41_MINIMAL_METHODS: readonly string[];

export interface Sep41Check {
  name: string;
  status: "pass" | "fail" | "unknown";
  detail: string;
  ledgerSequence: number | null;
}

export interface Sep41VerificationResult {
  status: Sep41VerificationStatus;
  reason: string;
  explanation: string;
  verifiedMinimal: boolean;
  confidence: "high" | "medium" | "none";
  /** Always null: no status here is a safety label. */
  safetyLabel: null;
  contractId: string | null;
  assetCode: string | null;
  assetIssuer: string | null;
  expectedKind: "sac" | "sep41" | null;
  observedKind: "stellar_asset_contract" | "wasm_contract" | null;
  instance: {
    executableType: "stellar_asset" | "wasm";
    wasmHash: string | null;
    liveUntilLedgerSeq: number | null;
    lastModifiedLedgerSeq: number | null;
    readAtLedger: number;
  } | null;
  metadata: {
    decimals: number | null;
    name: string | null;
    symbol: string | null;
    balance: {
      address: string;
      amountRaw: string;
      decimals: number | null;
    } | null;
  } | null;
  checks: Sep41Check[];
  note: string;
  limitations: string[];
  timestamp: string;
  provenance: {
    source: string;
    method: string;
    network: string | null;
    rpcUrl: string | null;
    networkPassphrase: string | null;
    protocolVersion: number | null;
    checkedAt: string;
    ledgerSequence: number | null;
    ledgerClosedAt: string | null;
    freshness: unknown;
  };
}

export interface Sep41Input {
  contractId?: string;
  assetCode?: string;
  assetIssuer?: string;
  code?: string;
  issuer?: string;
  expectedKind?: "sac" | "sep41";
}

export interface Sep41Options {
  /** Injected @stellar/stellar-sdk module (required). */
  sdk?: unknown;
  rpcServer?: unknown;
  network?: "mainnet" | "testnet" | string;
  rpcUrl?: string;
  networkPassphrase?: string;
  /** Existing G... account used only to build unsigned simulations. */
  sourceAccount?: string;
  sourceAccountObject?: unknown;
  balanceFor?: string;
  expectedDecimals?: number;
  expectedName?: string;
  expectedSymbol?: string;
  timeoutMs?: number;
  maxLedgerAgeSeconds?: number;
  now?: () => number;
}

export function verifySep41Sac(
  input?: Sep41Input,
  opts?: Sep41Options,
): Promise<Sep41VerificationResult>;

export function unverifiedSep41(input?: {
  contractId?: string | null;
  assetCode?: string | null;
  assetIssuer?: string | null;
  reason?: string;
  explanation?: string;
  checkedAt?: string | null;
}): Sep41VerificationResult;

export function parseSep41ContractInstance(
  val: unknown,
  sdk: unknown,
  expectedContractId?: string | null,
):
  | { ok: true; executableType: "stellar_asset" | "wasm";
      wasmHash: string | null; contractId: string }
  | { ok: false; reason: string; contractId?: string };

// --- Transfer / allowance / admin simulation extension ---
export type Sep41TransferStatus =
  | "TRANSFER_SIMULATED"
  | "TRANSFER_SIMULATION_FAILED"
  | "INTERFACE_MISMATCH"
  | "NOT_DEPLOYED"
  | "UNKNOWN";

export const SEP41_TRANSFER_STATUSES: readonly Sep41TransferStatus[];
export const SEP41_TRANSFER_METHODS: readonly string[];
export const SEP41_ADMIN_METHODS: readonly string[];

export interface Sep41SimulationRecord {
  method: string;
  outcome: "simulated_ok" | "simulated_error" | "unknown";
  returnType: string | null;
  returnValue: unknown;
  authRequired: boolean | null;
  authAddresses: (string | null)[];
  error: string | null;
  transportError: boolean;
  ledgerSequence: number | null;
}

export interface Sep41TransferResult {
  status: Sep41TransferStatus;
  reason: string;
  explanation: string;
  verifiedTransferSimulation: boolean;
  confidence: "high" | "medium" | "none";
  /** Always null: no status here is a safety label. */
  safetyLabel: null;
  contractId: string | null;
  assetCode: string | null;
  assetIssuer: string | null;
  from: string | null;
  to: string | null;
  spender: string | null;
  amountRaw: string | null;
  approveAmountRaw: string | null;
  expirationLedger: number | null;
  balances: { from: string | null; to: string | null } | null;
  allowanceRaw: string | null;
  admin: {
    present: boolean | null;
    address: string | null;
    authorizedFrom: boolean | null;
    authorizedTo: boolean | null;
    mintSimulated: boolean | null;
    clawbackSimulated: boolean | null;
    setAuthorizedSimulated: boolean | null;
    setAdminSimulated: boolean | null;
  };
  simulations: Sep41SimulationRecord[];
  minimalVerification: Sep41VerificationResult | null;
  note: string;
  limitations: string[];
  timestamp: string;
}

export interface Sep41TransferInput extends Sep41Input {
  from: string;
  to: string;
  spender?: string;
  /** Raw i128 units (decimals-scaled by caller). */
  amountRaw: string | bigint | number;
  approveAmountRaw?: string | bigint | number;
  expirationLedger?: number;
  expectedAdmin?: string;
}

export interface Sep41TransferOptions extends Sep41Options {
  probeApprove?: boolean;
  probeBurn?: boolean;
  probeAdmin?: boolean;
}

export function simulateSep41TransferAdmin(
  input: Sep41TransferInput,
  opts?: Sep41TransferOptions,
): Promise<Sep41TransferResult>;

// --- Read-only allowance check (before transfer_from) ---
export type Sep41AllowanceStatus =
  | "ALLOWANCE_SUFFICIENT"
  | "ALLOWANCE_INSUFFICIENT"
  | "ALLOWANCE_EXPIRED"
  | "INTERFACE_MISMATCH"
  | "NOT_DEPLOYED"
  | "UNKNOWN";

export const SEP41_ALLOWANCE_STATUSES: readonly Sep41AllowanceStatus[];

export interface Sep41AllowanceResult {
  status: Sep41AllowanceStatus;
  reason: string;
  explanation: string;
  confidence: "high" | "medium" | "none";
  /** Always null: no status here is a safety label. */
  safetyLabel: null;
  contractId: string | null;
  assetCode: string | null;
  assetIssuer: string | null;
  from: string | null;
  spender: string | null;
  fromMuxedContract: { address: string; contractId: string;
    muxedId: string } | null;
  spenderMuxedContract: { address: string; contractId: string;
    muxedId: string } | null;
  allowanceRaw: string | null;
  requiredAmountRaw: string | null;
  sufficientForRequired: boolean | null;
  readyForTransferFrom: boolean;
  /** Caller-supplied only: SEP-41 allowance() exposes no expiration. */
  expirationLedger: number | null;
  expirationSource: "caller_supplied" | "not_exposed_by_sep41";
  expirationState: "active" | "expired" | "unknown";
  ledgersRemaining: number | null;
  ledgerSequence: number | null;
  minimalVerification: Sep41VerificationResult | null;
  note: string;
  limitations: string[];
  timestamp: string;
}

export interface Sep41AllowanceInput extends Sep41Input {
  from: string;
  spender: string;
  requiredAmountRaw?: string | bigint | number;
  amountRaw?: string | bigint | number;
  knownExpirationLedger?: number;
  expirationLedger?: number;
}

export interface Sep41AllowanceOptions extends Sep41Options {
  requireKnownExpiration?: boolean;
}

export function checkSep41Allowance(
  input: Sep41AllowanceInput,
  opts?: Sep41AllowanceOptions,
): Promise<Sep41AllowanceResult>;
