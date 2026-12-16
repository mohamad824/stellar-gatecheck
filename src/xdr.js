// Unsigned XDR builder for repair steps. SDK is injected (Node: package,
// browser: CDN) so core/repair stay dependency-free. Every transaction uses
// the real source account + its current provider sequence; rebuild after any
// sequence change (a stale XDR is rejected tx_bad_seq — proven in testing).
// Nothing here signs or submits.
//
// P0: every built XDR is round-trip validated before it is returned
// (decode with the same passphrase; verify source, operation types and,
// for payments, destination/amount/asset/memo). A custom network URL
// without an explicit passphrase throws instead of silently building
// PUBLIC-network XDR. Split tranches carry the payment memo.
import { asProvider, resolveNetworkPassphrase } from "./provider.js";
import { toStroops, parseInputAmountStroops, canonicalInputAmount } from "./core.js";
// Step params are operator input: canonicalize "5."/"+5" before the
// SDK sees them (SDK amount parsing is strict). Unparseable values
// pass through verbatim so the SDK/build error names the real input.
const canonAmount = (v) => canonicalInputAmount(v) ?? String(v);
export { NETWORKS } from "./provider.js";

// SDK memo values decode as bytes for MEMO_TEXT in some versions.
export function memoText(memo) {
  if (!memo || memo.type === "none") return "";
  const v = memo.value;
  if (v == null) return "";
  if (typeof v === "string") return v;
  if (v instanceof Uint8Array) return new TextDecoder().decode(v);
  return String(v);
}
const OP_TYPE_BY_KIND = {
  create_account: ["createAccount"],
  payment: ["payment"], memo_correction: ["payment"], replace_issuer: ["payment"],
  split_payment: ["payment"], fee_bump: ["payment"],
  change_trust: ["changeTrust"], raise_limit: ["changeTrust"],
  sponsored_create_trustline: ["beginSponsoringFutureReserves", "createAccount", "changeTrust", "endSponsoringFutureReserves"],
  issuer_authorize: ["setTrustLineFlags"],
  claimable_fallback: ["createClaimableBalance"],
  claim_balance: ["claimClaimableBalance"],
};

