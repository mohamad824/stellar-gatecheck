// Deploy the Receipt Anchor contract to testnet and anchor one real
// verdict-receipt digest, then verify it back read-only.
// Secret comes from ANCHOR_SECRET env or a stellar-cli identity file
// (ANCHOR_IDENTITY_FILE); it is never printed. Testnet only by default.
import { readFileSync } from "node:fs";
import * as sdk from "@stellar/stellar-sdk";
import { verifyAnchor } from "../src/anchor.js";

const RPC_URL = process.env.ANCHOR_RPC_URL || "https://soroban-testnet.stellar.org";
const PASSPHRASE = process.env.ANCHOR_PASSPHRASE || sdk.Networks.TESTNET;
const WASM_PATH = process.env.ANCHOR_WASM ||
  "contracts/receipt-anchor/target/wasm32v1-none/release/receipt_anchor.wasm";
// Receipt digest to anchor (demo WILL_FAIL look-alike verdict by default
// is overridden by caller with a fresh digest).
const DIGEST = process.env.ANCHOR_DIGEST;
const STATUS = process.env.ANCHOR_STATUS || "WILL_FAIL";
const CODES = { GO: 0, RISKY: 1, WILL_FAIL: 2, ERROR: 3 };

function loadSecret() {
  if (process.env.ANCHOR_SECRET) return process.env.ANCHOR_SECRET.trim();
  const file = process.env.ANCHOR_IDENTITY_FILE;
  if (!file) throw new Error("set ANCHOR_SECRET or ANCHOR_IDENTITY_FILE");
  const text = readFileSync(file, "utf8");
  const m = text.match(/secret_key\s*=\s*"([^"]+)"/) || text.match(/(S[A-Z2-7]{55})/);
  if (!m) throw new Error("no secret found in identity file");
  return m[1];
}

const server = new sdk.rpc.Server(RPC_URL);
const keypair = sdk.Keypair.fromSecret(loadSecret());
const source = keypair.publicKey();

async function submit(tx, label) {
  const prepared = await server.prepareTransaction(tx);
  prepared.sign(keypair);
  const sent = await server.sendTransaction(prepared);
  if (sent.status === "ERROR") throw new Error(`${label} send error: ${JSON.stringify(sent.errorResult || sent)}`);
  let got = await server.getTransaction(sent.hash);
  for (let i = 0; i < 30 && got.status === "NOT_FOUND"; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    got = await server.getTransaction(sent.hash);
  }
  if (got.status !== "SUCCESS") throw new Error(`${label} not successful: ${got.status}`);
  console.log(`${label} tx: ${sent.hash} ledger ${got.ledger}`);
  return got;
}

async function buildTx(op) {
  const account = await server.getAccount(source);
  return new sdk.TransactionBuilder(account, { fee: sdk.BASE_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(op).setTimeout(300).build();
}

// 1. Upload WASM
const wasm = readFileSync(WASM_PATH);
const upload = await submit(await buildTx(sdk.Operation.uploadContractWasm({ wasm })), "upload");
const wasmHash = sdk.scValToNative(upload.returnValue);
const wasmHashHex = Buffer.from(wasmHash).toString("hex");
console.log(`wasm hash: ${wasmHashHex} (${wasm.length} bytes)`);

// 2. Create contract instance
const create = await submit(await buildTx(sdk.Operation.createCustomContract({
  address: new sdk.Address(source),
  wasmHash: Buffer.from(wasmHashHex, "hex"),
  salt: Buffer.alloc(32, 7),
})), "deploy");
const contractId = sdk.Address.fromScVal(create.returnValue).toString();
console.log(`contract id: ${contractId}`);

// 3. Anchor one real receipt digest (optional)
if (DIGEST) {
  const contract = new sdk.Contract(contractId);
  const anchorTx = await buildTx(contract.call("anchor",
    sdk.Address.fromString(source).toScVal(),
    sdk.xdr.ScVal.scvBytes(Buffer.from(DIGEST, "hex")),
    sdk.xdr.ScVal.scvU32(CODES[STATUS])));
  const anchored = await submit(anchorTx, "anchor");
  console.log(`anchor return: ${JSON.stringify(sdk.scValToNative(anchored.returnValue), (k, v) => typeof v === "bigint" ? v.toString() : v)}`);
  const verified = await verifyAnchor({
    sdk, contractId, digest: DIGEST, networkPassphrase: PASSPHRASE,
    rpcUrl: RPC_URL, sourceAccount: source,
  });
  console.log(`verify: ${JSON.stringify(verified)}`);
}
console.log(JSON.stringify({ contractId, wasmHash: wasmHashHex, deployer: source, network: "testnet" }));
