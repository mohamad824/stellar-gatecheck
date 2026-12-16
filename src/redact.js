// Shared secret-redaction vocabulary (pure, dependency-free).
// One definition for core verdict inputs, guardian reports and
// observability logs so a shape redacted in one surface cannot leak
// through another. Surfaces keep their own semantics on top (core
// removes sensitive keys, guardian replaces values, observability
// also omits memos and masks addresses).
//
// Performance note: redaction runs per finding/input string on the
// batch hot path (profiled as the top CPU cost at 500-1000 rows).
// Every regex below is therefore gated by a cheap necessary-condition
// trigger check (substring/length) on the ORIGINAL text. That is
// semantics-preserving: each replacement inserts only "[REDACTED]"
// (plus the already-present "Bearer "/"Basic "/scheme prefix), so a
// later pattern can never be *created* by an earlier replacement —
// characters either side of a replaced secret never become adjacent,
// and the inserted text contains no keyword, "=", "://" or token
// prefix. If a pattern could match the intermediate text, its
// trigger was already present in the original. Differential tests
// pin the exact outputs (test/perf-wild.test.mjs).

export const REDACTED = "[REDACTED]";

const normKey = (k) => {
  const s = String(k);
  // Fast path: already normalized (the common field-name shape).
  return /^[a-z0-9]+$/.test(s) ? s : s.toLowerCase().replace(/[^a-z0-9]/g, "");
};
// Substring vocabulary on the normalized key: apiKey / api_key /
// API-KEY / x-api-key / accessToken / Authorization all match.
// "pin"/"otp"/"auth"/"session" are exact-or-suffix only, so ordinary
// fields like shipping/pinnedAddress/author stay visible.
const SECRET_KEY_RE =
  /(secret|password|passwd|privatekey|mnemonic|seedphrase|seed|passphrase|apikey|accesstoken|refreshtoken|idtoken|authtoken|token|authorization|bearer|credential|cookie|signingkey|sessionkey|authkey|clientsecret|webhooksecret)/;
const SECRET_KEY_EXACT = new Set(["auth", "pin", "otp", "totp",
  "session", "private"]);
// Field names repeat per row (destination/amount/...); memoize the
// pure classification in a bounded LRU so a hostile batch with many
// distinct keys cannot grow it without bound.
function boundedKeyMemo(fn) {
  const cache = new Map();
  return (key) => {
    const k = String(key);
    if (cache.has(k)) return cache.get(k); // FIFO eviction; pure fn
    const v = fn(k);
    cache.set(k, v);
    if (cache.size > 512) cache.delete(cache.keys().next().value);
    return v;
  };
}
export const isSecretFieldName = boundedKeyMemo((key) => {
  const n = normKey(key);
  return SECRET_KEY_RE.test(n) || SECRET_KEY_EXACT.has(n) ||
    n.endsWith("pin") && n.length <= 8 || n.endsWith("otp");
});
export const isMemoFieldName = boundedKeyMemo(
  (key) => normKey(key).includes("memo"));

export function isMnemonicPhrase(value) {
  const text = String(value).trim();
  // 12 words x >=3 letters + 11 separators is the shortest phrase.
  if (text.length < 47) return false;
  // Whole-string charset gate: a phrase is lowercase words separated
  // by whitespace only. Finding messages (capitals, digits,
  // punctuation) fail here at the first such character instead of
  // paying a split plus one regex per word.
  if (!/^[a-z]+(?:\s+[a-z]+)*$/.test(text)) return false;
  const words = text.split(/\s+/);
  return [12, 15, 18, 21, 24].includes(words.length) &&
    words.every((w) => w.length >= 3 && w.length <= 8);
}

