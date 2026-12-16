#!/usr/bin/env node
// Public benchmark: Stellar Pre-Flight vs the native Stellar SDK baseline.
//
// Two evidence tiers, labelled per row and never mixed silently:
//   - "mock":    designed payment rows evaluated against in-memory mock
//                Horizon fixtures (account JSON shaped like Horizon
//                responses). Ground truth is the designed protocol outcome
//                (result-code semantics), NOT a live attempt.
//   - "testnet": representative rows per category run against real Stellar
//                testnet: friendbot-funded throwaway accounts (secret keys
//                generated in memory, never written), verdict + SDK baseline
//                computed BEFORE each real payment attempt, attempt outcome
//                (hash / result codes) recorded.
//
// Baseline definition (honest): classic Stellar payments have no Horizon
// dry-run and Soroban RPC simulateTransaction rejects classic payment ops
// (probed live in testnet mode, recorded in the output). What the native
// SDK can do before submit is therefore:
//   sdkBuild     - local construction only: Asset / Operation.payment /
//                  Memo.text / TransactionBuilder. Catches syntax only.
//   sdkMemoGuard - sdkBuild + Horizon.Server.checkMemoRequired(tx), the
//                  SEP-29 guard submitTransaction runs before sending.
//                  Measured on testnet rows only (needs a real Horizon).
// "Submit and see the result code" is the ground-truth attempt, not a
// preflight: a failed classic tx still consumes fee + sequence.
//
// Metrics: unit = one payment row. Positive class = designed hazard/failure
// (expected WILL_FAIL or RISKY); negative = expected GO. A detector predicts
// positive when it flags the row before submit (Pre-Flight verdict != GO, or
// SDK construction/guard throws). FPR = FP/(FP+TN), FNR = FN/(FN+TP).
//
// Usage: node scripts/benchmark.mjs [--mock-only [--preserve-testnet]]
// --preserve-testnet re-runs only the mock suite and carries the previous
// testnet rows over verbatim (labelled with their original run date); the
// combined summary then mixes two run dates and says so.
// Writes data/benchmark.json and docs/benchmark.md from the actual run.
import { writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import * as SDK from "@stellar/stellar-sdk";
import { preflightOne, preflightBatch } from "../src/core.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => performance.now();

// ---------- deterministic mock identities (fixtures only, never funded) ----------
const addr = (label) =>
  SDK.Keypair.fromRawEd25519Seed(
    createHash("sha256").update("stellar-preflight-benchmark:" + label).digest(),
  ).publicKey();
export const MOCK_ADDR = {
  issuer: addr("issuer-usdc"), fakeIssuer: addr("issuer-fake-usdc"),
  eurcIssuer: addr("issuer-eurc"), eurcFake: addr("issuer-fake-eurc"),
  unknownIssuer: addr("issuer-unknown"), ghostIssuer: addr("issuer-ghost"),
  dest: addr("dest"), dest2: addr("dest2"),
  sender: addr("sender"), sender2: addr("sender2"), ghost: addr("ghost"),
};
const { issuer: ISS, fakeIssuer: FAKE, eurcIssuer: EISS, eurcFake: EFAKE,
  unknownIssuer: UISS, ghostIssuer: GISS, dest: DEST, dest2: DEST2,
  sender: SENDER, sender2: SENDER2, ghost: GHOST } = MOCK_ADDR;
const MOCK_REGISTRY = {
  USDC: { issuer: ISS, name: "Benchmark USDC" },
  EURC: { issuer: EISS, name: "Benchmark EURC" },
};
const muxed = (base, id) => new SDK.MuxedAccount(new SDK.Account(base, "0"), id).accountId();

// ---------- mock Horizon fixture builders ----------
const nat = (balance, sell = "0.0000000") =>
  ({ asset_type: "native", balance, selling_liabilities: sell, buying_liabilities: "0.0000000" });
const tl = (code, iss, o = {}) => ({
  asset_type: code.length <= 4 ? "credit_alphanum4" : "credit_alphanum12",
  asset_code: code, asset_issuer: iss,
  limit: o.limit ?? "1000.0000000", balance: o.balance ?? "100.0000000",
  buying_liabilities: o.buy ?? "0.0000000", selling_liabilities: o.sell ?? "0.0000000",
  is_authorized: o.auth ?? true, is_clawback_enabled: o.claw ?? false,
});
const acct = (balances, o = {}) => ({
  balances, subentry_count: o.sub ?? 1,
  num_sponsoring: o.sponsoring ?? 0, num_sponsored: o.sponsored ?? 0,
  data: o.data ?? {},
  // Complete Horizon-shaped flags record (partial flags are malformed
  // provider data and must never read as "all disabled").
  flags: { auth_required: false, auth_revocable: false,
    auth_immutable: false, auth_clawback_enabled: false, ...(o.flags ?? {}) },
});
const MEMO_DATA = { "config.memo_required": Buffer.from("1").toString("base64") };
const destAcct = (o = {}) => acct(o.balances ?? [nat("100.0000000"), tl("USDC", ISS)], o);
const senderAcct = (o = {}) =>
  acct(o.balances ?? [nat("100.0000000"), tl("USDC", ISS, { limit: "100000.0000000", balance: "500.0000000" })], o);
const issuerAcct = (flags = {}) => acct([nat("100.0000000")], { sub: 0, flags });

function defaultAccounts() {
  return {
    [DEST]: destAcct(), [DEST2]: destAcct(), [SENDER]: senderAcct(), [SENDER2]: senderAcct(),
    [ISS]: issuerAcct(), [FAKE]: issuerAcct(), [EISS]: issuerAcct(), [EFAKE]: issuerAcct(),
    [UISS]: issuerAcct(), [GISS]: null, [GHOST]: null,
  };
}
const baseInput = (o = {}) => ({
  destination: DEST, amount: "10", assetCode: "USDC", assetIssuer: ISS, memo: "", source: SENDER, ...o,
});

// One designed row (single) or a batch group (rows share one preflightBatch).
function S(id, category, name, expected, fixture, o = {}) {
  return { id, category, name, expected: [expected], fixture,
    inputs: [baseInput(o.input)], accounts: o.accounts ?? {}, feeStroops: o.feeStroops ?? 100 };
}
function G(id, category, name, expected, fixture, inputs, o = {}) {
  return { id, category, name, expected, fixture,
    inputs: inputs.map((i) => baseInput(i)), accounts: o.accounts ?? {}, feeStroops: o.feeStroops ?? 100 };
}

export function buildMockScenarios() {
  const noTrustDest = { [DEST]: destAcct({ balances: [nat("100.0000000")] }) };
  const memoDest = { [DEST]: destAcct({ data: MEMO_DATA }) };
  return [
    // ---- trustline failures ----
    S("T01", "trustline", "normal trustline payment", "GO", "dest trustline USDC limit 1000 bal 100; sender bal 500"),
    S("T02", "trustline", "no trustline", "WILL_FAIL", "dest has native only", { accounts: noTrustDest }),
    S("T03", "trustline", "trustline for wrong issuer only", "WILL_FAIL", "dest trusts USDC:fakeIssuer, payment is USDC:issuer",
      { accounts: { [DEST]: destAcct({ balances: [nat("100.0000000"), tl("USDC", FAKE)] }) } }),
    S("T04", "trustline", "amount over remaining capacity", "WILL_FAIL", "limit 100 bal 95, amount 10",
      { accounts: { [DEST]: destAcct({ balances: [nat("100.0000000"), tl("USDC", ISS, { limit: "100.0000000", balance: "95.0000000" })] }) } }),
    S("T05", "trustline", "exact remaining capacity", "GO", "limit 100 bal 95, amount 5",
      { input: { amount: "5" }, accounts: { [DEST]: destAcct({ balances: [nat("100.0000000"), tl("USDC", ISS, { limit: "100.0000000", balance: "95.0000000" })] }) } }),
    S("T06", "trustline", "over capacity by 1 stroop", "WILL_FAIL", "limit 100 bal 95, amount 5.0000001",
      { input: { amount: "5.0000001" }, accounts: { [DEST]: destAcct({ balances: [nat("100.0000000"), tl("USDC", ISS, { limit: "100.0000000", balance: "95.0000000" })] }) } }),
    S("T07", "trustline", "buying liabilities consume capacity", "WILL_FAIL", "limit 100 bal 90 buying 5, amount 6 (remaining 5)",
      { input: { amount: "6" }, accounts: { [DEST]: destAcct({ balances: [nat("100.0000000"), tl("USDC", ISS, { limit: "100.0000000", balance: "90.0000000", buy: "5.0000000" })] }) } }),
    S("T08", "trustline", "exact capacity after buying liabilities", "GO", "limit 100 bal 90 buying 5, amount 5",
      { input: { amount: "5" }, accounts: { [DEST]: destAcct({ balances: [nat("100.0000000"), tl("USDC", ISS, { limit: "100.0000000", balance: "90.0000000", buy: "5.0000000" })] }) } }),
    S("T09", "trustline", "zero-limit trustline", "WILL_FAIL", "limit 0 bal 0, amount 0.0000001",
      { input: { amount: "0.0000001" }, accounts: { [DEST]: destAcct({ balances: [nat("100.0000000"), tl("USDC", ISS, { limit: "0.0000000", balance: "0.0000000" })] }) } }),
    S("T10", "trustline", "trustline already full", "WILL_FAIL", "limit 100 bal 100, amount 0.0000001",
      { input: { amount: "0.0000001" }, accounts: { [DEST]: destAcct({ balances: [nat("100.0000000"), tl("USDC", ISS, { limit: "100.0000000", balance: "100.0000000" })] }) } }),
    S("T11", "trustline", "destination account does not exist (asset)", "WILL_FAIL", "dest 404 on Horizon",
      { input: { destination: GHOST } }),
    S("T12", "trustline", "asset code case mismatch", "WILL_FAIL", "dest trusts USDC, payment code is lowercase usdc (different asset)",
      { input: { assetCode: "usdc" } }),
    S("T13", "trustline", "one-stroop payment into open trustline", "GO", "amount 0.0000001, capacity 900",
      { input: { amount: "0.0000001" } }),
    S("T14", "trustline", "amount equals full limit from zero balance", "GO", "limit 1000 bal 0, amount 1000, sender bal 5000",
      { input: { amount: "1000" }, accounts: {
        [DEST]: destAcct({ balances: [nat("100.0000000"), tl("USDC", ISS, { balance: "0.0000000" })] }),
        [SENDER]: senderAcct({ balances: [nat("100.0000000"), tl("USDC", ISS, { limit: "100000.0000000", balance: "5000.0000000" })] }) } }),

    // ---- insufficient balance (sender side) ----
    S("I01", "insufficient-balance", "sender balance exactly amount", "GO", "sender USDC bal 10, amount 10",
      { accounts: { [SENDER]: senderAcct({ balances: [nat("100.0000000"), tl("USDC", ISS, { limit: "100000.0000000", balance: "10.0000000" })] }) } }),
    S("I02", "insufficient-balance", "sender 1 stroop short", "WILL_FAIL", "sender USDC bal 9.9999999, amount 10",
      { accounts: { [SENDER]: senderAcct({ balances: [nat("100.0000000"), tl("USDC", ISS, { limit: "100000.0000000", balance: "9.9999999" })] }) } }),
    S("I03", "insufficient-balance", "sender zero asset balance", "WILL_FAIL", "sender trustline bal 0, amount 10",
      { accounts: { [SENDER]: senderAcct({ balances: [nat("100.0000000"), tl("USDC", ISS, { limit: "100000.0000000", balance: "0.0000000" })] }) } }),
    S("I04", "insufficient-balance", "selling liabilities lock sender funds", "WILL_FAIL", "sender bal 100 selling 95, amount 10 (spendable 5)",
      { accounts: { [SENDER]: senderAcct({ balances: [nat("100.0000000"), tl("USDC", ISS, { limit: "100000.0000000", balance: "100.0000000", sell: "95.0000000" })] }) } }),
    S("I05", "insufficient-balance", "exact spendable after selling liabilities", "GO", "sender bal 100 selling 95, amount 5",
      { input: { amount: "5" }, accounts: { [SENDER]: senderAcct({ balances: [nat("100.0000000"), tl("USDC", ISS, { limit: "100000.0000000", balance: "100.0000000", sell: "95.0000000" })] }) } }),
    S("I06", "insufficient-balance", "sender has no trustline", "WILL_FAIL", "sender native only",
      { accounts: { [SENDER]: senderAcct({ balances: [nat("100.0000000")] }) } }),
    S("I07", "insufficient-balance", "sender account does not exist", "WILL_FAIL", "source 404 on Horizon",
      { input: { source: GHOST } }),
    S("I08", "insufficient-balance", "native exact spendable incl fee", "GO", "sender native 11.00001, reserve 1, amount 10 + fee 0.00001",
      { input: { assetCode: "XLM", assetIssuer: "" },
        accounts: { [SENDER]: senderAcct({ sub: 0, balances: [nat("11.0000100")] }) } }),
    S("I09", "insufficient-balance", "native 1 stroop short incl fee", "WILL_FAIL", "sender native 11.0000099, reserve 1, amount 10 + fee",
      { input: { assetCode: "XLM", assetIssuer: "" },
        accounts: { [SENDER]: senderAcct({ sub: 0, balances: [nat("11.0000099")] }) } }),
    S("I10", "insufficient-balance", "native amount over total balance", "WILL_FAIL", "sender native 100, amount 200",
      { input: { assetCode: "XLM", assetIssuer: "", amount: "200" } }),
    S("I11", "insufficient-balance", "amount over sender balance, dest capacity fine", "WILL_FAIL", "sender bal 500, amount 600, dest remaining 900",
      { input: { amount: "600" } }),
    S("I12", "insufficient-balance", "sender holds look-alike, pays known asset", "WILL_FAIL", "sender trusts USDC:fake only, payment USDC:issuer",
      { accounts: { [SENDER]: senderAcct({ balances: [nat("100.0000000"), tl("USDC", FAKE, { limit: "100000.0000000", balance: "500.0000000" })] }) } }),
    S("I13", "insufficient-balance", "recipient-only check, sender unknown", "GO", "no source supplied; recipient ready (sender readiness out of scope)",
      { input: { source: "" } }),
    S("I14", "insufficient-balance", "recipient-only check still catches no-trust", "WILL_FAIL", "no source; dest has no trustline",
      { input: { source: "" }, accounts: noTrustDest }),

    // ---- memo requirements ----
    S("M01", "memo", "memo-required, no memo", "WILL_FAIL", "dest config.memo_required=1, memo empty (funds would arrive uncredited)",
      { accounts: memoDest }),
    S("M02", "memo", "memo-required with memo", "GO", "dest memo_required, memo invoice-42",
      { input: { memo: "invoice-42" }, accounts: memoDest }),
    S("M03", "memo", "muxed destination to memo-required account", "GO", "M-address embeds id, no memo",
      { input: { destination: muxed(DEST, "424242") }, accounts: memoDest }),
    S("M04", "memo", "muxed plus memo ambiguity", "RISKY", "M-address and memo both set; receivers may reconcile on either",
      { input: { destination: muxed(DEST, "424242"), memo: "invoice-42" } }),
    S("M05", "memo", "memo exactly 28 bytes", "GO", "28 ASCII chars",
      { input: { memo: "x".repeat(28) }, accounts: memoDest }),
    S("M06", "memo", "memo 29 bytes", "WILL_FAIL", "MEMO_TEXT limit is 28 bytes; tx cannot be built",
      { input: { memo: "x".repeat(29) } }),
    S("M07", "memo", "unicode memo exactly 28 bytes", "GO", "14 x é = 28 UTF-8 bytes",
      { input: { memo: "é".repeat(14) }, accounts: memoDest }),
    S("M08", "memo", "unicode memo 30 bytes", "WILL_FAIL", "15 x é = 30 UTF-8 bytes",
      { input: { memo: "é".repeat(15) } }),
    S("M09", "memo", "no memo required, no memo", "GO", "plain dest, empty memo"),
    S("M10", "memo", "no memo required, memo present", "GO", "plain dest, memo hello",
      { input: { memo: "hello" } }),
    S("M11", "memo", "memo-required, whitespace-only memo", "WILL_FAIL", "memo is three spaces: buildable, but credits nothing at a pooled account",
      { input: { memo: "   " }, accounts: memoDest }),
    S("M12", "memo", "memo-required, wrong memo content", "RISKY", "receiver issued invoice-42, payment carries invoice-999 (content not provable on-chain)",
      { input: { memo: "invoice-999" }, accounts: memoDest }),
    S("M13", "memo", "muxed destination bad checksum", "WILL_FAIL", "M-address last char flipped",
      { input: { destination: muxed(DEST, "424242").slice(0, -1) + "A" } }),
    S("M14", "memo", "memo-required and no trustline and no memo", "WILL_FAIL", "two independent failures",
      { accounts: { [DEST]: destAcct({ balances: [nat("100.0000000")], data: MEMO_DATA }) } }),

    // ---- authorization restrictions ----
    S("A01", "authorization", "destination trustline unauthorized", "WILL_FAIL", "auth_required asset, dest is_authorized=false",
      { accounts: { [DEST]: destAcct({ balances: [nat("100.0000000"), tl("USDC", ISS, { auth: false })] }),
                    [ISS]: issuerAcct({ auth_required: true, auth_revocable: true }) } }),
    S("A02", "authorization", "sender trustline unauthorized", "WILL_FAIL", "sender is_authorized=false",
      { accounts: { [SENDER]: senderAcct({ balances: [nat("100.0000000"), tl("USDC", ISS, { limit: "100000.0000000", balance: "500.0000000", auth: false })] }),
                    [ISS]: issuerAcct({ auth_required: true, auth_revocable: true }) } }),
    S("A03", "authorization", "both trustlines unauthorized", "WILL_FAIL", "sender and dest is_authorized=false",
      { accounts: { [DEST]: destAcct({ balances: [nat("100.0000000"), tl("USDC", ISS, { auth: false })] }),
                    [SENDER]: senderAcct({ balances: [nat("100.0000000"), tl("USDC", ISS, { limit: "100000.0000000", balance: "500.0000000", auth: false })] }),
                    [ISS]: issuerAcct({ auth_required: true, auth_revocable: true }) } }),
    S("A04", "authorization", "clawback-enabled trustline", "RISKY", "issuer auth_clawback_enabled, dest trustline clawback-enabled; payment succeeds, issuer can claw back",
      { accounts: { [DEST]: destAcct({ balances: [nat("100.0000000"), tl("USDC", ISS, { claw: true })] }),
                    [ISS]: issuerAcct({ auth_revocable: true, auth_clawback_enabled: true }) } }),
    S("A05", "authorization", "clawback issuer, pre-clawback trustline", "GO", "issuer clawback on, dest trustline is_clawback_enabled=false",
      { accounts: { [ISS]: issuerAcct({ auth_revocable: true, auth_clawback_enabled: true }) } }),
    S("A06", "authorization", "revocable issuer only", "GO", "issuer can freeze, standard for regulated assets; payment itself succeeds",
      { accounts: { [ISS]: issuerAcct({ auth_revocable: true }) } }),
    S("A07", "authorization", "auth-required issuer, dest authorized", "GO", "is_authorized=true",
      { accounts: { [ISS]: issuerAcct({ auth_required: true, auth_revocable: true }) } }),
    S("A08", "authorization", "auth-required + clawback, authorized", "RISKY", "authorized but clawback-enabled trustline",
      { accounts: { [DEST]: destAcct({ balances: [nat("100.0000000"), tl("USDC", ISS, { claw: true })] }),
                    [ISS]: issuerAcct({ auth_required: true, auth_revocable: true, auth_clawback_enabled: true }) } }),
    S("A09", "authorization", "unauthorized, one-stroop amount", "WILL_FAIL", "amount size does not bypass authorization",
      { input: { amount: "0.0000001" },
        accounts: { [DEST]: destAcct({ balances: [nat("100.0000000"), tl("USDC", ISS, { auth: false })] }),
                    [ISS]: issuerAcct({ auth_required: true, auth_revocable: true }) } }),
    S("A10", "authorization", "issuer flags unreadable", "RISKY", "issuer account fetch fails; freeze/clawback unverified",
      { accounts: { [ISS]: "THROW" } }),
    S("A11", "authorization", "unauthorized and line full", "WILL_FAIL", "dest unauthorized and amount over capacity",
      { accounts: { [DEST]: destAcct({ balances: [nat("100.0000000"), tl("USDC", ISS, { auth: false, limit: "100.0000000", balance: "95.0000000" })] }),
                    [ISS]: issuerAcct({ auth_required: true, auth_revocable: true }) } }),
    S("A12", "authorization", "auth-required, exact sender balance", "GO", "authorized both sides, sender bal = amount",
      { accounts: { [SENDER]: senderAcct({ balances: [nat("100.0000000"), tl("USDC", ISS, { limit: "100000.0000000", balance: "10.0000000" })] }),
                    [ISS]: issuerAcct({ auth_required: true, auth_revocable: true }) } }),
    S("A13", "authorization", "trustline without is_authorized field", "RISKY", "field absent = malformed/incomplete provider data since audit-8 completeness rules; RISKY, never assumed authorized",
      { accounts: { [DEST]: destAcct({ balances: [nat("100.0000000"),
        { asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: ISS,
          limit: "1000.0000000", balance: "100.0000000", buying_liabilities: "0.0000000", selling_liabilities: "0.0000000" }] }) } }),
    S("A14", "authorization", "unauthorized and memo missing", "WILL_FAIL", "dest unauthorized + memo_required without memo",
      { accounts: { [DEST]: destAcct({ data: MEMO_DATA, balances: [nat("100.0000000"), tl("USDC", ISS, { auth: false })] }),
                    [ISS]: issuerAcct({ auth_required: true, auth_revocable: true }) } }),

    // ---- issuer identity mismatches ----
    S("S01", "issuer-identity", "known USDC issuer", "GO", "issuer matches registry"),
    S("S02", "issuer-identity", "look-alike USDC issuer", "RISKY", "dest+sender trust USDC:fakeIssuer; payment succeeds delivering a different asset",
      { input: { assetIssuer: FAKE }, accounts: {
        [DEST]: destAcct({ balances: [nat("100.0000000"), tl("USDC", FAKE)] }),
        [SENDER]: senderAcct({ balances: [nat("100.0000000"), tl("USDC", FAKE, { limit: "100000.0000000", balance: "500.0000000" })] }) } }),
    S("S03", "issuer-identity", "look-alike EURC issuer", "RISKY", "EURC from fake issuer, both sides trust it",
      { input: { assetCode: "EURC", assetIssuer: EFAKE }, accounts: {
        [DEST]: destAcct({ balances: [nat("100.0000000"), tl("EURC", EFAKE)] }),
        [SENDER]: senderAcct({ balances: [nat("100.0000000"), tl("EURC", EFAKE, { limit: "100000.0000000", balance: "500.0000000" })] }) } }),
    S("S04", "issuer-identity", "known EURC issuer", "GO", "issuer matches registry",
      { input: { assetCode: "EURC", assetIssuer: EISS }, accounts: {
        [DEST]: destAcct({ balances: [nat("100.0000000"), tl("EURC", EISS)] }),
        [SENDER]: senderAcct({ balances: [nat("100.0000000"), tl("EURC", EISS, { limit: "100000.0000000", balance: "500.0000000" })] }) } }),
    S("S05", "issuer-identity", "unknown code, no registry entry", "GO", "XYZ from unknown issuer; no canonical issuer asserted, dest trusts it",
      { input: { assetCode: "XYZ", assetIssuer: UISS }, accounts: {
        [DEST]: destAcct({ balances: [nat("100.0000000"), tl("XYZ", UISS)] }),
        [SENDER]: senderAcct({ balances: [nat("100.0000000"), tl("XYZ", UISS, { limit: "100000.0000000", balance: "500.0000000" })] }) } }),
    S("S06", "issuer-identity", "unknown code, second issuer", "GO", "XYZ from a different issuer than S05; still no canonical issuer to mismatch",
      { input: { assetCode: "XYZ", assetIssuer: FAKE }, accounts: {
        [DEST]: destAcct({ balances: [nat("100.0000000"), tl("XYZ", FAKE)] }),
        [SENDER]: senderAcct({ balances: [nat("100.0000000"), tl("XYZ", FAKE, { limit: "100000.0000000", balance: "500.0000000" })] }) } }),
    S("S07", "issuer-identity", "lowercase usdc from fake issuer", "RISKY", "operator intends Circle USDC; code usdc + fake issuer is a different asset both sides trust",
      { input: { assetCode: "usdc", assetIssuer: FAKE }, accounts: {
        [DEST]: destAcct({ balances: [nat("100.0000000"), tl("usdc", FAKE)] }),
        [SENDER]: senderAcct({ balances: [nat("100.0000000"), tl("usdc", FAKE, { limit: "100000.0000000", balance: "500.0000000" })] }) } }),
    S("S08", "issuer-identity", "asset code with trailing space", "GO", "code 'USDC ' trims to USDC; dest trusts USDC:issuer",
      { input: { assetCode: "USDC " } }),
    S("S09", "issuer-identity", "issuer address bad checksum", "WILL_FAIL", "issuer last char flipped",
      { input: { assetIssuer: ISS.slice(0, -1) + "A" } }),
    S("S10", "issuer-identity", "muxed address as issuer", "WILL_FAIL", "issuer must be a G account, not M",
      { input: { assetIssuer: muxed(ISS, "7") } }),
    S("S11", "issuer-identity", "non-native asset named XLM", "RISKY", "code XLM with an issuer is not native XLM; both sides trust XLM:fakeIssuer",
      { input: { assetCode: "XLM", assetIssuer: FAKE }, accounts: {
        [DEST]: destAcct({ balances: [nat("100.0000000"), tl("XLM", FAKE)] }),
        [SENDER]: senderAcct({ balances: [nat("100.0000000"), tl("XLM", FAKE, { limit: "100000.0000000", balance: "500.0000000" })] }) } }),
    S("S12", "issuer-identity", "empty code with issuer", "WILL_FAIL", "ambiguous: not native XLM, no asset code",
      { input: { assetCode: "", assetIssuer: ISS } }),
    S("S13", "issuer-identity", "12-char asset code", "GO", "ABCDEFGHIJKL from unknown issuer, both sides trust it",
      { input: { assetCode: "ABCDEFGHIJKL", assetIssuer: UISS }, accounts: {
        [DEST]: destAcct({ balances: [nat("100.0000000"), tl("ABCDEFGHIJKL", UISS)] }),
        [SENDER]: senderAcct({ balances: [nat("100.0000000"), tl("ABCDEFGHIJKL", UISS, { limit: "100000.0000000", balance: "500.0000000" })] }) } }),
    S("S14", "issuer-identity", "13-char asset code", "WILL_FAIL", "over the 12-char protocol limit",
      { input: { assetCode: "ABCDEFGHIJKLM", assetIssuer: UISS } }),

    // ---- reserve / fee constraints ----
    S("R01", "reserve-fee", "dest below min reserve receives XLM", "GO", "dest native 0.5, min reserve 1.5; receiving still succeeds",
      { input: { assetCode: "XLM", assetIssuer: "", amount: "5" },
        accounts: { [DEST]: destAcct({ balances: [nat("0.5000000"), tl("USDC", ISS)] }) } }),
    S("R02", "reserve-fee", "dest below min reserve receives asset", "GO", "dest native 0.5 below reserve, trustline open",
      { accounts: { [DEST]: destAcct({ balances: [nat("0.5000000"), tl("USDC", ISS)] }) } }),
    S("R03", "reserve-fee", "sender spendable XLM zero, asset payment", "WILL_FAIL", "sender native = reserve 1.5 exactly; fee cannot be paid",
      { accounts: { [SENDER]: senderAcct({ balances: [nat("1.5000000"), tl("USDC", ISS, { limit: "100000.0000000", balance: "500.0000000" })] }) } }),
    S("R04", "reserve-fee", "sender spendable exactly base fee", "GO", "sender native 1.50001, reserve 1.5, fee 100 stroops (mock fee estimate)",
      { accounts: { [SENDER]: senderAcct({ balances: [nat("1.5000100"), tl("USDC", ISS, { limit: "100000.0000000", balance: "500.0000000" })] }) } }),
    S("R05", "reserve-fee", "sender spendable 99 stroops", "WILL_FAIL", "1 stroop under the 100-stroop fee",
      { accounts: { [SENDER]: senderAcct({ balances: [nat("1.5000099"), tl("USDC", ISS, { limit: "100000.0000000", balance: "500.0000000" })] }) } }),
    S("R06", "reserve-fee", "many subentries raise reserve", "WILL_FAIL", "sender 20 subentries, reserve 11, native 11.5, amount 1 XLM",
      { input: { assetCode: "XLM", assetIssuer: "", amount: "1" },
        accounts: { [SENDER]: senderAcct({ sub: 20, balances: [nat("11.5000000")] }) } }),
    S("R07", "reserve-fee", "sponsoring raises reserve", "WILL_FAIL", "sender sponsoring 2, reserve 2, native 2.5, amount 1 XLM",
      { input: { assetCode: "XLM", assetIssuer: "", amount: "1" },
        accounts: { [SENDER]: senderAcct({ sub: 0, sponsoring: 2, balances: [nat("2.5000000")] }) } }),
    S("R08", "reserve-fee", "sponsored lowers reserve", "GO", "sender sub 1 sponsored 1, reserve 1, native 1.5, amount 0.4 XLM",
      { input: { assetCode: "XLM", assetIssuer: "", amount: "0.4" },
        accounts: { [SENDER]: senderAcct({ sub: 1, sponsored: 1, balances: [nat("1.5000000")] }) } }),
    S("R09", "reserve-fee", "payment op to nonexistent account, 0.5 XLM", "WILL_FAIL", "payment op cannot create an account (op_no_destination)",
      { input: { destination: GHOST, assetCode: "XLM", assetIssuer: "", amount: "0.5" } }),
    S("R10", "reserve-fee", "payment op to nonexistent account, 5 XLM", "WILL_FAIL", "even above create minimum, payment op fails; createAccount needed",
      { input: { destination: GHOST, assetCode: "XLM", assetIssuer: "", amount: "5" } }),
    S("R11", "reserve-fee", "native amount leaves exactly reserve + fee", "GO", "sender sub 3 reserve 2.5, native 12.50001, amount 10",
      { input: { assetCode: "XLM", assetIssuer: "" },
        accounts: { [SENDER]: senderAcct({ sub: 3, balances: [nat("12.5000100")] }) } }),
    S("R12", "reserve-fee", "conservative p90 fee estimate vs base fee", "GO",
      "fee estimate 100000 stroops (p90-style), sender spendable 0.005 XLM: base-fee tx would succeed, p90 estimate says no",
      { feeStroops: 100000,
        accounts: { [SENDER]: senderAcct({ balances: [nat("1.5050000"), tl("USDC", ISS, { limit: "100000.0000000", balance: "500.0000000" })] }) } }),

    // ---- batch capacity (groups; rows charged in order) ----
    G("B01", "batch-capacity", "two rows jointly over dest capacity", ["GO", "WILL_FAIL"],
      "dest remaining 10, rows 6 + 6",
      [{ amount: "6" }, { amount: "6" }],
      { accounts: { [DEST]: destAcct({ balances: [nat("100.0000000"), tl("USDC", ISS, { limit: "10.0000000", balance: "0.0000000" })] }) } }),
    G("B02", "batch-capacity", "two rows exactly dest capacity", ["GO", "GO"],
      "dest remaining 10, rows 5 + 5",
      [{ amount: "5" }, { amount: "5" }],
      { accounts: { [DEST]: destAcct({ balances: [nat("100.0000000"), tl("USDC", ISS, { limit: "10.0000000", balance: "0.0000000" })] }) } }),
    G("B03", "batch-capacity", "third row crosses dest capacity", ["GO", "GO", "WILL_FAIL"],
      "dest remaining 10, rows 4 + 4 + 4",
      [{ amount: "4" }, { amount: "4" }, { amount: "4" }],
      { accounts: { [DEST]: destAcct({ balances: [nat("100.0000000"), tl("USDC", ISS, { limit: "10.0000000", balance: "0.0000000" })] }) } }),
    G("B04", "batch-capacity", "two rows jointly over sender balance", ["GO", "WILL_FAIL"],
      "sender USDC bal 10, rows 6 + 6, dest capacity large",
      [{ amount: "6" }, { amount: "6" }],
      { accounts: { [SENDER]: senderAcct({ balances: [nat("100.0000000"), tl("USDC", ISS, { limit: "100000.0000000", balance: "10.0000000" })] }) } }),
    G("B05", "batch-capacity", "two native rows jointly over spendable", ["GO", "WILL_FAIL"],
      "sender spendable 10 XLM, rows 6 + 6 XLM",
      [{ assetCode: "XLM", assetIssuer: "", amount: "6" }, { assetCode: "XLM", assetIssuer: "", amount: "6" }],
      { accounts: { [SENDER]: senderAcct({ sub: 0, balances: [nat("11.0000000")] }) } }),
    G("B06", "batch-capacity", "same amount, different destinations", ["GO", "GO"],
      "each dest remaining 10, rows 6 to dest and 6 to dest2",
      [{ amount: "6" }, { amount: "6", destination: DEST2 }],
      { accounts: {
        [DEST]: destAcct({ balances: [nat("100.0000000"), tl("USDC", ISS, { limit: "10.0000000", balance: "0.0000000" })] }),
        [DEST2]: destAcct({ balances: [nat("100.0000000"), tl("USDC", ISS, { limit: "10.0000000", balance: "0.0000000" })] }) } }),
    G("B07", "batch-capacity", "same dest, different assets", ["GO", "GO"],
      "USDC remaining 10 and EURC remaining 10, rows 6 + 6",
      [{ amount: "6" }, { amount: "6", assetCode: "EURC", assetIssuer: EISS }],
      { accounts: {
        [DEST]: destAcct({ balances: [nat("100.0000000"),
          tl("USDC", ISS, { limit: "10.0000000", balance: "0.0000000" }),
          tl("EURC", EISS, { limit: "10.0000000", balance: "0.0000000" })] }),
        [SENDER]: senderAcct({ balances: [nat("100.0000000"),
          tl("USDC", ISS, { limit: "100000.0000000", balance: "500.0000000" }),
          tl("EURC", EISS, { limit: "100000.0000000", balance: "500.0000000" })] }) } }),
    G("B08", "batch-capacity", "failed first row, small second row", ["WILL_FAIL", "GO"],
      "dest remaining 10, rows 11 (fails, no state change) then 1 (succeeds sequentially)",
      [{ amount: "11" }, { amount: "1" }],
      { accounts: { [DEST]: destAcct({ balances: [nat("100.0000000"), tl("USDC", ISS, { limit: "10.0000000", balance: "0.0000000" })] }) } }),

    // ---- duplicate payments ----
    G("D01", "duplicate", "exact duplicate asset payment", ["GO", "RISKY"],
      "identical source/dest/asset/amount/memo twice; Stellar has no idempotency, both succeed",
      [{ memo: "invoice-42" }, { memo: "invoice-42" }]),
    G("D02", "duplicate", "exact duplicate native payment", ["GO", "RISKY"],
      "identical 5 XLM payment twice, both succeed on-chain",
      [{ assetCode: "XLM", assetIssuer: "", amount: "5" }, { assetCode: "XLM", assetIssuer: "", amount: "5" }]),
    G("D03", "duplicate", "same payment, different memo", ["GO", "GO"],
      "invoice-42 and invoice-43 are distinct payments",
      [{ memo: "invoice-42" }, { memo: "invoice-43" }]),
    G("D04", "duplicate", "same dest, different amount", ["GO", "GO"],
      "10 and 11 USDC to same dest",
      [{ amount: "10" }, { amount: "11" }]),
    G("D05", "duplicate", "exact triplicate", ["GO", "RISKY", "RISKY"],
      "identical payment three times, all succeed on-chain",
      [{ memo: "rent" }, { memo: "rent" }, { memo: "rent" }]),
    G("D06", "duplicate", "duplicate jointly over dest capacity", ["GO", "WILL_FAIL"],
      "identical 7 + 7 into remaining 10: second fails op_line_full",
      [{ amount: "7" }, { amount: "7" }],
      { accounts: { [DEST]: destAcct({ balances: [nat("100.0000000"), tl("USDC", ISS, { limit: "10.0000000", balance: "0.0000000" })] }) } }),
    G("D07", "duplicate", "duplicate jointly over sender balance", ["GO", "WILL_FAIL"],
      "identical 7 + 7 from sender bal 10: second fails op_underfunded",
      [{ amount: "7" }, { amount: "7" }],
      { accounts: { [SENDER]: senderAcct({ balances: [nat("100.0000000"), tl("USDC", ISS, { limit: "100000.0000000", balance: "10.0000000" })] }) } }),
    G("D08", "duplicate", "same payment from two senders", ["GO", "GO"],
      "identical dest/amount/asset, different source accounts",
      [{}, { source: SENDER2 }]),

    // ---- input format (extra category) ----
    S("F01", "input-format", "amount zero", "WILL_FAIL", "payment amount must be positive", { input: { amount: "0" } }),
    S("F02", "input-format", "amount negative", "WILL_FAIL", "amount -5", { input: { amount: "-5" } }),
    S("F03", "input-format", "amount 8 decimal places", "WILL_FAIL", "below 1 stroop precision", { input: { amount: "1.00000001" } }),
    S("F04", "input-format", "amount exponent notation", "GO", "1e3: SDK builds a 1000 payment; sender/dest sized for 1000 (strict-format rejection is fail-safe, counted as FP)",
      { input: { amount: "1e3" }, accounts: {
        [DEST]: destAcct({ balances: [nat("100.0000000"), tl("USDC", ISS, { limit: "10000.0000000", balance: "0.0000000" })] }),
        [SENDER]: senderAcct({ balances: [nat("100.0000000"), tl("USDC", ISS, { limit: "100000.0000000", balance: "5000.0000000" })] }) } }),
    S("F05", "input-format", "amount trailing dot", "GO", "'5.' builds as 5 in the SDK (strict-format rejection counted as FP)",
      { input: { amount: "5." } }),
    S("F06", "input-format", "amount plus sign", "GO", "'+5' builds as 5 in the SDK (strict-format rejection counted as FP)",
      { input: { amount: "+5" } }),
    S("F07", "input-format", "amount leading dot", "GO", "'.5' is 0.5", { input: { amount: ".5" } }),
    S("F08", "input-format", "amount leading zeros", "GO", "'0005' is 5", { input: { amount: "0005" } }),
    S("F09", "input-format", "destination bad checksum", "WILL_FAIL", "dest last char flipped",
      { input: { destination: DEST.slice(0, -1) + "A" } }),
    S("F10", "input-format", "destination lowercase", "WILL_FAIL", "StrKey is uppercase base32",
      { input: { destination: DEST.toLowerCase() } }),
    S("F11", "input-format", "amount over int64 stroops", "WILL_FAIL", "922337203685.4775808 exceeds int64 stroops",
      { input: { amount: "922337203685.4775808" } }),
    S("F12", "input-format", "amount one stroop, native", "GO", "0.0000001 XLM",
      { input: { assetCode: "XLM", assetIssuer: "", amount: "0.0000001" } }),
  ];
}

// ---------- native SDK baseline (build-only) ----------
export function sdkBuildCheck(input) {
  const t0 = now();
  try {
    const code = input.assetCode ?? "XLM";
    const asset = code === "XLM" && !input.assetIssuer
      ? SDK.Asset.native() : new SDK.Asset(code, input.assetIssuer);
    const op = SDK.Operation.payment({
      destination: input.destination, asset, amount: String(input.amount) });
    const srcId = input.source && /^[GM]/.test(input.source) && input.source.length === 56
      ? input.source : MOCK_ADDR.sender;
    let builder = new SDK.TransactionBuilder(new SDK.Account(srcId, "0"),
      { fee: SDK.BASE_FEE, networkPassphrase: SDK.Networks.TESTNET }).addOperation(op);
    if (input.memo) builder = builder.addMemo(SDK.Memo.text(input.memo));
    builder.setTimeout(60).build();
    return { detected: false, error: null, latencyMs: now() - t0 };
  } catch (e) {
    return { detected: true, error: String(e.message || e), latencyMs: now() - t0 };
  }
}

function mockClient(scenario) {
  const accounts = { ...defaultAccounts(), ...scenario.accounts };
  return {
    network: "mock", base: "mock://horizon-fixture",
    async account(id) {
      const a = accounts[id];
      if (a === "THROW") throw new Error("mock Horizon fetch failure (fixture)");
      return a ? { ...JSON.parse(JSON.stringify(a)), id } : null;
    },
    async baseReserve() { return 0.5; },
    async feeEstimate() {
      return { modeStroops: scenario.feeStroops, p90Stroops: scenario.feeStroops,
        source: "mock fee estimate (fixture)" };
    },
    async latestLedger() { return { sequence: 1, closedAt: new Date().toISOString(), baseReserveInStroops: 5000000 }; },
  };
}

export async function runMock() {
  // Warm up JIT + crypto so latency is not first-call noise.
  const warm = buildMockScenarios()[0];
  for (let i = 0; i < 10; i++) {
    await preflightOne(warm.inputs[0], mockClient(warm), { registry: MOCK_REGISTRY });
    sdkBuildCheck(warm.inputs[0]);
  }
  const rows = [];
  for (const sc of buildMockScenarios()) {
    const client = mockClient(sc);
    const t0 = now();
    const results = sc.inputs.length === 1
      ? [await preflightOne(sc.inputs[0], client, { registry: MOCK_REGISTRY })]
      : await preflightBatch(sc.inputs, client, { registry: MOCK_REGISTRY });
    const perRowMs = (now() - t0) / sc.inputs.length;
    sc.inputs.forEach((input, i) => {
      const sdk = sdkBuildCheck(input);
      rows.push({
        id: sc.inputs.length === 1 ? sc.id : `${sc.id}.${i + 1}`,
        group: sc.id, category: sc.category, name: sc.name, evidence: "mock",
        fixture: sc.fixture, input, expected: sc.expected[i],
        verdict: results[i].status, findingCodes: results[i].findings.map((f) => f.code),
        preflightLatencyMs: round3(perRowMs),
        sdkBuildDetected: sdk.detected, sdkBuildError: sdk.error,
        sdkBuildLatencyMs: round3(sdk.latencyMs),
        sdkMemoGuardDetected: null, // needs a real Horizon; testnet rows only
        attempt: null, // mock: no live attempt, by design and labelled
      });
    });
  }
  return rows;
}

const round3 = (x) => Math.round(x * 1000) / 1000;
const round4 = (x) => Math.round(x * 10000) / 10000;

export function confusion(rows, predictedPositive) {
  let tp = 0, fp = 0, tn = 0, fn = 0;
  for (const r of rows) {
    const pos = r.expected !== "GO", pred = predictedPositive(r);
    if (pos && pred) tp++; else if (!pos && pred) fp++;
    else if (!pos && !pred) tn++; else fn++;
  }
  const n = rows.length;
  return { n, tp, fp, tn, fn,
    accuracy: n ? round4((tp + tn) / n) : null,
    detectionRateRecall: tp + fn ? round4(tp / (tp + fn)) : null,
    precision: tp + fp ? round4(tp / (tp + fp)) : null,
    falsePositiveRate: fp + tn ? round4(fp / (fp + tn)) : null,
    falseNegativeRate: fn + tp ? round4(fn / (fn + tp)) : null };
}
export function latencyStats(values) {
  const v = [...values].sort((a, b) => a - b);
  if (!v.length) return null;
  const q = (p) => v[Math.min(v.length - 1, Math.floor(p * v.length))];
  const mid = Math.floor(v.length / 2);
  const median = v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
  return { n: v.length, medianMs: round3(median), p95Ms: round3(q(0.95)),
    meanMs: round3(v.reduce((a, b) => a + b, 0) / v.length),
    minMs: round3(v[0]), maxMs: round3(v[v.length - 1]) };
}
function summarize(rows) {
  const byCategory = {};
  for (const cat of [...new Set(rows.map((r) => r.category))]) {
    const sub = rows.filter((r) => r.category === cat);
    byCategory[cat] = { rows: sub.length,
      preflight: confusion(sub, (r) => r.verdict !== "GO"),
      sdkBuild: confusion(sub, (r) => r.sdkBuildDetected) };
  }
  const testnet = rows.filter((r) => r.evidence === "testnet");
  return {
    rows: rows.length,
    expectedCounts: countBy(rows, (r) => r.expected),
    preflight: { ...confusion(rows, (r) => r.verdict !== "GO"),
      exactVerdictMatch: round4(rows.filter((r) => r.verdict === r.expected).length / rows.length),
      latency: latencyStats(rows.map((r) => r.preflightLatencyMs)) },
    sdkBuild: { ...confusion(rows, (r) => r.sdkBuildDetected),
      latency: latencyStats(rows.map((r) => r.sdkBuildLatencyMs)) },
    sdkMemoGuardTestnetOnly: testnet.length ? {
      ...confusion(testnet, (r) => r.sdkBuildDetected || r.sdkMemoGuardDetected === true),
      latency: latencyStats(testnet.map((r) => r.sdkMemoGuardLatencyMs).filter((x) => x != null)),
      note: "sdkBuild + checkMemoRequired; measured on testnet rows only" } : null,
    byEvidence: Object.fromEntries(["mock", "testnet"].map((ev) => {
      const sub = rows.filter((r) => r.evidence === ev);
      return [ev, sub.length ? { rows: sub.length,
        preflight: confusion(sub, (r) => r.verdict !== "GO"),
        sdkBuild: confusion(sub, (r) => r.sdkBuildDetected),
        preflightLatency: latencyStats(sub.map((r) => r.preflightLatencyMs)),
        sdkBuildLatency: latencyStats(sub.map((r) => r.sdkBuildLatencyMs)) } : null];
    })),
    byCategory,
  };
}
const countBy = (rows, f) => rows.reduce((m, r) => ((m[f(r)] = (m[f(r)] || 0) + 1), m), {});

// ---------- live testnet subset ----------
export async function runTestnet() {
  const server = new SDK.Horizon.Server("https://horizon-testnet.stellar.org");
  const { HorizonClient } = await import("../src/core.js");
  const client = new HorizonClient("testnet");

  async function fund(kp) {
    for (let i = 0; i < 6; i++) {
      try {
        const res = await fetch(`https://friendbot.stellar.org?addr=${kp.publicKey()}`);
        if (res.ok) return;
      } catch { /* retry */ }
      await sleep(2000 * (i + 1));
    }
    throw new Error("friendbot failed for " + kp.publicKey());
  }
  // Setup submit with retry on sequence/network noise; result codes = final.
  async function setupSubmit(kp, ops) {
    for (let i = 0; i < 4; i++) {
      try {
        const acct = await server.loadAccount(kp.publicKey());
        let b = new SDK.TransactionBuilder(acct,
          { fee: SDK.BASE_FEE, networkPassphrase: SDK.Networks.TESTNET });
        for (const op of ops) b = b.addOperation(op);
        const tx = b.setTimeout(120).build(); tx.sign(kp);
        return await server.submitTransaction(tx);
      } catch (e) {
        const codes = e.response?.data?.extras?.result_codes;
        if (codes && codes.transaction !== "tx_bad_seq") throw new Error("setup failed: " + JSON.stringify(codes));
        if (i === 3) throw e;
        await sleep(2500);
      }
    }
  }
  // One real payment attempt. No blind retry: result codes are the outcome.
  async function attemptPayment(kp, destination, asset, amount, memo) {
    const t0 = now();
    try {
      const acct = await server.loadAccount(kp.publicKey());
      let b = new SDK.TransactionBuilder(acct,
        { fee: SDK.BASE_FEE, networkPassphrase: SDK.Networks.TESTNET })
        .addOperation(SDK.Operation.payment({ destination, asset, amount }));
      if (memo) b = b.addMemo(SDK.Memo.text(memo));
      const tx = b.setTimeout(120).build(); tx.sign(kp);
      const res = await server.submitTransaction(tx);
      return { ok: true, hash: res.hash, resultCodes: null, latencyMs: round3(now() - t0) };
    } catch (e) {
      const codes = e.response?.data?.extras?.result_codes || null;
      const hash = e.response?.data?.extras?.hash || null;
      const blocked = e.constructor.name === "AccountRequiresMemoError"
        ? "blocked pre-submit by SDK SEP-29 memo guard (AccountRequiresMemoError); not submitted" : null;
      return { ok: false, hash, resultCodes: codes,
        error: blocked || (codes ? null : String(e.message || e)),
        latencyMs: round3(now() - t0) };
    }
  }

  const issuer = SDK.Keypair.random(), fakeIssuer = SDK.Keypair.random(),
    authIssuer = SDK.Keypair.random(), sender = SDK.Keypair.random(),
    senderPoor = SDK.Keypair.random(), recvGo = SDK.Keypair.random(),
    recvNoTrust = SDK.Keypair.random(), recvMemo = SDK.Keypair.random(),
    recvLook = SDK.Keypair.random(), recvAuth = SDK.Keypair.random(),
    recvClaw = SDK.Keypair.random(), recvLine = SDK.Keypair.random(),
    recvBatch = SDK.Keypair.random(), recvLow = SDK.Keypair.random(),
    ghostIssuer = SDK.Keypair.random(); // never funded
  const funded = [issuer, fakeIssuer, authIssuer, sender, senderPoor, recvGo, recvNoTrust,
    recvMemo, recvLook, recvAuth, recvClaw, recvLine, recvBatch, recvLow];
  await Promise.all(funded.map(fund));

  const USDC = new SDK.Asset("USDC", issuer.publicKey());
  const FAKE = new SDK.Asset("USDC", fakeIssuer.publicKey());
  const RISK = new SDK.Asset("RISK", authIssuer.publicKey());
  const OTHER = new SDK.Asset("OTHER", issuer.publicKey());
  const GHOSTA = new SDK.Asset("USDC", ghostIssuer.publicKey());
  const trust = (asset, limit = "100000") => SDK.Operation.changeTrust({ asset, limit });
  const pay = (destination, asset, amount) => SDK.Operation.payment({ destination, asset, amount });

  // Auth/clawback flags before trustlines are created.
  await setupSubmit(authIssuer, [SDK.Operation.setOptions({
    setFlags: SDK.AuthRequiredFlag | SDK.AuthRevocableFlag | SDK.AuthClawbackEnabledFlag })]);
  await Promise.all([
    setupSubmit(sender, [trust(USDC), trust(FAKE), trust(RISK)]),
    setupSubmit(senderPoor, [trust(USDC)]),
    setupSubmit(recvGo, [trust(USDC), trust(OTHER)]),
    setupSubmit(recvMemo, [trust(USDC),
      SDK.Operation.manageData({ name: "config.memo_required", value: "1" })]),
    setupSubmit(recvLook, [trust(FAKE)]),
    setupSubmit(recvAuth, [trust(RISK)]),
    setupSubmit(recvClaw, [trust(RISK)]),
    setupSubmit(recvLine, [trust(USDC, "10")]),
    setupSubmit(recvBatch, [trust(USDC, "10")]),
    setupSubmit(recvLow, [trust(USDC)]),
  ]);
  await Promise.all([
    setupSubmit(authIssuer, [
      SDK.Operation.setTrustLineFlags({ trustor: sender.publicKey(), asset: RISK, flags: { authorized: true } }),
      SDK.Operation.setTrustLineFlags({ trustor: recvClaw.publicKey(), asset: RISK, flags: { authorized: true } })]),
  ]);
  await Promise.all([
    setupSubmit(issuer, [pay(sender.publicKey(), USDC, "1000"),
      pay(senderPoor.publicKey(), USDC, "10"), pay(recvLine.publicKey(), USDC, "9")]),
    setupSubmit(fakeIssuer, [pay(sender.publicKey(), FAKE, "1000")]),
    setupSubmit(authIssuer, [pay(sender.publicKey(), RISK, "1000")]),
  ]);
  // Drain recvLow and senderPoor to exactly their reserve (1.5 XLM: 1
  // trustline subentry). A payment cannot take an account below its reserve
  // (op_underfunded), so exactly-at-reserve is the reachable boundary.
  for (const [kp, leave] of [[recvLow, 1.5], [senderPoor, 1.5]]) {
    const acct = await server.loadAccount(kp.publicKey());
    const bal = Number(acct.balances.find((b) => b.asset_type === "native").balance);
    await setupSubmit(kp, [pay(sender.publicKey(), SDK.Asset.native(), (bal - leave - 0.00001).toFixed(7))]);
  }

  const registry = { USDC: { issuer: issuer.publicKey(), name: "Benchmark testnet USDC" } };
  const rows = [];
  const inp = (destination, amount, assetCode, assetIssuer, memo = "", source = sender.publicKey()) =>
    ({ destination, amount, assetCode, assetIssuer, memo, source });

  async function sdkMemoGuard(input) {
    // Build-only first; if that throws, the guard never runs.
    const build = sdkBuildCheck(input);
    if (build.detected) return { build, guardDetected: false, guardLatencyMs: null, guardError: null };
    const t0 = now();
    try {
      const code = input.assetCode ?? "XLM";
      const asset = code === "XLM" && !input.assetIssuer ? SDK.Asset.native() : new SDK.Asset(code, input.assetIssuer);
      let b = new SDK.TransactionBuilder(new SDK.Account(input.source || sender.publicKey(), "0"),
        { fee: SDK.BASE_FEE, networkPassphrase: SDK.Networks.TESTNET })
        .addOperation(SDK.Operation.payment({ destination: input.destination, asset, amount: String(input.amount) }));
      if (input.memo) b = b.addMemo(SDK.Memo.text(input.memo));
      await server.checkMemoRequired(b.setTimeout(60).build());
      return { build, guardDetected: false, guardLatencyMs: round3(now() - t0), guardError: null };
    } catch (e) {
      return { build, guardDetected: e.constructor.name === "AccountRequiresMemoError",
        guardLatencyMs: round3(now() - t0), guardError: String(e.message || e) };
    }
  }

  async function live(id, category, name, expected, fixture, input, attemptFn) {
    client.cache.clear();
    const t0 = now();
    const verdict = await preflightOne(input, client, { registry });
    const pfMs = now() - t0;
    const { build, guardDetected, guardLatencyMs, guardError } = await sdkMemoGuard(input);
    const attempt = await attemptFn();
    rows.push(mkRow(id, category, name, expected, fixture, input, verdict, pfMs,
      build, guardDetected, guardLatencyMs, guardError, attempt));
    console.log(`${id} ${name}: expected=${expected} verdict=${verdict.status} attemptOk=${attempt.ok} codes=${JSON.stringify(attempt.resultCodes)}`);
  }
  function mkRow(id, category, name, expected, fixture, input, verdict, pfMs,
    build, guardDetected, guardLatencyMs, guardError, attempt) {
    // Ground-truth confirmation: GO/RISKY payments succeed on-chain (RISKY =
    // succeeds with the flagged hazard); WILL_FAIL payments fail, are blocked
    // pre-submit by the memo guard, or cannot be built.
    const confirmed = expected === "WILL_FAIL" ? attempt.ok === false : attempt.ok === true;
    return { id, group: id.split(".")[0], category, name, evidence: "testnet", fixture, input,
      expected, verdict: verdict.status, findingCodes: verdict.findings.map((f) => f.code),
      ledgerSequence: verdict.provenance?.ledgerSequence ?? null,
      preflightLatencyMs: round3(pfMs),
      sdkBuildDetected: build.detected, sdkBuildError: build.error,
      sdkBuildLatencyMs: round3(build.latencyMs),
      sdkMemoGuardDetected: guardDetected, sdkMemoGuardError: guardError,
      sdkMemoGuardLatencyMs: guardLatencyMs,
      attempt, groundTruthConfirmed: confirmed };
  }
  async function liveBatch(id, category, name, expected, fixture, inputs, attemptFns) {
    client.cache.clear();
    const t0 = now();
    const verdicts = await preflightBatch(inputs, client, { registry });
    const perRowMs = (now() - t0) / inputs.length;
    const guards = [];
    for (const input of inputs) guards.push(await sdkMemoGuard(input));
    for (let i = 0; i < inputs.length; i++) {
      const attempt = await attemptFns[i]();
      const g = guards[i];
      rows.push(mkRow(`${id}.${i + 1}`, category, name, expected[i], fixture, inputs[i],
        verdicts[i], perRowMs, g.build, g.guardDetected, g.guardLatencyMs, g.guardError, attempt));
      console.log(`${id}.${i + 1} ${name}: expected=${expected[i]} verdict=${verdicts[i].status} attemptOk=${attempt.ok} codes=${JSON.stringify(attempt.resultCodes)}`);
    }
  }

  const I = issuer.publicKey(), F = fakeIssuer.publicKey(), AI = authIssuer.publicKey();
  await live("L01", "trustline", "normal trustline payment", "GO", "recvGo trusts USDC:issuer, sender funded",
    inp(recvGo.publicKey(), "25", "USDC", I), () => attemptPayment(sender, recvGo.publicKey(), USDC, "25"));
  await live("L02", "trustline", "no trustline", "WILL_FAIL", "recvNoTrust has no USDC trustline",
    inp(recvNoTrust.publicKey(), "25", "USDC", I), () => attemptPayment(sender, recvNoTrust.publicKey(), USDC, "25"));
  await live("L03", "trustline", "over remaining capacity by 1 stroop", "WILL_FAIL", "recvLine limit 10 bal 9, amount 1.0000001",
    inp(recvLine.publicKey(), "1.0000001", "USDC", I), () => attemptPayment(sender, recvLine.publicKey(), USDC, "1.0000001"));
  await live("L04", "trustline", "exact remaining capacity", "GO", "recvLine remaining 1, amount 1",
    inp(recvLine.publicKey(), "1", "USDC", I), () => attemptPayment(sender, recvLine.publicKey(), USDC, "1"));
  await live("L05", "insufficient-balance", "sender asset balance too low", "WILL_FAIL", "sender USDC ~975, amount 2000",
    inp(recvGo.publicKey(), "2000", "USDC", I), () => attemptPayment(sender, recvGo.publicKey(), USDC, "2000"));
  await live("L06", "insufficient-balance", "sender has no trustline", "WILL_FAIL", "sender does not trust OTHER:issuer, recvGo does",
    inp(recvGo.publicKey(), "10", "OTHER", I), () => attemptPayment(sender, recvGo.publicKey(), OTHER, "10"));
  // Sender also received the recvLow/senderPoor drains (~20k XLM on top of
  // friendbot), so the over-balance amount must clear ~30k XLM.
  await live("L07", "insufficient-balance", "native amount over balance", "WILL_FAIL", "amount 100000 XLM over sender balance (friendbot + drains)",
    inp(recvGo.publicKey(), "100000", "XLM", ""), () => attemptPayment(sender, recvGo.publicKey(), SDK.Asset.native(), "100000"));
  await live("L08", "memo", "memo-required, no memo", "WILL_FAIL", "recvMemo config.memo_required=1, memo empty",
    inp(recvMemo.publicKey(), "25", "USDC", I), () => attemptPayment(sender, recvMemo.publicKey(), USDC, "25"));
  await live("L09", "memo", "memo-required with memo", "GO", "memo invoice-42",
    inp(recvMemo.publicKey(), "25", "USDC", I, "invoice-42"),
    () => attemptPayment(sender, recvMemo.publicKey(), USDC, "25", "invoice-42"));
  const muxedMemo = new SDK.MuxedAccount(await server.loadAccount(recvMemo.publicKey()), "424242").accountId();
  await live("L10", "memo", "muxed destination to memo-required account", "GO", "M-address for recvMemo, no memo",
    inp(muxedMemo, "10", "USDC", I), () => attemptPayment(sender, muxedMemo, USDC, "10"));
  await live("L11", "authorization", "destination trustline unauthorized", "WILL_FAIL", "RISK auth_required, recvAuth not authorized",
    inp(recvAuth.publicKey(), "25", "RISK", AI), () => attemptPayment(sender, recvAuth.publicKey(), RISK, "25"));
  await live("L12", "authorization", "clawback-enabled trustline", "RISKY", "RISK clawback on, recvClaw authorized + clawback-enabled",
    inp(recvClaw.publicKey(), "25", "RISK", AI), () => attemptPayment(sender, recvClaw.publicKey(), RISK, "25"));
  await setupSubmit(authIssuer, [SDK.Operation.setTrustLineFlags(
    { trustor: recvAuth.publicKey(), asset: RISK, flags: { authorized: true } })]);
  await live("L13", "authorization", "authorized after issuer approval", "RISKY", "recvAuth authorized between L11 and L13; trustline remains clawback-enabled, so RISKY not GO",
    inp(recvAuth.publicKey(), "10", "RISK", AI), () => attemptPayment(sender, recvAuth.publicKey(), RISK, "10"));
  await live("L14", "issuer-identity", "look-alike USDC issuer", "RISKY", "recvLook+sender trust USDC:fakeIssuer; registry issuer is the seeded issuer",
    inp(recvLook.publicKey(), "25", "USDC", F), () => attemptPayment(sender, recvLook.publicKey(), FAKE, "25"));
  await live("L15", "issuer-identity", "known (seeded registry) issuer", "GO", "USDC:issuer matches benchmark registry",
    inp(recvGo.publicKey(), "5", "USDC", I), () => attemptPayment(sender, recvGo.publicKey(), USDC, "5"));
  await live("L16", "issuer-identity", "issuer account does not exist", "WILL_FAIL", "USDC:ghostIssuer, ghost never funded",
    inp(recvGo.publicKey(), "10", "USDC", ghostIssuer.publicKey()),
    () => attemptPayment(sender, recvGo.publicKey(), GHOSTA, "10"));
  await live("L17", "reserve-fee", "dest at min reserve receives XLM", "GO", "recvLow drained to exactly its 1.5 XLM reserve, receives 5",
    inp(recvLow.publicKey(), "5", "XLM", ""), () => attemptPayment(sender, recvLow.publicKey(), SDK.Asset.native(), "5"));
  await live("L18", "reserve-fee", "sender at reserve cannot pay fee", "WILL_FAIL", "senderPoor native = reserve 1.5, pays 5 USDC",
    inp(recvGo.publicKey(), "5", "USDC", I, "", senderPoor.publicKey()),
    () => attemptPayment(senderPoor, recvGo.publicKey(), USDC, "5"));
  await live("L19", "reserve-fee", "sender at reserve cannot send native", "WILL_FAIL", "senderPoor native = reserve 1.5, pays 0.1 XLM",
    inp(recvGo.publicKey(), "0.1", "XLM", "", "", senderPoor.publicKey()),
    () => attemptPayment(senderPoor, recvGo.publicKey(), SDK.Asset.native(), "0.1"));
  await liveBatch("L20", "batch-capacity", "two rows jointly over dest capacity", ["GO", "WILL_FAIL"],
    "recvBatch limit 10 bal 0, rows 6 + 6 attempted in order",
    [inp(recvBatch.publicKey(), "6", "USDC", I), inp(recvBatch.publicKey(), "6", "USDC", I)],
    [() => attemptPayment(sender, recvBatch.publicKey(), USDC, "6"),
     () => attemptPayment(sender, recvBatch.publicKey(), USDC, "6")]);
  await liveBatch("L21", "duplicate", "exact duplicate payment submitted twice", ["GO", "RISKY"],
    "identical 7 USDC + memo dup-1 twice; no on-chain idempotency",
    [inp(recvGo.publicKey(), "7", "USDC", I, "dup-1"), inp(recvGo.publicKey(), "7", "USDC", I, "dup-1")],
    [() => attemptPayment(sender, recvGo.publicKey(), USDC, "7", "dup-1"),
     () => attemptPayment(sender, recvGo.publicKey(), USDC, "7", "dup-1")]);
  const localAttempt = (input) => async () => {
    const build = sdkBuildCheck(input);
    return { ok: !build.detected, hash: null, resultCodes: null,
      error: build.detected ? `rejected locally at SDK construction: ${build.error}` : null, latencyMs: null };
  };
  const badAmt = inp(recvGo.publicKey(), "0", "USDC", I);
  await live("L22", "input-format", "amount zero", "WILL_FAIL", "amount 0 cannot be built", badAmt, localAttempt(badAmt));
  const badDest = inp(recvGo.publicKey().slice(0, -1) + "A", "5", "USDC", I);
  await live("L23", "input-format", "destination bad checksum", "WILL_FAIL", "last char flipped", badDest, localAttempt(badDest));
  const badMemo = inp(recvGo.publicKey(), "5", "USDC", I, "x".repeat(40));
  await live("L24", "input-format", "memo over 28 bytes", "WILL_FAIL", "40-byte text memo cannot be built", badMemo, localAttempt(badMemo));

  // Probe: Soroban RPC simulation of a classic payment op (baseline honesty).
  let rpcProbe = null;
  try {
    const tx = new SDK.TransactionBuilder(new SDK.Account(sender.publicKey(), "0"),
      { fee: SDK.BASE_FEE, networkPassphrase: SDK.Networks.TESTNET })
      .addOperation(pay(recvGo.publicKey(), SDK.Asset.native(), "1")).setTimeout(60).build();
    const rpc = new SDK.rpc.Server("https://soroban-testnet.stellar.org");
    const sim = await rpc.simulateTransaction(tx);
    rpcProbe = { endpoint: "https://soroban-testnet.stellar.org simulateTransaction",
      classicPaymentOp: "error", error: sim.error || null, latestLedger: sim.latestLedger ?? null };
  } catch (e) {
    rpcProbe = { endpoint: "https://soroban-testnet.stellar.org simulateTransaction",
      classicPaymentOp: "probe-failed", error: String(e.message || e) };
  }

  return { rows, rpcProbe, accounts: {
    issuer: I, fakeIssuer: F, authIssuer: AI, sender: sender.publicKey(),
    senderPoor: senderPoor.publicKey(), ghostIssuer: ghostIssuer.publicKey() } };
}

// ---------- report ----------
const pct = (x) => x == null ? "n/a" : (x * 100).toFixed(1) + "%";
function metricsTable(label, m) {
  return `| ${label} | ${m.n} | ${m.tp} | ${m.fp} | ${m.tn} | ${m.fn} | ${pct(m.accuracy)} | ${pct(m.detectionRateRecall)} | ${pct(m.falsePositiveRate)} | ${pct(m.falseNegativeRate)} |`;
}
function renderDocs(out) {
  const s = out.summary, rows = out.rows;
  const mock = rows.filter((r) => r.evidence === "mock");
  const live = rows.filter((r) => r.evidence === "testnet");
  const pfErrors = rows.filter((r) => (r.expected !== "GO") !== (r.verdict !== "GO"));
  const catRows = Object.entries(s.byCategory).map(([cat, c]) =>
    `| ${cat} | ${c.rows} | ${pct(c.preflight.accuracy)} (${c.preflight.tp + c.preflight.tn}/${c.rows}) | ${pct(c.sdkBuild.detectionRateRecall)} |`).join("\n");
  const liveRows = live.map((r) => {
    const outcome = r.attempt?.ok ? `succeeded \`${(r.attempt.hash || "").slice(0, 12)}…\``
      : r.attempt?.resultCodes ? `failed \`${JSON.stringify(r.attempt.resultCodes)}\``
      : `blocked/local: ${r.attempt?.error || "?"}`;
    return `| ${r.id} | ${r.category} | ${r.name} | ${r.expected} | ${r.verdict} | ${r.sdkBuildDetected || r.sdkMemoGuardDetected ? "flagged" : "—"} | ${outcome} |`;
  }).join("\n");
  const errRows = pfErrors.map((r) =>
    `| ${r.id} | ${r.evidence} | ${r.category} | ${r.name} | ${r.expected} | ${r.verdict} | ${r.expected === "GO" ? "FP" : "FN"} |`).join("\n");
  const preserved = out.testnetPreserved === true;
  return `# Stellar Pre-Flight — public benchmark

${preserved
  ? `Mock rows re-run ${out.mockRunAt} by \`node scripts/benchmark.mjs --mock-only --preserve-testnet\`.
Testnet rows were NOT re-run: they are preserved verbatim from the
${out.testnetRunAt} run (verdicts, finding codes, latencies, hashes and
attempt outcomes exactly as recorded then). Combined totals below therefore
mix the two run dates; per-evidence rows are labelled so each tier can be
read on its own date.`
  : `Generated ${out.generatedAt} by \`node scripts/benchmark.mjs\`${out.mode === "mock-only" ? " --mock-only" : ""}.`}
Raw rows, inputs, fixtures, finding codes, latencies and (for testnet) tx
hashes / result codes: [\`data/benchmark.json\`](../data/benchmark.json).
Reproduce: \`npm run benchmark\` (mock + live testnet subset, needs friendbot),
\`npm run benchmark:mock\` (offline mock suite only; overwrites the data
file without testnet rows), or \`node scripts/benchmark.mjs --mock-only
--preserve-testnet\` (fresh mock rows + previous testnet rows verbatim).

## What is compared

**Stellar Pre-Flight** — this repo's verdict (GO / RISKY / WILL_FAIL) computed
before any submission, from Horizon account state (or a mock fixture).

**Native Stellar SDK baseline** — defined honestly. Classic payments have no
Horizon dry-run endpoint, and Soroban RPC \`simulateTransaction\` does not
simulate classic payment operations${out.rpcProbe ? ` (probed live ${preserved ? "in the preserved testnet run" : "this run"}: \`${out.rpcProbe.error || out.rpcProbe.classicPaymentOp}\`)` : ""}.

> **Correction (P0 audit, 2026-12-16):** current official SDK docs
> document \`rpc.preflightPayment(server, request)\` — an advisory
> classic-payment check against current ledger state. It is **not**
> exported by \`@stellar/stellar-sdk\` 17.5.0 (installed/latest on npm at
> audit time, verified directly), so it could not be part of this
> baseline. Any statement that the SDK has no classic-payment preflight
> is withdrawn; the next benchmark must include it when available.
> See \`docs/p0-audit.md\` P0-9.

What the SDK (\`@stellar/stellar-sdk\` ${out.sdkVersion}) can check before submit is:

1. **sdkBuild** — local construction only (\`Asset\`, \`Operation.payment\`,
   \`Memo.text\`, \`TransactionBuilder\`). Catches syntax: bad checksum, bad
   amount format, bad asset code/issuer, memo over 28 bytes. It reads no
   account state, so it cannot see trustlines, balances, authorization,
   reserves, batch capacity or duplicates.
2. **sdkMemoGuard** — sdkBuild + \`Horizon.Server.checkMemoRequired(tx)\`, the
   SEP-29 guard \`submitTransaction\` runs before sending. Measured on the
   testnet rows only (it needs a real Horizon); it adds exactly one check:
   memo-required destination without memo/muxed id.

Submitting to see the result code is **not** a preflight: a failed classic
transaction still consumes fee and sequence. In this benchmark submission is
the ground-truth attempt, made only after both detectors have spoken.

## Design

- Unit of analysis: one payment row. Batch/duplicate groups contribute one
  row per payment, charged in order.
- Positive class: designed hazard/failure (expected \`WILL_FAIL\` or
  \`RISKY\` — RISKY payments succeed on-chain with the flagged hazard, e.g.
  look-alike issuer, clawback, exact duplicate). Negative: expected \`GO\`.
  A detector predicts positive when it flags the row before submit.
  FPR = FP/(FP+TN), FNR = FN/(FN+TP), detection rate = recall = TP/(TP+FN).
- **Mock rows (${mock.length})**: designed fixtures shaped like Horizon account
  JSON, run through the real \`preflightOne\`/\`preflightBatch\` code path with
  an in-memory client (mock fee estimate 100 stroops unless a row states
  otherwise, base reserve 0.5 XLM). Ground truth is the designed protocol
  outcome. No live attempt is made or claimed for these rows.
${preserved
  ? `- **Testnet rows (${live.length}, preserved)**: representative live rows from the
  ${out.testnetRunAt} run, carried over verbatim and NOT re-run for this
  document. In that run: fresh friendbot-funded throwaway accounts (secret
  keys in memory only, never written), verdict and SDK baseline computed
  before each real attempt, attempt outcome recorded per row
  (\`groundTruthConfirmed\`). A verdict recorded then does not reflect
  detector changes made since — see the L21.2 duplicate note below.`
  : `- **Testnet rows (${live.length})**: representative live rows for every category.
  Fresh friendbot-funded throwaway accounts per run (secret keys in memory
  only, never written; public keys and hashes are in the JSON). Verdict and
  SDK baseline are computed before each real attempt; the attempt outcome
  (hash or Horizon result codes) confirms or refutes the designed ground
  truth per row (\`groundTruthConfirmed\`).`}
- Latency is wall-clock per row on the machine that ran this benchmark:
  mock Pre-Flight latency is local compute over fixtures (no network);
  testnet Pre-Flight latency includes Horizon reads; sdkBuild is local
  construction; the memo guard includes its Horizon account read. Batch rows
  share the group time divided by row count. These are single-run figures,
  not a latency guarantee.

## Results (${preserved ? `mock re-run ${out.mockRunAt} + preserved testnet ${out.testnetRunAt}` : "this run"})

| detector | rows | TP | FP | TN | FN | accuracy | detection (recall) | FPR | FNR |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
${s.byEvidence.mock ? metricsTable("Pre-Flight (mock rows)", s.byEvidence.mock.preflight) : ""}
${s.byEvidence.testnet ? metricsTable("Pre-Flight (testnet rows, preserved)", s.byEvidence.testnet.preflight) : ""}
${s.byEvidence.testnet ? metricsTable("SDK build-only (testnet rows)", s.byEvidence.testnet.sdkBuild) : ""}
${s.sdkMemoGuardTestnetOnly ? metricsTable("SDK build + memo guard (testnet rows only)", s.sdkMemoGuardTestnetOnly) : "| SDK build + memo guard | — | — | — | — | — | not run (mock-only) | — | — | — |"}
${metricsTable("Pre-Flight (all rows combined — do not headline; mixes tiers/dates)", s.preflight)}
${metricsTable("SDK build-only (all rows combined — do not headline)", s.sdkBuild)}

Per-tier figures above are the headline. Combined rows mix mock and
preserved testnet evidence from different dates and must not be quoted as
a single accuracy figure.
Expected mix: ${Object.entries(s.expectedCounts).map(([k, v]) => `${k} ${v}`).join(", ")}.
${live.length ? `Testnet ground truth confirmed by the real attempt on ${live.filter((r) => r.groundTruthConfirmed).length}/${live.length} rows${preserved ? ` (preserved ${out.testnetRunAt} run)` : ""}.` : "No testnet rows in this run."}

Latency (median / p95, ms): Pre-Flight mock
${s.byEvidence.mock ? `${s.byEvidence.mock.preflightLatency.medianMs} / ${s.byEvidence.mock.preflightLatency.p95Ms}` : "n/a"},
Pre-Flight testnet
${s.byEvidence.testnet ? `${s.byEvidence.testnet.preflightLatency.medianMs} / ${s.byEvidence.testnet.preflightLatency.p95Ms}` : "n/a"},
SDK build all rows ${s.sdkBuild.latency.medianMs} / ${s.sdkBuild.latency.p95Ms}${s.sdkMemoGuardTestnetOnly ? `, SDK memo guard (testnet) ${s.sdkMemoGuardTestnetOnly.latency.medianMs} / ${s.sdkMemoGuardTestnetOnly.latency.p95Ms}` : ""}.
Full latency distributions are in the JSON summary.

### By category

| category | rows | Pre-Flight accuracy | SDK build detection |
|---|---:|---:|---:|
${catRows}

### Pre-Flight misses (${preserved ? "fresh mock rows + preserved testnet rows" : "this run"}, published, not hidden)

${pfErrors.length ? `| id | evidence | category | scenario | expected | verdict | type |
|---|---|---|---|---|---|---|
${errRows}` : "None."}

Known gaps behind the remaining misses: wrong memo *content* cannot be
proven on-chain; aggregate batch charging counts a row that would itself
fail, so a following small row can be over-flagged; strict amount-format
rejection (\`1e3\`, \`5.\`, \`+5\` — all buildable by the SDK) and a
conservative p90 fee estimate produce fail-safe false positives. The
B02.2/B03.2 false positives are the duplicate detector's deliberate
trade-off: equal tranches to the same destination with the same (empty)
memo are indistinguishable from an accidental exact duplicate, so they are
flagged RISKY; distinct memos per tranche avoid the flag.
${preserved ? `The preserved L21.2 testnet miss predates the exact-duplicate
detector: exact duplicates inside a batch are now flagged RISKY
(\`duplicate_payment\`, mock rows D01/D02/D05), lowercase look-alike codes
are matched case-insensitively against the known-issuer registry with a
casing warning (\`usdc\` from a fake issuer, S07), and a non-native asset
named \`XLM\` is flagged as a look-alike native (S11) — all verified in the
fresh mock rows above, not re-run on testnet.` : `Exact duplicates inside a
batch are flagged RISKY (\`duplicate_payment\`), lowercase look-alike codes
are matched case-insensitively against the known-issuer registry with a
casing warning, and a non-native asset named \`XLM\` is flagged as a
look-alike native.`}

### Live testnet rows${preserved ? ` (preserved verbatim from ${out.testnetRunAt}, not re-run)` : ""}

${live.length ? `| id | category | scenario | expected | verdict | SDK baseline | real attempt |
|---|---|---|---|---|---|---|
${liveRows}` : "Not run in mock-only mode."}

## Limitations

- Designed scenarios, not wild-account sampling: accuracy here is accuracy
  on this published suite, whose fixtures and expectations are in
  \`scripts/benchmark.mjs\` for anyone to audit or extend. It does not claim
  the same rates on arbitrary mainnet traffic.
- Mock ground truth encodes protocol result-code semantics as designed by
  the authors; only the testnet subset is confirmed by real attempts, and
  testnet state (fees, friendbot balances) differs from mainnet.
- RISKY is a hazard label, not a failure prediction: look-alike, clawback
  and duplicate payments succeed on-chain. Binary metrics treat RISKY as
  positive; exact-match is reported separately.
- The known-issuer registry is a snapshot; issuer-identity detection is only
  as good as that registry (benchmark rows use a seeded registry entry).
- Verdicts describe ledger state at check time. Balances, trustlines,
  authorization and fees can change before submission; GO is not a
  guarantee. Re-run pre-flight immediately before signing.
${preserved ? `- Mixed run dates: mock rows are from ${out.mockRunAt}, testnet rows from
  ${out.testnetRunAt}. Combined metrics average the two; testnet verdicts
  predate detector changes made after that run and were not recomputed.
- Latencies are from the machine/conditions of each tier's own run.` : `- One run, one machine, one Horizon endpoint: latencies include network
  conditions of that run.`}
`;
}

async function main() {
  const preserveTestnet = process.argv.includes("--preserve-testnet");
  const mockOnly = preserveTestnet || process.argv.includes("--mock-only");
  // Read the previous data file BEFORE overwriting it: preserved testnet
  // rows, rpcProbe and accounts are carried over byte-for-byte as parsed
  // JSON values, with the original run date kept as testnetRunAt.
  let preserved = null;
  if (preserveTestnet) {
    const prev = JSON.parse(readFileSync(new URL("../data/benchmark.json", import.meta.url), "utf8"));
    const prevTestnet = (prev.rows || []).filter((r) => r.evidence === "testnet");
    if (!prevTestnet.length) throw new Error("--preserve-testnet: no testnet rows in existing data/benchmark.json to preserve");
    preserved = { rows: prevTestnet, rpcProbe: prev.rpcProbe ?? null,
      accounts: prev.testnetAccounts ?? null, testnetRunAt: prev.testnetRunAt || prev.generatedAt };
    console.log(`preserving ${prevTestnet.length} testnet rows verbatim from ${preserved.testnetRunAt} (not re-run)`);
  }
  const mockRows = await runMock();
  console.log(`mock rows: ${mockRows.length}`);
  let live = preserved || { rows: [], rpcProbe: null, accounts: null };
  if (!mockOnly) {
    live = await runTestnet();
    console.log(`testnet rows: ${live.rows.length}, ground truth confirmed ` +
      `${live.rows.filter((r) => r.groundTruthConfirmed).length}/${live.rows.length}`);
  }
  const rows = [...mockRows, ...live.rows];
  const generatedAt = new Date().toISOString();
  const out = {
    generatedAt,
    mockRunAt: generatedAt,
    testnetRunAt: preserved ? preserved.testnetRunAt : (mockOnly ? null : generatedAt),
    testnetPreserved: Boolean(preserved),
    provenanceNote: preserved
      ? `Mock rows re-run ${generatedAt}; testnet rows preserved verbatim from ${preserved.testnetRunAt} and NOT re-run. Combined summary mixes both run dates.`
      : (mockOnly ? `Mock-only run ${generatedAt}; no testnet rows.` : `Mock + live testnet run ${generatedAt}.`),
    mode: preserved ? "mock-rerun+preserved-testnet" : mockOnly ? "mock-only" : "mock+testnet",
    sdkVersion: (() => { try {
      return JSON.parse(readFileSync(new URL("../node_modules/@stellar/stellar-sdk/package.json", import.meta.url), "utf8")).version;
    } catch { return null; } })(),
    baselineDefinition: {
      sdkBuild: "local SDK construction only (Asset/Operation.payment/Memo.text/TransactionBuilder); no account-state reads",
      sdkMemoGuard: "sdkBuild + Horizon.Server.checkMemoRequired (SEP-29 guard inside submitTransaction); testnet rows only",
      simulation: "no Horizon dry-run for classic payments; Soroban RPC simulateTransaction rejects classic payment ops (see rpcProbe)",
      submitAndSee: "ground-truth attempt only, not a preflight; failed classic tx consumes fee + sequence",
    },
    rpcProbe: live.rpcProbe,
    testnetAccounts: live.accounts,
    summary: summarize(rows),
    rows,
  };
  writeFileSync(new URL("../data/benchmark.json", import.meta.url), JSON.stringify(out, null, 2));
  mkdirSync(new URL("../docs/", import.meta.url), { recursive: true });
  writeFileSync(new URL("../docs/benchmark.md", import.meta.url), renderDocs(out));
  const s = out.summary;
  console.log(`benchmark: ${s.rows} rows | Pre-Flight acc=${pct(s.preflight.accuracy)} ` +
    `recall=${pct(s.preflight.detectionRateRecall)} FPR=${pct(s.preflight.falsePositiveRate)} ` +
    `FNR=${pct(s.preflight.falseNegativeRate)} exact=${pct(s.preflight.exactVerdictMatch)} | ` +
    `SDK build acc=${pct(s.sdkBuild.accuracy)} recall=${pct(s.sdkBuild.detectionRateRecall)}`);
  console.log("wrote data/benchmark.json + docs/benchmark.md");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error(e); process.exitCode = 1; });
}
