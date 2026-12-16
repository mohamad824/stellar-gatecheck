// Dynamic issuer verification (SEP-1 stellar.toml) regression tests.
// Mock fetch only: no test here touches the network. The five
// required shapes — match, mismatch, malformed toml, SSRF refused,
// missing home_domain — plus cache TTL and the asset.js integration
// (identity stays separate from registry status and risk; no status
// is ever a "safe" label).
import { test } from "node:test";
import assert from "node:assert/strict";
import { verifyIssuerIdentity, parseStellarTomlCurrencies,
  clearIssuerVerificationCache } from "../src/issuer-verification.js";
import { assetIntelligence } from "../src/asset.js";
import { KNOWN_ISSUERS } from "../src/core.js";
import { validateToolArguments } from "../src/guardian.js";

const USDC = KNOWN_ISSUERS.USDC.issuer;
const OTHER = "GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH";
const TOML_MATCH = [
  'VERSION="2.0.0"',
  'NETWORK_PASSPHRASE="Public Global Stellar Network ; September 2015"',
  "[DOCUMENTATION]",
  'ORG_NAME="Example Issuer"',
  "[[CURRENCIES]]",
  'code="USDC"',
  `issuer="${USDC}"`,
  "display_decimals=7",
  'desc="""A dollar token.',
  'Second line with [brackets] and "quotes"."""',
  'tags=["stablecoin", "usd"]',
  "[[CURRENCIES]]",
  'code="EURC"',
  `issuer="${KNOWN_ISSUERS.EURC.issuer}"`,
  "",
].join("\n");

const res = (status, text, url) => ({ status, ok: status >= 200 && status < 300,
  url: url || "", headers: { get: () => null },
  text: async () => text });
function mockFetch(handler) {
  const calls = [];
  const fetchFn = async (url, opts) => {
    calls.push({ url, opts });
    return handler(url, opts, calls.length);
  };
  return { fetchFn, calls };
}
const verify = (input, opts = {}) => verifyIssuerIdentity(
  { assetCode: "USDC", assetIssuer: USDC, homeDomain: "example.com", ...input },
  { cache: new Map(), ...opts });

