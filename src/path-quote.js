// Path payment quote (advisory repair option): Horizon path finding
// (/paths/strict-send, /paths/strict-receive via src/provider.js —
// the only place Horizon paths are built) turned into a labelled,
// expiring quote with an explicit slippage bound.
//
// Honesty rules, same as the rest of the product:
// - A quote is ADVISORY. Liquidity moves between ledgers; the quoted
//   path may fail, partially fill at the bound, or vanish before
//   signing. executionGuaranteed is always false and no safety label
//   is ever attached.
// - Fail-closed: no path, malformed path data, an unreadable/stale
//   ledger, a capability gap, or an invalid request all return
//   state UNKNOWN with a reason — never an invented route or amount.
// - The quote carries quotedAt + expiresAt (TTL, default 30s). An
//   expired quote must be re-quoted, not signed against; the repair
//   advisory option refuses expired/mismatched quotes.
// - A path payment does NOT create the destination trustline and
//   does not prove the source holds the source asset; both stay
//   explicit prerequisites. This module never signs or submits.
import { toStroops, fmtStroops, parseInputAmountStroops,
  canonicalInputAmount, validateAddress, muxedBaseAccount }
  from "./core.js";
import { asProvider, assessFreshness } from "./provider.js";

export const PATH_QUOTE_DEFAULT_TTL_SECONDS = 30;
export const PATH_QUOTE_DEFAULT_SLIPPAGE_BPS = 50;
const MAX_STROOPS = 9223372036854775807n; // int64
const MAX_PATH_HOPS = 5; // protocol cap on intermediate path assets

const NOTE = "Advisory quote only: Horizon path finding at the quoted ledger. " +
  "Liquidity can move before signing, so execution at the quoted amounts is " +
  "not guaranteed; the slippage bound is the worst case the signer accepts, " +
  "and the quote must be refreshed after expiresAt.";

// "XLM" | "native" | "CODE:ISSUER" | {code, issuer} |
// {assetCode, assetIssuer} -> {code, issuer, native} or null.
// Native is exactly XLM with no issuer; an issued asset coded XLM
// keeps its issuer and is a different asset.
export function parseAssetSpec(spec) {
  let code = "", issuer = "";
  if (typeof spec === "string") {
    const s = spec.trim();
    if (s === "native") return { code: "XLM", issuer: "", native: true };
    const i = s.indexOf(":");
    code = (i >= 0 ? s.slice(0, i) : s).trim();
    issuer = i >= 0 ? s.slice(i + 1).trim() : "";
  } else if (spec && typeof spec === "object" && !Array.isArray(spec)) {
    code = String(spec.code ?? spec.assetCode ?? "").trim();
    issuer = String(spec.issuer ?? spec.assetIssuer ?? "").trim();
  } else return null;
  if (!/^[A-Za-z0-9]{1,12}$/.test(code)) return null;
  if (!issuer) return code === "XLM" ? { code, issuer: "", native: true } : null;
  if (validateAddress(issuer).kind !== "account") return null;
  return { code, issuer, native: false };
}
const sameAsset = (a, b) => a && b && a.code === b.code && a.issuer === b.issuer;

// Slippage bound in stroops, exact BigInt math (never floats):
// strict-receive caps what the sender may spend (sendMax, rounded
// UP so the bound never understates the cap); strict-send floors
// what the recipient must receive (destMin, rounded DOWN).
export function slippageBoundStroops(amountStroops, slippageBps, mode) {
  const amt = BigInt(amountStroops), bps = BigInt(slippageBps);
  if (mode === "strict_receive")
    return (amt * (10000n + bps) + 9999n) / 10000n;
  return (amt * (10000n - bps)) / 10000n;
}

function toNowMs(now) {
  if (now instanceof Date) return now.getTime();
  if (typeof now === "number" && Number.isFinite(now)) return now;
  if (typeof now === "string" && Number.isFinite(Date.parse(now)))
    return Date.parse(now);
  return Date.now();
}