// JSON-safe summary of one decoded operation, including every field
// that can move funds or change authorization — not just type/source.
// A summary that hid changeTrust limit, setTrustLineFlags trustor/
// flags, claimable predicates, path-payment sendMax/destMin or a
// fee-bump fee payer would let a signer approve blind. Values are
// strings/numbers/booleans/null only (BigInt -> string, byte values
// -> length, never raw bytes).
function assetSummary(asset) {
  if (!asset) return null;
  const native = typeof asset.isNative === "function"
    ? asset.isNative() : asset.code === "XLM" && !asset.issuer;
  return { code: native ? "XLM"
      : (typeof asset.getCode === "function" ? asset.getCode() : asset.code || null),
    issuer: native ? ""
      : (typeof asset.getIssuer === "function" ? asset.getIssuer() : asset.issuer || "") };
}
function jsonSafe(value, depth = 0) {
  if (value === null || value === undefined) return null;
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "string" || typeof value === "number" ||
      typeof value === "boolean") return value;
  if (value instanceof Uint8Array) return { byteLength: value.byteLength };
  if (depth > 6) return "[TRUNCATED:depth]";
  if (Array.isArray(value)) return value.slice(0, 32).map((v) => jsonSafe(v, depth + 1));
  if (typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value).slice(0, 32))
      out[k] = jsonSafe(v, depth + 1);
    return out;
  }
  return String(value);
}
export function summarizeOperation(op, innerSource = null) {
  const out = { type: op.type, source: op.source || innerSource,
    explicitSource: op.source || null };
  const put = (key, value) => {
    if (value !== undefined && value !== null) out[key] = jsonSafe(value);
  };
  put("destination", op.destination);
  put("amount", op.amount);
  put("startingBalance", op.startingBalance);
  if (op.asset) out.asset = assetSummary(op.asset);
  if (op.line) { // changeTrust: line is the asset (or pool share)
    out.asset = op.line.code || op.line.issuer || typeof op.line.getCode === "function"
      ? assetSummary(op.line) : jsonSafe(op.line);
  }
  put("limit", op.limit);
  put("trustor", op.trustor);
  if (op.flags) out.flags = jsonSafe(op.flags);
  put("authorize", op.authorize);
  put("sponsoredId", op.sponsoredId);
  put("balanceId", op.balanceId);
  if (op.sendAsset) out.sendAsset = assetSummary(op.sendAsset);
  put("sendMax", op.sendMax);
  put("sendAmount", op.sendAmount);
  if (op.destAsset) out.destAsset = assetSummary(op.destAsset);
  put("destAmount", op.destAmount);
  put("destMin", op.destMin);
  if (Array.isArray(op.path)) out.path = op.path.map(assetSummary);
  if (Array.isArray(op.claimants))
    out.claimants = op.claimants.map((c) => ({
      destination: c.destination || c._destination || null,
      predicate: jsonSafe(c.predicate || c._predicate || null),
    }));
  // Dangerous non-allowlisted operations still summarize honestly so
  // a validator rejection shows exactly what was attempted.
  put("inflationDest", op.inflationDest);
  put("homeDomain", op.homeDomain);
  put("masterWeight", op.masterWeight);
  put("lowThreshold", op.lowThreshold);
  put("medThreshold", op.medThreshold);
  put("highThreshold", op.highThreshold);
  put("setFlags", op.setFlags);
  put("clearFlags", op.clearFlags);
  if (op.signer) out.signer = jsonSafe(op.signer);
  put("bumpTo", op.bumpTo);
  put("name", op.name); // manageData key; value summarized by length only
  if (op.value !== undefined && op.value !== null)
    out.valueByteLength = op.value instanceof Uint8Array
      ? op.value.byteLength : String(op.value).length;
  put("liquidityPoolId", op.liquidityPoolId);
  put("maxAmountA", op.maxAmountA);
  put("maxAmountB", op.maxAmountB);
  put("minPrice", op.minPrice);
  put("maxPrice", op.maxPrice);
  put("offerId", op.offerId);
  put("price", op.price);
  put("buying", op.buying ? assetSummary(op.buying) : undefined);
  put("selling", op.selling ? assetSummary(op.selling) : undefined);
  return out;
}
export function summarizeTransaction(tx) {
  const inner = tx.innerTransaction || tx;
  const feeBump = Boolean(tx.innerTransaction);
  // SDK fee-bump envelopes expose the fee payer as feeSource;
  // tx.source is undefined there. Reading tx.source lost the payer.
  const feeSource = feeBump ? (tx.feeSource || null) : null;
  return {
    feeBump,
    source: feeSource || inner.source,
    feeSource,
    innerSource: inner.source,
    fee: tx.fee != null ? String(tx.fee) : null,
    innerFee: feeBump && inner.fee != null ? String(inner.fee) : null,
    sequence: inner.sequence != null ? String(inner.sequence) : null,
    operations: (inner.operations || []).map(
      (op) => summarizeOperation(op, inner.source)),
    memo: memoText(inner.memo),
    memoType: inner.memo?.type || "none",
    timeBounds: inner.timeBounds
      ? { minTime: String(inner.timeBounds.minTime),
          maxTime: String(inner.timeBounds.maxTime) } : null,
  };
}
function integerToBigInt(value) {
  const s = String(value ?? "").trim();
  return /^-?\d+$/.test(s) ? BigInt(s) : null;
}

