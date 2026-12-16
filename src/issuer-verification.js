// Dynamic issuer verification via SEP-1 stellar.toml.
//
// The static known-issuer registry (src/core.js) can only cover
// issuers someone verified by hand. This module verifies the
// two-way binding that exists for ANY classic issuer, at check time:
//
//   1. the issuer account's on-chain home_domain (only the issuer
//      account's signers can set it), and
//   2. https://<home_domain>/.well-known/stellar.toml listing a
//      [[CURRENCIES]] entry with exactly this code + issuer
//      (only the domain operator can serve that file over TLS).
//
// When both agree, the domain operator and the issuer key holder
// claim each other: status IDENTITY_VERIFIED. When the toml parses
// cleanly but does not list this code+issuer, that is a definitive
// IDENTITY_MISMATCH as of the fetch. Every failure — no home_domain,
// SSRF-refused domain, HTTP error, redirect, oversized/malformed
// toml, timeout, network-passphrase disagreement — is UNKNOWN.
// Fail-closed: nothing here ever upgrades an identity claim on
// partial evidence, and no status is a safety label. A verified
// binding proves the domain and the issuer agree; it does not prove
// the operator is honest, solvent, or who its name suggests, and an
// issuer can always point home_domain at a domain it controls
// itself. safetyLabel is therefore always null.
//
// Anti-SSRF: home_domain is attacker-influenced (any issuer sets its
// own), so the toml URL must pass src/ssrf.js validatePublicHttpsUrl
// (https, public DNS name, port 443, no credentials/fragment)
// BEFORE any fetch, redirects are refused (redirect:"error" plus
// 3xx/final-URL checks), the body is capped while streaming
// (100 KiB, the SEP-1/SDK stellar.toml size limit), and one deadline
// bounds the whole fetch. DNS-level rebinding (a public name
// resolving to a private address) cannot be pinned through fetch
// and remains the host's responsibility — same stated limit as the
// SEP-2 federation lookup in src/provider.js.
//
// Cache: parsed toml documents are cached per domain (default TTL
// 300 s, 404s for at most 60 s, failures/malformed never cached),
// bounded to 256 domains. A cached verdict still reports the
// original fetchedAt and cached:true; checkedAt is when THIS check
// ran. Hosts may inject their own cache Map, TTL, clock, and fetch
// implementation (opts.fetchFn) — tests use mock fetch only.
import { validatePublicHttpsUrl } from "./ssrf.js";

export const ISSUER_VERIFICATION_STATUSES = Object.freeze([
  "IDENTITY_VERIFIED", "IDENTITY_MISMATCH", "UNKNOWN",
]);
export const STELLAR_TOML_MAX_BYTES = 102400; // SEP-1 / SDK limit
export const ISSUER_VERIFICATION_DEFAULT_TTL_MS = 300000;
const NEGATIVE_TTL_CAP_MS = 60000;
const CACHE_MAX_DOMAINS = 256;
const NOTE = "Identity verification binds the issuer account's home_domain to the domain's stellar.toml CURRENCIES listing. It is not a safety, legitimacy, solvency, or value label: a verified issuer can still freeze/claw back, and an issuer may control its own home_domain.";

/**
 * An UNKNOWN dynamic-verification result in the same shape
 * verifyIssuerIdentity returns, for callers that cannot even reach
 * the toml fetch (verification not requested, native/contract
 * asset, issuer account unreadable). Fail-closed by construction.
 */
export function unverifiedIssuerIdentity({ assetCode, assetIssuer,
    homeDomain = null, reason, explanation, checkedAt,
    homeDomainSource = "caller-supplied" } = {}) {
  const at = checkedAt || new Date().toISOString();
  return { status: "UNKNOWN", reason, explanation,
    assetCode: String(assetCode || "").trim(),
    assetIssuer: String(assetIssuer || "").trim() || null,
    homeDomain: normalizeHomeDomain(homeDomain), tomlUrl: null,
    matchedCurrency: null, listedIssuersForCode: [],
    regulatedAsset: null,
    confidence: "none", safetyLabel: null, note: NOTE, timestamp: at,
    provenance: { source: "issuer home_domain (no stellar.toml fetched)",
      method: "issuer account home_domain -> https://<domain>/.well-known/stellar.toml [[CURRENCIES]] code+issuer exact match",
      homeDomainSource, checkedAt: at, fetchedAt: null,
      expiresAt: null, cached: false, httpStatus: null } };
}

