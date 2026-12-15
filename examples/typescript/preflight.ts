// TypeScript SDK example. Core types ship in src/core.d.ts (package
// "types" entry); subpath modules (repair/savings/...) are plain ESM, so
// their results are typed loosely here — narrow them in your own code.
//   npm install stellar-preflight   (once published; today: clone + npm install)
//   npx tsc examples/typescript/preflight.ts --module nodenext --target es2022
import { HorizonClient, preflightOne, preflightBatch, summarize } from "stellar-preflight";
import type { PaymentInput, Verdict } from "stellar-preflight";
// Subpath imports (untyped today; see docs/integration-guide.md):
// import { buildRepairPlan } from "stellar-preflight/repair";
// import { simulateSavings } from "stellar-preflight/savings";

const client = new HorizonClient("mainnet");

async function gate(payment: PaymentInput): Promise<"send" | "block"> {
  const result: Verdict = await preflightOne(payment, client, { includeContext: true });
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
const results = await preflightBatch(rows, client, {
  onProgress: (done: number, total: number) => console.error(`checked ${done}/${total}`),
});
console.log(summarize(results));
console.log(await gate(rows[0]));
