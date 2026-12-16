// SEP coverage matrix honesty + SEP-7 pay-URI parse/validate.
// The matrix test pins docs/sep-coverage.md to the claimed SEP set;
// the parse tests pin src/sep7.js rule by rule, including the
// roundtrip against the pre-existing sep7PayLink generator.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { sep7PayLink, KNOWN_ISSUERS } from "../src/core.js";
import { parseSep7PayUri, validateSep7Payment } from "../src/sep7.js";

const USDC = KNOWN_ISSUERS.USDC.issuer;
const DEST = "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H";
// Muxed (M) form of DEST with id 42; checksum verified by core
// validateAddress/muxedBaseAccount when this fixture was made.
const MUXED = "MBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OAAAAAAAAAAAFJMRM";
const HASH32 = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="; // 32 zero bytes

const codes = (issues) => issues.map((i) => i.code);
const pay = (query) => parseSep7PayUri(`web+stellar:pay?${query}`);
const base = `destination=${DEST}&amount=25`;

test("matrix: docs/sep-coverage.md exists and names every claimed SEP", () => {
  const doc = readFileSync(new URL("../docs/sep-coverage.md", import.meta.url), "utf8");
  for (const n of [1, 2, 7, 10, 24, 29, 31, 41, 45])
    assert.match(doc, new RegExp(`\\| SEP-${n} \\(`), `SEP-${n} row`);
  // The four out-of-scope SEPs must stay labelled unsupported.
  for (const n of [10, 24, 31, 45])
    assert.match(doc, new RegExp(`\\| SEP-${n} \\([^|]*\\| tidak \\|`),
      `SEP-${n} tidak`);
});

test("roundtrip: sep7PayLink output parses back to the same payment", () => {
  const link = sep7PayLink({ destination: DEST, amount: "25.5",
    assetCode: "USDC", assetIssuer: USDC, memo: "invoice 42" });
  const r = parseSep7PayUri(link);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.deepEqual(r.warnings, []);
  assert.equal(r.payment.destination, DEST);
  assert.equal(r.payment.destinationKind, "account");
  assert.equal(r.payment.amount, "25.5");
  assert.equal(r.payment.amountStroops, "255000000");
  assert.equal(r.payment.assetCode, "USDC");
  assert.equal(r.payment.assetIssuer, USDC);
  assert.deepEqual(r.payment.memo, { type: "MEMO_TEXT", value: "invoice 42" });
  assert.deepEqual(r.payment.unknownParams, []);
});

test("roundtrip: native XLM link (no asset params, no memo)", () => {
  const r = parseSep7PayUri(sep7PayLink(
    { destination: MUXED, amount: "5", assetCode: "XLM", memo: "" }));
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.equal(r.payment.destinationKind, "muxed");
  assert.equal(r.payment.assetCode, null);
  assert.equal(r.payment.assetIssuer, null);
  assert.equal(r.payment.memo, null);
});

test("valid: amount absent is legal SEP-7 but flagged", () => {
  const r = pay(`destination=${DEST}`);
  assert.equal(r.ok, true);
  assert.equal(r.payment.amount, null);
  assert.ok(codes(r.warnings).includes("amount_absent"));
});

test("valid: memo types MEMO_ID / MEMO_HASH / MEMO_RETURN", () => {
  const id = pay(`${base}&memo=18446744073709551615&memo_type=MEMO_ID`);
  assert.equal(id.ok, true, JSON.stringify(id.errors));
  assert.deepEqual(id.payment.memo,
    { type: "MEMO_ID", value: "18446744073709551615" });
  for (const type of ["MEMO_HASH", "MEMO_RETURN"]) {
    const r = pay(`${base}&memo=${encodeURIComponent(HASH32)}&memo_type=${type}`);
    assert.equal(r.ok, true, JSON.stringify(r.errors));
    assert.equal(r.payment.memo.value, HASH32);
  }
  // Bare memo defaults to MEMO_TEXT, with a warning.
  const bare = pay(`${base}&memo=hello`);
  assert.equal(bare.ok, true);
  assert.equal(bare.payment.memo.type, "MEMO_TEXT");
  assert.ok(codes(bare.warnings).includes("memo_type_defaulted"));
});

