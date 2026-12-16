// v0.8 CSV/SDP hardening: RFC 4180 parser (src/csv.js), formula-injection
// safe manifest output, empty-batch and unknown-policy fail-closed gates.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseCsvRows, csvEscape, csvRow } from "../src/csv.js";
import { parseSdpCsv, sdpRowsToPayments, sdpGate, sdpManifestCsv,
  sdpMiddlewareDecision, runSdpWorkflow } from "../src/sdp.js";

const DEST = "GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH";
const goFor = (payment, status = "GO", findings = []) => ({
  status, findings, checkedAt: new Date().toISOString(),
  input: { destination: payment.destination, amount: payment.amount,
    assetCode: payment.assetCode || "XLM",
    assetIssuer: payment.assetIssuer || "", source: payment.source || "" },
  provenance: { ledgerSequence: 7, checkedAt: new Date().toISOString(),
    network: payment.network || "mainnet" } });
const GO = goFor({ destination: DEST, amount: "10", assetCode: "XLM" });

test("csv: quoted commas, escaped quotes, multiline, BOM, CRLF/LF, empty cells", () => {
  const text = "\uFEFFa,b\r\n" +
    '"1,5","say ""hi"""\n' +
    '"line1\nline2",\r\n' +
    "last,";
  assert.deepEqual(parseCsvRows(text), [
    ["a", "b"],
    ["1,5", 'say "hi"'],
    ["line1\nline2", ""],
    ["last", ""],
  ]);
  // CRLF inside a quoted field is preserved verbatim; lone CR terminates a row.
  assert.deepEqual(parseCsvRows('"x\r\ny",2\r3,4'), [["x\r\ny", "2"], ["3", "4"]]);
  // Empty cells everywhere, quoted-empty row kept, blank lines skipped.
  assert.deepEqual(parseCsvRows("\n\na,,c\n,,\n\"\"\n\n"), [["a", "", "c"], ["", "", ""], [""]]);
  // Unquoted whitespace is data, preserved verbatim (callers may trim).
  assert.deepEqual(parseCsvRows(" a , b "), [[" a ", " b "]]);
  assert.deepEqual(parseCsvRows(""), []);
  assert.deepEqual(parseCsvRows("\uFEFF"), []);
  assert.deepEqual(parseCsvRows("\r\n\n"), []);
  assert.deepEqual(parseCsvRows(null), []);
  assert.throws(() => parseCsvRows(42), TypeError);
});

test("csv: semicolon auto-detect from header, quoted delimiters do not fool it", () => {
  assert.deepEqual(
    parseCsvRows('email;amount;note\na@x.org;25,50;"a;b"'),
    [["email", "amount", "note"], ["a@x.org", "25,50", "a;b"]]);
  // Semicolon inside a quoted header cell: still a comma file.
  assert.deepEqual(parseCsvRows('"a;b",c\n1,2'), [["a;b", "c"], ["1", "2"]]);
  // Tie in the header defaults to comma; explicit delimiter overrides.
  assert.deepEqual(parseCsvRows("a;b,c\n1;2,3"), [["a;b", "c"], ["1;2", "3"]]);
  assert.deepEqual(parseCsvRows("a;b,c", { delimiter: ";" }), [["a", "b,c"]]);
  assert.throws(() => parseCsvRows("a,b", { delimiter: '"' }), TypeError);
  assert.throws(() => parseCsvRows("a,b", { delimiter: ",," }), TypeError);
});

