// SEP-7 pay-URI parsing and validation (the read side).
//
// Generation already existed as sep7PayLink in src/core.js; this
// module is its counterpart for URIs received from someone else
// (a link, a QR code, an agent proposal). It is a pure local
// validator: no network, no keys, no signing, and a `callback` or
// `origin_domain` found in the URI is reported, never executed or
// trusted. Signature verification (origin_domain + stellar.toml
// SIGNING_KEY) is deliberately out of scope and is flagged as
// unverified whenever a signature is present.
//
// Scope limits, stated plainly:
// - Only `web+stellar:pay` is parsed. `web+stellar:tx` (a full
//   transaction envelope for the wallet to sign) is rejected
//   explicitly as out of scope, never partially interpreted.
// - A structurally valid URI is not a safe payment: destination
//   existence, trustlines, memo-required (SEP-29) and look-alike
//   issuers still need the gatecheck verdict before signing.
//
// Fail-closed, like the rest of the product: any error makes
// `ok:false` and `payment:null` — a half-parsed payment is never
// handed to a caller. Unknown parameters are not an error (SEP-7
// is extensible) but are always flagged in `warnings` and listed
// in `payment.unknownParams`, so nothing rides along silently.

import { validateAddress, toStroops, canonicalInputAmount,
  decodeMuxedContractAddress } from "./core.js";

export const SEP7_PAY_SCHEME = "web+stellar:pay";
export const SEP7_MEMO_TYPES = Object.freeze(
  ["MEMO_TEXT", "MEMO_ID", "MEMO_HASH", "MEMO_RETURN"]);
export const SEP7_KNOWN_PARAMS = Object.freeze([
  "destination", "amount", "asset_code", "asset_issuer", "memo",
  "memo_type", "callback", "msg", "network_passphrase",
  "origin_domain", "signature",
]);
// A pay URI is a handful of short fields; anything near this size
// is not a payment link. Cap before parsing (hostile-input hygiene).
const MAX_URI_LENGTH = 8192;
const MAX_MSG_LENGTH = 300; // SEP-7 msg limit, in characters
const UINT64_MAX = 18446744073709551615n;
const textEncoder = new TextEncoder();

const issue = (code, field, message) => ({ code, field, message });

// --- Field validators ---------------------------------------------
// Each returns { value, errors, warnings }; value is the normalized
// form and is only meaningful when errors is empty. Shared by the
// URI parser and validateSep7Payment so both enforce one rule set.

function checkDestination(raw) {
  const errors = [], warnings = [];
  if (typeof raw !== "string" || raw === "") {
    errors.push(issue("destination_missing", "destination",
      "SEP-7 pay URI has no destination; destination is required."));
    return { value: null, kind: null, errors, warnings };
  }
  if (raw !== raw.trim())
    errors.push(issue("destination_whitespace", "destination",
      "Destination carries leading/trailing whitespace; refusing to guess the intended account."));
  const v = validateAddress(raw);
  if (!v.ok) {
    const muxedContract = decodeMuxedContractAddress(raw);
    const hint = muxedContract
      ? ` It is a muxed contract (W...) address for contract ${muxedContract.contractId} with muxed id ${muxedContract.muxedId}, which a classic SEP-7 pay operation cannot pay; use a SEP-41 transfer to the full W... address instead.`
      : raw.startsWith("C")
        ? " It looks like a Soroban contract (C...) address, which a classic SEP-7 pay operation cannot pay."
        : raw.includes("*")
          ? " It looks like a federation address (SEP-2); resolve it first so the account and any required memo are checked."
          : "";
    errors.push(issue("destination_invalid", "destination",
      muxedContract
        ? `Destination "${raw}" is not a G/M account address.${hint}`
        : `Destination "${raw}" is not a valid G/M account address (StrKey checksum).${hint}`));
    return { value: null, kind: null, errors, warnings };
  }
  return { value: raw, kind: v.kind, errors, warnings };
}