// Decode + verify a built transaction against expectations. Throws with
// the specific mismatch; returns the decoded summary on success.
export function validateBuiltXdr(xdr, SDK, networkPassphrase, expect = {}) {
  let tx;
  try { tx = SDK.TransactionBuilder.fromXDR(xdr, networkPassphrase); }
  catch (e) { throw new Error(`built XDR does not decode with the network passphrase: ${e.message}`); }
  const inner = tx.innerTransaction || tx;
  const summary = summarizeTransaction(tx);
  const problems = [];
  if (expect.source && inner.source !== expect.source)
    problems.push(`source ${inner.source} != expected ${expect.source}`);
  if (expect.feeSource && summary.feeSource !== expect.feeSource)
    problems.push(`feeSource ${summary.feeSource} != expected ${expect.feeSource}`);
  if (expect.fee !== undefined &&
      integerToBigInt(tx.fee) !== integerToBigInt(expect.fee))
    problems.push(`fee ${tx.fee} != expected ${expect.fee}`);
  if (expect.innerFee !== undefined &&
      integerToBigInt(inner.fee) !== integerToBigInt(expect.innerFee))
    problems.push(`innerFee ${inner.fee} != expected ${expect.innerFee}`);
  if (expect.operationTypes) {
    const got = inner.operations.map((op) => op.type);
    if (JSON.stringify(got) !== JSON.stringify(expect.operationTypes))
      problems.push(`operations [${got.join(",")}] != expected [${expect.operationTypes.join(",")}]`);
  }
  const memo = memoText(inner.memo);
  if (expect.memo !== undefined && memo !== expect.memo)
    problems.push(`memo "${memo}" != expected "${expect.memo}"`);
  if (expect.payment) {
    const payments = inner.operations.filter((o) => o.type === "payment");
    const op = payments[0];
    if (!op) problems.push("no payment operation found");
    else if (payments.length > 1)
      problems.push(`${payments.length} payment operations found; expected exactly one (extra payments must not hide behind the first)`);
    else {
      if (expect.payment.destination && op.destination !== expect.payment.destination)
        problems.push(`payment destination ${op.destination} != expected ${expect.payment.destination}`);
      if (expect.payment.amount &&
          toStroops(op.amount) !== parseInputAmountStroops(expect.payment.amount))
        problems.push(`payment amount ${op.amount} != expected ${expect.payment.amount}`);
      if (expect.payment.assetCode) {
        const code = op.asset && op.asset.isNative && op.asset.isNative() ? "XLM" : op.asset && op.asset.getCode();
        const issuer = op.asset && op.asset.isNative && op.asset.isNative() ? "" : op.asset && op.asset.getIssuer();
        if (code !== expect.payment.assetCode || (issuer || "") !== (expect.payment.assetIssuer || ""))
          problems.push(`payment asset ${code}:${issuer || ""} != expected ${expect.payment.assetCode}:${expect.payment.assetIssuer || ""}`);
      }
    }
  }
  if (problems.length)
    throw new Error(`built XDR failed round-trip validation: ${problems.join("; ")}; refusing to present it`);
  return { ...summary, memo };
}

