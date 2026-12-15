// Stellar Pre-Flight core: pure verdict logic + keyless Horizon client.
// Works in Node 20+ and the browser. No keys, no signing, no custody.

// Known-issuer registry. Verified 15 Dec 2026 against Horizon mainnet
// /assets: each issuer below is the dominant holder-count issuer for its
// code by orders of magnitude (e.g. USDC: 2,649,371 authorized accounts
// vs 3,562 for the next issuer among 584 issuers using the code).
// USDe and MGUSD are deliberately NOT registered: their top issuers by
// holder count show implausible supplies, so no issuer is asserted here.
export const KNOWN_ISSUERS = {
  USDC: { issuer: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN", name: "Circle USDC" },
  EURC: { issuer: "GDHU6WRG4IEQXM5NZ4BMPKOXHW76MZM4Y2IEMFDVXBSDP6SJY4ITNPP2", name: "Circle EURC" },
  PYUSD: { issuer: "GDQE7IXJ4HUHV6RQHIUPRJSEZE4DRS5WY577O2FY6YQ5LVWZ7JZTU2V5", name: "PayPal USD" },
  AQUA: { issuer: "GBNZILSTVQZ4R7IKQDGHYGY2QXL5QOFJYQMXPKWRRM5PAV7Y4M67AQUA", name: "Aquarius AQUA" },
  yXLM: { issuer: "GARDNV3Q7YGT4AKSDF25LT32YSCCW4EV22Y2TV3I2PU2MMXJTEDL5T55", name: "Ultra Stellar yXLM" },
  BENJI: { issuer: "GBHNGLLIE3KWGKCHIKMHJ5HVZHYIK7WTBE4QF5PLAKL4CJGSEU7HZIW5", name: "Franklin Templeton BENJI" },
  USDT0: { issuer: "GATISXX6BZ6NC7IKQBY37CJD4SOZL3CYZJWXEDG6JVIY4WBS6KXJHN6Q", name: "USDT0 (LayerZero OFT)" },
};

// Case-insensitive registry lookup. Stellar asset codes are case-sensitive,
// so "usdc" is a different asset from "USDC" even from the same issuer —
// but a code that differs from a known code only by case is exactly the
// look-alike shape an operator can fat-finger or an impersonator can issue.
// Returns { code (registry casing), issuer, name, exactCase } or null.
export function lookupKnownIssuer(registry, code) {
  if (!registry || !code) return null;
  if (Object.prototype.hasOwnProperty.call(registry, code))
    return { code, ...registry[code], exactCase: true };
  const lower = String(code).toLowerCase();
  for (const [knownCode, entry] of Object.entries(registry))
    if (knownCode.toLowerCase() === lower) return { code: knownCode, ...entry, exactCase: false };
  return null;
}

export const NETWORKS = {
  mainnet: "https://horizon.stellar.org",
  testnet: "https://horizon-testnet.stellar.org",
};

// --- StrKey validation (base32 + CRC16-XModem), no SDK needed ---
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function base32Decode(s) {
  let bits = 0, value = 0; const out = [];
  for (const ch of s) {
    const idx = B32.indexOf(ch);
    if (idx < 0) return null;
    value = (value << 5) | idx; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 0xff); bits -= 8; }
  }
  return Uint8Array.from(out);
}
function crc16(bytes) {
  let crc = 0;
  for (const b of bytes) {
    crc ^= b << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc;
}
export function validateAddress(addr) {
  if (typeof addr !== "string") return { ok: false, kind: null };
  const a = addr.trim();
  if (!/^[GM][A-Z2-7]+$/.test(a)) return { ok: false, kind: null };
  const raw = base32Decode(a);
  if (!raw || raw.length < 3) return { ok: false, kind: null };
  const payload = raw.slice(0, -2);
  const expected = raw[raw.length - 2] | (raw[raw.length - 1] << 8);
  if (crc16(payload) !== expected) return { ok: false, kind: null };
  if (a[0] === "G" && a.length === 56 && payload.length === 33 && payload[0] === 0x30) return { ok: true, kind: "account" };
  if (a[0] === "M" && a.length === 69 && payload.length === 41 && payload[0] === 0x60) return { ok: true, kind: "muxed" };
  return { ok: false, kind: null };
}
// Muxed address -> base G address (re-encode first 33 payload bytes).
export function muxedBaseAccount(addr) {
  const raw = base32Decode(addr.trim());
  if (!raw) return null;
  const body = new Uint8Array(33);
  body[0] = 0x30; body.set(raw.slice(1, 33), 1);
  const crc = crc16(body);
  const full = new Uint8Array(35);
  full.set(body); full[33] = crc & 0xff; full[34] = crc >> 8;
  let bits = 0, value = 0, out = "";
  for (const b of full) {
    value = (value << 8) | b; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function parseCsv(text) {
  const rows = []; let row = [], field = "", quoted = false;
  const s = String(text).replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  // European spreadsheet exports use ";" — detect from the header line.
  const firstLine = s.split("\n").find((l) => l.trim()) || "";
  const delim = firstLine.includes(";") && !firstLine.includes(",") ? ";" : ",";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === delim) { row.push(field); field = ""; }
    else if (c === "\n") { row.push(field); field = ""; if (row.some((x) => x.trim())) rows.push(row); row = []; }
    else field += c;
  }
  row.push(field); if (row.some((x) => x.trim())) rows.push(row);
  if (!rows.length) return [];
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const hasHeader = header.some((h) => ["destination", "address", "asset_code", "amount"].includes(h));
  const body = hasHeader ? rows.slice(1) : rows;
  // With a header, a missing column means "absent" (native XLM / empty),
  // never a positional guess — guessing once mapped amount into asset_code.
  // Without a header, columns are positional in the documented order.
  const idx = (names, dflt) => { const i = header.findIndex((h) => names.includes(h)); return i >= 0 ? i : (hasHeader ? -1 : dflt); };
  const di = idx(["destination", "address", "to"], 0), ci = idx(["asset_code", "code", "asset"], 1),
    ii = idx(["asset_issuer", "issuer"], 2), ai = idx(["amount"], 3), mi = idx(["memo"], 4),
    si = idx(["source", "sender", "from"], -1);
  const cell = (r, i) => (i >= 0 ? (r[i] || "") : "").trim();
  return body.map((r) => ({
    destination: cell(r, di),
    assetCode: cell(r, ci) || "XLM",
    assetIssuer: cell(r, ii),
    amount: cell(r, ai),
    memo: cell(r, mi),
    source: cell(r, si),
  }));
}

const num = (x) => { const n = Number(x); return Number.isFinite(n) ? n : NaN; };

// Exact decimal -> stroops (1e7) as BigInt. Float math once judged
// amount 0.2 against remaining 0.3-0.1 as op_line_full (0.19999...).
// Returns null for anything not a plain decimal with <=7 fraction digits.
export function toStroops(x) {
  const s = String(x ?? "").trim();
  const m = /^(\d+)(?:\.(\d{1,7}))?$/.exec(s) || /^\.(\d{1,7})$/.exec(s);
  if (!m) return null;
  const whole = m[2] !== undefined || s.includes(".") ? (m[1] && !s.startsWith(".") ? m[1] : "0") : m[1];
  const frac = (s.startsWith(".") ? m[1] : m[2] || "").padEnd(7, "0");
  return BigInt(whole) * 10000000n + BigInt(frac || "0");
}
const MAX_STROOPS = 9223372036854775807n; // int64
export const fmtStroops = (v) => {
  const neg = v < 0n; const a = neg ? -v : v;
  return `${neg ? "-" : ""}${a / 10000000n}.${String(a % 10000000n).padStart(7, "0")}`;
};

export function evaluatePayment(input, ctx) {
  // ctx: { account|null, issuerAccount|null, baseReserve, network, checkedAt, registry }
  const checkedAt = ctx.checkedAt || new Date().toISOString();
  const registry = ctx.registry || KNOWN_ISSUERS;
  const findings = [];
  const add = (severity, code, message, fix, source) =>
    findings.push({ severity, code, message, fix, source, checkedAt });
  const dest = (input.destination || "").trim();
  const issuer = (input.assetIssuer || "").trim();
  // Empty code + issuer is ambiguous (not native XLM); empty code alone is XLM.
  const code = input.assetCode == null || (String(input.assetCode).trim() === "" && !issuer) ? "XLM" : String(input.assetCode).trim();
  const amountStroops = toStroops(input.amount);
  const amount = amountStroops === null ? NaN : Number(amountStroops) / 1e7;
  const memo = (input.memo || "").trim();
  const native = code === "XLM" && !issuer;
  const v = validateAddress(dest);

  if (!v.ok) add("fail", "invalid_destination", `Destination "${dest}" is not a valid Stellar G/M address (checksum failed).`, "Fix the address; a single wrong character fails the checksum.", "local StrKey validation");
  if (amountStroops === null || amountStroops <= 0n || amountStroops > MAX_STROOPS) add("fail", "invalid_amount", `Amount "${input.amount}" is not a plain positive decimal with at most 7 fraction digits within int64 stroops.`, "Use a plain decimal amount, e.g. 25.50 — no exponent, sign, or thousands separators.", "local validation");
  if (!native && !/^[A-Za-z0-9]{1,12}$/.test(code)) add("fail", "invalid_asset_code", `Asset code "${code}" is not 1-12 alphanumeric characters.`, "Use the exact asset code as issued; codes are case-sensitive.", "local validation");
  if (!native && validateAddress(issuer).kind !== "account") add("fail", "invalid_issuer", `Asset issuer "${issuer}" is not a valid G address.`, "Provide the full issuer G address; the code alone does not identify an asset.", "local StrKey validation");
  if (input.source && validateAddress(String(input.source).trim()).kind !== "account") add("fail", "invalid_source", `Source "${input.source}" is not a valid G address.`, "Provide the sender account G address, or omit source for recipient-only checks.", "local StrKey validation");
  if (memo && new TextEncoder().encode(memo).length > 28) add("fail", "invalid_memo", "Text memo exceeds 28 bytes; the transaction cannot be built with it.", "Shorten the memo to 28 bytes or use a muxed destination / memo id agreed with the receiver.", "local validation (MEMO_TEXT limit)");
  if (v.kind === "muxed") {
    add("info", "muxed_destination", "Muxed (M) destination: the embedded id identifies the recipient at a pooled account.", "Do not also add a memo unless the receiver asks for one.", "local StrKey decode");
    if (memo) add("risk", "muxed_plus_memo", "Both a muxed id and a memo are set; some receivers ignore one of them.", "Confirm with the receiver which identifier they reconcile on.", "SEP-29 / muxed account semantics");
  }
  if (findings.some((f) => f.severity === "fail")) return verdict(findings, input, checkedAt);

  const acct = ctx.account;
  if (!acct) {
    add("fail", "op_no_destination", "Destination account does not exist on-chain; a payment operation to it fails with op_no_destination.", native ? "Fund/create the account first (minimum 1 XLM), or send a claimable balance." : "Ask the receiver to create and fund the account and open a trustline, or send a claimable balance.", `Horizon ${ctx.network} GET /accounts/${v.kind === "muxed" ? muxedBaseAccount(dest) : dest} -> 404`);
    return verdict(findings, input, checkedAt);
  }

  // Memo-required (SEP-29)
  const memoReq = acct.data && acct.data["config.memo_required"];
  let memoRequired = false;
  if (memoReq) { try { memoRequired = atob(memoReq) === "1"; } catch { memoRequired = false; } }
  if (memoRequired && !memo && v.kind !== "muxed") {
    add("fail", "memo_required_missing", "Destination sets config.memo_required (SEP-29) but no memo is provided; funds would arrive uncredited at a pooled account.", "Add the exact memo the receiver issued, or use their muxed address.", `Horizon ${ctx.network} account data config.memo_required`);
  } else if (memoRequired) {
    add("info", "memo_required_satisfied", "Destination requires a memo and one is provided (content correctness cannot be proven on-chain).", "Double-check the memo value against the receiver's instructions.", `Horizon ${ctx.network} account data config.memo_required`);
  }

  if (native) {
    const bal = acct.balances.find((b) => b.asset_type === "native");
    const minBal = (2 + (acct.subentry_count || 0) + (acct.num_sponsoring || 0) - (acct.num_sponsored || 0)) * (ctx.baseReserve || 0.5);
    add("info", "native_payment", `Native XLM payment; destination balance ${bal ? bal.balance : "?"} XLM, minimum reserve ${minBal.toFixed(7)} XLM.`, "No trustline needed for XLM.", `Horizon ${ctx.network} account balances`);
    if (bal && num(bal.balance) < minBal) add("info", "destination_below_min_reserve", "Destination balance is below its minimum reserve; receiving still succeeds, but the account cannot send or add subentries until topped up.", "Consider topping up above the minimum reserve.", `Horizon ${ctx.network} account balances/subentries`);
  } else {
    const tl = acct.balances.find((b) => b.asset_code === code && b.asset_issuer === issuer);
    if (!tl) {
      add("fail", "op_no_trust", `Destination has no trustline for ${code}:${issuer.slice(0, 8)}…${issuer.slice(-4)}; the payment fails with op_no_trust.`, `Ask the receiver to open a trustline for ${code} from this exact issuer, or send a claimable balance.`, `Horizon ${ctx.network} account balances`);
    } else {
      if (tl.is_authorized === false) {
        add("fail", "op_not_authorized", `Trustline for ${code} exists but is not authorized by the issuer; the payment fails.`, "The issuer must authorize this trustline first (auth_required asset).", `Horizon ${ctx.network} trustline is_authorized=false`);
      }
      const remaining = (toStroops(tl.limit) ?? 0n) - (toStroops(tl.balance) ?? 0n) - (toStroops(tl.buying_liabilities || "0") ?? 0n);
      if (amountStroops !== null && amountStroops > remaining) {
        add("fail", "op_line_full", `Amount ${fmtStroops(amountStroops)} exceeds remaining trustline capacity ${fmtStroops(remaining)} ${code} (limit ${tl.limit}, balance ${tl.balance}); the payment fails with op_line_full.`, "Ask the receiver to raise the trustline limit, or split/reduce the payment.", `Horizon ${ctx.network} trustline limit/balance`);
      } else {
        add("info", "trustline_ok", `Trustline present and authorized; remaining capacity ${fmtStroops(remaining)} ${code}.`, "None.", `Horizon ${ctx.network} account balances`);
      }
    }
    // Look-alike native: an issued asset named XLM is not native XLM.
    if (code.toUpperCase() === "XLM") {
      add("risk", "lookalike_native", `${code} with issuer ${issuer.slice(0, 8)}…${issuer.slice(-4)} is NOT native XLM: native XLM has no issuer. The payment would succeed but deliver an issued look-alike asset, not XLM.`, "Remove the issuer to pay native XLM, or confirm this issued asset with the receiver out-of-band.", "Stellar native asset semantics (code XLM + issuer = issued asset)");
    }
    // Look-alike + issuer flags. Registry lookup is case-insensitive so a
    // lowercase "usdc" from a fake issuer cannot slip past the USDC entry;
    // the casing difference itself is flagged because codes are
    // case-sensitive ("usdc" != "USDC" even from the known issuer).
    const known = lookupKnownIssuer(registry, code);
    if (known && !known.exactCase) {
      add("risk", "asset_code_casing", `Asset code "${code}" differs only by case from the known code "${known.code}" (${known.name}). Stellar asset codes are case-sensitive, so ${code}:${issuer.slice(0, 8)}…${issuer.slice(-4)} is a different asset from ${known.code}:${known.issuer.slice(0, 8)}…${known.issuer.slice(-4)}.`, `Use the exact code "${known.code}" with the known ${known.name} issuer, or confirm this differently-cased asset with the receiver out-of-band.`, "known-issuer registry (case-insensitive code match)");
    }
    if (known && known.issuer !== issuer) {
      add("risk", "lookalike_issuer", `${code} from issuer ${issuer.slice(0, 8)}…${issuer.slice(-4)} is NOT ${known.name} (known issuer ${known.issuer.slice(0, 8)}…${known.issuer.slice(-4)}). Anyone can issue an asset with this code; the payment would succeed but deliver a different asset.`, `Use the known ${known.name} issuer${known.exactCase ? "" : ` with the exact code "${known.code}"`}, or confirm this issuer with the receiver out-of-band.`, "known-issuer registry (Horizon /assets holder dominance, 15 Dec 2026)");
    } else if (known && known.exactCase) {
      add("info", "known_issuer", `Issuer matches the known ${known.name} issuer.`, "None.", "known-issuer registry");
    }
    if ("issuerAccount" in ctx && ctx.issuerAccount === null) {
      add("fail", "issuer_not_found", `Issuer account ${issuer.slice(0, 8)}…${issuer.slice(-4)} does not exist on ${ctx.network}; this asset cannot have trustlines or be received.`, "Check the issuer address and network — testnet issuers do not exist on mainnet and vice versa.", `Horizon ${ctx.network} GET /accounts/${issuer} -> 404`);
    }
    if (ctx.issuerFlagsUnavailable) {
      add("risk", "issuer_flags_unavailable", "Issuer account could not be read, so freeze/clawback flags are unverified for this verdict.", "Retry before sending; do not treat this GO/RISKY as flag-checked.", `Horizon ${ctx.network} issuer fetch failed`);
    }
    const flags = ctx.issuerAccount && ctx.issuerAccount.flags;
    if (flags) {
      const tlClawback = tl && tl.is_clawback_enabled;
      if (flags.auth_clawback_enabled && tlClawback !== false) add("risk", "issuer_clawback", "Issuer has clawback enabled and this trustline is clawback-enabled: the issuer can take back the balance.", "Accept only if you trust this issuer's clawback policy.", `Horizon ${ctx.network} issuer flags + trustline is_clawback_enabled`);
      else if (flags.auth_clawback_enabled) add("info", "issuer_clawback_not_on_trustline", "Issuer enabled clawback, but this trustline predates it and is not clawback-enabled.", "None for this trustline; new trustlines would be clawback-enabled.", `Horizon ${ctx.network} trustline is_clawback_enabled=false`);
      if (flags.auth_revocable) add("info", "issuer_revocable", "Issuer can freeze (revoke authorization of) holder trustlines.", "Standard for regulated stablecoins; note it in your risk register.", `Horizon ${ctx.network} issuer flags`);
      if (flags.auth_required) add("info", "issuer_auth_required", "Issuer requires authorization for each holder trustline.", "New receivers must be authorized before they can receive.", `Horizon ${ctx.network} issuer flags`);
    }
  }
  evaluateSender(input, ctx, add, native, code, issuer, amountStroops);
  return verdict(findings, input, checkedAt);
}

// Sender-side readiness (optional): only evaluated when input.source is set
// and ctx carries sourceAccount (object), null (404), or sourceUnavailable.
// Predicts op_underfunded / op_src_no_trust / op_src_not_authorized and the
// native fee+reserve headroom, using exact stroop arithmetic.
function evaluateSender(input, ctx, add, native, code, issuer, amountStroops) {
  const source = (input.source || "").trim();
  if (!source) return;
  if (validateAddress(source).kind !== "account") {
    add("fail", "invalid_source", `Source "${source}" is not a valid G address.`, "Provide the sender account G address, or omit source for recipient-only checks.", "local StrKey validation");
    return;
  }
  if (ctx.sourceUnavailable) {
    add("risk", "source_unavailable", "Sender account could not be read, so sender readiness is unverified for this verdict.", "Retry before sending; do not treat this as sender-checked.", `Horizon ${ctx.network} source fetch failed`);
    return;
  }
  if (!("sourceAccount" in ctx)) return;
  const src = ctx.sourceAccount;
  if (!src) {
    add("fail", "source_not_found", "Sender account does not exist on-chain; it cannot fund any payment.", "Fund/create the sender account first, or check the network.", `Horizon ${ctx.network} GET /accounts/${source} -> 404`);
    return;
  }
  const feeStroops = ctx.feeStroops != null ? BigInt(ctx.feeStroops) : 100n; // base fee fallback
  const nativeBal = src.balances.find((b) => b.asset_type === "native");
  const nativeStroops = nativeBal ? (toStroops(nativeBal.balance) ?? 0n) : 0n;
  const reserveStroops = BigInt(Math.round((2 + (src.subentry_count || 0) + (src.num_sponsoring || 0) - (src.num_sponsored || 0)) * (ctx.baseReserve || 0.5) * 1e7));
  const sellingNative = nativeBal ? (toStroops(nativeBal.selling_liabilities || "0") ?? 0n) : 0n;
  const spendableNative = nativeStroops - reserveStroops - sellingNative;
  if (native) {
    if (amountStroops !== null && amountStroops + feeStroops > spendableNative) {
      add("fail", "op_underfunded", `Sender spendable XLM ${fmtStroops(spendableNative)} (balance ${fmtStroops(nativeStroops)} - reserve ${fmtStroops(reserveStroops)} - selling liabilities) does not cover amount + fee ${fmtStroops(amountStroops + feeStroops)}; the payment fails with op_underfunded.`, "Top up the sender, reduce the amount, or free subentries/reserve.", `Horizon ${ctx.network} source balances/subentries + fee estimate`);
    } else {
      add("info", "sender_funded", `Sender spendable XLM ${fmtStroops(spendableNative)} covers amount + estimated fee ${fmtStroops(feeStroops)} XLM.`, "None.", `Horizon ${ctx.network} source balances + fee estimate`);
    }
    return;
  }
  const tl = src.balances.find((b) => b.asset_code === code && b.asset_issuer === issuer);
  if (!tl) {
    add("fail", "op_src_no_trust", `Sender has no trustline for ${code}:${issuer.slice(0, 8)}…${issuer.slice(-4)}; it holds none of this asset and the payment fails with op_src_no_trust.`, "Fund the sender with this exact asset first.", `Horizon ${ctx.network} source balances`);
  } else if (tl.is_authorized === false) {
    add("fail", "op_src_not_authorized", `Sender trustline for ${code} is not authorized by the issuer; the payment fails with op_src_not_authorized.`, "The issuer must authorize the sender trustline first.", `Horizon ${ctx.network} source trustline is_authorized=false`);
  } else {
    const spendable = (toStroops(tl.balance) ?? 0n) - (toStroops(tl.selling_liabilities || "0") ?? 0n);
    if (amountStroops !== null && amountStroops > spendable) {
      add("fail", "op_underfunded", `Sender spendable ${code} ${fmtStroops(spendable)} (balance ${tl.balance} - selling liabilities ${tl.selling_liabilities || "0"}) is below amount ${fmtStroops(amountStroops)}; the payment fails with op_underfunded.`, "Top up the sender with this asset or reduce the amount.", `Horizon ${ctx.network} source trustline balance/liabilities`);
    } else {
      add("info", "sender_funded", `Sender spendable ${code} ${fmtStroops(spendable)} covers the amount.`, "None.", `Horizon ${ctx.network} source trustline balance`);
    }
  }
  if (spendableNative < feeStroops) {
    add("fail", "sender_fee_underfunded", `Sender spendable XLM ${fmtStroops(spendableNative)} does not cover the estimated network fee ${fmtStroops(feeStroops)} XLM above its minimum reserve.`, "Top up sender XLM for fees/reserve.", `Horizon ${ctx.network} source native balance/reserve + fee estimate`);
  }
}

function verdict(findings, input, checkedAt) {
  const status = findings.some((f) => f.severity === "fail") ? "WILL_FAIL"
    : findings.some((f) => f.severity === "risk") ? "RISKY" : "GO";
  return { status, input, findings, checkedAt };
}

export class HorizonClient {
  constructor(network = "mainnet", fetchFn = (...a) => fetch(...a), opts = {}) {
    if (!NETWORKS[network] && !/^https:\/\//.test(network)) throw new Error(`unknown network "${network}" (use mainnet or testnet)`);
    this.network = network;
    this.base = NETWORKS[network] || network;
    this.fetchFn = fetchFn;
    this.timeoutMs = opts.timeoutMs || 10000;
    this.cache = new Map();
  }
  async get(path) {
    if (this.cache.has(path)) return this.cache.get(path);
    const p = (async () => {
      let lastErr;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const ctrl = new AbortController();
          const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
          let res;
          try { res = await this.fetchFn(this.base + path, { signal: ctrl.signal }); }
          finally { clearTimeout(timer); }
          if (res.status === 404) return null;
          if (res.status === 429 || res.status >= 500) { lastErr = new Error(`Horizon ${res.status} for ${path}`); }
          else if (!res.ok) throw new Error(`Horizon ${res.status} for ${path}`);
          else return await res.json();
        } catch (e) {
          if (/^Horizon 4/.test(e.message)) throw e;
          lastErr = e.name === "AbortError" ? new Error(`Horizon timeout after ${this.timeoutMs}ms for ${path}`) : e;
        }
        if (attempt < 2) await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
      }
      throw lastErr || new Error(`Horizon unavailable for ${path} after retries`);
    })();
    this.cache.set(path, p);
    // A failed fetch must not poison the cache: later checks retry fresh.
    p.catch(() => { if (this.cache.get(path) === p) this.cache.delete(path); });
    return p;
  }
  account(id) { return this.get(`/accounts/${id}`); }
  async latestLedger() {
    const d = await this.get("/ledgers?order=desc&limit=1");
    const rec = d && d._embedded && d._embedded.records[0];
    return rec ? { sequence: rec.sequence, closedAt: rec.closed_at, baseReserveInStroops: rec.base_reserve_in_stroops } : null;
  }
  async baseReserve() {
    const l = await this.latestLedger();
    return l ? l.baseReserveInStroops / 1e7 : 0.5;
  }
  async feeStats() { return this.get("/fee_stats"); }
  // Fee estimate from Horizon fee_stats: mode + p90 of fees actually charged
  // in recent ledgers (stroops). Cached per client like every GET.
  async feeEstimate() {
    const d = await this.feeStats();
    const fc = d && d.fee_charged;
    if (!fc) return null;
    const mode = Number(fc.mode), p90 = Number(fc.p90);
    if (!Number.isFinite(mode) || !Number.isFinite(p90)) return null;
    return { modeStroops: mode, p90Stroops: p90, modeXlm: fmtStroops(BigInt(mode)), p90Xlm: fmtStroops(BigInt(p90)), source: `Horizon ${this.network} GET /fee_stats fee_charged` };
  }
}

