// TypeScript SDK example. Types ship for core, provider, repair,
// claimable, tracking, xdr and sep41 entries (package "exports" types
// conditions); remaining subpaths are plain ESM.
//   Do NOT npm install stellar-preflight: that unscoped npm name is a
//   different project. Not published yet (scoped name integrated, publish pending):
//   git clone this repo + npm install; imports below are relative
//   clone paths (no bare "stellar-preflight" specifier until a scoped
//   package is published).
//   npx tsc examples/typescript/preflight.ts --module nodenext --target es2022
import { HorizonProvider, preflightOne, preflightBatch, summarize } from "../../src/core.js";
import type { PaymentInput, Verdict } from "../../src/core.js";
// Subpath imports (typed: repair/claimable/tracking/xdr/provider):
// import { buildRepairPlanFresh } from "../../src/repair.js";
// import { simulateSavings } from "../../src/savings.js";

const client = new HorizonProvider("mainnet");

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
