// Batch throughput + wild-account expansion regression:
// - redaction fast paths are output-identical to the ungated regex
//   suite (exact expected strings, incl. guard edge cases);
// - destination/issuer/source reads overlap in one latency round,
//   not-found provenance order stays destination/issuer/source;
// - aggregateCapacity:false judges rows independently (wild sample),
//   default batch semantics unchanged;
// - receipt digest from the internal fast path equals the exported
//   verdictReceipt (which always re-sanitizes);
// - wild sampler is incremental-equivalent, args validated, summary
//   breakdowns/limitations explicit and never an accuracy claim.
import { test } from "node:test";
import assert from "node:assert/strict";
import { gatecheckBatch, gatecheckOne, verdictReceipt, canonicalJson,
  KNOWN_ISSUERS, aggregateBatchCapacity } from "../src/core.js";
import { redactSecretString, secretSubstrings, isMnemonicPhrase,
  isSecretFieldName, isMemoFieldName } from "../src/redact.js";
import { parseWildArgs, createRowSampler, dedupeRows, summarizeWild,
  assetClassOf, WILD_LIMITATIONS } from "../scripts/wild-accounts.mjs";

const SRC = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const DEST = "GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH";
const ISSUER = KNOWN_ISSUERS.USDC.issuer;
const acct = (id, extra = {}) => ({ id, sequence: "1",
  subentry_count: id === ISSUER ? 0 : 1,
  num_sponsoring: 0, num_sponsored: 0,
  flags: { auth_required: false, auth_revocable: false,
    auth_immutable: false, auth_clawback_enabled: false },
  data: {}, home_domain: id === ISSUER ? "circle.com" : "example.com",
  balances: [
    { asset_type: "native", balance: "1000.0000000", buying_liabilities: "0.0000000",
      selling_liabilities: "0.0000000" },
    { asset_type: "credit_alphanum4", asset_code: "USDC",
      asset_issuer: ISSUER, balance: "1000.0000000", limit: "10000.0000000",
      buying_liabilities: "0.0000000", selling_liabilities: "0.0000000",
      is_authorized: true }].filter((b) => id !== ISSUER || b.asset_type === "native"),
  ...extra });
const provider = (extra = {}) => ({ kind: "horizon", network: "mainnet",
  base: "mock://horizon",
  async getAccount(id) { return acct(id); },
  async getLatestLedger() { return { sequence: 123,
    closedAt: new Date().toISOString(), baseReserveInStroops: 5000000 }; },
  async getBaseReserveStroops() { return 5000000; },
  async getFeeEstimate() { return { modeStroops: 100, p90Stroops: 200,
    modeXlm: "0.0000100", p90Xlm: "0.0000200", source: "mock fee" }; },
  ...extra });
const row = (dest = DEST, extra = {}) => ({ destination: dest, amount: "1",
  assetCode: "USDC", assetIssuer: ISSUER, source: SRC, ...extra });

