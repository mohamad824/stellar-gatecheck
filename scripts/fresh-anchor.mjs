import { readFileSync } from "node:fs";
import * as sdk from "@stellar/stellar-sdk";
const { gatecheckBatch, HorizonClient } = await import("../src/core.js").catch(async () => {
  const core = await import("../src/core.js");
  const prov = await import("../src/provider.js");
  return { gatecheckBatch: core.gatecheckBatch, HorizonClient: prov.HorizonProvider || prov.HorizonClient };
});
const rows = [{ destination: "GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH", amount: "25", assetCode: "USDC", assetIssuer: "GAVU7F5JQFKGWNJXAEML466TBS6J6APVWRWOVN5KWOTPBPMRFJF2NX5Y", memo: "" }];
const [r] = await gatecheckBatch(rows, new HorizonClient("mainnet"));
console.log(JSON.stringify({ status: r.status, receipt: r.receipt }, null, 2));
const digest = r.receipt.digest;
const text = readFileSync(process.env.HOME + "/.config/stellar/identity/preflight-anchor.toml", "utf8");
const seed = text.match(/seed_phrase\s*=\s*"([^"]+)"/);
const secret = text.match(/secret_key\s*=\s*"([^"]+)"/) || text.match(/(S[A-Z2-7]{55})/);
let kp;
if (seed) {
  const { pbkdf2Sync, createHmac } = await import("node:crypto");
  const seedBytes = pbkdf2Sync(seed[1].normalize("NFKD"), "mnemonic", 2048, 64, "sha512");
  let I = createHmac("sha512", "ed25519 seed").update(seedBytes).digest();
  let k = I.subarray(0, 32), c = I.subarray(32);
  for (const idx of [44, 148, 0]) {
    const buf = Buffer.alloc(37); buf[0] = 0; k.copy(buf, 1); buf.writeUInt32BE(idx + 0x80000000, 33);
    I = createHmac("sha512", c).update(buf).digest(); k = I.subarray(0, 32); c = I.subarray(32);
  }
  kp = sdk.Keypair.fromRawEd25519Seed(k);
} else kp = sdk.Keypair.fromSecret(secret[1]);
const server = new sdk.rpc.Server("https://soroban-testnet.stellar.org");
const contractId = "CDOVYVW55L2LN2CGDDLBKI2YMK34R7ASFLHDPANUGSD7PCLIFUYGG2KC";
const contract = new sdk.Contract(contractId);
const account = await server.getAccount(kp.publicKey());
const codes = { GO: 0, RISKY: 1, WILL_FAIL: 2, ERROR: 3 };
let tx = new sdk.TransactionBuilder(account, { fee: sdk.BASE_FEE, networkPassphrase: sdk.Networks.TESTNET })
  .addOperation(contract.call("anchor", sdk.Address.fromString(kp.publicKey()).toScVal(),
    sdk.xdr.ScVal.scvBytes(Buffer.from(digest, "hex")), sdk.xdr.ScVal.scvU32(codes[r.status])))
  .setTimeout(300).build();
tx = await server.prepareTransaction(tx);
tx.sign(kp);
const sent = await server.sendTransaction(tx);
if (sent.status === "ERROR") throw new Error(JSON.stringify(sent.errorResult));
let got = await server.getTransaction(sent.hash);
for (let i = 0; i < 30 && got.status === "NOT_FOUND"; i++) { await new Promise(s => setTimeout(s, 2000)); got = await server.getTransaction(sent.hash); }
console.log(JSON.stringify({ anchorTx: sent.hash, status: got.status, ledger: got.ledger, digest, verdict: r.status, checkedAt: r.receipt.checkedAt || r.provenance?.checkedAt, receiptLedger: r.receipt.ledgerSequence || r.provenance?.ledgerSequence }, null, 2));