const LOCAL_FAIL = new Set(["invalid_destination", "invalid_amount", "invalid_asset_code", "invalid_issuer", "invalid_memo", "invalid_source"]);

// Accuracy/transparency provenance attached to EVERY verdict on every
// surface (web/CLI/MCP/SDK all return this object): which ledger the data
// was read at, when, from where, and how long the verdict may be relied on.
// GO is a statement about ledger state at check time, never a guarantee:
// balances, trustlines, limits and flags can change before submission.
export const GO_NOT_A_GUARANTEE = "GO is not a guarantee of success: it describes ledger state at the checked ledger sequence. Balances, trustlines, limits, authorization and fees can change before the transaction is submitted; re-run pre-flight immediately before signing/sending.";
export function buildProvenance({ network, horizonBase, ledger, checkedAt, source }) {
  return {
    network, source: source || `Horizon ${network} (${horizonBase})`,
    ledgerSequence: ledger ? ledger.sequence : null,
    ledgerClosedAt: ledger ? ledger.closedAt : null,
    checkedAt,
    validity: {
      basis: ledger ? `ledger ${ledger.sequence} closed ${ledger.closedAt}` : "local validation only; no ledger read",
      recommendedRecheckAfterSeconds: 60,
      warning: GO_NOT_A_GUARANTEE,
    },
  };
}

