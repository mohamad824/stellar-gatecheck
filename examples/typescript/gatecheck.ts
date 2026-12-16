// TypeScript SDK example. Types ship for all 35 exports (root + 34
// subpaths, package "exports" types conditions; dynamic APIs are
// permissive any-typed by design). npm run typecheck verifies the
// consumer project importing every subpath.
//   Published on npm as stellar-gatecheck@2.1.0 (2026-12-16);
//   imports below are relative clone paths so the example runs
//   inside the repo without installing.
//   npm run typecheck   (pinned typescript 5.9.3; checks all 35 exports)
import { HorizonProvider, gatecheckOne, gatecheckBatch, summarize } from "../../src/core.js";
import type { PaymentInput, Verdict } from "../../src/core.js";
// Subpath imports (all typed, e.g. repair/claimable/tracking/xdr/provider):
// import { buildRepairPlanFresh } from "../../src/repair.js";
// import { simulateSavings } from "../../src/savings.js";

const client = new HorizonProvider("mainnet");

async function gate(payment: PaymentInput): Promise<"send" | "block"> {
  const result: Verdict = await gatecheckOne(payment, client, { includeContext: true });
  // Persist result.provenance + result.receipt.digest with your payment
  // record. GO describes ledger state at check time, not a guarantee:
  // re-run immediately before signing. ERROR must never be treated as GO.
  if (result.status === "GO") return "send";
  console.error("blocked:", result.status, result.findings.map((f) => f.code));
  return "block";
}

const rows: PaymentInput[] = [
  { destination: "G...", amount: "25", assetCode: "USDC", assetIssuer: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN", source: "G..." },
];
const results = await gatecheckBatch(rows, client, {
  onProgress: (done: number, total: number) => console.error(`checked ${done}/${total}`),
});
console.log(summarize(results));
console.log(await gate(rows[0]));
