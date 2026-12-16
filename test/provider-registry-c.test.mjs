// Tugas C provider/registry: pagination truncation flags, cached-404
// provenance + honest negative TTL, Horizon/RPC error-normalization
// parity, SAC/SEP-41/federation (verified scope only), registry
// expansion evidence. Offline mocks; live Horizon evidence for the
// registry entries is recorded in src/core.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as SDK from "@stellar/stellar-sdk";
import { HorizonProvider, RpcProvider, FailoverProvider, ProviderError,
  PROVIDER_ERROR_CODES, normalizeProviderError, isContractAddress,
  deriveSacContractId, resolveFederationAddress, parseFederationAddress,
  asProvider } from "../src/provider.js";
import { KNOWN_ISSUERS, lookupKnownIssuer, evaluatePayment, gatecheckOne } from "../src/core.js";
import { assetIntelligence } from "../src/asset.js";
import { createTracker, markSubmitted, refreshTracker } from "../src/tracking.js";

const DEST = "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H";
const MISSING = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const USDC = KNOWN_ISSUERS.USDC.issuer;
const jsonRes = (status, body) => ({ status, ok: status >= 200 && status < 300,
  headers: { get: () => null }, json: async () => body,
  text: async () => (typeof body === "string" ? body : JSON.stringify(body)) });
const page = (records, nextHref) => ({ _embedded: { records },
  _links: nextHref ? { next: { href: nextHref } } : {} });
const ledgerBody = { _embedded: { records: [{ sequence: 100,
  closed_at: new Date().toISOString(), base_reserve_in_stroops: 5000000 }] } };

// --- (1) pagination truncation flags ---------------------------------
test("C1: listAssetsByCode flags truncation at limit, proves completeness below it", async () => {
  const rec = (i) => ({ asset_code: "XYZ", asset_issuer: `G${i}` });
  // 3 issuers exist, limit 2: truncated, reason stated.
  const p1 = new HorizonProvider("mainnet", async (url) =>
    url.includes("cursor=2")
      ? jsonRes(200, page([rec(3)], "https://horizon.stellar.org/assets?cursor=3"))
      : jsonRes(200, page([rec(1), rec(2)], "https://horizon.stellar.org/assets?cursor=2")));
  const capped = await p1.listAssetsByCode("XYZ", 2);
  assert.equal(capped.length, 2);
  assert.equal(capped.truncated, true);
  assert.equal(capped.pagination.truncationReason, "limit_reached");
  assert.equal(capped.pagination.complete, false);
  // Exactly at limit but nothing behind it: proven complete, not flagged.
  const p2 = new HorizonProvider("mainnet", async (url) =>
    url.includes("cursor=2")
      ? jsonRes(200, page([], "https://horizon.stellar.org/assets?cursor=3"))
      : jsonRes(200, page([rec(1), rec(2)], "https://horizon.stellar.org/assets?cursor=2")));
  const exact = await p2.listAssetsByCode("XYZ", 2);
  assert.equal(exact.length, 2);
  assert.equal(exact.truncated, false);
  assert.equal(exact.pagination.complete, true);
  // Full page with an unusable next link: completeness unproven = flagged.
  const p3 = new HorizonProvider("mainnet", async () =>
    jsonRes(200, page([rec(1), rec(2)], "https://evil.example/accounts?cursor=2")));
  const unproven = await p3.listAssetsByCode("XYZ", 2);
  assert.equal(unproven.truncated, true);
  assert.equal(unproven.pagination.truncationReason, "invalid_next_link");
});

test("C1: claimable listing + tx operations paginate and flag; malformed page is an error", async () => {
  const cb = (i) => ({ id: `cb${i}`, claimants: [] });
  const p = new HorizonProvider("mainnet", async (url) => {
    if (url.includes("/claimable_balances"))
      return url.includes("cursor=2")
        ? jsonRes(200, page([cb(3)], "https://horizon.stellar.org/claimable_balances?cursor=3"))
        : jsonRes(200, page([cb(1), cb(2)], "https://horizon.stellar.org/claimable_balances?cursor=2"));
    if (url.includes("/operations"))
      return url.includes("cursor=100")
        ? jsonRes(200, page([{ type: "payment" }], "https://horizon.stellar.org/transactions/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/operations?cursor=101"))
        : jsonRes(200, page(Array.from({ length: 100 }, () => ({ type: "change_trust" })),
            "https://horizon.stellar.org/transactions/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/operations?cursor=100"));
    return jsonRes(404, {});
  });
  const listing = await p.listClaimableBalances({ sponsor: DEST, limit: 2 });
  assert.equal(listing.records.length, 2);
  assert.equal(listing.truncated, true);
  assert.equal(listing.truncationReason, "limit_reached");
  assert.equal(listing.returnedCount, 2);
  assert.ok(listing.pagesFetched >= 2);
  const ops = await p.getTransactionOperations("a".repeat(64));
  assert.equal(ops.length, 101); // second page followed, not silently capped at 100
  assert.equal(ops.truncated, false);
  // Malformed page: provider error, never an empty list.
  const bad = new HorizonProvider("mainnet", async () => jsonRes(200, { nope: true }));
  await assert.rejects(() => bad.listAssetsByCode("XYZ", 10),
    (e) => e instanceof ProviderError && e.code === "PROVIDER_UNAVAILABLE");
  await assert.rejects(() => bad.listClaimableBalances({ sponsor: DEST }),
    (e) => e.code === "PROVIDER_UNAVAILABLE");
  // Legacy client without pagination reporting: unknown, explicit null.
  const legacy = asProvider({ network: "mock", account: async () => null,
    listAssetsByCode: async () => [{ asset_code: "XYZ" }] });
  assert.equal((await legacy.listAssetsByCode("XYZ")).truncated, null);
});