test("csv: malformed input throws a clear error naming the physical line", () => {
  const cases = [
    ['a,b\n"x,y\n', 2, /unterminated quoted field/],
    ['a,b\n1,ab"cd\n', 2, /quote inside unquoted field/],
    ['a,b\n"x"y,2', 2, /after closing quote/],
    ['"x\ny"z,2', 2, /after closing quote/], // junk lands on line 2, not 1
    ["a,b\n1,\u00002", 2, /NUL/],
    ['a,b\n1,2\n"open', 3, /unterminated quoted field \(started at line 3/],
  ];
  for (const [text, line, pattern] of cases) {
    assert.throws(() => parseCsvRows(text), (err) => {
      assert.match(err.message, new RegExp(`line ${line}\\b`));
      assert.match(err.message, pattern);
      assert.equal(err.line, line);
      return true;
    }, JSON.stringify(text));
  }
});

test("csvEscape/csvRow: formula injection prefixed, RFC quoting, round-trip", () => {
  for (const evil of ["=2+5+cmd|' /C calc'!A0", "+cmd", "-5", "@SUM(1+1)", " =cmd", "\t=cmd"])
    assert.ok(csvEscape(evil).replace(/^"/, "").startsWith("'"), evil);
  assert.equal(csvEscape("=2+5"), "'=2+5");
  assert.equal(csvEscape("\r=cmd"), "\"'\r=cmd\""); // CR forces quoting too
  assert.equal(csvEscape("plain"), "plain");
  assert.equal(csvEscape("a,b"), '"a,b"');
  assert.equal(csvEscape('a"b'), '"a""b"');
  assert.equal(csvEscape("a\nb"), '"a\nb"');
  assert.equal(csvEscape(" a "), '" a "');
  assert.equal(csvEscape(""), "");
  assert.equal(csvEscape(null), "");
  assert.equal(csvEscape(undefined), "");
  assert.equal(csvEscape(0), "0");
  assert.equal(csvEscape(-5), "'-5"); // numbers are not exempt, by design
  assert.equal(csvEscape("a;b"), "a;b");
  assert.equal(csvEscape("a;b", ";"), '"a;b"');
  assert.equal(csvRow(["a", "b,c", "=x", ""]), "a,\"b,c\",'=x,");
  assert.throws(() => csvRow("a,b"), TypeError);
  const cells = ["plain", "with,comma", 'with"quote', "multi\nline", "", " spaced ", "semi;colon"];
  assert.deepEqual(parseCsvRows(csvRow(cells)), [cells]);
  assert.deepEqual(parseCsvRows(csvRow(cells, ";"), { delimiter: ";" }), [cells]);
});

test("sdp parse: adversarial quoted/multiline/semicolon files, trimming, row numbers", () => {
  const csv = "\uFEFFemail,id,amount,verification,paymentID,walletAddress\r\n" +
    `a@x.org,1,25,"1990-01-01","pay,""001""",${DEST}\r\n` +
    "b@x.org,2,10,1990-01-01,p2,\n";
  const rows = parseSdpCsv(csv);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].row, 2);
  assert.equal(rows[0].paymentID, 'pay,"001"');
  assert.equal(rows[0].walletAddress, DEST);
  assert.equal(rows[1].walletAddress, "");
  const entries = sdpRowsToPayments(rows, { assetCode: "XLM" });
  assert.equal(entries[1].gate, "NEEDS_REGISTRATION");

  const semi = parseSdpCsv(`email;id;amount;paymentID;walletAddress\na@x.org;1;25,50;p1;${DEST}`);
  assert.equal(semi[0].amount, "25,50"); // decimal comma survives ";" files
  assert.equal(semi[0].walletAddress, DEST);

  const spaced = parseSdpCsv(` email , id , amount , walletAddress \n a@x.org , 1 , 25 , ${DEST} `);
  assert.deepEqual([spaced[0].email, spaced[0].amount, spaced[0].walletAddress], ["a@x.org", "25", DEST]);

  // All-empty separator rows skipped; later row numbers still point at source.
  const withBlank = parseSdpCsv(`id,amount,walletAddress\n1,10,${DEST}\n,,,\n\n2,5,\n`);
  assert.equal(withBlank.length, 2);
  assert.equal(withBlank[1].row, 4);

  // Trailing empty extra cells are fine; non-empty extras refuse to shift data.
  assert.equal(parseSdpCsv(`id,amount,walletAddress\n1,10,${DEST},,`)[0].id, "1");
  assert.throws(() => parseSdpCsv(`id,amount,walletAddress\n1,10,${DEST},surprise`),
    /SDP CSV row 2:.*extra non-empty/);
  assert.throws(() => parseSdpCsv("id,amount,walletAddress,wallet\n1,10,G,G"), /duplicate column/);
  assert.throws(() => parseSdpCsv("foo,bar\n1,2"), /no recognized SDP columns/);
  assert.throws(() => parseSdpCsv('id,amount\n1,"10\n'), /CSV parse error at line 2: unterminated/);
  assert.deepEqual(parseSdpCsv(""), []);
  assert.deepEqual(parseSdpCsv("id,amount,walletAddress\n"), []); // header only
});

test("sdp gate: empty batch is HOLD_EMPTY_BATCH, never APPROVE", () => {
  for (const gate of [sdpGate([], []), sdpGate(),
    sdpGate(sdpRowsToPayments(parseSdpCsv("id,amount,walletAddress\n"), {}), [])]) {
    assert.equal(gate.decision, "HOLD_EMPTY_BATCH");
    assert.deepEqual(gate.summary, {});
    assert.deepEqual(gate.rows, []);
    assert.match(gate.operatorNote, /Empty batch/);
  }
  // Non-empty behaviour unchanged.
  const entries = sdpRowsToPayments(parseSdpCsv(`id,amount,walletAddress\n1,10,${DEST}`), {});
  assert.equal(sdpGate(entries, [GO]).decision, "APPROVE_TO_SEND");
});

test("sdp policy: typo throws fail-closed, empty gate never calls READY", async () => {
  const ready = { rows: [{ gate: "READY", paymentID: "p1" }] };
  for (const typo of ["balancd", "Strict", "", null, 42])
    assert.throws(() => sdpMiddlewareDecision(ready, typo),
      /Unknown SDP policy.*strict, balanced, warn_only.*fail-closed/, String(typo));
  for (const ok of ["strict", "balanced", "warn_only"])
    assert.equal(sdpMiddlewareDecision(ready, ok).action, "ALLOW_READY_WITH_WARNINGS");
  assert.equal(sdpMiddlewareDecision(ready).policy, "balanced"); // default intact
  for (const policy of ["strict", "balanced", "warn_only"]) {
    const d = sdpMiddlewareDecision({ rows: [] }, policy);
    assert.equal(d.action, "HOLD_DO_NOT_CALL_READY", policy);
    assert.equal(d.reason, "EMPTY_BATCH");
    assert.equal(d.nextSdpCall, null);
    assert.equal(d.total, 0);
  }
  await assert.rejects(
    runSdpWorkflow({ rows: [], policyName: "balancd", preflightFn: async () => [] }),
    /Unknown SDP policy/);
  const emptyRun = await runSdpWorkflow({ rows: [], asset: { assetCode: "XLM" },
    preflightFn: async () => [], reviewFn: async () => ({ approved: true, reviewer: "op" }) });
  assert.equal(emptyRun.finalDecision, "HOLD_DO_NOT_CALL_READY");
});

test("sdp manifest: receiver-controlled cells cannot inject spreadsheet formulas", () => {
  const gate = { rows: [{ row: 2, id: "+cmd", paymentID: "@SUM(1+1)", email: "=2+5+cmd",
    phone: "+6281200000000", amount: "-5", walletAddress: DEST, gate: "READY",
    verdict: "GO", codes: [], provenance: { ledgerSequence: 7, checkedAt: "2026-12-16T00:00:00Z" } },
    { row: 3, id: "2", paymentID: "p2", email: "a,b@x.org", phone: "", amount: "10",
      walletAddress: "", gate: "NEEDS_REGISTRATION", verdict: "", codes: [], provenance: null }] };
  const manifest = sdpManifestCsv(gate);
  assert.ok(manifest.includes("'=2+5+cmd"));
  const parsed = parseCsvRows(manifest);
  assert.equal(parsed[0][0], "row");
  assert.deepEqual(parsed[1].slice(1, 7),
    ["'+cmd", "'@SUM(1+1)", "'=2+5+cmd", "'+6281200000000", "'-5", DEST]);
  assert.equal(parsed[2][3], "a,b@x.org"); // comma cell quoted, round-trips
  assert.equal(sdpManifestCsv({ rows: [] }).trim().split("\n").length, 1);
  assert.equal(sdpManifestCsv(null).trim().split("\n").length, 1);
});

test("large file: 5000 SDP rows parse, gate and manifest correctly", () => {
  const lines = ["email,id,amount,verification,paymentID,walletAddress"];
  for (let i = 1; i <= 5000; i++)
    // Unique amount per row: identical wallet+amount repeats are now
    // duplicate_wallet_amount warnings, which this perf fixture is
    // not about.
    lines.push(`user${i}@x.org,${i},1.${String(i).padStart(4, "0")},1990-01-01,"pay,${i}",${DEST}`);
  const text = lines.join("\r\n") + "\r\n";
  assert.equal(parseCsvRows(text).length, 5001);
  const rows = parseSdpCsv(text);
  assert.equal(rows.length, 5000);
  assert.equal(rows[0].paymentID, "pay,1");
  assert.equal(rows[4999].id, "5000");
  assert.equal(rows[4999].paymentID, "pay,5000");
  assert.equal(rows[4999].row, 5001);
  assert.equal(rows[0].amount, "1.0001"); assert.equal(rows[4999].amount, "1.5000");
  const entries5000 = sdpRowsToPayments(rows, { assetCode: "XLM" });
  const gate = sdpGate(entries5000,
    entries5000.map((e) => goFor(e.payment)));
  assert.equal(gate.decision, "APPROVE_TO_SEND");
  assert.deepEqual(gate.summary, { READY: 5000 });
  assert.equal(sdpManifestCsv(gate).trim().split("\n").length, 5001);
});