test("redaction fast paths: exact outputs incl. guard edge cases", () => {
  const S = "S" + "A".repeat(55);
  const cases = [
    ["", ""], ["destination", "destination"], ["USDC", "USDC"],
    ["seed=x", "seed=x"], // bare "seed" is not an assignment keyword
    ["seed_phrase=x", "seed_phrase=[REDACTED]"],
    ["password=hunter2", "password=[REDACTED]"],
    ["Password: hunter2", "Password: [REDACTED]"],
    ["api_key=abc123", "api_key=[REDACTED]"],
    ["?token=abc&x=1", "?token=[REDACTED]&x=1"],
    ["https://user:pass@host.example/x",
      "https://[REDACTED]@host.example/x"],
    ["Bearer abcdefgh1234", "Bearer [REDACTED]"],
    ["BEARER abcdefgh1234", "Bearer [REDACTED]"],
    ["Basic dXNlcjpwYXNz", "Basic [REDACTED]"],
    ["eyJabcdefgh.abcdefgh.abcdefgh", "[REDACTED]"],
    [S, "[REDACTED]"], [`x ${S} y`, "x [REDACTED] y"],
    ["AKIA" + "A".repeat(16), "[REDACTED]"],
    ["ghp_" + "a".repeat(20), "[REDACTED]"],
    ["sk-ant-" + "a".repeat(20), "[REDACTED]"],
    ["xoxb-" + "a".repeat(10), "[REDACTED]"],
    // No word boundary around an embedded secret shape: untouched,
    // and the split keyword never joins into an assignment match.
    [`pass${S}word=xyz`, `pass${S}word=xyz`],
    [`pass ${S} word=xyz`, "pass [REDACTED] word=xyz"],
    [`secret=${S}`, "secret=[REDACTED]"],
    ["token=Bearer abcdefgh1234", "token=Bearer [REDACTED]"],
    ["signature=abc", "signature=abc"], // query shape needs a separator
    ["?signature=abc", "?signature=[REDACTED]"],
    ["assigned=1", "assigned=1"],
    ["client_secret: xyz", "client_secret: [REDACTED]"],
    ["Destination account does not exist on-chain; a payment "
      + "operation to it fails with op_no_destination.",
     "Destination account does not exist on-chain; a payment "
      + "operation to it fails with op_no_destination."],
    ["Sender spendable USDC 100000.0000000 covers the amount.",
     "Sender spendable USDC 100000.0000000 covers the amount."],
    [SRC, SRC],
    ["legal winner thank year wave sausage worth useful legal winner "
      + "thank yellow", "[REDACTED]"],
    // Double-space / tab separators still count as a phrase.
    ["legal  winner\tthank year wave sausage worth useful legal "
      + "winner thank yellow", "[REDACTED]"],
    // 12 lowercase 3-8 letter words IS the mnemonic shape.
    ["one two three four five six seven eight nine ten eleven twelve",
     "[REDACTED]"],
    ["one two three four five six seven eight nine ten eleven",
     "one two three four five six seven eight nine ten eleven"],
  ];
  for (const [input, expected] of cases)
    assert.equal(redactSecretString(input), expected, JSON.stringify(input));
  assert.deepEqual(secretSubstrings("USDC"), []);
  assert.deepEqual(secretSubstrings(`Bearer abcdefgh1234 and ${S}`),
    [S, "Bearer abcdefgh1234"]); // stellar first, as before
  assert.equal(isMnemonicPhrase("word ".repeat(12).trim()), true);
  assert.equal(isMnemonicPhrase("word ".repeat(11).trim()), false);
  assert.equal(isMnemonicPhrase("abcdefghij ".repeat(12).trim()), false);
  for (const [k, secret] of [["destination", false], ["apiKey", true],
      ["x-api-key", true], ["Authorization", true], ["shipping", false],
      ["author", false], ["pin", true], ["userPin", true],
      ["session", true], ["sessionKey", true], ["amount", false]])
    assert.equal(isSecretFieldName(k), secret, k);
  assert.equal(isMemoFieldName("memoText"), true);
  assert.equal(isMemoFieldName("amount"), false);
});

test("parallel reads: destination/issuer/source start together", async () => {
  const started = [];
  let release;
  const gate = new Promise((r) => { release = r; });
  const p = provider({ async getAccount(id) {
    started.push(id);
    if (started.length >= 3) release();
    await Promise.race([gate,
      new Promise((r) => setTimeout(r, 2000))]);
    return acct(id);
  } });
  const result = await gatecheckOne(row(), p);
  assert.equal(result.status, "GO");
  assert.deepEqual(new Set(started), new Set([DEST, ISSUER, SRC]),
    "all three account reads were in flight together");
});

