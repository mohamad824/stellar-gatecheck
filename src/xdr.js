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

// Decode + verify a built transaction against expectations. Throws with
// the specific mismatch; returns the decoded summary on success.
export function validateBuiltXdr(xdr, SDK, networkPassphrase, expect = {}) {
  let tx;
  try { tx = SDK.TransactionBuilder.fromXDR(xdr, networkPassphrase); }
  catch (e) { throw new Error(`built XDR does not decode with the network passphrase: ${e.message}`); }
  const inner = tx.innerTransaction || tx;
  const problems = [];
  if (expect.source && inner.source !== expect.source)
    problems.push(`source ${inner.source} != expected ${expect.source}`);
  if (expect.operationTypes) {
    const got = inner.operations.map((op) => op.type);
    if (JSON.stringify(got) !== JSON.stringify(expect.operationTypes))
      problems.push(`operations [${got.join(",")}] != expected [${expect.operationTypes.join(",")}]`);
  }
  const memo = memoText(inner.memo);
  if (expect.memo !== undefined && memo !== expect.memo)
    problems.push(`memo "${memo}" != expected "${expect.memo}"`);
  if (expect.payment) {
    const op = inner.operations.find((o) => o.type === "payment");
    if (!op) problems.push("no payment operation found");
    else {
      if (expect.payment.destination && op.destination !== expect.payment.destination)
        problems.push(`payment destination ${op.destination} != expected ${expect.payment.destination}`);
      if (expect.payment.amount && String(op.amount) !== String(expect.payment.amount) &&
          Number(op.amount) !== Number(expect.payment.amount))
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
  return { source: inner.source, fee: tx.fee, memo,
    operations: inner.operations.map((op) => ({ type: op.type, source: op.source || inner.source })) };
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
      return finish(await build(step.signer, [SDK.Operation.createAccount({ destination: p.destination, startingBalance: p.startingBalance })]),
        { source: step.signer, operationTypes: OP_TYPE_BY_KIND[step.kind], memo: "" });
    case "payment":
    case "memo_correction":
    case "replace_issuer":
      return finish(await build(step.signer, [SDK.Operation.payment({ destination: p.destination, asset: asset(p.assetCode, p.assetIssuer), amount: String(p.amount) })], p.memo || ""),
        payExpect(p.destination, p.amount, p.assetCode, p.assetIssuer, p.memo || ""));
    case "split_payment": {
      // One XDR per tranche; caller builds tranche i. Later tranches are
      // conditional on recipient balance reduction (see plan warning).
      // P0: tranches carry the payment memo (params.memo, falling back
      // to the original input memo) instead of silently dropping it.
      const i = opts.trancheIndex || 0;
      if (!p.tranches[i]) throw new Error(`no tranche ${i}`);
      const memo = p.memo ?? input.memo ?? "";
      return finish(await build(step.signer, [SDK.Operation.payment({ destination: p.destination, asset: asset(p.assetCode, p.assetIssuer), amount: p.tranches[i] })], memo),
        payExpect(p.destination, p.tranches[i], p.assetCode, p.assetIssuer, memo));
    }
    case "change_trust":
    case "raise_limit":
      return finish(await build(step.signer, [SDK.Operation.changeTrust({ asset: asset(p.assetCode, p.assetIssuer), limit: String(p.limit) })]),
        { source: step.signer, operationTypes: OP_TYPE_BY_KIND[step.kind], memo: "" });
    case "sponsored_create_trustline":
      // Co-sign: sponsor (tx source) + new account (trustline + end sponsorship).
      return finish(await build(step.signer, [
        SDK.Operation.beginSponsoringFutureReserves({ sponsoredId: p.destination }),
        SDK.Operation.createAccount({ destination: p.destination, startingBalance: "0" }),
        SDK.Operation.changeTrust({ source: p.destination, asset: asset(p.assetCode, p.assetIssuer), limit: String(p.limit) }),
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
        asset: asset(p.assetCode, p.assetIssuer), amount: String(p.amount),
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
        destination: p.innerDestination, asset: asset(p.assetCode, p.assetIssuer), amount: String(p.amount),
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

export function decodeXdrSummary(xdr, SDK, network, opts = {}) {
  const tx = SDK.TransactionBuilder.fromXDR(xdr, resolveNetworkPassphrase(network, opts));
  const inner = tx.innerTransaction || tx;
  return {
    feeBump: Boolean(tx.innerTransaction),
    source: tx.source,
    fee: tx.fee,
    operations: inner.operations.map((op) => ({ type: op.type, source: op.source || inner.source })),
    memo: memoText(inner.memo),
  };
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
  if (!decoded.innerTransaction || decoded.source !== sponsor)
    throw new Error("fee-bump XDR failed round-trip validation; refusing to present it");
  return xdr;
}
