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