test("valid: callback/origin_domain/signature reported, never trusted", () => {
  const r = pay(`${base}&callback=${encodeURIComponent("url:https://example.com/hook")}` +
    `&origin_domain=example.com&signature=abc123` +
    `&network_passphrase=${encodeURIComponent("Test SDF Network ; September 2015")}` +
    `&msg=${encodeURIComponent("pay for lunch")}`);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.equal(r.payment.callback, "https://example.com/hook");
  assert.equal(r.payment.originDomain, "example.com");
  assert.equal(r.payment.signaturePresent, true);
  assert.equal(r.payment.networkPassphrase, "Test SDF Network ; September 2015");
  assert.equal(r.payment.msg, "pay for lunch");
  const w = codes(r.warnings);
  assert.ok(w.includes("callback_present"));
  assert.ok(w.includes("origin_domain_unverified"));
  assert.ok(w.includes("signature_unverified"));
  assert.ok(w.includes("network_passphrase_present"));
});

test("valid: unknown parameter flagged, listed, not fatal", () => {
  const r = pay(`${base}&future_param=1`);
  assert.equal(r.ok, true);
  assert.deepEqual(r.payment.unknownParams, ["future_param"]);
  assert.ok(codes(r.warnings).includes("unknown_param"));
});

test("invalid: tx URI rejected explicitly as out of scope", () => {
  const r = parseSep7PayUri("web+stellar:tx?xdr=AAAA");
  assert.equal(r.ok, false);
  assert.equal(r.payment, null);
  assert.ok(codes(r.errors).includes("sep7_tx_out_of_scope"));
});

test("invalid: scheme, fragment, encoding, duplicates", () => {
  assert.ok(codes(parseSep7PayUri(`stellar:pay?${base}`).errors)
    .includes("scheme_invalid"));
  assert.ok(codes(parseSep7PayUri(`web+stellar:pay?${base}#frag`).errors)
    .includes("uri_fragment"));
  assert.ok(codes(pay(`${base}&memo=%zz`).errors)
    .includes("param_encoding_invalid"));
  assert.ok(codes(pay(`${base}&amount=26`).errors)
    .includes("param_duplicate"));
  assert.ok(codes(pay(`${base}&`).errors).includes("param_empty"));
  assert.ok(codes(parseSep7PayUri(42).errors).includes("uri_not_string"));
  assert.ok(codes(parseSep7PayUri("web+stellar:pay").errors)
    .includes("destination_missing"));
});

test("invalid: destination checksum / contract / federation", () => {
  assert.ok(codes(pay(`destination=${DEST.slice(0, -1)}A&amount=1`).errors)
    .includes("destination_invalid"));
  const contract = pay(
    "destination=CDOVYVW55L2LN2CGDDLBKI2YMK34R7ASFLHDPANUGSD7PCLIFUYGG2KC&amount=1");
  assert.ok(codes(contract.errors).includes("destination_invalid"));
  assert.match(contract.errors[0].message, /contract/);
  const fed = pay(`destination=${encodeURIComponent("alice*example.com")}&amount=1`);
  assert.ok(codes(fed.errors).includes("destination_invalid"));
  assert.match(fed.errors[0].message, /federation/);
});

test("invalid: amount rules, each named", () => {
  const at = (a) => codes(pay(`destination=${DEST}&amount=${a}`).errors);
  assert.ok(at("0").includes("amount_zero"));
  assert.ok(at("0.0000000").includes("amount_zero"));
  assert.ok(at("-5").includes("amount_signed"));
  assert.ok(at("%2B5").includes("amount_signed"));
  assert.ok(at("1e3").includes("amount_exponent"));
  assert.ok(at("1.00000001").includes("amount_fraction_digits"));
  // int64 stroop ceiling: 922337203685.4775808 XLM is 1 stroop over.
  assert.ok(at("922337203685.4775808").includes("amount_invalid"));
  assert.equal(pay(`destination=${DEST}&amount=922337203685.4775807`).ok, true);
  assert.ok(at("").includes("amount_invalid"));
  assert.ok(at("1,000").includes("amount_invalid"));
  // Non-canonical spelling is carried canonically, with a warning.
  const nc = pay(`destination=${DEST}&amount=007.50`);
  assert.equal(nc.ok, true);
  assert.equal(nc.payment.amount, "7.5");
  assert.ok(codes(nc.warnings).includes("amount_non_canonical"));
});