test("C1: truncated operation list cannot prove tracking mismatch", async () => {
  const plan = { status: "GO_AFTER_REPAIR", steps: [
    { id: "payment-1", kind: "payment", signerRole: "sender", signer: DEST,
      reserveLockedXlm: "0", params: {} }] };
  const tracker = createTracker(plan);
  markSubmitted(tracker, "payment-1", "a".repeat(64));
  const partial = { network: "mainnet", base: "mock://x", kind: "horizon",
    getAccount: async () => null, getLatestLedger: async () => null,
    getTransaction: async () => ({ successful: true, createdAt: new Date().toISOString() }),
    getTransactionOperations: async () => {
      const ops = [{ type: "change_trust" }];
      Object.defineProperty(ops, "truncated", { value: true });
      return ops; } };
  await refreshTracker(tracker, partial);
  assert.equal(tracker.steps[0].status, "submitted"); // not mismatch
  assert.equal(tracker.steps[0].verification, "unverified");
  assert.match(tracker.steps[0].lastCheckError, /truncated/);
});

// --- (2) cached-404 provenance ---------------------------------------
test("C2: Horizon cached 404 carries provenance and shorter negative TTL", async () => {
  let now = 1_000_000, calls = 0;
  const p = new HorizonProvider("mainnet", async () => { calls++; return jsonRes(404, {}); },
    { cacheTtlMs: 15000, nowFn: () => now });
  const fresh = await p.getAccountLookup(MISSING);
  assert.equal(fresh.account, null);
  assert.equal(fresh.notFound, true);
  assert.equal(fresh.cached, false);
  assert.equal(fresh.negativeCacheTtlMs, 5000); // min(15s, 5s), honest
  assert.equal(fresh.ttlMs, 5000);
  now += 2000;
  const cached = await p.getAccountLookup(MISSING);
  assert.equal(calls, 1); // served from negative cache...
  assert.equal(cached.cached, true); // ...and says so, with age
  assert.equal(cached.cacheAgeMs, 2000);
  assert.equal(p.statsSnapshot().negativeCacheHits, 1);
  now += 3001; // past the 5s negative TTL, well inside positive 15s
  await p.getAccountLookup(MISSING);
  assert.equal(calls, 2); // refetched: account may have been created
  // negativeCacheTtlMs: 0 disables serving settled 404s entirely.
  let calls0 = 0;
  const p0 = new HorizonProvider("mainnet",
    async () => { calls0++; return jsonRes(404, {}); }, { negativeCacheTtlMs: 0 });
  await p0.getAccount(MISSING); await p0.getAccount(MISSING);
  assert.equal(calls0, 2);
});