function checkAmount(raw) {
  const errors = [], warnings = [];
  if (raw === undefined || raw === null) {
    // SEP-7 allows an amount-less pay URI (the wallet prompts).
    // Legal, but the payer chooses the amount — say so.
    warnings.push(issue("amount_absent", "amount",
      "No amount in the URI; SEP-7 lets the wallet prompt for it, so the amount is whatever the payer types."));
    return { value: null, stroops: null, errors, warnings };
  }
  if (typeof raw !== "string" || raw === "") {
    errors.push(issue("amount_invalid", "amount",
      "Amount is present but empty or not a string."));
    return { value: null, stroops: null, errors, warnings };
  }
  // Name the specific defect instead of one generic rejection:
  // each of these spellings is a distinct fat-finger / attack shape.
  if (/^[+-]/.test(raw))
    errors.push(issue("amount_signed", "amount",
      `Amount "${raw}" carries a sign; a SEP-7 pay amount is an unsigned positive decimal.`));
  else if (/[eE]/.test(raw))
    errors.push(issue("amount_exponent", "amount",
      `Amount "${raw}" uses exponent notation; write the plain decimal.`));
  else if (/\.\d{8,}$/.test(raw))
    errors.push(issue("amount_fraction_digits", "amount",
      `Amount "${raw}" has more than 7 fraction digits; Stellar amounts resolve to 1 stroop (10^-7).`));
  const stroops = errors.length ? null : toStroops(raw);
  if (!errors.length && stroops === null)
    errors.push(issue("amount_invalid", "amount",
      `Amount "${raw}" is not a plain decimal within the int64 stroop range.`));
  if (stroops === 0n)
    errors.push(issue("amount_zero", "amount",
      "Amount is zero; a zero payment moves nothing and usually means a broken link."));
  if (errors.length)
    return { value: null, stroops: null, errors, warnings };
  const canonical = canonicalInputAmount(raw);
  if (canonical !== raw)
    warnings.push(issue("amount_non_canonical", "amount",
      `Amount "${raw}" is spelled non-canonically; the value carried is "${canonical}".`));
  return { value: canonical, stroops: stroops.toString(), errors, warnings };
}

function checkAsset(code, issuer) {
  const errors = [], warnings = [];
  const hasCode = code !== undefined && code !== null;
  const hasIssuer = issuer !== undefined && issuer !== null;
  if (!hasCode && !hasIssuer)
    return { code: null, issuer: null, errors, warnings }; // native XLM
  if (hasCode && !hasIssuer)
    errors.push(issue("asset_issuer_missing", "asset_issuer",
      `asset_code "${code}" without asset_issuer: a credit asset is identified by code AND issuer; omit both for native XLM.`));
  if (!hasCode && hasIssuer)
    errors.push(issue("asset_code_missing", "asset_code",
      "asset_issuer without asset_code; omit both for native XLM or supply the pair."));
  if (hasCode && (typeof code !== "string" || !/^[A-Za-z0-9]{1,12}$/.test(code)))
    errors.push(issue("asset_code_invalid", "asset_code",
      `Asset code "${code}" is not 1-12 alphanumeric characters.`));
  if (hasIssuer) {
    const v = typeof issuer === "string" ? validateAddress(issuer)
      : { ok: false, kind: null };
    if (!v.ok || v.kind !== "account")
      errors.push(issue("asset_issuer_invalid", "asset_issuer",
        `Asset issuer "${issuer}" is not a valid G account address (an issuer is never a muxed M address).`));
  }
  if (!errors.length && code === "XLM")
    warnings.push(issue("asset_code_xlm_with_issuer", "asset_code",
      "asset_code XLM WITH an issuer is a credit asset that merely shares the native asset's code, not native XLM. Confirm this is intended."));
  return {
    code: errors.length ? null : code,
    issuer: errors.length ? null : issuer,
    errors, warnings,
  };
}