const defaultCache = new Map();
export function clearIssuerVerificationCache() { defaultCache.clear(); }
export function issuerVerificationCacheSize() { return defaultCache.size; }

// --- SEP-1 stellar.toml CURRENCIES parser (strict subset) ----------
// Dependency-free and fail-closed: this is not a general TOML
// parser. It understands table/array-table headers, key=value lines,
// basic/literal (incl. multiline) strings, arrays and inline tables
// as opaque values, and comments. Anything it cannot account for —
// garbage lines, duplicate keys/tables, unterminated strings or
// arrays, a CURRENCIES entry missing/invalid code or issuer — makes
// the whole document malformed, so a hostile or broken toml can
// never be half-read into a verification. Non-CURRENCIES content is
// validated only to that structural level; its values are ignored
// (except a top-level NETWORK_PASSPHRASE string, returned for the
// caller's network check).

// Join physical lines into logical lines: a line continues while a
// multiline string is open or array brackets are unbalanced.
// Brackets/quotes inside strings and comments do not count.
function logicalLines(text) {
  const out = [];
  let buf = null, multiline = null, depth = 0;
  for (const raw of text.split(/\r?\n/)) {
    buf = buf === null ? raw : `${buf}\n${raw}`;
    let i = 0;
    while (i < raw.length) {
      if (multiline) {
        const end = raw.indexOf(multiline, i);
        if (end === -1) { i = raw.length; break; }
        i = end + 3; multiline = null; continue;
      }
      const c = raw[i];
      if (c === "#") break; // comment to end of line
      if (raw.startsWith('"""', i) || raw.startsWith("'''", i)) {
        const delim = raw.slice(i, i + 3);
        const end = raw.indexOf(delim, i + 3);
        if (end === -1) { multiline = delim; i = raw.length; break; }
        i = end + 3; continue;
      }
      if (c === '"' || c === "'") {
        // Single-line string: skip to its close (escapes only in
        // basic strings). Unterminated is caught by value checks.
        i++;
        while (i < raw.length && raw[i] !== c) {
          if (c === '"' && raw[i] === "\\") i++;
          i++;
        }
        i++; continue;
      }
      if (c === "[") depth++;
      else if (c === "]") depth--;
      i++;
    }
    if (!multiline && depth <= 0) { out.push(buf); buf = null; depth = 0; }
  }
  if (buf !== null) out.push(buf);
  return { lines: out, unterminated: multiline !== null || depth > 0 };
}

const BASIC_ESCAPES = { b: "\b", t: "\t", n: "\n", f: "\f", r: "\r",
  '"': '"', "\\": "\\" };