export async function buildStepXdr(step, input, client, SDK, opts = {}) {
  const provider = asProvider(client);
  const networkPassphrase = resolveNetworkPassphrase(provider.network, opts);
  const fee = String(opts.feeStroops || SDK.BASE_FEE);
  const asset = (code, issuer) => code === "XLM" && !issuer ? SDK.Asset.native() : new SDK.Asset(code, issuer);
  const loadSource = async (id) => {
    const acct = await provider.getAccount(id);
    if (!acct) throw new Error(`source account ${id} does not exist on ${provider.network}; cannot build XDR with a real sequence`);
    return new SDK.Account(id, acct.sequence);
  };
  const build = async (sourceId, ops, memo) => {
    let tx = new SDK.TransactionBuilder(await loadSource(sourceId), { fee, networkPassphrase });
    for (const op of ops) tx = tx.addOperation(op);
    if (memo) tx = tx.addMemo(SDK.Memo.text(memo));
    return tx.setTimeout(opts.timeoutSeconds || 300).build();
  };
  const finish = (built, expect) => {
    const xdr = built.toXDR();
    validateBuiltXdr(xdr, SDK, networkPassphrase, expect);
    return xdr;
  };
  const p = step.params || {};
  const payExpect = (destination, amount, assetCode, assetIssuer, memo) => ({
    source: step.signer, operationTypes: OP_TYPE_BY_KIND[step.kind], memo: memo || "",
    payment: { destination, amount: String(amount), assetCode, assetIssuer: assetIssuer || "" },
  });
  switch (step.kind) {
    case "create_account":
      return finish(await build(step.signer, [SDK.Operation.createAccount({ destination: p.destination, startingBalance: canonAmount(p.startingBalance) })]),
        { source: step.signer, operationTypes: OP_TYPE_BY_KIND[step.kind], memo: "" });
    case "payment":
    case "memo_correction":
    case "replace_issuer":
      return finish(await build(step.signer, [SDK.Operation.payment({ destination: p.destination, asset: asset(p.assetCode, p.assetIssuer), amount: canonAmount(p.amount) })], p.memo || ""),
        payExpect(p.destination, p.amount, p.assetCode, p.assetIssuer, p.memo || ""));
    case "split_payment": {
      // One XDR per tranche; caller builds tranche i. Later tranches are
      // conditional on recipient balance reduction (see plan warning).
      // P0: tranches carry the payment memo (params.memo, falling back
      // to the original input memo) instead of silently dropping it.
      const i = opts.trancheIndex || 0;
      if (!p.tranches[i]) throw new Error(`no tranche ${i}`);
      const memo = p.memo ?? input.memo ?? "";
      return finish(await build(step.signer, [SDK.Operation.payment({ destination: p.destination, asset: asset(p.assetCode, p.assetIssuer), amount: canonAmount(p.tranches[i]) })], memo),
        payExpect(p.destination, p.tranches[i], p.assetCode, p.assetIssuer, memo));
    }
    case "change_trust":
    case "raise_limit":
      return finish(await build(step.signer, [SDK.Operation.changeTrust({ asset: asset(p.assetCode, p.assetIssuer), limit: canonAmount(p.limit) })]),
        { source: step.signer, operationTypes: OP_TYPE_BY_KIND[step.kind], memo: "" });
    case "sponsored_create_trustline":
      // Co-sign: sponsor (tx source) + new account (trustline + end sponsorship).
      return finish(await build(step.signer, [
        SDK.Operation.beginSponsoringFutureReserves({ sponsoredId: p.destination }),
        SDK.Operation.createAccount({ destination: p.destination, startingBalance: "0" }),
        SDK.Operation.changeTrust({ source: p.destination, asset: asset(p.assetCode, p.assetIssuer), limit: canonAmount(p.limit) }),
        SDK.Operation.endSponsoringFutureReserves({ source: p.destination }),
      ]), { source: step.signer, operationTypes: OP_TYPE_BY_KIND[step.kind], memo: "" });
    case "issuer_authorize":
      return finish(await build(step.signer, [SDK.Operation.setTrustLineFlags({
        trustor: p.trustor, asset: asset(p.assetCode, p.assetIssuer),
        flags: { authorized: true },
      })]), { source: step.signer, operationTypes: OP_TYPE_BY_KIND[step.kind], memo: "" });
    case "claimable_fallback": {
      const windowSeconds = String(p.windowSeconds || (p.windowDays || 30) * 86400);
      return finish(await build(step.signer, [SDK.Operation.createClaimableBalance({
        asset: asset(p.assetCode, p.assetIssuer), amount: canonAmount(p.amount),
        claimants: [
          new SDK.Claimant(p.destination, SDK.Claimant.predicateBeforeRelativeTime(windowSeconds)),
          new SDK.Claimant(step.signer, SDK.Claimant.predicateNot(SDK.Claimant.predicateBeforeRelativeTime(windowSeconds))),
        ],
      })]), { source: step.signer, operationTypes: OP_TYPE_BY_KIND[step.kind], memo: "" });
    }
    case "claim_balance":
      if (!opts.balanceId) throw new Error("balanceId required: take it from the confirmed createClaimableBalance transaction");
      return finish(await build(step.signer, [SDK.Operation.claimClaimableBalance({ balanceId: opts.balanceId })]),
        { source: step.signer, operationTypes: OP_TYPE_BY_KIND[step.kind], memo: "" });
    case "fee_bump": {
      // Returns the INNER payment XDR for the sender to sign first. The
      // sponsor then wraps the signed inner tx with wrapFeeBump() and signs
      // the wrapper. (Encoding an unsigned fee-bump envelope first drops
      // inner signatures on round-trip — proven in ground-truth testing.)
      const inner = await build(input.source, [SDK.Operation.payment({
        destination: p.innerDestination, asset: asset(p.assetCode, p.assetIssuer), amount: canonAmount(p.amount),
      })], p.memo || "");
      const xdr = inner.toXDR();
      validateBuiltXdr(xdr, SDK, networkPassphrase, {
        source: input.source, operationTypes: ["payment"], memo: p.memo || "",
        payment: { destination: p.innerDestination, amount: String(p.amount), assetCode: p.assetCode, assetIssuer: p.assetIssuer || "" },
      });
      return xdr;
    }
    default:
      throw new Error(`step kind ${step.kind} has no XDR (instruction only)`);
  }
}

