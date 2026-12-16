// Wallet integration example (SEP-7 + unsigned-XDR handoff, SEP-43-style
// signTransaction contract): Pre-Flight checks and proposes; the wallet
// signs. No keys ever enter Pre-Flight.
//   node examples/wallet-handoff.mjs <destination> <amount> [CODE:ISSUER] [--from G...]
import { HorizonProvider, preflightOne, sep7PayLink } from "../src/core.js";
import { buildRepairPlan } from "../src/repair.js";
import { createProposal } from "../src/approval.js";
const [destination, amount, asset] = process.argv.slice(2);
const from = process.argv.includes("--from") ? process.argv[process.argv.indexOf("--from") + 1] : "";
const [assetCode, assetIssuer] = asset ? asset.split(":") : ["XLM", ""];
const payment = { destination, amount, assetCode, assetIssuer: assetIssuer || "", source: from };
const client = new HorizonProvider("mainnet");
const result = await preflightOne(payment, client, { includeContext: true });
const plan = buildRepairPlan(result, {});
const proposal = await createProposal(result, plan, client.network);
console.log(JSON.stringify({ verdict: result.status, provenance: result.provenance,
  sep7PayLink: result.status === "GO" ? sep7PayLink(payment) : null,
  proposal, next: "Show proposal to the human; on approval call signingHandoff (src/approval.js) and pass unsigned XDR to wallet signTransaction(xdr, {networkPassphrase})." }, null, 2));