function checkMemo(memo, memoType) {
  const errors = [], warnings = [];
  const hasMemo = memo !== undefined && memo !== null;
  const hasType = memoType !== undefined && memoType !== null;
  if (!hasMemo && !hasType)
    return { value: null, errors, warnings };
  if (!hasMemo && hasType) {
    errors.push(issue("memo_missing", "memo",
      `memo_type "${memoType}" is set but there is no memo; refusing to guess which half is wrong.`));
    return { value: null, errors, warnings };
  }
  let type = memoType;
  if (!hasType) {
    type = "MEMO_TEXT";
    warnings.push(issue("memo_type_defaulted", "memo_type",
      "Memo without memo_type; read as MEMO_TEXT, the only type a bare memo can be."));
  }
  if (!SEP7_MEMO_TYPES.includes(type)) {
    errors.push(issue("memo_type_invalid", "memo_type",
      `memo_type "${type}" is not one of ${SEP7_MEMO_TYPES.join(", ")}.`));
    return { value: null, errors, warnings };
  }
  if (typeof memo !== "string" || memo === "") {
    errors.push(issue("memo_invalid", "memo",
      "Memo is present but empty or not a string; omit memo and memo_type for no memo."));
    return { value: null, errors, warnings };
  }
  let value = memo;
  if (type === "MEMO_TEXT") {
    // Lone surrogates cannot encode as UTF-8 memo bytes.
    if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(memo))
      errors.push(issue("memo_invalid", "memo",
        "MEMO_TEXT contains a lone surrogate code unit, which cannot encode as UTF-8."));
    else if (textEncoder.encode(memo).length > 28)
      errors.push(issue("memo_text_too_long", "memo",
        `MEMO_TEXT is ${textEncoder.encode(memo).length} UTF-8 bytes; the limit is 28.`));
  } else if (type === "MEMO_ID") {
    if (!/^\d+$/.test(memo))
      errors.push(issue("memo_id_invalid", "memo",
        `MEMO_ID "${memo}" is not an unsigned decimal integer.`));
    else if (BigInt(memo) > UINT64_MAX)
      errors.push(issue("memo_id_out_of_range", "memo",
        `MEMO_ID "${memo}" exceeds uint64 max ${UINT64_MAX}.`));
    else {
      value = BigInt(memo).toString();
      if (value !== memo)
        warnings.push(issue("memo_id_non_canonical", "memo",
          `MEMO_ID "${memo}" carries leading zeros; the value carried is "${value}".`));
    }
  } else { // MEMO_HASH / MEMO_RETURN: base64 of exactly 32 bytes
    if (!/^[A-Za-z0-9+/]{43}=$/.test(memo))
      errors.push(issue("memo_hash_invalid", "memo",
        `${type} must be canonical base64 of exactly 32 bytes (44 characters ending in "=").`));
    else {
      let roundtrip = null;
      try { roundtrip = btoa(atob(memo)); } catch { /* handled below */ }
      if (roundtrip !== memo)
        errors.push(issue("memo_hash_invalid", "memo",
          `${type} is not canonical base64 (non-zero trailing bits); refusing to guess the intended 32 bytes.`));
    }
  }
  return {
    value: errors.length ? null : { type, value },
    errors, warnings,
  };
}

