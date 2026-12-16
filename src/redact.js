// Shared secret-redaction vocabulary (pure, dependency-free).
// One definition for core verdict inputs, guardian reports and
// observability logs so a shape redacted in one surface cannot leak
// through another. Surfaces keep their own semantics on top (core
// removes sensitive keys, guardian replaces values, observability
// also omits memos and masks addresses).

export const REDACTED = "[REDACTED]";

const normKey = (k) => String(k).toLowerCase().replace(/[^a-z0-9]/g, "");
// Substring vocabulary on the normalized key: apiKey / api_key /
// API-KEY / x-api-key / accessToken / Authorization all match.
// "pin"/"otp"/"auth"/"session" are exact-or-suffix only, so ordinary
// fields like shipping/pinnedAddress/author stay visible.
const SECRET_KEY_RE =
  /(secret|password|passwd|privatekey|mnemonic|seedphrase|seed|passphrase|apikey|accesstoken|refreshtoken|idtoken|authtoken|token|authorization|bearer|credential|cookie|signingkey|sessionkey|authkey|clientsecret|webhooksecret)/;
const SECRET_KEY_EXACT = new Set(["auth", "pin", "otp", "totp",
  "session", "private"]);
export function isSecretFieldName(key) {
  const n = normKey(key);
  return SECRET_KEY_RE.test(n) || SECRET_KEY_EXACT.has(n) ||
    n.endsWith("pin") && n.length <= 8 || n.endsWith("otp");
}
export function isMemoFieldName(key) {
  return normKey(key).includes("memo");
}

export function isMnemonicPhrase(value) {
  const words = String(value).trim().split(/\s+/);
  return [12, 15, 18, 21, 24].includes(words.length) &&
    words.every((w) => /^[a-z]{3,8}$/.test(w));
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

/** Redact every known secret shape inside a string. */
export function redactSecretString(s) {
  const text = String(s);
  if (isMnemonicPhrase(text)) return REDACTED;
  return text
    .replace(STELLAR_SECRET_RE, REDACTED)
    .replace(BEARER_RE, `Bearer ${REDACTED}`)
    .replace(BASIC_RE, `Basic ${REDACTED}`)
    .replace(JWT_RE, REDACTED)
    .replace(URL_USERINFO_RE, `$1${REDACTED}@`)
    .replace(QUERY_SECRET_RE, `$1${REDACTED}`)
    .replace(ASSIGNMENT_SECRET_RE, `$1$2${REDACTED}`)
    .replace(PROVIDER_TOKEN_RE, REDACTED);
}
/** Secret-shaped substrings present in a string (for value scrubbing). */
export function secretSubstrings(s) {
  const text = String(s);
  const out = [];
  for (const re of [STELLAR_SECRET_RE, BEARER_RE, BASIC_RE, JWT_RE,
      PROVIDER_TOKEN_RE]) {
    re.lastIndex = 0;
    for (const m of text.match(re) || []) out.push(m);
  }
  if (isMnemonicPhrase(text)) out.push(text.trim());
  return out;
}