// Attach unsigned XDR to every signable repair step in place, the
// one shape every surface (CLI text/JSON, MCP) presents:
// step.unsignedXdr on success, step.xdrError when the build fails,
// step.unsignedXdr=null + step.xdrWithheld for exclusive alternatives
// (signing both the alternative and the primary payment pays twice;
// choose the alternative explicitly to issue its material instead).
// Instruction-only steps (no signer, top_up_sender) are left bare.
export async function attachUnsignedXdr(plan, input, client, SDK) {
  for (const st of plan.steps) {
    if (!st.signer || st.kind === "top_up_sender") continue;
    if (st.execution === "alternative") {
      st.unsignedXdr = null;
      st.xdrWithheld = "exclusive alternative step: material withheld beside the primary payment; choose this path explicitly (e.g. preferClaimable) to issue it instead";
      continue;
    }
    try { st.unsignedXdr = await buildStepXdr(st, input, client, SDK); }
    catch (e) { st.xdrError = String(e.message || e); }
  }
  return plan;
}

export function decodeXdrSummary(xdr, SDK, network, opts = {}) {
  const tx = SDK.TransactionBuilder.fromXDR(xdr, resolveNetworkPassphrase(network, opts));
  return summarizeTransaction(tx);
}

// Sponsor side: wrap a sender-signed inner transaction in a fee-bump
// envelope. Sponsor signs the returned XDR; sender signature rides inside.
export function wrapFeeBump(signedInnerXdr, sponsor, SDK, network = "mainnet", feeStroops, opts = {}) {
  const pass = resolveNetworkPassphrase(network, opts);
  const inner = SDK.TransactionBuilder.fromXDR(signedInnerXdr, pass);
  if (!inner.signatures.length) throw new Error("inner transaction is unsigned; sender must sign before fee-bump wrapping");
  const wrapped = SDK.TransactionBuilder.buildFeeBumpTransaction(sponsor, String(feeStroops || SDK.BASE_FEE), inner, pass);
  const xdr = wrapped.toXDR();
  const decoded = SDK.TransactionBuilder.fromXDR(xdr, pass);
  if (!decoded.innerTransaction || decoded.feeSource !== sponsor ||
      decoded.innerTransaction.source !== inner.source)
    throw new Error("fee-bump XDR failed round-trip validation; refusing to present it");
  return xdr;
}