test("invalid: asset pair rules", () => {
  assert.ok(codes(pay(`${base}&asset_code=USDC`).errors)
    .includes("asset_issuer_missing"));
  assert.ok(codes(pay(`${base}&asset_issuer=${USDC}`).errors)
    .includes("asset_code_missing"));
  assert.ok(codes(pay(`${base}&asset_code=USDC&asset_issuer=${MUXED}`).errors)
    .includes("asset_issuer_invalid"));
  assert.ok(codes(pay(`${base}&asset_code=TOOLONGCODE13&asset_issuer=${USDC}`).errors)
    .includes("asset_code_invalid"));
  // XLM with an issuer: legal credit asset, look-alike warning.
  const xlm = pay(`${base}&asset_code=XLM&asset_issuer=${USDC}`);
  assert.equal(xlm.ok, true);
  assert.ok(codes(xlm.warnings).includes("asset_code_xlm_with_issuer"));
});

test("invalid: memo rules per type", () => {
  const at = (q) => codes(pay(`${base}&${q}`).errors);
  assert.ok(at(`memo=${"a".repeat(29)}&memo_type=MEMO_TEXT`)
    .includes("memo_text_too_long"));
  // 28 bytes is bytes, not characters: 15 x 2-byte é = 30 bytes.
  assert.ok(at(`memo=${encodeURIComponent("é".repeat(15))}&memo_type=MEMO_TEXT`)
    .includes("memo_text_too_long"));
  assert.equal(pay(`${base}&memo=${encodeURIComponent("é".repeat(14))}&memo_type=MEMO_TEXT`).ok, true);
  assert.ok(at("memo=-1&memo_type=MEMO_ID").includes("memo_id_invalid"));
  assert.ok(at("memo=18446744073709551616&memo_type=MEMO_ID")
    .includes("memo_id_out_of_range"));
  assert.ok(at("memo=AAAA&memo_type=MEMO_HASH").includes("memo_hash_invalid"));
  // 44 chars but non-canonical trailing bits (last char before =).
  assert.ok(at(`memo=${encodeURIComponent(HASH32.slice(0, 42) + "B=")}&memo_type=MEMO_RETURN`)
    .includes("memo_hash_invalid"));
  assert.ok(at("memo=x&memo_type=MEMO_NOPE").includes("memo_type_invalid"));
  assert.ok(at("memo_type=MEMO_TEXT").includes("memo_missing"));
  assert.ok(at("memo=&memo_type=MEMO_TEXT").includes("memo_invalid"));
});

test("invalid: callback / origin_domain / msg shapes", () => {
  assert.ok(codes(pay(`${base}&callback=${encodeURIComponent("https://example.com")}`).errors)
    .includes("callback_invalid"));
  const http = pay(`${base}&callback=${encodeURIComponent("url:http://example.com/hook")}`);
  assert.equal(http.ok, true);
  assert.ok(codes(http.warnings).includes("callback_http"));
  assert.ok(codes(pay(`${base}&origin_domain=${encodeURIComponent("https://example.com")}`).errors)
    .includes("origin_domain_invalid"));
  assert.ok(codes(pay(`${base}&msg=${"x".repeat(301)}`).errors)
    .includes("msg_too_long"));
});

test("fail-closed: multiple errors collected, payment always null", () => {
  const r = pay("destination=nope&amount=-1&asset_code=USDC");
  assert.equal(r.ok, false);
  assert.equal(r.payment, null);
  const c = codes(r.errors);
  assert.ok(c.includes("destination_invalid"));
  assert.ok(c.includes("amount_signed"));
  assert.ok(c.includes("asset_issuer_missing"));
});

test("validateSep7Payment: same rules without a URI", () => {
  const ok = validateSep7Payment({ destination: DEST, amount: "1.5",
    asset_code: "USDC", asset_issuer: USDC, memo: "7", memo_type: "MEMO_ID" });
  assert.equal(ok.ok, true, JSON.stringify(ok.errors));
  assert.equal(ok.payment.amountStroops, "15000000");
  const bad = validateSep7Payment({ destination: DEST, amount: "0" });
  assert.equal(bad.ok, false);
  assert.equal(bad.payment, null);
  assert.ok(codes(bad.errors).includes("amount_zero"));
  assert.equal(validateSep7Payment(null).ok, false);
});