export async function preflightOne(input, client, opts = {}) {
  const checkedAt = new Date().toISOString();
  // Locally invalid input is WILL_FAIL without touching the network, so an
  // offline Horizon can never turn a format error into a vague ERROR.
  const local = evaluatePayment(input, { account: null, baseReserve: 0.5, network: client.network, checkedAt, registry: opts.registry });
  if (local.findings.some((f) => LOCAL_FAIL.has(f.code))) {
    local.provenance = buildProvenance({ network: client.network, horizonBase: client.base, ledger: null, checkedAt, source: "local validation (no network read)" });
    local.receipt = await verdictReceipt(local, client.network);
    return local;
  }
  const v = validateAddress((input.destination || "").trim());
  const baseId = v.kind === "muxed" ? muxedBaseAccount(input.destination.trim()) : input.destination.trim();
  const issuerId = input.assetIssuer && validateAddress(input.assetIssuer.trim()).kind === "account" ? input.assetIssuer.trim() : null;
  let issuerFlagsUnavailable = false, sourceUnavailable = false;
  const sourceId = input.source && validateAddress(String(input.source).trim()).kind === "account" ? String(input.source).trim() : null;
  let account;
  try { account = await client.account(baseId); }
  catch (e) {
    // Persistent 429/5xx/timeout/network failure is an explicit ERROR
    // verdict, never a crash and never a silent GO (batch already did this;
    // single checks via CLI/MCP/web/SDK now match).
    const err = { status: "ERROR", input, checkedAt,
      provenance: buildProvenance({ network: client.network, horizonBase: client.base, ledger: null, checkedAt, source: "Horizon client (read failed; no ledger state obtained)" }),
      findings: [{ severity: "fail", code: "horizon_error", message: String(e.message || e), fix: "Retry; Horizon may be rate-limiting or unreachable. No verdict was reached.", source: "Horizon client", checkedAt }] };
    err.receipt = await verdictReceipt(err, client.network);
    return err;
  }
  const [issuerAccount, baseReserve, sourceAccount, fee, ledger] = await Promise.all([
    issuerId ? client.account(issuerId).catch(() => { issuerFlagsUnavailable = true; return undefined; }) : undefined,
    client.baseReserve().catch(() => 0.5),
    sourceId ? client.account(sourceId).catch(() => { sourceUnavailable = true; return undefined; }) : undefined,
    client.feeEstimate().catch(() => null),
    client.latestLedger().catch(() => null),
  ]);
  const result = evaluatePayment(input, { account, issuerAccount, issuerFlagsUnavailable, sourceAccount, sourceUnavailable, feeStroops: fee ? fee.p90Stroops : null, baseReserve, network: client.network, checkedAt, registry: opts.registry });
  if (opts.includeContext) result.context = { account, issuerAccount, sourceAccount, baseReserve, network: client.network };
  if (fee) result.feeEstimate = fee;
  result.provenance = buildProvenance({ network: client.network, horizonBase: client.base, ledger, checkedAt });
  result.receipt = await verdictReceipt(result, client.network);
  return result;
}