test("parallel reads: destination failure still ERROR, no unhandled sibling", async () => {
  const p = provider({ async getAccount(id) {
    if (id === DEST) throw new Error("boom");
    await new Promise((r) => setTimeout(r, 10));
    return acct(id);
  } });
  const result = await gatecheckOne(row(), p);
  assert.equal(result.status, "ERROR");
  assert.ok(result.findings.some((f) => f.code === "horizon_error"));
  // Let sibling reads settle; an unhandled rejection would fail here.
  await new Promise((r) => setTimeout(r, 30));
});

test("not-found provenance order is destination/issuer/source", async () => {
  // Issuer/source resolve (404) before destination (slow 404): the
  // recorded order must still be role order, not completion order.
  const p = provider({ async getAccount(id) {
    if (id === DEST) await new Promise((r) => setTimeout(r, 30));
    return null;
  } });
  const result = await gatecheckOne(row(), p);
  assert.deepEqual(result.provenance.notFoundReads.map((r) => r.role),
    ["destination", "issuer", "source"]);
});

test("aggregateCapacity:false judges independent rows; default unchanged", async () => {
  const rows = [row(), row(), row()];
  const independent = await gatecheckBatch(rows, provider(),
    { aggregateCapacity: false });
  assert.deepEqual(independent.map((r) => r.status),
    ["GO", "GO", "GO"], "no duplicate flagging across independent rows");
  assert.ok(!independent.some((r) => r.findings
    .some((f) => f.code === "duplicate_payment")));
  const batch = await gatecheckBatch(rows, provider());
  assert.equal(batch[0].status, "GO");
  assert.equal(batch[1].status, "RISKY");
  assert.ok(batch[1].findings.some((f) => f.code === "duplicate_payment"));
});

test("receipt fast path digest equals exported verdictReceipt", async () => {
  const secretRow = row(DEST, { memo: "hi",
    apiKey: "supersecretvalue123", note: "password=hunter2" });
  const [result] = await gatecheckBatch([secretRow], provider());
  const exported = await verdictReceipt(result, "mainnet");
  assert.equal(result.receipt.digest, exported.digest);
  assert.ok(!JSON.stringify(result).includes("supersecretvalue123"));
  assert.ok(!JSON.stringify(result).includes("hunter2"));
});

test("canonicalJson: array/object undefined semantics preserved", () => {
  assert.equal(canonicalJson([undefined, 1]), "[,1]");
  assert.equal(canonicalJson({ a: undefined }), '{"a":undefined}');
  assert.equal(canonicalJson({ b: 1, a: [2, { d: 4, c: 3 }] }),
    '{"a":[2,{"c":3,"d":4}],"b":1}');
  assert.equal(canonicalJson("x"), '"x"');
  assert.equal(canonicalJson(null), "null");
});

test("aggregate parse cache: shared sender pool still sequential", () => {
  // Same source account object, spendable 1000 USDC; rows 600+600:
  // second must aggregate-fail exactly as without the parse cache.
  const srcAcct = acct(SRC), destAcct = acct(DEST);
  const mk = () => ({ status: "GO", findings: [], checkedAt: "t",
    input: { destination: DEST, amount: "600", assetCode: "USDC",
      assetIssuer: ISSUER, source: SRC },
    context: { account: destAcct, sourceAccount: srcAcct,
      baseReserveStroops: 5000000, feeStroops: 200 } });
  const results = [mk(), mk()];
  aggregateBatchCapacity(results);
  assert.equal(results[0].status, "GO");
  assert.equal(results[1].status, "WILL_FAIL");
  assert.ok(results[1].findings
    .some((f) => f.code === "aggregate_op_underfunded"));
});