test("dynamic issuer: toml match -> IDENTITY_VERIFIED, provenance+confidence, never safe", async () => {
  const { fetchFn, calls } = mockFetch((url) => res(200, TOML_MATCH, url));
  const r = await verify({}, { fetchFn,
    expectedNetworkPassphrase: "Public Global Stellar Network ; September 2015" });
  assert.equal(r.status, "IDENTITY_VERIFIED");
  assert.equal(r.reason, "currency_match");
  assert.deepEqual(r.matchedCurrency, { code: "USDC", issuer: USDC });
  assert.equal(r.confidence, "medium");
  assert.equal(r.safetyLabel, null);
  assert.match(r.note, /not a safety/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://example.com/.well-known/stellar.toml");
  assert.equal(calls[0].opts.redirect, "error");
  assert.equal(r.tomlUrl, calls[0].url);
  assert.ok(r.timestamp && r.provenance.checkedAt === r.timestamp);
  assert.ok(r.provenance.fetchedAt && r.provenance.expiresAt);
  assert.equal(r.provenance.cached, false);
  assert.equal(r.provenance.httpStatus, 200);
  assert.match(r.provenance.source, /SEP-1 stellar\.toml/);
});

test("dynamic issuer: mismatch (other issuer, code absent, case variant) is definitive, not UNKNOWN", async () => {
  const { fetchFn } = mockFetch((url) => res(200, TOML_MATCH, url));
  const cache = new Map();
  const other = await verify({ assetIssuer: OTHER }, { fetchFn, cache });
  assert.equal(other.status, "IDENTITY_MISMATCH");
  assert.equal(other.reason, "issuer_mismatch");
  assert.deepEqual(other.listedIssuersForCode, [USDC]);
  assert.equal(other.safetyLabel, null);
  const absent = await verify({ assetCode: "NOPE" }, { fetchFn, cache });
  assert.equal(absent.status, "IDENTITY_MISMATCH");
  assert.equal(absent.reason, "code_not_listed");
  // Codes are case-sensitive: usdc is not the listed USDC.
  const casing = await verify({ assetCode: "usdc" }, { fetchFn, cache });
  assert.equal(casing.status, "IDENTITY_MISMATCH");
  assert.equal(casing.reason, "code_not_listed");
});

test("dynamic issuer: malformed toml -> UNKNOWN toml_malformed, never mismatch/verified", async () => {
  const bad = [
    `[[CURRENCIES]]\ncode="USDC"\nissuer="${USDC}\n`, // unterminated string
    `[[CURRENCIES]]\ncode="USDC"\ncode="USDC"\nissuer="${USDC}"\n`, // duplicate key
    `[[CURRENCIES]]\ncode="USDC"\n`, // entry missing issuer
    `[[CURRENCIES]]\ncode=USDC\nissuer="${USDC}"\n`, // unquoted code
    `[[CURRENCIES]]\ncode="USDC"\nissuer="not-an-issuer"\n`,
    `this is not toml at all\n[[CURRENCIES]]\ncode="USDC"\nissuer="${USDC}"\n`,
    `[[CURRENCIES]\ncode="USDC"\nissuer="${USDC}"\n`, // broken header
    `[[CURRENCIES]]\ncode="USDC"\nissuer="${USDC}"\ndesc="""never closed\n`,
    // A code/issuer smuggled under another table is not a currency.
    `[DOCUMENTATION]\ncode="USDC"\nissuer="${USDC}"\n[[CURRENCIES]]\ncode="EURC"\nissuer="${KNOWN_ISSUERS.EURC.issuer}"\n`,
  ];
  for (const toml of bad.slice(0, -1)) {
    const { fetchFn } = mockFetch((url) => res(200, toml, url));
    const r = await verify({}, { fetchFn });
    assert.equal(r.status, "UNKNOWN", toml);
    assert.equal(r.reason, "toml_malformed", toml);
    assert.equal(r.confidence, "none");
    assert.equal(r.matchedCurrency, null);
  }
  // Last case parses cleanly but lists no USDC: mismatch, and the
  // DOCUMENTATION code/issuer must not count as a listing.
  const { fetchFn } = mockFetch((url) => res(200, bad.at(-1), url));
  const r = await verify({}, { fetchFn });
  assert.equal(r.status, "IDENTITY_MISMATCH");
  assert.equal(r.reason, "code_not_listed");
  // Parser unit shape.
  assert.equal(parseStellarTomlCurrencies(TOML_MATCH).ok, true);
  assert.equal(parseStellarTomlCurrencies(TOML_MATCH).currencies.length, 2);
  assert.equal(parseStellarTomlCurrencies("[[CURRENCIES]]\ncode=1\n").ok, false);
});

test("dynamic issuer: SSRF home_domains refused before any fetch", async () => {
  const { fetchFn, calls } = mockFetch((url) => res(200, TOML_MATCH, url));
  for (const homeDomain of ["127.0.0.1", "10.0.0.5", "169.254.169.254",
      "192.168.1.1", "localhost", "issuer.localhost",
      "evil.local", "evil.internal", "0x7f.1", "2130706433"]) {
    const r = await verify({ homeDomain }, { fetchFn });
    assert.equal(r.status, "UNKNOWN", homeDomain);
    assert.equal(r.reason, "ssrf_refused", homeDomain);
  }
  for (const homeDomain of ["[::1]", "::1", "https://example.com", "example.com:8443",
      "user@example.com", "example.com/path", "exa mple.com",
      "example_com.com", "example..com"]) {
    const r = await verify({ homeDomain }, { fetchFn });
    assert.equal(r.status, "UNKNOWN", homeDomain);
    assert.equal(r.reason, "invalid_home_domain", homeDomain);
  }
  assert.equal(calls.length, 0, "no fetch may happen for refused domains");
});

test("dynamic issuer: missing home_domain / invalid issuer -> UNKNOWN, no fetch", async () => {
  const { fetchFn, calls } = mockFetch((url) => res(200, TOML_MATCH, url));
  for (const homeDomain of [null, undefined, "", "   "]) {
    const r = await verify({ homeDomain }, { fetchFn });
    assert.equal(r.status, "UNKNOWN");
    assert.equal(r.reason, "no_home_domain");
    assert.equal(r.tomlUrl, null);
  }
  const badIssuer = await verify({ assetIssuer: "not-an-issuer" }, { fetchFn });
  assert.equal(badIssuer.status, "UNKNOWN");
  assert.equal(badIssuer.reason, "invalid_issuer");
  assert.equal(calls.length, 0);
});

test("dynamic issuer: HTTP/redirect/oversize/timeout/network failures are UNKNOWN", async () => {
  const notFound = await verify({}, {
    fetchFn: async (url) => res(404, "nope", url) });
  assert.equal(notFound.status, "UNKNOWN");
  assert.equal(notFound.reason, "toml_not_found");
  const http500 = await verify({}, {
    fetchFn: async (url) => res(500, "boom", url) });
  assert.equal(http500.reason, "http_error");
  assert.equal(http500.status, "UNKNOWN");
  const redirect = await verify({}, {
    fetchFn: async (url) => res(302, "", url) });
  assert.equal(redirect.reason, "redirect_refused");
  const followed = await verify({}, { fetchFn: async () =>
    res(200, TOML_MATCH, "https://169.254.169.254/.well-known/stellar.toml") });
  assert.equal(followed.reason, "redirect_refused");
  assert.equal(followed.status, "UNKNOWN");
  const huge = await verify({}, { fetchFn: async (url) =>
    res(200, TOML_MATCH + `#${"x".repeat(200000)}`, url) });
  assert.equal(huge.reason, "response_too_large");
  const down = await verify({}, { fetchFn: async () => {
    throw new Error("ECONNREFUSED"); } });
  assert.equal(down.reason, "fetch_failed");
  assert.equal(down.status, "UNKNOWN");
  const slow = await verify({}, { timeoutMs: 100,
    fetchFn: () => new Promise(() => {}) });
  assert.equal(slow.reason, "timeout");
  assert.equal(slow.status, "UNKNOWN");
  // Toml for another network proves nothing here.
  const wrongNet = await verify({}, {
    fetchFn: async (url) => res(200, TOML_MATCH, url),
    expectedNetworkPassphrase: "Test SDF Network ; September 2015" });
  assert.equal(wrongNet.status, "UNKNOWN");
  assert.equal(wrongNet.reason, "network_mismatch");
});

test("dynamic issuer: cache TTL serves repeat checks, expiry refetches, failures uncached", async () => {
  let nowMs = Date.parse("2026-12-16T00:00:00Z");
  const cache = new Map();
  const { fetchFn, calls } = mockFetch((url) => res(200, TOML_MATCH, url));
  const opts = { fetchFn, cache, ttlMs: 60000, now: () => nowMs };
  const first = await verify({}, opts);
  assert.equal(first.provenance.cached, false);
  nowMs += 30000;
  const second = await verify({ assetCode: "EURC",
    assetIssuer: KNOWN_ISSUERS.EURC.issuer }, opts);
  assert.equal(second.status, "IDENTITY_VERIFIED");
  assert.equal(second.provenance.cached, true);
  assert.equal(second.provenance.fetchedAt, first.provenance.fetchedAt);
  assert.notEqual(second.provenance.checkedAt, first.provenance.checkedAt);
  assert.equal(calls.length, 1);
  nowMs += 31000; // past the 60 s TTL
  const third = await verify({}, opts);
  assert.equal(third.provenance.cached, false);
  assert.equal(calls.length, 2);
  // 404 negative cache is capped at 60 s even with a longer TTL.
  const nf = mockFetch((url) => res(404, "", url));
  const nfOpts = { fetchFn: nf.fetchFn, cache: new Map(),
    ttlMs: 3600000, now: () => nowMs };
  await verify({}, nfOpts);
  nowMs += 30000;
  assert.equal((await verify({}, nfOpts)).provenance.cached, true);
  nowMs += 31000;
  assert.equal((await verify({}, nfOpts)).provenance.cached, false);
  assert.equal(nf.calls.length, 2);
  // Malformed/fetch failures are never cached: a fixed toml verifies.
  let broken = true;
  const flaky = mockFetch((url) =>
    res(200, broken ? "garbage line\n" : TOML_MATCH, url));
  const flakyOpts = { fetchFn: flaky.fetchFn, cache: new Map() };
  assert.equal((await verify({}, flakyOpts)).reason, "toml_malformed");
  broken = false;
  assert.equal((await verify({}, flakyOpts)).status, "IDENTITY_VERIFIED");
  assert.equal(flaky.calls.length, 2);
  clearIssuerVerificationCache();
});

// --- asset.js integration -------------------------------------------
function fakeProvider({ homeDomain = "example.com", issuerAccount } = {}) {
  return { network: "mainnet", kind: "horizon", base: "mock://x",
    getAccount: async () => issuerAccount !== undefined ? issuerAccount
      : { id: USDC, sequence: "1", subentry_count: 0,
          home_domain: homeDomain, flags: {}, balances: [] },
    getLatestLedger: async () => ({ sequence: 100,
      closedAt: "2026-12-16T00:00:00Z" }),
    getAssetStats: async () => ({ accounts: { authorized: 10 },
      balances: {}, flags: {} }),
    listAssetsByCode: async () => {
      const recs = [{ asset_issuer: USDC }];
      Object.defineProperty(recs, "truncated", { value: false });
      return recs; } };
}

test("asset intelligence: dynamic verification opt-in, separate from registry/risk", async () => {
  const { fetchFn, calls } = mockFetch((url) => res(200, TOML_MATCH, url));
  // Default library call: no outbound fetch, UNKNOWN not_requested.
  const plain = await assetIntelligence(fakeProvider(), "USDC", USDC);
  assert.equal(plain.identity.dynamicVerification.status, "UNKNOWN");
  assert.equal(plain.identity.dynamicVerification.reason, "not_requested");
  assert.equal(calls.length, 0);
  // Opt-in match: verified binding, registry verdict unchanged,
  // no risk signal added, still no safety label anywhere.
  const good = await assetIntelligence(fakeProvider(), "USDC", USDC,
    { dynamicIssuerVerification: { fetchFn, cache: new Map() } });
  assert.equal(good.identity.dynamicVerification.status, "IDENTITY_VERIFIED");
  assert.equal(good.identity.dynamicVerification.provenance.homeDomainSource,
    "issuer account home_domain (on-chain)");
  assert.equal(good.identity.verdict, "VERIFIED_KNOWN_ISSUER");
  assert.equal(good.registry.status, "VERIFIED");
  assert.equal(good.identity.dynamicVerification.safetyLabel, null);
  assert.ok(!good.riskSignals.some((s) => s.code.startsWith("dynamic_")));
  // Injecting fetchFn alone also opts in.
  const viaFetch = await assetIntelligence(fakeProvider(), "USDC", USDC,
    { fetchFn, dynamicIssuerVerification: { cache: new Map() } });
  assert.equal(viaFetch.identity.dynamicVerification.status, "IDENTITY_VERIFIED");
  // Look-alike issuer pointing home_domain at the real domain:
  // dynamic mismatch is a high signal; registry stays OBSERVED.
  const fake = await assetIntelligence(
    fakeProvider({ issuerAccount: { id: OTHER, sequence: "1",
      subentry_count: 0, home_domain: "example.com", flags: {},
      balances: [] } }),
    "USDC", OTHER, { dynamicIssuerVerification: { fetchFn, cache: new Map() } });
  assert.equal(fake.identity.dynamicVerification.status, "IDENTITY_MISMATCH");
  assert.ok(fake.riskSignals.some((s) =>
    s.code === "dynamic_issuer_mismatch" && s.severity === "high"));
  assert.equal(fake.registry.status, "OBSERVED");
});

test("asset intelligence: missing home_domain and unreadable issuer fail closed", async () => {
  const { fetchFn, calls } = mockFetch((url) => res(200, TOML_MATCH, url));
  const opts = { dynamicIssuerVerification: { fetchFn, cache: new Map() } };
  const noDomain = await assetIntelligence(
    fakeProvider({ homeDomain: null }), "USDC", USDC, opts);
  assert.equal(noDomain.identity.dynamicVerification.status, "UNKNOWN");
  assert.equal(noDomain.identity.dynamicVerification.reason, "no_home_domain");
  assert.ok(noDomain.riskSignals.some((s) => s.code === "no_home_domain"));
  assert.ok(!noDomain.riskSignals.some((s) =>
    s.code === "dynamic_issuer_verification_unknown"));
  const missing = await assetIntelligence(
    fakeProvider({ issuerAccount: null }), "USDC", USDC, opts);
  assert.equal(missing.identity.dynamicVerification.reason, "issuer_not_found");
  const down = fakeProvider();
  down.getAccount = async () => { throw new Error("horizon down"); };
  const unreadable = await assetIntelligence(down, "USDC", USDC, opts);
  assert.equal(unreadable.identity.dynamicVerification.status, "UNKNOWN");
  assert.equal(unreadable.identity.dynamicVerification.reason,
    "issuer_account_unreadable");
  assert.equal(calls.length, 0, "no toml fetch without a home_domain");
  // Native XLM: explicitly not applicable, still UNKNOWN-shaped.
  const native = await assetIntelligence(fakeProvider(), "XLM", "", opts);
  assert.equal(native.identity.dynamicVerification.status, "UNKNOWN");
  assert.equal(native.identity.dynamicVerification.reason, "native_asset");
});

test("guardian: asset_verify verifyIssuer must be a real boolean", () => {
  assert.equal(validateToolArguments("asset_verify",
    { assetCode: "USDC", assetIssuer: USDC, verifyIssuer: true }).valid, true);
  assert.equal(validateToolArguments("asset_verify",
    { assetCode: "USDC", verifyIssuer: "false" }).valid, false);
  assert.equal(validateToolArguments("asset_verify",
    { assetCode: "USDC", fetchFn: "x" }).valid, false);
});