// Parse a value that must be exactly one single-line string
// (basic or literal) plus optional comment. Returns null otherwise.
function parseStringValue(value) {
  const v = value.trim();
  let m = /^"((?:[^"\\\u0000-\u001f]|\\.)*)"\s*(?:#.*)?$/.exec(v);
  if (m) {
    let bad = false;
    const s = m[1].replace(/\\(u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|.)/g,
      (whole, esc) => {
        if (esc[0] === "u" || esc[0] === "U") {
          const cp = parseInt(esc.slice(1), 16);
          if (cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
            bad = true; return "";
          }
          return String.fromCodePoint(cp);
        }
        if (!(esc in BASIC_ESCAPES)) { bad = true; return ""; }
        return BASIC_ESCAPES[esc];
      });
    return bad ? null : s;
  }
  m = /^'([^'\u0000-\u001f]*)'\s*(?:#.*)?$/.exec(v);
  return m ? m[1] : null;
}
// Structural check for values we do not interpret: a string, array,
// inline table, or single scalar token (number/bool/datetime),
// each optionally followed by a comment. Anything else is garbage
// a real TOML parser would reject.
function isPlausibleValue(value) {
  const v = value.trim();
  if (!v) return false;
  if (v.startsWith('"""') || v.startsWith("'''")) {
    const delim = v.slice(0, 3);
    const end = v.indexOf(delim, 3);
    return end !== -1 && /^\s*(?:#.*)?$/.test(v.slice(end + 3));
  }
  if (v[0] === '"' || v[0] === "'") return parseStringValue(v) !== null;
  if (v[0] === "[" || v[0] === "{") {
    const end = v.lastIndexOf(v[0] === "[" ? "]" : "}");
    return end > 0 && /^\s*(?:#.*)?$/.test(v.slice(end + 1));
  }
  return /^[^\s#[\]{}"',=]+$/.test(v.split("#")[0].trimEnd());
}

const HEADER_RE =
  /^(\[\[|\[)\s*([A-Za-z0-9_-]+(?:\s*\.\s*[A-Za-z0-9_-]+)*)\s*(\]\]|\])\s*(?:#.*)?$/;
const KEY_RE =
  /^([A-Za-z0-9_-]{1,64}(?:\s*\.\s*[A-Za-z0-9_-]{1,64}){0,8}|"[^"]{0,128}"|'[^']{0,128}')$/;
const ASSET_CODE_RE = /^[A-Za-z0-9]{1,12}$/;
const ISSUER_RE = /^G[A-Z2-7]{55}$/;

// SEP-8 regulated-asset fields inside [[CURRENCIES]] (SEP-1):
// regulated (bool; missing = false), approval_server (URL of the
// SEP-8 approval service), approval_criteria (human-readable
// string). Uppercase spellings are accepted as aliases (some
// issuers publish REGULATED/APPROVAL_SERVER/APPROVAL_CRITERIA);
// giving both spellings of one field is a duplicate. Wrong types
// (e.g. regulated = "true" as a string) make the document
// malformed: half-reading a regulated claim as "not regulated"
// would be exactly the fail-open this parser exists to prevent.
const SEP8_KEY_ALIASES = { regulated: "regulated", REGULATED: "regulated",
  approval_server: "approvalServer", APPROVAL_SERVER: "approvalServer",
  approval_criteria: "approvalCriteria",
  APPROVAL_CRITERIA: "approvalCriteria" };

/**
 * Parse the [[CURRENCIES]] entries (and a legacy single
 * [CURRENCIES] table) out of a stellar.toml document.
 * Returns { ok, currencies: [{code, issuer, regulated?,
 * approvalServer?, approvalCriteria?}], networkPassphrase,
 * problems }. SEP-8 fields are present only when the toml states
 * them. ok:false means malformed: callers must treat the
 * document as UNKNOWN, never as a mismatch.
 */
export function parseStellarTomlCurrencies(text) {
  const problems = [];
  const currencies = [];
  let networkPassphrase = null;
  if (typeof text !== "string" || text.includes("\u0000"))
    return { ok: false, currencies, networkPassphrase,
      problems: ["stellar.toml is not text"] };
  const { lines, unterminated } =
    logicalLines(text.replace(/^\uFEFF/, ""));
  if (unterminated)
    problems.push("unterminated multiline string or array");
  let section = "top"; // top | currencies | other
  let entry = null;
  let seenKeys = new Set();
  const seenSingleTables = new Set();
  const finishEntry = () => {
    if (!entry) return;
    if (!entry.code || !entry.issuer)
      problems.push("CURRENCIES entry missing code or issuer");
    else if (!ASSET_CODE_RE.test(entry.code))
      problems.push(`CURRENCIES entry has invalid asset code "${entry.code}"`);
    else if (!ISSUER_RE.test(entry.issuer))
      problems.push(`CURRENCIES entry ${entry.code} has invalid issuer`);
    else {
      const currency = { code: entry.code, issuer: entry.issuer };
      for (const field of ["regulated", "approvalServer",
        "approvalCriteria"])
        if (entry[field] !== undefined) currency[field] = entry[field];
      currencies.push(currency);
    }
    entry = null;
  };
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("[")) {
      const h = HEADER_RE.exec(line);
      if (!h || (h[1] === "[[") !== (h[3] === "]]")) {
        problems.push(`malformed table header: ${line.slice(0, 80)}`);
        continue;
      }
      finishEntry();
      seenKeys = new Set();
      const name = h[2].replace(/\s+/g, "");
      if (name === "CURRENCIES") {
        if (h[1] === "[" ) {
          if (seenSingleTables.has(name))
            problems.push("duplicate [CURRENCIES] table");
          seenSingleTables.add(name);
        }
        section = "currencies";
        entry = {};
      } else {
        if (h[1] === "[") {
          if (seenSingleTables.has(name))
            problems.push(`duplicate [${name}] table`);
          seenSingleTables.add(name);
        }
        section = "other";
      }
      continue;
    }
    const eq = line.indexOf("=");
    const rawKey = eq > 0 ? line.slice(0, eq).trim() : "";
    const value = eq > 0 ? line.slice(eq + 1).trim() : "";
    if (!KEY_RE.test(rawKey) || !value) {
      problems.push(`unparseable line: ${line.slice(0, 80)}`);
      continue;
    }
    const key = rawKey.replace(/^["']|["']$/g, "").replace(/\s+/g, "");
    // SEP-8 aliases canonicalize for duplicate detection, so
    // regulated + REGULATED in one entry is a duplicate, not a
    // last-one-wins override.
    const sep8Field = section === "currencies"
      ? SEP8_KEY_ALIASES[key] : undefined;
    const seenKey = sep8Field ? `sep8:${sep8Field}` : key;
    if (seenKeys.has(seenKey)) {
      problems.push(`duplicate key "${key}"`);
      continue;
    }
    seenKeys.add(seenKey);
    if (section === "currencies" && (key === "code" || key === "issuer")) {
      const s = parseStringValue(value);
      if (s === null || s === "")
        problems.push(`CURRENCIES ${key} is not a non-empty string`);
      else entry[key] = s;
    } else if (sep8Field === "regulated") {
      const m = /^(true|false)\s*(?:#.*)?$/.exec(value);
      if (!m)
        problems.push(`CURRENCIES regulated is not a boolean (true/false): ${value.slice(0, 40)}`);
      else entry.regulated = m[1] === "true";
    } else if (sep8Field) {
      const s = parseStringValue(value);
      if (s === null || s === "")
        problems.push(`CURRENCIES ${key} is not a non-empty string`);
      else entry[sep8Field] = s;
    } else if (section === "top" && key === "NETWORK_PASSPHRASE") {
      const s = parseStringValue(value);
      if (s === null)
        problems.push("NETWORK_PASSPHRASE is not a string");
      else networkPassphrase = s;
    } else if (!isPlausibleValue(value)) {
      problems.push(`malformed value for key "${key}"`);
    }
  }
  finishEntry();
  return { ok: problems.length === 0, currencies, networkPassphrase,
    problems };
}

/**
 * SEP-8 regulated-asset summary for one matched [[CURRENCIES]]
 * entry, or null when there is no matched entry (regulated status
 * unproven — never defaulted to "not regulated"). A matched entry
 * without a regulated field is explicitly not regulated (SEP-1:
 * missing = false). approvalServerValid is a shape check only
 * (https URL, no credentials/fragment): nothing is ever sent to
 * the approval server by this module, and a regulated asset with
 * a missing/invalid approval server is still regulated — the
 * approval path is just not usable as advertised.
 */
export function sep8RegulatedAssetInfo(currency, tomlUrl = null) {
  if (!currency || typeof currency !== "object") return null;
  const regulated = currency.regulated === true;
  const approvalServer = typeof currency.approvalServer === "string"
    && currency.approvalServer ? currency.approvalServer : null;
  let approvalServerValid = false;
  if (approvalServer) {
    try {
      const u = new URL(approvalServer);
      approvalServerValid = u.protocol === "https:" && !u.username &&
        !u.password && !u.hash;
    } catch { approvalServerValid = false; }
  }
  return { regulated, approvalRequired: regulated,
    approvalServer, approvalServerValid,
    approvalCriteria: typeof currency.approvalCriteria === "string"
      && currency.approvalCriteria ? currency.approvalCriteria : null,
    source: tomlUrl
      ? `SEP-1 stellar.toml [[CURRENCIES]] at ${tomlUrl}`
      : "SEP-1 stellar.toml [[CURRENCIES]]",
    note: "SEP-8: a regulated asset transaction must be approved by the issuer's approval server (POST <approval_server>/tx-approve) before submission; the server may approve, revise, reject, or require action. Gatecheck reads the stellar.toml advertisement only and sends nothing to the approval server." };
}

// --- Fetch (anti-SSRF, capped, deadline-bounded) -------------------

function normalizeHomeDomain(raw) {
  if (typeof raw !== "string") return null;
  const domain = raw.trim().toLowerCase().replace(/\.$/, "");
  return domain || null;
}

async function readBodyCapped(res, deadlineAt, now) {
  const declared = Number(res.headers?.get?.("content-length"));
  if (Number.isFinite(declared) && declared > STELLAR_TOML_MAX_BYTES)
    return { tooLarge: true };
  const withDeadline = (promise) => {
    let timer;
    return Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(
        new Error("stellar.toml fetch timed out"), { name: "AbortError" })),
        Math.max(0, deadlineAt - now()));
    })]).finally(() => clearTimeout(timer));
  };
  let bytes;
  const reader = res.body && typeof res.body.getReader === "function"
    ? res.body.getReader() : null;
  if (reader) {
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await withDeadline(reader.read());
      if (done) break;
      const chunk = value instanceof Uint8Array
        ? value : new TextEncoder().encode(String(value ?? ""));
      total += chunk.byteLength;
      if (total > STELLAR_TOML_MAX_BYTES) {
        try { await reader.cancel(); } catch { /* already closed */ }
        return { tooLarge: true };
      }
      chunks.push(chunk);
    }
    bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  } else if (typeof res.text === "function") {
    const text = await withDeadline(res.text());
    if (typeof text !== "string") return { notText: true };
    bytes = new TextEncoder().encode(text);
    if (bytes.byteLength > STELLAR_TOML_MAX_BYTES) return { tooLarge: true };
  } else return { notText: true };
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
  } catch { return { notText: true }; }
}