export async function preflightBatch(inputs, client, opts = {}) {
  const concurrency = opts.concurrency || 8;
  const results = new Array(inputs.length);
  let next = 0, done = 0;
  async function worker() {
    while (next < inputs.length) {
      const i = next++;
      try { results[i] = await preflightOne(inputs[i], client, { ...opts, includeContext: true }); }
      catch (e) {
        results[i] = { status: "ERROR", input: inputs[i], checkedAt: new Date().toISOString(),
          findings: [{ severity: "fail", code: "horizon_error", message: String(e.message || e), fix: "Retry; Horizon may be rate-limiting.", source: "Horizon client", checkedAt: new Date().toISOString() }] };
      }
      done++; if (opts.onProgress) opts.onProgress(done, inputs.length);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, inputs.length || 1) }, worker));
  aggregateBatchCapacity(results);
  flagDuplicatePayments(results);
  if (!opts.includeContext) for (const r of results) delete r.context;
  for (const r of results) if (r._aggregateChanged || r._batchChanged) { delete r._aggregateChanged; delete r._batchChanged; r.receipt = await verdictReceipt(r, client.network); }
  return results;
}


// Batch capacity aggregation: rows to the same destination+asset share one
// trustline capacity, and rows from the same sender+asset share one spendable
// balance. Individually-GO rows can jointly fail (4+4 into remaining 5).
// Rows are charged in order; rows that push the cumulative total over
// capacity get an aggregate finding and WILL_FAIL.
export function aggregateBatchCapacity(results) {
  const destGroups = new Map(), srcGroups = new Map();
  const key = (a, i) => `${a}|${i.assetCode || "XLM"}|${i.assetIssuer || ""}`;
  for (const r of results) {
    if (!r.context || r.status === "ERROR") continue;
    const i = r.input, amt = toStroops(i.amount);
    if (amt === null) continue;
    const native = (i.assetCode || "XLM") === "XLM" && !i.assetIssuer;
    if (!native && r.context.account) {
      const tl = r.context.account.balances.find((b) => b.asset_code === i.assetCode && b.asset_issuer === i.assetIssuer);
      if (tl) {
        const k = key(i.destination, i);
        if (!destGroups.has(k)) destGroups.set(k, { capacity: (toStroops(tl.limit) ?? 0n) - (toStroops(tl.balance) ?? 0n) - (toStroops(tl.buying_liabilities || "0") ?? 0n), used: 0n });
        const g = destGroups.get(k); g.used += amt;
        if (g.used > g.capacity && !r.findings.some((f) => f.code === "op_line_full")) {
          r.findings.push({ severity: "fail", code: "aggregate_op_line_full",
            message: `Batch rows to this destination total ${fmtStroops(g.used)} ${i.assetCode} so far, exceeding remaining trustline capacity ${fmtStroops(g.capacity)}; this row fails with op_line_full when the batch runs in order.`,
            fix: "Raise the trustline limit for the batch total, split across time, or reduce rows.",
            source: "batch capacity aggregation (shared trustline)", checkedAt: r.checkedAt });
          r.status = "WILL_FAIL"; r._aggregateChanged = true;
        }
      }
    }
    if (i.source && r.context.sourceAccount) {
      const src = r.context.sourceAccount;
      let spendable = null;
      if (native) {
        const bal = src.balances.find((b) => b.asset_type === "native");
        if (bal) spendable = (toStroops(bal.balance) ?? 0n) - BigInt(Math.round((2 + (src.subentry_count || 0) + (src.num_sponsoring || 0) - (src.num_sponsored || 0)) * (r.context.baseReserve || 0.5) * 1e7)) - (toStroops(bal.selling_liabilities || "0") ?? 0n);
      } else {
        const tl = src.balances.find((b) => b.asset_code === i.assetCode && b.asset_issuer === i.assetIssuer);
        if (tl) spendable = (toStroops(tl.balance) ?? 0n) - (toStroops(tl.selling_liabilities || "0") ?? 0n);
      }
      if (spendable !== null) {
        const k = key(i.source, i);
        if (!srcGroups.has(k)) srcGroups.set(k, { capacity: spendable, used: 0n });
        const g = srcGroups.get(k); g.used += amt;
        if (g.used > g.capacity && !r.findings.some((f) => f.code === "op_underfunded")) {
          r.findings.push({ severity: "fail", code: "aggregate_op_underfunded",
            message: `Batch rows from this sender total ${fmtStroops(g.used)} ${i.assetCode || "XLM"} so far, exceeding sender spendable ${fmtStroops(g.capacity)}; this row fails with op_underfunded when the batch runs in order.`,
            fix: "Top up the sender for the batch total or reduce rows.",
            source: "batch capacity aggregation (shared sender balance)", checkedAt: r.checkedAt });
          r.status = "WILL_FAIL"; r._aggregateChanged = true;
        }
      }
    }
  }
  return results;
}

