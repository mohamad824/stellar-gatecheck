// MCP vs CLI XDR consistency: the same payment through
// `cli.mjs check --repair --xdr --json` and MCP `gatecheck_repair`
// (includeXdr) must yield the same repair steps carrying semantically
// identical unsigned XDR. Byte equality is NOT required: sequence
// numbers and timebounds are read fresh per surface, so the decoded
// operations (source, type, destination, amount, asset) are compared
// instead. Live mainnet read-only; nothing is signed or sent.
//   node examples/consumer-xdr-consistency.mjs
import { spawn, spawnSync } from "node:child_process";
import * as SDK from "@stellar/stellar-sdk";

const ROOT = new URL("..", import.meta.url);
const DEST = "GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH";
const LOOKALIKE = "GAVU7F5JQFKGWNJXAEML466TBS6J6APVWRWOVN5KWOTPBPMRFJF2NX5Y";
const PAYMENT = { destination: DEST, amount: "25", assetCode: "USDC",
  assetIssuer: LOOKALIKE, memo: "",
  source: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN" };

function semantic(xdr) {
  if (!xdr) return null;
  const tx = SDK.TransactionBuilder.fromXDR(xdr, SDK.Networks.PUBLIC);
  if (tx.signatures.length !== 0) throw new Error("signed XDR refused");
  return { source: tx.source, ops: tx.operations.map((o) => ({
    type: o.type, source: o.source ?? null,
    destination: o.destination ?? null, amount: o.amount ?? null,
    asset: o.asset ? `${o.asset.code}:${o.asset.issuer ?? ""}` : null,
    limit: o.limit ?? null })) };
}
const shape = (plan) => plan.steps.map((s) => ({
  kind: s.kind, execution: s.execution ?? "primary",
  withheld: Boolean(s.xdrWithheld), xdr: semantic(s.unsignedXdr) }));

const cli = spawnSync(process.execPath,
  ["cli.mjs", "check", DEST, "25", `USDC:${LOOKALIKE}`,
   "--from", PAYMENT.source, "--repair", "--xdr", "--json"],
  { cwd: ROOT, encoding: "utf8", timeout: 120_000 });
const cliPlan = JSON.parse(cli.stdout).plan;

const mcpPlan = await new Promise((resolve, reject) => {
  const proc = spawn(process.execPath, ["mcp.mjs"], { cwd: ROOT });
  let buf = "";
  const timer = setTimeout(() => { proc.kill(); reject(new Error("MCP timeout")); }, 120_000);
  proc.stdout.on("data", (d) => {
    buf += d;
    for (const line of buf.split("\n")) {
      if (!line.trim()) continue;
      try {
        const msg = JSON.parse(line);
        if (msg.id === 2) {
          clearTimeout(timer); proc.kill();
          const text = msg.result?.content?.[0]?.text;
          resolve(JSON.parse(text).plan);
        }
      } catch { /* partial line */ }
    }
  });
  proc.on("error", reject);
  proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1,
    method: "initialize", params: {} }) + "\n");
  proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2,
    method: "tools/call", params: { name: "gatecheck_repair",
      arguments: { ...PAYMENT, includeXdr: true } } }) + "\n");
});

const a = shape(cliPlan), b = shape(mcpPlan);
console.log(`CLI steps: ${a.map((s) => s.kind).join(", ")}`);
console.log(`MCP steps: ${b.map((s) => s.kind).join(", ")}`);
if (JSON.stringify(a) !== JSON.stringify(b)) {
  console.error("MISMATCH\nCLI:", JSON.stringify(a, null, 2),
    "\nMCP:", JSON.stringify(b, null, 2));
  process.exit(1);
}
console.log(`consistent: ${a.length} steps, ` +
  `${a.filter((s) => s.xdr).length} unsigned XDR semantically identical ` +
  "(sequence/timebounds excluded: read fresh per surface)");