test("C2: RPC cached not-found has the same provenance; verdict labels cached 404", async () => {
  let now = 2_000_000, calls = 0;
  const server = {
    getLatestLedger: async () => ({ sequence: 100, closeTime: Math.floor(Date.now() / 1000), headerXdr: { baseReserve: 5000000 } }),
    getFeeStats: async () => ({ inclusionFee: { mode: "100", p90: "200" } }),
    getAccountEntry: async (id) => { calls++; throw new Error(`Account not found: ${id}`); },
    getLedgerEntries: async () => ({ entries: [] }),
  };
  const rpc = new RpcProvider("testnet", { rpcServer: server, sdk: SDK, nowFn: () => now });
  const fresh = await rpc.getAccountLookup(MISSING);
  assert.equal(fresh.notFound, true);
  assert.equal(fresh.cached, false);
  assert.equal(fresh.negativeCacheTtlMs, 5000);
  now += 1000;
  const cached = await rpc.getAccountLookup(MISSING);
  assert.equal(calls, 1);
  assert.equal(cached.cached, true);
  assert.equal(cached.cacheAgeMs, 1000);
  assert.match(cached.source, /Stellar RPC/);
  // End-to-end: second gatecheck of a missing destination is labelled.
  const hp = new HorizonProvider("mainnet", async (url) => {
    if (url.includes("/ledgers")) return jsonRes(200, ledgerBody);
    if (url.includes("/fee_stats")) return jsonRes(200, { fee_charged: { mode: "100", p90: "200" } });
    return jsonRes(404, {});
  });
  await gatecheckOne({ destination: MISSING, amount: "5", assetCode: "XLM" }, hp);
  const verdict = await gatecheckOne({ destination: MISSING, amount: "5", assetCode: "XLM" }, hp);
  assert.equal(verdict.status, "WILL_FAIL");
  assert.equal(verdict.provenance.notFoundReads[0].role, "destination");
  assert.equal(verdict.provenance.notFoundReads[0].cached, true);
  assert.match(verdict.findings.find((f) => f.code === "op_no_destination").source,
    /cached 404, age \d+ms, negative TTL 5000ms/);
});

// --- (3) error-normalization parity ----------------------------------
test("C3: Horizon 4xx and RPC raw throws share one taxonomy", async () => {
  const hp = new HorizonProvider("mainnet", async () => jsonRes(400, {}));
  await assert.rejects(() => hp.getAccount(DEST), (e) =>
    e instanceof ProviderError && e.code === "PROVIDER_UNAVAILABLE"
    && e.status === 400 && e.retryable === false && e.provider === "horizon");
  const rpc = new RpcProvider("testnet", { sdk: SDK, rpcServer: {
    getLatestLedger: async () => { throw new Error("socket hang up"); },
    getFeeStats: async () => { throw new Error("socket hang up"); },
    getTransaction: async () => { throw new Error("socket hang up"); },
    getClaimableBalance: async () => { throw new Error("socket hang up"); },
  } });
  for (const fn of [() => rpc.getLatestLedger(), () => rpc.getFeeEstimate(),
      () => rpc.getTransaction("a".repeat(64)), () => rpc.getClaimableBalance("x")])
    await assert.rejects(fn, (e) => e instanceof ProviderError
      && PROVIDER_ERROR_CODES.includes(e.code) && e.provider === "rpc");
  // normalizeProviderError: typed passes through, raw wraps.
  const typed = new ProviderError("CAPABILITY_UNAVAILABLE", "no");
  assert.equal(normalizeProviderError(typed, { provider: "rpc" }), typed);
  assert.equal(normalizeProviderError(new Error("boom")).code, "PROVIDER_UNAVAILABLE");
  // Deterministic 4xx does not trigger failover; outage does.
  let secondCalls = 0;
  const primary = new HorizonProvider("mainnet", async () => jsonRes(400, {}));
  const secondary = new HorizonProvider("mainnet", async () => {
    secondCalls++; return jsonRes(200, { id: DEST, balances: [] }); });
  const failover = new FailoverProvider([primary, secondary]);
  await assert.rejects(() => failover.getAccount(DEST), (e) => e.status === 400);
  assert.equal(secondCalls, 0);
});

// --- (4) SAC / SEP-41 / federation -----------------------------------
test("C4: SAC id derived via SDK only; SEP-41 on-chain stated unverified", () => {
  const usdc = deriveSacContractId(SDK, { code: "USDC", issuer: USDC }, SDK.Networks.PUBLIC);
  assert.equal(usdc.contractId, "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75");
  assert.equal(isContractAddress(usdc.contractId), true);
  assert.equal(usdc.sep41.verifiedOnChain, false);
  const native = deriveSacContractId(SDK, { code: "XLM" }, SDK.Networks.PUBLIC);
  assert.equal(native.contractId, "CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA");
  assert.throws(() => deriveSacContractId(null, { code: "USDC", issuer: USDC }, SDK.Networks.PUBLIC),
    (e) => e.code === "CAPABILITY_UNAVAILABLE");
  assert.equal(isContractAddress(DEST), false);
  assert.equal(isContractAddress("CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI76"), false);
  // Contract destination: explicit finding, not generic invalid.
  const v = evaluatePayment(
    { destination: usdc.contractId, amount: "5", assetCode: "USDC", assetIssuer: USDC },
    { account: null, network: "mainnet" });
  assert.ok(v.findings.some((f) => f.code === "contract_destination_not_classic_payment"));
  const fed = evaluatePayment(
    { destination: "alice*example.com", amount: "5", assetCode: "XLM" },
    { account: null, network: "mainnet" });
  assert.ok(fed.findings.some((f) => f.code === "federation_destination_unresolved"));
});

