// Fuzz target for the parser surfaces an attacker/operator controls:
// amount parsing, CSV batch rows, stellar.toml (SEP-1), asset specs,
// federation addresses and Stellar address validation.
// ClusterFuzzLite/Jazzer entry point: export function fuzz(data).
// Standalone: `node scripts/fuzz.mjs` mutates fuzz/corpus seeds.
import { parseCsv, parseInputAmountStroops, canonicalInputAmount,
  toStroops, fmtStroops, validateAddress, baseAccountOf } from "../src/core.js";
import { parseCsvRows } from "../src/csv.js";
import { parseStellarTomlCurrencies } from "../src/issuer-verification.js";
import { parseAssetSpec } from "../src/path-quote.js";
import { parseFederationAddress } from "../src/provider.js";

const KNOWN_CSV_ERROR = /^(CSV|parseCsvRows)/;
function invariant(cond, msg, text) {
  if (!cond) throw new Error(`fuzz invariant: ${msg} input=${JSON.stringify(text.slice(0, 200))}`);
}

export function fuzz(data) {
  const text = Buffer.isBuffer(data) ? data.toString("utf8") : String(data ?? "");
  if (text.length > 65536) return; // parsers have own caps; keep execs fast

  // Amount: parse -> format -> reparse is a fixed point, never negative.
  const stroops = parseInputAmountStroops(text);
  if (stroops !== null) {
    invariant(stroops >= 0n, "negative stroops", text);
    invariant(toStroops(fmtStroops(stroops)) === stroops, "stroops roundtrip", text);
    const canon = canonicalInputAmount(text);
    invariant(canon !== null && parseInputAmountStroops(canon) === stroops,
      "canonical amount roundtrip", text);
  }

  // CSV: documented errors only; success means rows of strings.
  try {
    const rows = parseCsvRows(text, { maxBytes: 65536, maxRows: 1000 });
    invariant(Array.isArray(rows) && rows.every(r => Array.isArray(r) &&
      r.every(c => typeof c === "string")), "csv row shape", text);
    const batch = parseCsv(text);
    invariant(Array.isArray(batch), "batch shape", text);
  } catch (e) {
    if (!KNOWN_CSV_ERROR.test(String(e?.message)) && !(e instanceof RangeError)) throw e;
  }

  // stellar.toml: never throws; ok implies well-formed currencies.
  const toml = parseStellarTomlCurrencies(text);
  invariant(typeof toml.ok === "boolean" && Array.isArray(toml.currencies), "toml shape", text);
  for (const c of toml.currencies)
    invariant(/^[A-Za-z0-9]{1,12}$/.test(c.code) && /^G[A-Z2-7]{55}$/.test(c.issuer),
      "toml currency shape", text);

  // Asset spec / federation / address: null-or-valid, never throw.
  const spec = parseAssetSpec(text);
  if (spec !== null)
    invariant(spec.native === (spec.code === "XLM" && !spec.issuer), "asset native flag", text);
  parseFederationAddress(text);
  const v = validateAddress(text.trim());
  invariant(v && typeof v.ok === "boolean" && (v.kind === null || typeof v.kind === "string"), "address verdict shape", text);
  const base = baseAccountOf(text.trim());
  if (base !== null) invariant(validateAddress(base).kind === "account", "muxed base", text);
}
