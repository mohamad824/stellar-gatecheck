// SDP-style disbursement CSV with mixed G/M/C/W wallet addresses,
// checked OFFLINE against fixture ledger records.
//
//   node examples/sdp-mixed-addresses.mjs
//
// Self-built example, not an official SDF/SDP plugin; no production SDP
// access, no network, no signing. Expected behaviour on current master
// (v2.1.5), stated as-is:
//   G... classic account   -> GO (fixture trustline present)
//   M... muxed account     -> GO (base account fixture; muxed id noted)
//   C... contract          -> WILL_FAIL contract_destination_not_classic_payment
//                             (a classic payment cannot pay a contract;
//                             SEP-41/SAC transfer is a different rail)
//   W... muxed contract    -> WILL_FAIL
//     (CAP-84)                muxed_contract_destination_not_classic_payment:
//                             W is validated (checksum + muxed id kept
//                             on verdict/receipt) but a classic payment
//                             cannot pay a muxed contract — SEP-41/SAC
//                             is the rail for W. Do not read it as GO.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { KNOWN_ISSUERS, evaluatePayment } from "../src/core.js";
import { parseSdpCsv, sdpRowsToPayments } from "../src/sdp.js";

const USDC_ISSUER = KNOWN_ISSUERS.USDC.issuer;
const BASE_ACCOUNT = "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H";

const csv = readFileSync(new URL("./sdp-mixed-addresses.csv", import.meta.url), "utf8");
const rows = parseSdpCsv(csv);
const entries = sdpRowsToPayments(rows, {
  assetCode: "USDC", assetIssuer: USDC_ISSUER, source: "", network: "mainnet",
});

// Fixture ledger record for the G/M base account (offline stand-in for a
// Horizon/RPC read; production code uses gatecheckBatch with a provider).
const fixtureCtx = {
  account: {
    id: BASE_ACCOUNT, subentry_count: 1, num_sponsoring: 0,
    num_sponsored: 0, data: {},
    balances: [{
      asset_type: "credit_alphanum4", asset_code: "USDC",
      asset_issuer: USDC_ISSUER, balance: "5.0000000", limit: "100.0000000",
      buying_liabilities: "0.0000000", is_authorized: true,
    }],
  },
  issuerAccount: {
    id: USDC_ISSUER, account_id: USDC_ISSUER,
    flags: { auth_required: false, auth_revocable: false,
      auth_immutable: false, auth_clawback_enabled: false },
  },
  baseReserve: 0.5, network: "mainnet",
  freshness: { state: "FRESH", ageSeconds: 0, maxAgeSeconds: 60 },
  checkedAt: new Date().toISOString(),
};

const EXPECTED = {
  "mixed-g": "GO",
  "mixed-m": "GO",
  "mixed-c": "WILL_FAIL",
  "mixed-w": "WILL_FAIL",
};
const EXPECTED_CODE = {
  "mixed-c": "contract_destination_not_classic_payment",
  "mixed-w": "muxed_contract_destination_not_classic_payment",
};

for (const entry of entries) {
  const verdict = evaluatePayment(entry.payment, fixtureCtx);
  const codes = verdict.findings.map((f) => f.code).join(", ");
  console.log(`${entry.sdp.paymentID} ${entry.payment.destination.slice(0, 1)}... ` +
    `amount=${entry.payment.amount} verdict=${verdict.status} findings=[${codes}]`);
  assert.equal(verdict.status, EXPECTED[entry.sdp.paymentID],
    entry.sdp.paymentID);
  const code = EXPECTED_CODE[entry.sdp.paymentID];
  if (code) assert.ok(verdict.findings.some((f) => f.code === code),
    `${entry.sdp.paymentID} finding ${code}`);
}

console.log("\nAll mixed-address assertions passed (offline fixture; " +
  "W is WILL_FAIL muxed_contract_destination_not_classic_payment, not GO).");