function checkCallback(raw) {
  const errors = [], warnings = [];
  if (raw === undefined || raw === null)
    return { value: null, errors, warnings };
  if (typeof raw !== "string" || !raw.startsWith("url:")) {
    errors.push(issue("callback_invalid", "callback",
      "Callback must use the SEP-7 form url:<https-url>; anything else is refused."));
    return { value: null, errors, warnings };
  }
  const target = raw.slice(4);
  let url = null;
  try { url = new URL(target); } catch { /* handled below */ }
  if (!url || (url.protocol !== "https:" && url.protocol !== "http:")) {
    errors.push(issue("callback_invalid", "callback",
      `Callback target "${target}" is not a parseable http(s) URL.`));
    return { value: null, errors, warnings };
  }
  if (url.protocol === "http:" &&
      !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
    warnings.push(issue("callback_http", "callback",
      "Callback is plain http: the signed transaction would be POSTed unencrypted."));
  warnings.push(issue("callback_present", "callback",
    `Callback declared (${target}). It is reported only — never executed here; a wallet that honours it POSTs the signed transaction there instead of submitting it.`));
  return { value: target, errors, warnings };
}

function checkOriginDomain(raw, signature) {
  const errors = [], warnings = [];
  const hasDomain = raw !== undefined && raw !== null;
  const hasSignature = signature !== undefined && signature !== null &&
    signature !== "";
  if (hasDomain &&
      (typeof raw !== "string" ||
       !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i.test(raw)))
    errors.push(issue("origin_domain_invalid", "origin_domain",
      `origin_domain "${raw}" is not a bare domain name (no scheme, port, or path).`));
  if (hasDomain && !errors.length)
    warnings.push(issue("origin_domain_unverified", "origin_domain",
      `origin_domain "${raw}" is declared but NOT verified: signature checking against the domain's stellar.toml SIGNING_KEY is out of scope here, so the domain proves nothing about who made this link.`));
  if (hasSignature && !hasDomain)
    warnings.push(issue("signature_without_origin_domain", "signature",
      "A signature is present without origin_domain; there is no domain key to check it against, and it is not verified here."));
  else if (hasSignature)
    warnings.push(issue("signature_unverified", "signature",
      "A signature is present but NOT verified here (see origin_domain)."));
  return {
    value: errors.length ? null : (hasDomain ? raw : null),
    signaturePresent: hasSignature,
    errors, warnings,
  };
}

function checkMsg(raw) {
  const errors = [], warnings = [];
  if (raw === undefined || raw === null)
    return { value: null, errors, warnings };
  if (typeof raw !== "string" || raw === "")
    errors.push(issue("msg_invalid", "msg",
      "msg is present but empty or not a string."));
  else if ([...raw].length > MAX_MSG_LENGTH)
    errors.push(issue("msg_too_long", "msg",
      `msg is ${[...raw].length} characters; SEP-7 caps it at ${MAX_MSG_LENGTH}.`));
  return { value: errors.length ? null : raw, errors, warnings };
}

function checkNetworkPassphrase(raw) {
  const errors = [], warnings = [];
  if (raw === undefined || raw === null)
    return { value: null, errors, warnings };
  if (typeof raw !== "string" || raw === "")
    errors.push(issue("network_passphrase_invalid", "network_passphrase",
      "network_passphrase is present but empty or not a string."));
  else
    warnings.push(issue("network_passphrase_present", "network_passphrase",
      `URI targets network "${raw}"; the caller must confirm it matches the intended network before signing.`));
  return { value: errors.length ? null : raw, errors, warnings };
}

// Assemble the structured payment from raw fields, collecting every
// field's errors/warnings. One bad field never masks another.
function assemblePayment(fields, unknownParams) {
  const dest = checkDestination(fields.destination);
  const amount = checkAmount(fields.amount);
  const asset = checkAsset(fields.asset_code, fields.asset_issuer);
  const memo = checkMemo(fields.memo, fields.memo_type);
  const callback = checkCallback(fields.callback);
  const origin = checkOriginDomain(fields.origin_domain, fields.signature);
  const msg = checkMsg(fields.msg);
  const network = checkNetworkPassphrase(fields.network_passphrase);
  const parts = [dest, amount, asset, memo, callback, origin, msg, network];
  const errors = parts.flatMap((p) => p.errors);
  const warnings = parts.flatMap((p) => p.warnings);
  for (const name of unknownParams)
    warnings.push(issue("unknown_param", name,
      `Unknown SEP-7 pay parameter "${name}" ignored; it is listed in payment.unknownParams and changes nothing here, but a wallet might interpret it.`));
  if (errors.length) return { ok: false, payment: null, errors, warnings };
  return {
    ok: true,
    payment: {
      destination: dest.value,
      destinationKind: dest.kind, // "account" (G) | "muxed" (M)
      amount: amount.value, // canonical decimal string, or null
      amountStroops: amount.stroops, // string (BigInt-safe), or null
      assetCode: asset.code, // null = native XLM
      assetIssuer: asset.issuer,
      memo: memo.value, // { type, value } | null
      callback: callback.value, // reported, never executed
      msg: msg.value,
      networkPassphrase: network.value,
      originDomain: origin.value, // declared, unverified
      signaturePresent: origin.signaturePresent,
      unknownParams: [...unknownParams],
    },
    errors,
    warnings,
  };
}

// Validate a structured payment object with the same rules the URI
// parser applies (e.g. before generating a link with sep7PayLink).
// Accepts SEP-7 field names: destination, amount, asset_code,
// asset_issuer, memo, memo_type, callback, msg,
// network_passphrase, origin_domain, signature.
export function validateSep7Payment(fields) {
  if (!fields || typeof fields !== "object" || Array.isArray(fields))
    return { ok: false, payment: null, warnings: [],
      errors: [issue("payment_invalid", null,
        "validateSep7Payment expects a fields object.")] };
  const unknown = Object.keys(fields)
    .filter((k) => !SEP7_KNOWN_PARAMS.includes(k));
  return assemblePayment(fields, unknown);
}

// Parse and validate a SEP-7 pay URI.
// Returns { ok, payment|null, errors[], warnings[] } where each
// issue is { code, field, message }. Fail-closed: payment is null
// whenever errors is non-empty.
export function parseSep7PayUri(uri) {
  const fail = (errors, warnings = []) =>
    ({ ok: false, payment: null, errors, warnings });
  if (typeof uri !== "string")
    return fail([issue("uri_not_string", null,
      `SEP-7 pay URI must be a string, got ${typeof uri}.`)]);
  const text = uri.trim();
  if (text.length > MAX_URI_LENGTH)
    return fail([issue("uri_too_long", null,
      `URI is ${text.length} characters; a SEP-7 pay URI over ${MAX_URI_LENGTH} is refused unparsed.`)]);
  if (text.includes("#"))
    return fail([issue("uri_fragment", null,
      "URI carries a # fragment; SEP-7 pay URIs have none, and a fragment can hide parameters from a reader.")]);
  const warnings = [];
  const schemeMatch = /^web\+stellar:([a-z]+)(\?|$)/i.exec(text);
  if (!schemeMatch)
    return fail([issue("scheme_invalid", null,
      "Not a web+stellar: URI with an operation (expected web+stellar:pay?...).")]);
  const operation = schemeMatch[1].toLowerCase();
  if (operation === "tx")
    return fail([issue("sep7_tx_out_of_scope", null,
      "web+stellar:tx carries a full transaction envelope for the wallet to sign; parsing it is explicitly out of scope for this pay-URI validator. Nothing was interpreted.")]);
  if (operation !== "pay")
    return fail([issue("operation_unknown", null,
      `web+stellar:${operation} is not a SEP-7 operation this validator knows (only pay is parsed; tx is out of scope).`)]);
  if (!text.startsWith(`${SEP7_PAY_SCHEME}?`) && text !== SEP7_PAY_SCHEME)
    warnings.push(issue("scheme_non_canonical_case", null,
      "Scheme/operation casing is not the canonical lowercase web+stellar:pay; some wallets match case-sensitively and would not open this link."));

  const queryStart = text.indexOf("?");
  const query = queryStart === -1 ? "" : text.slice(queryStart + 1);
  const fields = {};
  const unknownParams = [];
  const errors = [];
  if (query !== "") {
    for (const pair of query.split("&")) {
      if (pair === "") {
        errors.push(issue("param_empty", null,
          "Empty query segment (&& or a trailing &); refusing to guess what was meant."));
        continue;
      }
      const eq = pair.indexOf("=");
      if (eq === -1) {
        errors.push(issue("param_malformed", null,
          `Query segment "${pair}" has no "="; SEP-7 parameters are key=value.`));
        continue;
      }
      let key, value;
      try {
        // Form encoding, matching URLSearchParams generation:
        // "+" is a space, %XX is a byte. decodeURIComponent throws
        // on malformed escapes instead of passing them through.
        key = decodeURIComponent(pair.slice(0, eq).replace(/\+/g, " "));
        value = decodeURIComponent(pair.slice(eq + 1).replace(/\+/g, " "));
      } catch {
        errors.push(issue("param_encoding_invalid", null,
          `Query segment "${pair}" is not valid percent-encoding.`));
        continue;
      }
      if (Object.prototype.hasOwnProperty.call(fields, key) ||
          unknownParams.includes(key)) {
        // Two destinations / two amounts is exactly how a reader
        // and a wallet end up honouring different payments.
        errors.push(issue("param_duplicate", key,
          `Parameter "${key}" appears more than once; refusing to pick one.`));
        continue;
      }
      if (SEP7_KNOWN_PARAMS.includes(key)) fields[key] = value;
      else unknownParams.push(key);
    }
  }
  const result = assemblePayment(fields, unknownParams);
  const allErrors = [...errors, ...result.errors];
  const allWarnings = [...warnings, ...result.warnings];
  if (allErrors.length)
    return { ok: false, payment: null, errors: allErrors, warnings: allWarnings };
  return { ok: true, payment: result.payment, errors: [], warnings: allWarnings };
}
