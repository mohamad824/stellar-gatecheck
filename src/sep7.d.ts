// Types for src/sep7.js — SEP-7 pay-URI parsing/validation (the
// read side; generation is sep7PayLink in src/core.js). Isolated
// module; exported as the `stellar-gatecheck/sep7` subpath.

export const SEP7_PAY_SCHEME: "web+stellar:pay";
export const SEP7_MEMO_TYPES: readonly (
  "MEMO_TEXT" | "MEMO_ID" | "MEMO_HASH" | "MEMO_RETURN"
)[];
export const SEP7_KNOWN_PARAMS: readonly string[];

export interface Sep7Issue {
  code: string;
  field: string | null;
  message: string;
}

export interface Sep7Payment {
  destination: string;
  destinationKind: "account" | "muxed";
  /** Canonical decimal string; null when the URI omits amount. */
  amount: string | null;
  /** Stroops as a decimal string (BigInt-safe); null with amount. */
  amountStroops: string | null;
  /** Null = native XLM (asset params omitted, per SEP-7). */
  assetCode: string | null;
  assetIssuer: string | null;
  memo: {
    type: "MEMO_TEXT" | "MEMO_ID" | "MEMO_HASH" | "MEMO_RETURN";
    value: string;
  } | null;
  /** Declared callback target; reported only, never executed. */
  callback: string | null;
  msg: string | null;
  networkPassphrase: string | null;
  /** Declared origin domain; NOT signature-verified. */
  originDomain: string | null;
  signaturePresent: boolean;
  unknownParams: string[];
}

export interface Sep7ParseResult {
  ok: boolean;
  /** Null whenever errors is non-empty (fail-closed). */
  payment: Sep7Payment | null;
  errors: Sep7Issue[];
  warnings: Sep7Issue[];
}

/** SEP-7 field names, as they appear in the URI query. */
export interface Sep7PaymentFields {
  destination?: string;
  amount?: string;
  asset_code?: string;
  asset_issuer?: string;
  memo?: string;
  memo_type?: string;
  callback?: string;
  msg?: string;
  network_passphrase?: string;
  origin_domain?: string;
  signature?: string;
  [key: string]: unknown;
}

export function parseSep7PayUri(uri: string): Sep7ParseResult;
export function validateSep7Payment(
  fields: Sep7PaymentFields,
): Sep7ParseResult;
