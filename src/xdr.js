// Unsigned XDR builder for repair steps. SDK is injected (Node: package,
// browser: CDN) so core/repair stay dependency-free. Every transaction uses
// the real source account + its current Horizon sequence; rebuild after any
// sequence change (a stale XDR is rejected tx_bad_seq — proven in testing).
// Nothing here signs or submits.
import { NETWORKS } from "./core.js";

export async function buildStepXdr(step, input, client, SDK, opts = {}) {
  const networkPassphrase = client.network === "testnet" ? SDK.Networks.TESTNET : SDK.Networks.PUBLIC;
  const fee = String(opts.feeStroops || SDK.BASE_FEE);
  const asset = (code, issuer) => code === "XLM" && !issuer ? SDK.Asset.native() : new SDK.Asset(code, issuer);
  const loadSource = async (id) => {
    const acct = await client.account(id);
    if (!acct) throw new Error(`source account ${id} does not exist on ${client.network}; cannot build XDR with a real sequence`);
    return new SDK.Account(id, acct.sequence);
  };
  const build = async (sourceId, ops, memo) => {
    let tx = new SDK.TransactionBuilder(await loadSource(sourceId), { fee, networkPassphrase });
    for (const op of ops) tx = tx.addOperation(op);
    if (memo) tx = tx.addMemo(SDK.Memo.text(memo));
    return tx.setTimeout(opts.timeoutSeconds || 300).build();
  };
  const p = step.params || {};
  const destBase = p.destination || input.destination;
  switch (step.kind) {
    case "create_account":
      return (await build(step.signer, [SDK.Operation.createAccount({ destination: p.destination, startingBalance: p.startingBalance })])).toXDR();
    case "payment":
    case "memo_correction":
    case "replace_issuer":
      return (await build(step.signer, [SDK.Operation.payment({ destination: p.destination, asset: asset(p.assetCode, p.assetIssuer), amount: String(p.amount) })], p.memo || "")).toXDR();
    case "split_payment": {
      // One XDR per tranche; caller builds tranche i. Later tranches are
      // conditional on recipient balance reduction (see plan warning).
      const i = opts.trancheIndex || 0;
      if (!p.tranches[i]) throw new Error(`no tranche ${i}`);
      return (await build(step.signer, [SDK.Operation.payment({ destination: p.destination, asset: asset(p.assetCode, p.assetIssuer), amount: p.tranches[i] })])).toXDR();
    }
    case "change_trust":
    case "raise_limit":
      return (await build(step.signer, [SDK.Operation.changeTrust({ asset: asset(p.assetCode, p.assetIssuer), limit: String(p.limit) })])).toXDR();
    case "sponsored_create_trustline":
      // Co-sign: sponsor (tx source) + new account (trustline + end sponsorship).
      return (await build(step.signer, [
        SDK.Operation.beginSponsoringFutureReserves({ sponsoredId: p.destination }),
        SDK.Operation.createAccount({ destination: p.destination, startingBalance: "0" }),
        SDK.Operation.changeTrust({ source: p.destination, asset: asset(p.assetCode, p.assetIssuer), limit: String(p.limit) }),
        SDK.Operation.endSponsoringFutureReserves({ source: p.destination }),
      ])).toXDR();
    case "issuer_authorize":
      return (await build(step.signer, [SDK.Operation.setTrustLineFlags({
        trustor: p.trustor, asset: asset(p.assetCode, p.assetIssuer),
        flags: { authorized: true },
      })])).toXDR();
    case "claimable_fallback": {
      const windowSeconds = String(p.windowSeconds || (p.windowDays || 30) * 86400);
      return (await build(step.signer, [SDK.Operation.createClaimableBalance({
        asset: asset(p.assetCode, p.assetIssuer), amount: String(p.amount),
        claimants: [
          new SDK.Claimant(p.destination, SDK.Claimant.predicateBeforeRelativeTime(windowSeconds)),
          new SDK.Claimant(step.signer, SDK.Claimant.predicateNot(SDK.Claimant.predicateBeforeRelativeTime(windowSeconds))),
        ],
      })])).toXDR();
    }
    case "claim_balance":
      if (!opts.balanceId) throw new Error("balanceId required: take it from the confirmed createClaimableBalance transaction");
      return (await build(step.signer, [SDK.Operation.claimClaimableBalance({ balanceId: opts.balanceId })])).toXDR();
    case "fee_bump": {
      // Returns the INNER payment XDR for the sender to sign first. The
      // sponsor then wraps the signed inner tx with wrapFeeBump() and signs
      // the wrapper. (Encoding an unsigned fee-bump envelope first drops
      // inner signatures on round-trip — proven in ground-truth testing.)
      const inner = await build(input.source, [SDK.Operation.payment({
        destination: p.innerDestination, asset: asset(p.assetCode, p.assetIssuer), amount: String(p.amount),
      })], p.memo || "");
      return inner.toXDR();
    }
    default:
      throw new Error(`step kind ${step.kind} has no XDR (instruction only)`);
  }
}

export function decodeXdrSummary(xdr, SDK, network) {
  const tx = SDK.TransactionBuilder.fromXDR(xdr, network === "testnet" ? SDK.Networks.TESTNET : SDK.Networks.PUBLIC);
  const inner = tx.innerTransaction || tx;
  return {
    feeBump: Boolean(tx.innerTransaction),
    source: tx.source,
    fee: tx.fee,
    operations: inner.operations.map((op) => ({ type: op.type, source: op.source || inner.source })),
    memo: inner.memo && inner.memo.type !== "none" ? String(inner.memo.value || "") : "",
  };
}
export { NETWORKS };

// Sponsor side: wrap a sender-signed inner transaction in a fee-bump
// envelope. Sponsor signs the returned XDR; sender signature rides inside.
export function wrapFeeBump(signedInnerXdr, sponsor, SDK, network = "mainnet", feeStroops) {
  const pass = network === "testnet" ? SDK.Networks.TESTNET : SDK.Networks.PUBLIC;
  const inner = SDK.TransactionBuilder.fromXDR(signedInnerXdr, pass);
  if (!inner.signatures.length) throw new Error("inner transaction is unsigned; sender must sign before fee-bump wrapping");
  return SDK.TransactionBuilder.buildFeeBumpTransaction(sponsor, String(feeStroops || SDK.BASE_FEE), inner, pass).toXDR();
}