// Exact-duplicate payments inside one batch: same source, destination,
// amount (compared in stroops, so "10" duplicates "10.0"), asset code +
// issuer, and memo. Stellar has no payment idempotency — both copies can
// succeed on-chain — so every repeat after the first is flagged RISKY
// (duplicate_payment). The first occurrence's verdict is never changed,
// and a repeat that already WILL_FAIL stays WILL_FAIL (the finding is
// added, the failure is not downgraded). Rows from a different source are
// not duplicates of each other. Unparseable amounts / ERROR rows are
// skipped: they already carry their own failure.
export function flagDuplicatePayments(results) {
  const seen = new Map();
  results.forEach((r, idx) => {
    if (!r || r.status === "ERROR" || !r.input) return;
    const i = r.input;
    const amt = toStroops(i.amount);
    if (amt === null || amt <= 0n) return;
    const issuer = (i.assetIssuer || "").trim();
    const rawCode = i.assetCode == null ? "" : String(i.assetCode).trim();
    const code = rawCode === "" && !issuer ? "XLM" : rawCode;
    const key = [
      (i.source || "").trim(), (i.destination || "").trim(), String(amt),
      code, issuer, (i.memo || "").trim(),
    ].join("|");
    if (!seen.has(key)) { seen.set(key, idx); return; }
    if (r.findings.some((f) => f.code === "duplicate_payment")) return;
    r.findings.push({ severity: "risk", code: "duplicate_payment",
      message: `Exact duplicate of batch row ${seen.get(key) + 1}: same source, destination, amount ${fmtStroops(amt)} ${code || "XLM"}, asset issuer and memo. Stellar has no payment idempotency, so both copies can succeed on-chain and the receiver is paid twice.`,
      fix: "Remove the duplicate row, or confirm with the receiver that two identical payments are intended (e.g. change the memo per instalment).",
      source: "batch duplicate detection (exact row match)", checkedAt: r.checkedAt });
    if (r.status === "GO") r.status = "RISKY";
    r._batchChanged = true;
  });
  return results;
}