/**
 * Verify one classic asset's issuer against its home_domain
 * stellar.toml. Never throws for upstream/hostile input: every
 * failure is a returned UNKNOWN with a machine-readable reason.
 *
 * @param {{assetCode: string, assetIssuer: string,
 *          homeDomain: string|null}} input homeDomain should come
 *   from the issuer account record (on-chain); a caller-supplied
 *   domain proves only that the domain lists the asset.
 * @param {object} [opts] fetchFn, cache (Map), ttlMs, timeoutMs,
 *   now (clock fn returning ms), expectedNetworkPassphrase,
 *   homeDomainSource (provenance label).
 */
export async function verifyIssuerIdentity(input = {}, opts = {}) {
  const now = typeof opts.now === "function" ? opts.now : Date.now;
  const checkedAtMs = now();
  const checkedAt = new Date(checkedAtMs).toISOString();
  const code = String(input.assetCode || "").trim();
  const issuer = String(input.assetIssuer || "").trim();
  const homeDomain = normalizeHomeDomain(input.homeDomain);
  const base = { assetCode: code, assetIssuer: issuer || null,
    homeDomain, tomlUrl: null, matchedCurrency: null,
    listedIssuersForCode: [], regulatedAsset: null,
    safetyLabel: null, note: NOTE, timestamp: checkedAt };
  const provenance = (extra = {}) => ({
    source: base.tomlUrl
      ? `SEP-1 stellar.toml at ${base.tomlUrl}`
      : "issuer home_domain (no stellar.toml fetched)",
    method: "issuer account home_domain -> https://<domain>/.well-known/stellar.toml [[CURRENCIES]] code+issuer exact match",
    homeDomainSource: opts.homeDomainSource || "caller-supplied",
    checkedAt, fetchedAt: null, expiresAt: null, cached: false,
    httpStatus: null, ...extra });
  const unknown = (reason, explanation, provExtra) => ({
    ...base, status: "UNKNOWN", reason, explanation,
    confidence: "none", provenance: provenance(provExtra) });

  if (!code || !ASSET_CODE_RE.test(code))
    return unknown("invalid_asset_code",
      "Asset code is empty or not a valid classic asset code (1-12 alphanumeric); dynamic issuer verification does not apply.");
  if (!issuer || !ISSUER_RE.test(issuer))
    return unknown("invalid_issuer",
      "Issuer is not a classic G... account address; dynamic issuer verification does not apply (contract/native assets have no home_domain binding).");
  if (!homeDomain)
    return unknown("no_home_domain",
      "Issuer account sets no home_domain, so there is no stellar.toml metadata anchor to verify against.");
  // A home_domain is a bare DNS name. Anything carrying a scheme,
  // path, port, credentials, or whitespace is refused before fetch;
  // the shared SSRF validator then enforces a public DNS name.
  if (/[\s/:@\\?#[\]_]/.test(homeDomain) || homeDomain.includes(".."))
    return unknown("invalid_home_domain",
      `home_domain "${homeDomain}" is not a bare public DNS name; refusing to fetch.`);
  base.tomlUrl = `https://${homeDomain}/.well-known/stellar.toml`;
  const ssrf = validatePublicHttpsUrl(base.tomlUrl,
    { label: "stellar.toml url", allowedPorts: [443] });
  if (!ssrf.ok)
    return unknown("ssrf_refused",
      `Refusing to fetch stellar.toml: ${ssrf.problems.join("; ")}.`);

  const ttlRaw = Number(opts.ttlMs ?? ISSUER_VERIFICATION_DEFAULT_TTL_MS);
  const ttlMs = Number.isFinite(ttlRaw)
    ? Math.min(3600000, Math.max(0, Math.floor(ttlRaw)))
    : ISSUER_VERIFICATION_DEFAULT_TTL_MS;
  const cache = opts.cache instanceof Map ? opts.cache : defaultCache;

  // Evaluate a fetched/parsed document (fresh or cached) for this
  // asset. Network-passphrase disagreement is UNKNOWN, never a
  // mismatch: the listing is for another network.
  const evaluate = (doc, cached) => {
    const fetchedAt = new Date(doc.fetchedAtMs).toISOString();
    const expiresAt = new Date(doc.expiresAtMs).toISOString();
    const prov = { fetchedAt, expiresAt, cached,
      httpStatus: doc.httpStatus };
    if (doc.notFound)
      return unknown("toml_not_found",
        `No stellar.toml at ${base.tomlUrl} (HTTP 404); the domain makes no SEP-1 currency claim.`, prov);
    if (opts.expectedNetworkPassphrase && doc.networkPassphrase &&
        doc.networkPassphrase !== opts.expectedNetworkPassphrase)
      return unknown("network_mismatch",
        `stellar.toml at ${homeDomain} declares a different NETWORK_PASSPHRASE; its CURRENCIES listing is for another network and proves nothing here.`, prov);
    const forCode = doc.currencies.filter((c) => c.code === code);
    const matched = forCode.find((c) => c.issuer === issuer) || null;
    const listed = [...new Set(forCode.map((c) => c.issuer))];
    const result = { ...base,
      listedIssuersForCode: listed.slice(0, 20),
      listedIssuersTruncated: listed.length > 20,
      currenciesListed: doc.currencies.length,
      // SEP-8 summary only from a matched entry: a mismatch/unknown
      // proves nothing about regulated status (regulatedAsset null).
      regulatedAsset: sep8RegulatedAssetInfo(matched, base.tomlUrl),
      provenance: provenance(prov) };
    if (matched)
      return { ...result, status: "IDENTITY_VERIFIED",
        reason: "currency_match", matchedCurrency: matched,
        // Medium, not high: the binding is self-asserted by the
        // domain+issuer pair and says nothing about who the
        // operator really is.
        confidence: "medium",
        explanation: `${homeDomain} stellar.toml lists ${code}:${issuer}, matching the issuer account's home_domain. Identity binding verified; this is not a safety or legitimacy label.` };
    return { ...result, status: "IDENTITY_MISMATCH",
      reason: forCode.length ? "issuer_mismatch" : "code_not_listed",
      confidence: "medium",
      explanation: forCode.length
        ? `${homeDomain} stellar.toml lists ${code} under different issuer(s) (${listed.slice(0, 3).join(", ")}${listed.length > 3 ? ", …" : ""}), not ${issuer}. The domain does not claim this issuer for ${code}.`
        : `${homeDomain} stellar.toml lists no ${code} currency (${doc.currencies.length} currencies listed); the domain does not claim this asset.` };
  };

  const hit = cache.get(homeDomain);
  if (hit && hit.expiresAtMs > checkedAtMs) {
    cache.delete(homeDomain); cache.set(homeDomain, hit); // LRU touch
    return evaluate(hit, true);
  }
  if (hit) cache.delete(homeDomain);

  const timeoutRaw = Number(opts.timeoutMs ?? 5000);
  const timeoutMs = Number.isFinite(timeoutRaw)
    ? Math.min(15000, Math.max(100, Math.floor(timeoutRaw))) : 5000;
  const deadlineAt = now() + timeoutMs;
  const fetchFn = typeof opts.fetchFn === "function"
    ? opts.fetchFn : ((...a) => fetch(...a));
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let doc;
  try {
    const res = await Promise.race([
      Promise.resolve().then(() => fetchFn(base.tomlUrl, {
        signal: ctrl.signal, redirect: "error",
        headers: { accept: "text/plain" } })),
      new Promise((_, rej) => ctrl.signal.addEventListener("abort",
        () => rej(Object.assign(new Error("aborted"),
          { name: "AbortError" })), { once: true }))]);
    if (!res || typeof res.status !== "number")
      return unknown("fetch_failed",
        `stellar.toml fetch for ${homeDomain} returned no response.`);
    if (res.status >= 300 && res.status < 400)
      return unknown("redirect_refused",
        `stellar.toml at ${base.tomlUrl} answered HTTP ${res.status}; redirects are never followed (the target could be private space).`,
        { httpStatus: res.status });
    if (typeof res.url === "string" && res.url && res.url !== base.tomlUrl)
      return unknown("redirect_refused",
        `stellar.toml fetch was redirected to ${res.url}; redirects are refused.`,
        { httpStatus: res.status });
    if (res.status === 404) {
      try { await res.body?.cancel?.(); } catch { /* ignore */ }
      doc = { notFound: true, currencies: [], networkPassphrase: null,
        httpStatus: 404, fetchedAtMs: now(),
        expiresAtMs: now() + Math.min(ttlMs, NEGATIVE_TTL_CAP_MS) };
    } else if (!res.ok) {
      return unknown("http_error",
        `stellar.toml at ${base.tomlUrl} answered HTTP ${res.status}; identity is unverified, not mismatched.`,
        { httpStatus: res.status });
    } else {
      const body = await readBodyCapped(res, deadlineAt, now);
      if (body.tooLarge)
        return unknown("response_too_large",
          `stellar.toml at ${base.tomlUrl} exceeds the ${STELLAR_TOML_MAX_BYTES}-byte SEP-1 size cap; refusing to parse it.`,
          { httpStatus: res.status });
      if (body.notText)
        return unknown("toml_malformed",
          `stellar.toml at ${base.tomlUrl} is not valid UTF-8 text.`,
          { httpStatus: res.status });
      const parsed = parseStellarTomlCurrencies(body.text);
      if (!parsed.ok)
        return unknown("toml_malformed",
          `stellar.toml at ${base.tomlUrl} is malformed (${parsed.problems.slice(0, 3).join("; ")}); refusing to half-read it into an identity claim.`,
          { httpStatus: res.status });
      doc = { notFound: false, currencies: parsed.currencies,
        networkPassphrase: parsed.networkPassphrase,
        httpStatus: res.status, fetchedAtMs: now(),
        expiresAtMs: now() + ttlMs };
    }
  } catch (e) {
    const timedOut = e && e.name === "AbortError";
    return unknown(timedOut ? "timeout" : "fetch_failed",
      timedOut
        ? `stellar.toml fetch for ${homeDomain} timed out after ${timeoutMs} ms; identity is unverified.`
        : `stellar.toml fetch for ${homeDomain} failed (${String(e?.message || e).slice(0, 160)}); identity is unverified, not mismatched.`);
  } finally { clearTimeout(timer); }

  if (ttlMs > 0) {
    cache.set(homeDomain, doc);
    while (cache.size > CACHE_MAX_DOMAINS)
      cache.delete(cache.keys().next().value);
  }
  return evaluate(doc, false);
}