// Freshness of a quote object at `now`: FRESH only inside its TTL
// with a sane quotedAt; STALE after expiresAt; UNKNOWN for anything
// that is not a well-formed QUOTED quote (fail-closed).
export function assessPathQuoteFreshness(quote, now) {
  const nowMs = toNowMs(now);
  if (!quote || quote.state !== "QUOTED")
    return { state: "UNKNOWN", ageSeconds: null,
      reason: "not a QUOTED quote" };
  const quotedMs = Date.parse(quote.quotedAt || "");
  const expiresMs = Date.parse(quote.expiresAt || "");
  if (!Number.isFinite(quotedMs) || !Number.isFinite(expiresMs) ||
      expiresMs <= quotedMs)
    return { state: "UNKNOWN", ageSeconds: null,
      reason: "quote timestamps missing or inconsistent" };
  if (quotedMs > nowMs + 30000)
    return { state: "UNKNOWN", ageSeconds: null,
      reason: "quote quotedAt is in the future; clock/data inconsistent" };
  const ageSeconds = Math.max(0, Math.round((nowMs - quotedMs) / 1000));
  if (nowMs >= expiresMs)
    return { state: "STALE", ageSeconds, expiresAt: quote.expiresAt,
      reason: `quote expired at ${quote.expiresAt}; re-quote before signing` };
  return { state: "FRESH", ageSeconds, expiresAt: quote.expiresAt,
    reason: null };
}

function unknownQuote(reason, base, extra = {}) {
  return { state: "UNKNOWN", reason, advisory: true,
    executionGuaranteed: false, safetyLabel: null,
    mode: base.mode ?? null,
    sourceAccount: base.sourceAccount ?? null,
    destinationAccount: base.destinationAccount ?? null,
    sourceAsset: base.sourceAsset ?? null,
    destinationAsset: base.destinationAsset ?? null,
    sourceAmount: null, destinationAmount: null, bound: null,
    path: null, alternativesConsidered: 0, recordsReturned: null,
    quotedAt: base.quotedAt, expiresAt: null,
    ttlSeconds: base.ttlSeconds,
    freshness: { state: "UNKNOWN", ageSeconds: null, reason },
    provenance: base.provenance ?? null,
    note: NOTE, ...extra };
}

// One Horizon path record -> normalized, or null when malformed.
// Provider data is untrusted: bad asset types, code/type length
// mismatches, non-positive or >int64 amounts, and over-long paths
// are malformed, never coerced.
function parsePathRecord(rec) {
  if (!rec || typeof rec !== "object" || Array.isArray(rec)) return null;
  const assetOf = (type, code, issuer) => {
    if (type === "native")
      return !code && !issuer ? { code: "XLM", issuer: "", native: true } : null;
    if (type !== "credit_alphanum4" && type !== "credit_alphanum12")
      return null;
    const parsed = parseAssetSpec({ code, issuer });
    if (!parsed || parsed.native) return null;
    if ((type === "credit_alphanum4") !== (parsed.code.length <= 4))
      return null;
    return parsed;
  };
  const sourceAsset = assetOf(rec.source_asset_type,
    rec.source_asset_code, rec.source_asset_issuer);
  const destinationAsset = assetOf(rec.destination_asset_type,
    rec.destination_asset_code, rec.destination_asset_issuer);
  const sourceStroops = toStroops(rec.source_amount);
  const destinationStroops = toStroops(rec.destination_amount);
  if (!sourceAsset || !destinationAsset ||
      sourceStroops === null || destinationStroops === null ||
      sourceStroops <= 0n || destinationStroops <= 0n ||
      sourceStroops > MAX_STROOPS || destinationStroops > MAX_STROOPS)
    return null;
  if (!Array.isArray(rec.path) || rec.path.length > MAX_PATH_HOPS)
    return null;
  const path = [];
  for (const hop of rec.path) {
    if (!hop || typeof hop !== "object" || Array.isArray(hop)) return null;
    const asset = assetOf(hop.asset_type, hop.asset_code, hop.asset_issuer);
    if (!asset) return null;
    path.push(asset);
  }
  return { sourceAsset, destinationAsset, sourceStroops,
    destinationStroops, path };
}

