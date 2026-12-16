// Regression: CLI `check --repair --xdr --json` dropped the unsigned
// XDR (it was only built while printing text), so JSON integrations
// lost the signing material. XDR is now attached to the plan steps
// before output — one shape for CLI text, CLI JSON, and MCP.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as SDK from "@stellar/stellar-sdk";
import { attachUnsignedXdr } from "../src/xdr.js";

const DEST = "GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH";
const ISSUER = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
const MISSING = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

test("attachUnsignedXdr: JSON plan carries unsigned XDR, alternative withheld", async () => {
  const client = {
    network: "testnet",
    getAccount: async (id) => id === MISSING ? null : { sequence: "12345" },
    getLatestLedger: async () => ({ sequence: 1 }),
  };
  const plan = { steps: [
    { kind: "change_trust", signer: DEST, execution: "primary",
      params: { assetCode: "USDC", assetIssuer: ISSUER, limit: "25.0000000" } },
    { kind: "claimable_fallback", signer: ISSUER, execution: "alternative",
      params: { destination: DEST, amount: "25", assetCode: "USDC",
        assetIssuer: ISSUER, windowDays: 30 } },
    { kind: "top_up_sender", signer: DEST, params: {} },
    { kind: "payment", signer: MISSING, execution: "primary",
      params: { destination: DEST, amount: "5", assetCode: "XLM",
        assetIssuer: "", memo: "" } },
    { kind: "payment", signer: null, params: {} },
  ] };
  const input = { destination: DEST, amount: "25", assetCode: "USDC",
    assetIssuer: ISSUER, memo: "", source: ISSUER };
  await attachUnsignedXdr(plan, input, client, SDK);

  // The exact CLI --json payload shape: plan steps serialized.
  const parsed = JSON.parse(JSON.stringify({ plan }));
  const [trust, alternative, topUp, broken, unsigned] = parsed.plan.steps;
  assert.equal(typeof trust.unsignedXdr, "string");
  const tx = SDK.TransactionBuilder.fromXDR(
    trust.unsignedXdr, SDK.Networks.TESTNET);
  assert.equal(tx.signatures.length, 0, "XDR is unsigned");
  assert.equal(tx.operations[0].type, "changeTrust");
  assert.equal(tx.source, DEST);
  // Exclusive alternative material stays withheld beside the primary.
  assert.equal(alternative.unsignedXdr, null);
  assert.match(alternative.xdrWithheld, /exclusive alternative/);
  // Instruction-only steps stay bare; build failures surface as data.
  assert.equal(topUp.unsignedXdr, undefined);
  assert.match(broken.xdrError, /does not exist/);
  assert.equal(unsigned.unsignedXdr, undefined);

  // CLI wiring guard: --xdr attaches before JSON output and implies
  // --repair, so the flag is never silently dropped again.
  const cli = readFileSync(new URL("../cli.mjs", import.meta.url), "utf8");
  assert.match(cli, /attachUnsignedXdr\(plan, freshResult\.input/);
  assert.match(cli, /args\.includes\("--repair"\) \|\| args\.includes\("--xdr"\)/);

  // Consumer + consistency + host-approval examples ship and MCP
  // handoff can require a host signature (authenticated approval).
  for (const f of ["consumer-xdr-json.mjs",
      "consumer-xdr-consistency.mjs", "host-approval.mjs"])
    assert.ok(readFileSync(new URL(`../examples/${f}`, import.meta.url),
      "utf8").length > 0, `examples/${f} exists`);
  const mcp = readFileSync(new URL("../mcp.mjs", import.meta.url), "utf8");
  assert.match(mcp, /GATECHECK_APPROVAL_PUBLIC_KEY_B64/);
  assert.match(mcp, /trustedVerifier: APPROVAL_VERIFIER/);
  assert.match(mcp, /APPROVAL_VERIFIER_ERROR/);
});
