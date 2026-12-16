// Payment-gateway middleware example: drop pre-flight in front of any
// Stellar payout so the gateway does not write its own validation.
// Framework-agnostic: wrap your send function.
//   import { preflightGate } from "./payment-gateway.mjs";
//   const send = preflightGate(async (payment) => wallet.signAndSubmit(payment));
//   await send({ destination, amount, assetCode, assetIssuer, source });
import { HorizonProvider, preflightOne } from "../src/core.js";
import { buildRepairPlan } from "../src/repair.js";
export function preflightGate(sendFn, { network = "mainnet", allowRisky = false } = {}) {
  const client = new HorizonProvider(network);
  return async (payment) => {
    const result = await preflightOne(payment, client, { includeContext: true });
    if (result.status === "GO" || (allowRisky && result.status === "RISKY"))
      return { sent: true, verdict: result, tx: await sendFn(payment) };
    const plan = buildRepairPlan(result, {});
    return { sent: false, verdict: result, repairPlan: plan,
      reason: `Blocked before signing: ${result.status} (${result.findings.map(f => f.code).join(", ")}). Repair plan: ${plan.status}.` };
  };
}