export function summarize(results) {
  const s = { total: results.length, GO: 0, RISKY: 0, WILL_FAIL: 0, ERROR: 0 };
  for (const r of results) s[r.status] = (s[r.status] || 0) + 1;
  return s;
}

export function sep7PayLink(input) {
  const p = new URLSearchParams({ destination: input.destination, amount: String(input.amount) });
  if (input.assetCode && input.assetCode !== "XLM") { p.set("asset_code", input.assetCode); p.set("asset_issuer", input.assetIssuer || ""); }
  if (input.memo) { p.set("memo", input.memo); p.set("memo_type", "MEMO_TEXT"); }
  return `web+stellar:pay?${p.toString()}`;
}

// --- Verdict receipt: portable, tamper-evident record of a check ---
// Canonical JSON (sorted keys) of the verdict's substance, SHA-256 digest.
// An agent/ops team can log or attach the receipt and later prove exactly
// what was checked, when, on which network, and what the verdict was.
// It is evidence of the check, not a signature and not a payment guarantee.
export function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  return "{" + Object.keys(value).sort().map((k) => JSON.stringify(k) + ":" + canonicalJson(value[k])).join(",") + "}";
}
export async function sha256Hex(text) {
  const buf = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
export async function verdictReceipt(result, network) {
  const i = result.input || {};
  const body = {
    v: 1, network, checkedAt: result.checkedAt, status: result.status,
    payment: { destination: i.destination || "", amount: String(i.amount ?? ""), assetCode: i.assetCode || "XLM", assetIssuer: i.assetIssuer || "", memo: i.memo || "", source: i.source || "" },
    codes: result.findings.map((f) => f.code),
    ledgerSequence: result.provenance ? result.provenance.ledgerSequence : null,
    ledgerClosedAt: result.provenance ? result.provenance.ledgerClosedAt : null,
    source: result.provenance ? result.provenance.source : null,
  };
  return { ...body, digest: await sha256Hex(canonicalJson(body)) };
}