// quotePathPayment(client, request, opts)
// request: { mode: "strict_receive"|"strict_send",
//   sourceAccount (required strict-receive; informational only
//     strict-send — Horizon strict-send takes no source account),
//   destinationAccount (optional strict-send; the quote is then
//     bound to that recipient's trustlines by Horizon),
//   sourceAsset, destinationAsset ("XLM" | "CODE:ISSUER" | {code,issuer}),
//   destinationAmount (strict-receive, fixed) |
//   sourceAmount (strict-send, fixed),
//   slippageBps (default 50, integer 0..5000) }
// opts: { now, ttlSeconds (default 30, clamped 5..300),
//   maxLedgerAgeSeconds (default 60) }
// Always resolves to a quote object; never throws, never signs.
export async function quotePathPayment(client, request = {}, opts = {}) {
  const quotedAtMs = toNowMs(opts.now);
  const quotedAt = new Date(quotedAtMs).toISOString();
  const ttlRaw = Number(opts.ttlSeconds ??
    PATH_QUOTE_DEFAULT_TTL_SECONDS);
  const ttlSeconds = Number.isFinite(ttlRaw)
    ? Math.min(300, Math.max(5, Math.floor(ttlRaw)))
    : PATH_QUOTE_DEFAULT_TTL_SECONDS;
  const mode = request.mode === "strict_send" ? "strict_send"
    : request.mode === "strict_receive" || request.mode === undefined
    ? "strict_receive" : null;
  const sourceAsset = parseAssetSpec(request.sourceAsset);
  const destinationAsset = parseAssetSpec(request.destinationAsset);
  const sourceAccount = String(request.sourceAccount || "").trim() || null;
  const destinationAccount =
    String(request.destinationAccount || "").trim() || null;
  const base = { mode, sourceAccount, destinationAccount, sourceAsset,
    destinationAsset, quotedAt, ttlSeconds, provenance: null };

  const problems = [];
  if (!mode) problems.push(`mode must be strict_receive|strict_send, got ${request.mode}`);
  if (!sourceAsset) problems.push("sourceAsset must be XLM or CODE:ISSUER with a valid issuer");
  if (!destinationAsset) problems.push("destinationAsset must be XLM or CODE:ISSUER with a valid issuer");
  if (sourceAsset && destinationAsset && sameAsset(sourceAsset, destinationAsset))
    problems.push("source and destination assets are identical; a path payment converts between different assets");
  const slippageBps = request.slippageBps ??
    PATH_QUOTE_DEFAULT_SLIPPAGE_BPS;
  if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > 5000)
    problems.push("slippageBps must be an integer in 0..5000");
  const fixedRaw = mode === "strict_send"
    ? request.sourceAmount : request.destinationAmount;
  const fixedStroops = parseInputAmountStroops(fixedRaw);
  if (fixedStroops === null || fixedStroops <= 0n || fixedStroops > MAX_STROOPS)
    problems.push(mode === "strict_send"
      ? "sourceAmount must be a positive amount (<=7 fraction digits)"
      : "destinationAmount must be a positive amount (<=7 fraction digits)");
  if (mode === "strict_receive" &&
      validateAddress(sourceAccount || "").kind !== "account")
    problems.push("strict-receive requires a valid sourceAccount (G...; Horizon path finding takes the base account, not a muxed address)");
  if (sourceAccount && validateAddress(sourceAccount).kind !== "account")
    problems.push("sourceAccount must be a G... account address");
  if (destinationAccount &&
      validateAddress(destinationAccount).kind !== "account")
    problems.push("destinationAccount must be a G... account address");
  if (problems.length)
    return unknownQuote("invalid_request", base, { problems });

  let provider;
  try { provider = asProvider(client); }
  catch (e) {
    return unknownQuote("provider_unavailable", base,
      { detail: String(e.message || e).slice(0, 200) });
  }
  base.provenance = { network: provider.network || null,
    provider: provider.kind || null,
    source: provider.describeSource ? provider.describeSource() : null,
    ledgerSequence: null, ledgerClosedAt: null };

  if (typeof provider.findPaths !== "function")
    return unknownQuote("capability_unavailable", base,
      { detail: "provider does not expose findPaths (Horizon path finding required)" });

  const fixedAmount = canonicalInputAmount(fixedRaw);
  let records;
  try {
    records = await provider.findPaths({ mode, sourceAccount,
      destinationAccount, sourceAsset, destinationAsset,
      sourceAmount: mode === "strict_send" ? fixedAmount : undefined,
      destinationAmount: mode === "strict_receive" ? fixedAmount : undefined });
  } catch (e) {
    return unknownQuote(
      e && e.code === "CAPABILITY_UNAVAILABLE"
        ? "capability_unavailable" : "provider_unavailable",
      base, { detail: String(e.message || e).slice(0, 200) });
  }
  if (records === null)
    return unknownQuote("no_path_found", base,
      { detail: "Horizon returned 404 for path finding (no path, or an account in the query does not exist); the two are not distinguished here" });
  if (!Array.isArray(records))
    return unknownQuote("malformed_path_data", base,
      { detail: "provider findPaths did not return a records array" });
  if (!records.length)
    return unknownQuote("no_path_found", base, { recordsReturned: 0 });

  // Strict: ANY malformed record poisons the quote. A partially
  // broken response cannot prove the surviving records are the best
  // (or even real) routes.
  const parsed = records.map(parsePathRecord);
  if (parsed.some((r) => r === null))
    return unknownQuote("malformed_path_data", base,
      { recordsReturned: records.length,
        detail: "at least one Horizon path record was malformed; refusing to quote from partially broken data" });
  for (const r of parsed) {
    const fixed = mode === "strict_send"
      ? r.sourceStroops : r.destinationStroops;
    if (fixed !== fixedStroops)
      return unknownQuote("malformed_path_data", base,
        { recordsReturned: records.length,
          detail: "a Horizon path record does not echo the fixed amount that was queried" });
  }
  const matching = parsed.filter((r) =>
    sameAsset(r.sourceAsset, sourceAsset) &&
    sameAsset(r.destinationAsset, destinationAsset));
  if (!matching.length)
    return unknownQuote("no_path_for_asset_pair", base,
      { recordsReturned: records.length,
        detail: "Horizon returned paths, but none for the requested source->destination asset pair" });

  // Best route: strict-receive minimizes sender spend, strict-send
  // maximizes recipient receipt; ties break to the shorter path.
  matching.sort((a, b) => {
    const primary = mode === "strict_receive"
      ? (a.sourceStroops < b.sourceStroops ? -1
        : a.sourceStroops > b.sourceStroops ? 1 : 0)
      : (a.destinationStroops > b.destinationStroops ? -1
        : a.destinationStroops < b.destinationStroops ? 1 : 0);
    return primary || a.path.length - b.path.length;
  });
  const best = matching[0];

  // Ledger provenance + freshness gate: path data from a provider
  // whose latest ledger is stale/unreadable is not quotable, exactly
  // like a verdict on stale data is never GO.
  let ledger = null;
  try { ledger = await provider.getLatestLedger({ fresh: true }); }
  catch { ledger = null; }
  const ledgerFreshness = assessFreshness(ledger, quotedAt,
    { maxAgeSeconds: opts.maxLedgerAgeSeconds ?? 60 });
  base.provenance.ledgerSequence = ledgerFreshness.sequence;
  base.provenance.ledgerClosedAt = ledger?.closedAt ?? null;
  if (ledgerFreshness.state !== "FRESH")
    return unknownQuote("stale_or_insufficient_ledger", base,
      { recordsReturned: records.length,
        alternativesConsidered: matching.length,
        freshness: { state: "UNKNOWN", ageSeconds: null,
          ledgerFreshness,
          reason: ledgerFreshness.reason ||
            "latest ledger freshness could not be established" } });

  const boundStroops = mode === "strict_receive"
    ? slippageBoundStroops(best.sourceStroops, slippageBps, mode)
    : slippageBoundStroops(best.destinationStroops, slippageBps, mode);
  if (boundStroops <= 0n || boundStroops > MAX_STROOPS)
    return unknownQuote("slippage_bound_out_of_range", base,
      { recordsReturned: records.length,
        detail: "the slippage bound is zero or exceeds the int64 amount range; no usable bound exists" });

  const expiresAt = new Date(quotedAtMs + ttlSeconds * 1000).toISOString();
  return {
    state: "QUOTED", reason: null, advisory: true,
    executionGuaranteed: false, safetyLabel: null,
    mode, sourceAccount, destinationAccount,
    sourceAccountCheckedByHorizon: mode === "strict_receive",
    sourceAsset, destinationAsset,
    sourceAmount: fmtStroops(best.sourceStroops),
    destinationAmount: fmtStroops(best.destinationStroops),
    bound: mode === "strict_receive"
      ? { kind: "source_amount_max", amount: fmtStroops(boundStroops),
          slippageBps,
          meaning: "sign pathPaymentStrictReceive with sendMax = bound.amount; the sender never spends more than this" }
      : { kind: "destination_amount_min", amount: fmtStroops(boundStroops),
          slippageBps,
          meaning: "sign pathPaymentStrictSend with destMin = bound.amount; the recipient receives at least this or the operation fails" },
    path: best.path,
    alternativesConsidered: matching.length,
    recordsReturned: records.length,
    quotedAt, expiresAt, ttlSeconds,
    freshness: { state: "FRESH", ageSeconds: 0, ttlSeconds, expiresAt,
      ledgerFreshness,
      reason: `quote expires at ${expiresAt} (${ttlSeconds}s TTL); re-quote after that` },
    provenance: base.provenance,
    prerequisites: [
      "destination account must already trust the destination asset (a path payment does not create a trustline)",
      "source account must hold the source asset (and XLM for fee/reserve) at signing time; the quote does not prove the balance",
      "re-quote immediately before signing and re-run pre-flight on the path payment itself",
    ],
    note: NOTE,
  };
}

