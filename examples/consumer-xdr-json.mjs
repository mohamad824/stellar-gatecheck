// Consumer integration proof: run the CLI exactly as an external
// integrator would (`check --repair --xdr --json`), parse stdout as
// JSON, and decode every unsigned XDR with the Stellar SDK.
// Live mainnet read-only; nothing is signed or sent. Exit 1 is the
// CLI's WILL_FAIL signal for the look-alike row, not a crash.
//   node examples/consumer-xdr-json.mjs
import { spawnSync } from "node:child_process";
import * as SDK from "@stellar/stellar-sdk";

const DEST = "GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH";
const LOOKALIKE = "GAVU7F5JQFKGWNJXAEML466TBS6J6APVWRWOVN5KWOTPBPMRFJF2NX5Y";
const run = spawnSync(process.execPath,
  ["cli.mjs", "check", DEST, "25", `USDC:${LOOKALIKE}`,
   "--from", "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
   "--repair", "--xdr", "--json"],
  { cwd: new URL("..", import.meta.url), encoding: "utf8",
    timeout: 120_000 });
if (!run.stdout) throw new Error(`CLI produced no stdout: ${run.stderr}`);
const payload = JSON.parse(run.stdout); // the consumer contract
console.log(`verdict=${payload.result.status} plan=${payload.plan.status} ` +
  `cliExit=${run.status} ledger=${payload.result.provenance?.ledgerSequence}`);
let decoded = 0;
for (const step of payload.plan.steps) {
  if (step.unsignedXdr) {
    const tx = SDK.TransactionBuilder.fromXDR(
      step.unsignedXdr, SDK.Networks.PUBLIC);
    if (tx.signatures.length !== 0)
      throw new Error(`step ${step.kind} XDR is signed; refusing`);
    decoded++;
    console.log(`  ${step.kind}: unsigned XDR decoded, ` +
      `source=${tx.source.slice(0, 8)}… ops=${tx.operations.map((o) => o.type).join(",")}`);
  } else if (step.xdrWithheld)
    console.log(`  ${step.kind}: XDR withheld (exclusive alternative)`);
  else if (step.xdrError)
    console.log(`  ${step.kind}: XDR unavailable (${step.xdrError})`);
  else console.log(`  ${step.kind}: instruction only, no XDR`);
}
if (decoded === 0) throw new Error("no unsigned XDR in CLI JSON payload");
console.log(`consumer OK: ${decoded} unsigned XDR decoded from --json`);