const STELLAR_SECRET_RE = /\bS[A-Z2-7]{55}\b/g;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const BASIC_RE = /\bBasic\s+[A-Za-z0-9+/=]{8,}/gi;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
// scheme://user:password@host — keep scheme+host, drop userinfo.
const URL_USERINFO_RE = /\b([a-z][a-z0-9+.-]*:\/\/)[^\/\s@]+@/gi;
// ?api_key=...&token=... style query/form secrets.
const QUERY_SECRET_RE =
  /([?&#;\s](?:api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|auth[_-]?token|token|secret|password|passwd|credential|authorization|session|cookie|signature|sig)=)[^&\s#]+/gi;
// key=value / key: value assignments in free text.
const ASSIGNMENT_SECRET_RE =
  /\b(password|passwd|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|private[_-]?key|mnemonic|seed[_-]?phrase|passphrase|client[_-]?secret|webhook[_-]?secret)(\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;]+)/gi;
// Well-known provider token shapes.
const PROVIDER_TOKEN_RE =
  /\b(?:AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|sk-(?:ant-)?[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{35})\b/g;

// Necessary-condition triggers. `lower` is computed once per string
// and shared by the case-insensitive patterns.
const QUERY_TRIGGERS = ["api", "token", "secret", "password", "passwd",
  "credential", "authorization", "session", "cookie", "signature", "sig"];
const ASSIGNMENT_TRIGGERS = ["password", "passwd", "secret", "api",
  "token", "private", "mnemonic", "seed", "passphrase"];
const PROVIDER_TRIGGERS = ["AKIA", "ghp_", "gho_", "ghu_", "ghs_", "ghr_",
  "github_pat_", "xox", "sk-", "AIza"];
const anyIncludes = (haystack, needles) =>
  needles.some((n) => haystack.includes(n));

/** Redact every known secret shape inside a string. */
export function redactSecretString(s) {
  const text = String(s);
  if (isMnemonicPhrase(text)) return REDACTED;
  // Per-pattern minimum lengths gate the expensive shapes (stellar
  // secret 56, JWT 29, provider token >=15); short assignments like
  // "seed=x" still reach the assignment check below.
  let out = text;
  if (out.length >= 56 && out.includes("S"))
    out = out.replace(STELLAR_SECRET_RE, REDACTED);
  // The case-insensitive patterns all need a "b"/"B" (bearer/basic)
  // or a separator ("=" query/assignment, ":" assignment); without
  // any of those, skip the lowercase copy entirely. Addresses and
  // most finding text take this path.
  const hasEq = out.includes("="), hasColon = out.includes(":");
  if (hasEq || hasColon || out.includes("b") || out.includes("B")) {
    const lower = out.toLowerCase();
    if (lower.includes("bearer")) out = out.replace(BEARER_RE, `Bearer ${REDACTED}`);
    if (lower.includes("basic")) out = out.replace(BASIC_RE, `Basic ${REDACTED}`);
    if (out.length >= 29 && out.includes("eyJ"))
      out = out.replace(JWT_RE, REDACTED);
    if (out.includes("://") && out.includes("@"))
      out = out.replace(URL_USERINFO_RE, `$1${REDACTED}@`);
    if (hasEq && anyIncludes(lower, QUERY_TRIGGERS))
      out = out.replace(QUERY_SECRET_RE, `$1${REDACTED}`);
    if ((hasEq || hasColon) && anyIncludes(lower, ASSIGNMENT_TRIGGERS))
      out = out.replace(ASSIGNMENT_SECRET_RE, `$1$2${REDACTED}`);
  } else {
    if (out.length >= 29 && out.includes("eyJ"))
      out = out.replace(JWT_RE, REDACTED);
    if (out.includes("://") && out.includes("@"))
      out = out.replace(URL_USERINFO_RE, `$1${REDACTED}@`);
  }
  if (out.length >= 15 && anyIncludes(out, PROVIDER_TRIGGERS))
    out = out.replace(PROVIDER_TOKEN_RE, REDACTED);
  return out;
}
/** Secret-shaped substrings present in a string (for value scrubbing). */
export function secretSubstrings(s) {
  const text = String(s);
  // Shortest shape here is "Basic " + 8 = 14 chars (mnemonic >= 47).
  if (text.length < 14) return [];
  const out = [];
  const collect = (re) => {
    re.lastIndex = 0;
    for (const m of text.match(re) || []) out.push(m);
  };
  if (text.length >= 56 && text.includes("S")) collect(STELLAR_SECRET_RE);
  if (text.includes("b") || text.includes("B")) {
    const lower = text.toLowerCase();
    if (lower.includes("bearer")) collect(BEARER_RE);
    if (lower.includes("basic")) collect(BASIC_RE);
  }
  if (text.length >= 29 && text.includes("eyJ")) collect(JWT_RE);
  if (text.length >= 15 && anyIncludes(text, PROVIDER_TRIGGERS))
    collect(PROVIDER_TOKEN_RE);
  if (isMnemonicPhrase(text)) out.push(text.trim());
  return out;
}