// Repair-plan advisory option from a quote + the payment it would
// repair. Accepted only when the quote is QUOTED, unexpired, and
// actually covers THIS payment (same destination asset/account, and
// the bound covers the payment amount); otherwise the option is
// present but rejected with the reason — fail-closed, never silent,
// and never a step: it changes no signer, status, or XDR.
export function pathQuoteAdvisoryOption(quote, payment = {}, opts = {}) {
  const option = { kind: "path_payment", advisory: true,
    executionGuaranteed: false, safetyLabel: null,
    label: "Advisory path payment option — not an execution guarantee",
    accepted: false, rejectionReason: null, quote: quote ?? null,
    prerequisites: quote?.prerequisites ?? [],
    nextStep: "Re-quote immediately before signing; sign the path payment " +
      "with the stated slippage bound in the sender's own wallet. " +
      "Pre-Flight does not sign or submit it." };
  const reject = (reason) => ({ ...option, rejectionReason: reason });
  if (!quote || quote.state !== "QUOTED")
    return reject(`quote is UNKNOWN (${quote?.reason || "missing"}); no advisory route is claimed`);
  const freshness = assessPathQuoteFreshness(quote, opts.now);
  if (freshness.state !== "FRESH")
    return reject(`quote is ${freshness.state.toLowerCase()}: ${freshness.reason}`);
  const payAsset = parseAssetSpec({ code: payment.assetCode || "XLM",
    issuer: payment.assetIssuer || "" });
  if (!payAsset || !sameAsset(quote.destinationAsset, payAsset))
    return reject("quote destination asset does not match the payment asset");
  const dest = String(payment.destination || "").trim();
  const destBase = validateAddress(dest).kind === "muxed"
    ? muxedBaseAccount(dest) : dest;
  if (quote.destinationAccount && destBase &&
      quote.destinationAccount !== destBase)
    return reject("quote destination account does not match the payment destination");
  const source = String(payment.source || "").trim();
  if (quote.sourceAccount && source && quote.sourceAccount !== source)
    return reject("quote source account does not match the payment source");
  const payStroops = parseInputAmountStroops(payment.amount);
  if (payStroops === null || payStroops <= 0n)
    return reject("payment amount is not a positive amount; quote coverage cannot be established");
  if (quote.mode === "strict_receive") {
    if (toStroops(quote.destinationAmount) !== payStroops)
      return reject("strict-receive quote destination amount does not equal the payment amount");
  } else {
    const boundStroops = toStroops(quote.bound?.amount);
    if (boundStroops === null || boundStroops < payStroops)
      return reject("strict-send quote slippage floor (destMin) is below the payment amount; the recipient could receive less than the payment");
  }
  return { ...option, accepted: true };
}