test("C4: federation SEP-2 lookup read-only, validated, honest not-found", async () => {
  assert.deepEqual(parseFederationAddress("alice*Example.COM"),
    { name: "alice", domain: "example.com", stellarAddress: "alice*example.com" });
  assert.equal(parseFederationAddress("alice*localhost"), null);
  assert.equal(parseFederationAddress("alice*127.0.0.1"), null);
  const fetchFn = async (url) => {
    if (url.includes("/.well-known/stellar.toml"))
      return jsonRes(200, 'FEDERATION_SERVER="https://example.com/federation"\n');
    assert.ok(url.includes("q=alice*example.com") && url.includes("type=name"));
    return jsonRes(200, { stellar_address: "alice*example.com",
      account_id: DEST, memo_type: "text", memo: "alice-1" });
  };
  const hit = await resolveFederationAddress("alice*example.com", { fetchFn });
  assert.equal(hit.found, true);
  assert.equal(hit.accountId, DEST);
  assert.equal(hit.memo, "alice-1");
  assert.match(hit.note, /not on-chain proof/);
  const missing = await resolveFederationAddress("bob*example.com", {
    fetchFn: async (url) => url.includes("stellar.toml")
      ? jsonRes(200, 'FEDERATION_SERVER="https://example.com/federation"')
      : jsonRes(404, {}) });
  assert.equal(missing.found, false);
  assert.equal(missing.accountId, null);
  // Garbage account_id from the server is refused, never trusted.
  await assert.rejects(() => resolveFederationAddress("eve*example.com", {
    fetchFn: async (url) => url.includes("stellar.toml")
      ? jsonRes(200, 'FEDERATION_SERVER="https://example.com/federation"')
      : jsonRes(200, { account_id: "not-an-address" }) }),
    (e) => e.code === "PROVIDER_UNAVAILABLE");
  // Plaintext federation server refused.
  await assert.rejects(() => resolveFederationAddress("eve*example.com", {
    fetchFn: async () => jsonRes(200, 'FEDERATION_SERVER="http://example.com/federation"') }),
    /not https/);
});

test("C4: asset intelligence surfaces SAC derivation or its absence", async () => {
  const fake = { network: "mainnet", kind: "horizon", base: "mock://x",
    getAccount: async () => ({ id: USDC, sequence: "1", subentry_count: 0,
      home_domain: "circle.com", flags: {}, balances: [] }),
    getLatestLedger: async () => ({ sequence: 100, closedAt: new Date().toISOString() }),
    getAssetStats: async () => ({ accounts: { authorized: 10 }, balances: {}, flags: {} }),
    listAssetsByCode: async () => {
      const recs = [{ asset_issuer: USDC }];
      Object.defineProperty(recs, "truncated", { value: false });
      return recs; } };
  const withSdk = await assetIntelligence(fake, "USDC", USDC, { sdk: SDK });
  assert.equal(withSdk.identity.sac.contractId,
    "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75");
  assert.equal(withSdk.identity.issuersUsingCodeTruncated, false);
  const noSdk = await assetIntelligence(fake, "USDC", USDC);
  assert.equal(noSdk.identity.sac.contractId, null);
  assert.match(noSdk.identity.sac.reason, /unverified/);
});

// --- (5) registry expansion ------------------------------------------
test("C5: registry entries carry Horizon evidence; ambiguous codes unregistered", () => {
  assert.equal(Object.keys(KNOWN_ISSUERS).length, 19);
  for (const [code, entry] of Object.entries(KNOWN_ISSUERS)) {
    assert.match(entry.issuer, /^G[A-Z2-7]{55}$/, code);
    assert.equal(entry.verifiedAt, "2026-12-16", code);
    assert.ok(entry.holders > entry.nextHolders, `${code} dominant`);
    assert.ok("homeDomain" in entry, code);
  }
  // New entries resolve exactly; look-alikes still flagged.
  assert.equal(lookupKnownIssuer(KNOWN_ISSUERS, "yUSDC").issuer,
    "GDGTVWSM4MGS4T7Z6W4RPWOCHE2I6RDFCIFZGS3DOA63LWQTRNZNTTFF");
  assert.equal(lookupKnownIssuer(KNOWN_ISSUERS, "YUSDC").exactCase, false);
  assert.equal(KNOWN_ISSUERS.CETES.issuer, KNOWN_ISSUERS.USTRY.issuer);
  // Deliberately unregistered: implausible/ambiguous top issuers.
  for (const code of ["MGUSD", "USDe", "DAI", "WBTC", "XAUT", "EURT"])
    assert.equal(lookupKnownIssuer(KNOWN_ISSUERS, code), null, code);
});