test("wild args: defaults, positional back-compat, validation", () => {
  assert.deepEqual(parseWildArgs([]),
    { cap: 500, pages: 125, chunk: 5, perSource: 3, out: null });
  assert.equal(parseWildArgs(["50"]).cap, 50);
  assert.equal(parseWildArgs(["--cap", "300", "--chunk", "25"]).chunk, 25);
  assert.throws(() => parseWildArgs(["--cap", "0"]), /--cap/);
  assert.throws(() => parseWildArgs(["--cap", "1001"]), /--cap/);
  assert.throws(() => parseWildArgs(["--nope"]), /unknown argument/);
  assert.throws(() => parseWildArgs(["--out"]), /--out/);
});

test("wild sampler: incremental pages equal one-shot dedupe", () => {
  const mk = (src, dst, amt = "1") => ({ source: src, destination: dst,
    amount: amt, assetCode: "XLM", assetIssuer: "" });
  const all = [mk("GA", "G1"), mk("GA", "G2"), mk("GA", "G3"),
    mk("GA", "G4"), mk("GB", "G1"), mk("GA", "G1"), mk("GB", "G2")];
  const sampler = createRowSampler(50, 3);
  sampler.add(all.slice(0, 3));
  sampler.add(all.slice(3));
  assert.deepEqual(sampler.rows, dedupeRows(all, 50, 3));
  assert.equal(sampler.rows.length, 5); // GA capped at 3, dup dropped
  const capped = createRowSampler(2, 3);
  capped.add(all);
  assert.equal(capped.full, true);
  assert.equal(capped.rows.length, 2);
});

test("wild summary: breakdowns, artefact guard, honest limitations", () => {
  const rows = [
    { source: "GS1", destination: "GD1", amount: "5", assetCode: "XLM",
      assetIssuer: "", sampledTxHash: "aa",
      sampledAt: "2026-12-16T00:00:00Z" },
    { source: "GS1", destination: "GD2", amount: "5", assetCode: "USDC",
      assetIssuer: ISSUER, sampledTxHash: "bb",
      sampledAt: "2026-12-16T00:01:00Z" },
    { source: "GS2", destination: "GD1", amount: "5", assetCode: "FOO",
      assetIssuer: "GFOOISSUER", sampledTxHash: "cc",
      sampledAt: "2026-12-16T00:02:00Z" },
  ];
  const results = [
    { status: "GO", findings: [], provenance: { ledgerSequence: 10 } },
    { status: "RISKY", findings: [{ severity: "risk",
        code: "memo_required" }], provenance: { ledgerSequence: 11 } },
    { status: "WILL_FAIL", findings: [{ severity: "fail",
        code: "op_no_trust" }], provenance: { ledgerSequence: 11 } },
  ];
  const out = summarizeWild(rows, results,
    { pagesFetched: 2, aggregateCapacity: false }, 1000);
  assert.equal(out.kind, "wild_account_measurement_not_ground_truth");
  assert.equal(out.measured.verdictsByAssetClass.native.GO, 1);
  assert.equal(out.measured.verdictsByAssetClass.knownIssuer.RISKY, 1);
  assert.equal(out.measured.verdictsByAssetClass.otherIssuer.WILL_FAIL, 1);
  assert.equal(out.measured.topSourceRows, 2);
  assert.equal(out.measured.topDestinationRows, 2);
  assert.equal(out.measured.aggregateOrDuplicateFindings, 0);
  assert.equal(out.measured.sampledSpanSeconds, 120);
  assert.deepEqual(out.measured.recheckLedgerRange, { min: 10, max: 11 });
  assert.match(out.methodology.doesNotMeasure, /Accuracy/);
  assert.match(out.methodology.recheck, /aggregateCapacity:false/);
  for (const needle of [/Survivorship/, /Memo unknown/,
      /not a random sample/, /Per-source cap distorts/,
      /duplicate shapes are deduped/])
    assert.ok(WILD_LIMITATIONS.some((l) => needle.test(l)), String(needle));
  assert.equal(assetClassOf(rows[0]), "native");
  assert.equal(assetClassOf(rows[1]), "knownIssuer");
  assert.equal(assetClassOf(rows[2]), "otherIssuer");
});