// Attach an advisory option to a repair plan (new object; the plan's
// steps/status/signers are untouched — an advisory route never turns
// a blocked plan into GO_AFTER_REPAIR).
export function attachPathQuoteOption(plan, quote, opts = {}) {
  const option = pathQuoteAdvisoryOption(quote, plan?.input || {}, opts);
  return { ...plan,
    advisoryOptions: [...(plan?.advisoryOptions || []), option] };
}

// Quote the conversion a repair would need: receive exactly the
// payment amount of the payment asset, spending opts.sourceAsset
// (default native XLM) from the payment source. Strict-receive by
// construction, so the recipient amount is the fixed side.
export async function quotePathForRepair(resultOrInput, client, opts = {}) {
  const input = resultOrInput?.input || resultOrInput || {};
  const dest = String(input.destination || "").trim();
  const destBase = validateAddress(dest).kind === "muxed"
    ? muxedBaseAccount(dest) : dest;
  return quotePathPayment(client, {
    mode: "strict_receive",
    sourceAccount: String(opts.source || input.source || "").trim(),
    destinationAccount: destBase || null,
    sourceAsset: opts.sourceAsset || "XLM",
    destinationAsset: { code: input.assetCode || "XLM",
      issuer: input.assetIssuer || "" },
    destinationAmount: input.amount,
    slippageBps: opts.slippageBps,
  }, opts);
}
