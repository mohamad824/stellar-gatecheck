#!/usr/bin/env node
// Wild-account measurement (read-only, mainnet): sample REAL recent
// public payments from Horizon, then re-run pre-flight NOW for the
// same source/destination/asset/amount shape. Writes
// data/wild-accounts.json.
//
// What this measures: the verdict mix, finding mix, and provider
// load when the checker faces real mainnet accounts instead of
// seeded fixtures. What it does NOT measure: accuracy. There is no
// ground truth here — the sampled payments already succeeded in the
// past (survivorship bias: failed payments are absent from the
// frame), ledger state has moved since, the original memo is not
// carried by the payments endpoint (rows are re-checked memo-less,
// so memo-required destinations flag on missing input, not on the
// original payment), and no payment is attempted. A non-GO verdict
// now does not mean the original payment was wrong, and a GO now
// does not prove the checker would have been right then. Seeded
// testnet ground truth stays in its own files and is referenced
// separately below, never merged into these numbers.
//
// Rows are re-checked as INDEPENDENT payments
// (preflightBatch aggregateCapacity:false): the sampled payments
// were never one batch, so sequential capacity pools and duplicate
// flagging across the sample would be artefacts of the sampling,
// not properties of the payments. Snapshot windows still chunk
// (default 10 rows) so a slow re-check cannot silently span many
// ledgers and still read GO.
//
// No keys, no signing, no submission. Public Horizon reads only.
// Usage: node scripts/wild-accounts.mjs [--cap 500] [--pages N]
//          [--chunk 5] [--per-source 3] [--out data/wild-accounts.json]
//        (a bare positional number is still accepted as the cap)
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { HorizonClient, preflightBatch, summarize, KNOWN_ISSUERS }
  from "../src/core.js";

export const WILD_SCHEMA = "stellar-preflight/wild-accounts@1";
export const WILD_LIMITATIONS = [
  "Not ground truth and not an accuracy measurement: no payment is attempted and no outcome is observed.",
  "Survivorship bias: the sampling frame is successful public payment operations; failed payments never appear.",
  "State drift: verdicts describe ledger state at re-check time, not at the original payment's ledger. A larger sample pages deeper into the past, so its oldest rows have drifted more; the sampled time span is recorded.",
  "Memo unknown: the Horizon payments endpoint does not carry the transaction memo, so rows are re-checked without one; memo-required findings reflect missing input.",
  "Original transaction context absent: other operations in the transaction, the fee payer, sequence and time bounds are not reconstructed; only the payment shape is re-checked.",
  "Bot/exchange dominated: recent mainnet payments over-represent automated and pooled accounts versus disbursement recipients.",
  "Per-source cap distorts the source mix by design: at most the stated rows per source account, so high-volume senders are under-weighted relative to their payment count.",
  "Destinations are not capped: a pooled/exchange destination can be a large share of the sample (topDestinationRows is recorded), so destination-side findings may describe one account repeatedly.",
  "Exact duplicate shapes are deduped, so recurring identical payments (e.g. a bot paying the same amount repeatedly) are under-weighted.",
  "Convenience sample, not a random sample: the verdict mix describes this time-boxed slice from one Horizon instance only. No population rate or confidence interval is claimed; counts are reported, not extrapolated.",
  "Provider load is part of the measurement: rate limiting or a lagging Horizon replica can add ERROR/snapshot findings that describe the read path at that moment, not the accounts.",
];

export function parseWildArgs(argv) {
  const opts = { cap: 500, pages: null, chunk: 5, perSource: 3,
    out: null };
  const intIn = (name, raw, min, max) => {
    const n = Number(raw);
    if (!Number.isSafeInteger(n) || n < min || n > max)
      throw new Error(`${name} must be an integer ${min}..${max}, got "${raw}"`);
    return n;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (/^\d+$/.test(a)) opts.cap = intIn("cap", a, 1, 1000);
    else if (a === "--cap") opts.cap = intIn("--cap", argv[++i], 1, 1000);
    else if (a === "--pages") opts.pages = intIn("--pages", argv[++i], 1, 200);
    else if (a === "--chunk") opts.chunk = intIn("--chunk", argv[++i], 1, 50);
    else if (a === "--per-source")
      opts.perSource = intIn("--per-source", argv[++i], 1, 10);
    else if (a === "--out") {
      if (!argv[i + 1]) throw new Error("--out needs a path");
      opts.out = argv[++i];
    } else throw new Error(`unknown argument "${a}" (see header usage)`);
  }
  // Page budget scales with the cap: after the per-source cap and
  // dedupe, a 200-record page yielded ~5 usable rows in the
  // 2026-12-16 run (308 rows from 63 pages; bot sources dominate),
  // so budget ~1 page per 4 wanted rows. Paging stops at the cap.
  if (opts.pages === null)
    opts.pages = Math.min(200, Math.max(10, Math.ceil(opts.cap / 4)));
  return opts;
}

// Extract re-checkable payment rows from Horizon /payments records.
// Only successful classic `payment` ops with a plain destination;
// path payments and create_account are excluded (different shape).
export function extractPaymentRows(records) {
  const rows = [];
  for (const r of Array.isArray(records) ? records : []) {
    if (!r || r.type !== "payment" || r.transaction_successful !== true) continue;
    if (!r.to || !r.from || !r.amount) continue;
    rows.push({
      source: r.from, destination: r.to, amount: String(r.amount),
      assetCode: r.asset_type === "native" ? "XLM" : (r.asset_code || ""),
      assetIssuer: r.asset_type === "native" ? "" : (r.asset_issuer || ""),
      memo: "",
      sampledTxHash: r.transaction_hash || null,
      sampledAt: r.created_at || null,
    });
  }
  return rows;
}

// Incremental sampler: pages are folded in as they arrive instead of
// re-deduping the whole record set after every page (quadratic at
// the larger sample sizes). Per-source cap: one dust bot spraying
// 1-stroop payments must not become the whole sample. The cap is a
// sampling choice, stated in the methodology — it does not make the
// sample representative.
export function createRowSampler(cap, perSourceCap = 3) {
  const seen = new Set(), perSource = new Map(), rows = [];
  return {
    rows,
    get full() { return rows.length >= cap; },
    add(candidates) {
      let accepted = 0;
      for (const r of candidates) {
        if (rows.length >= cap) break;
        const k = [r.source, r.destination, r.amount, r.assetCode,
          r.assetIssuer].join("|");
        if (seen.has(k)) continue;
        if ((perSource.get(r.source) || 0) >= perSourceCap) continue;
        seen.add(k);
        perSource.set(r.source, (perSource.get(r.source) || 0) + 1);
        rows.push(r);
        accepted++;
      }
      return accepted;
    },
  };
}

export function dedupeRows(rows, cap, perSourceCap = 3) {
  const sampler = createRowSampler(cap, perSourceCap);
  sampler.add(rows);
  return sampler.rows;
}

export function assetClassOf(row) {
  if (!row.assetIssuer) return "native";
  const known = KNOWN_ISSUERS[row.assetCode];
  return known && known.issuer === row.assetIssuer
    ? "knownIssuer" : "otherIssuer";
}

export function summarizeWild(rows, results, sampling, elapsedMs) {
  const findingsByCode = {};
  for (const r of results) for (const f of r.findings || [])
    if (f.severity !== "info") findingsByCode[f.code] = (findingsByCode[f.code] || 0) + 1;
  const assets = {};
  const verdictsByAssetClass = {};
  rows.forEach((r, i) => {
    const k = r.assetIssuer ? `${r.assetCode}:${r.assetIssuer}` : r.assetCode;
    assets[k] = (assets[k] || 0) + 1;
    const cls = assetClassOf(r);
    verdictsByAssetClass[cls] = verdictsByAssetClass[cls]
      || { rows: 0, GO: 0, RISKY: 0, WILL_FAIL: 0, ERROR: 0 };
    verdictsByAssetClass[cls].rows++;
    const status = results[i]?.status;
    if (status && status in verdictsByAssetClass[cls])
      verdictsByAssetClass[cls][status]++;
  });
  const countBy = (field) => {
    const m = new Map();
    for (const r of rows) m.set(r[field], (m.get(r[field]) || 0) + 1);
    return m;
  };
  const bySource = countBy("source"), byDest = countBy("destination");
  const ledgerSeqs = results
    .map((r) => r?.provenance?.ledgerSequence)
    .filter((n) => Number.isSafeInteger(n));
  const sampledTimes = rows.map((r) => Date.parse(r.sampledAt))
    .filter(Number.isFinite);
  return {
    schema: WILD_SCHEMA,
    generatedAt: new Date().toISOString(),
    network: "mainnet",
    kind: "wild_account_measurement_not_ground_truth",
    methodology: {
      samplingFrame: "Most recent successful classic payment operations from public Horizon GET /payments (order=desc), paged sequentially until the unique-row cap or page cap; at most the stated rows per source account so one dust bot cannot dominate; exact duplicate shapes deduped.",
      recheck: "Each sampled source/destination/asset/amount is re-checked against current mainnet state, memo-less (memo not exposed by the payments endpoint), as an independent payment: preflightBatch with aggregateCapacity:false (no cross-row capacity pools or duplicate flagging — the sample was never one batch) and snapshot windows of the stated chunk size.",
      measures: "Verdict mix (overall and by asset class), finding mix, unique accounts/assets, source/destination concentration, sampled time span, re-check ledger range, and wall-clock/provider load on real accounts.",
      doesNotMeasure: "Accuracy, failure prediction, or the correctness of the original payments. No population rate is inferred from this convenience sample.",
    },
    limitations: WILD_LIMITATIONS,
    sampling,
    measured: {
      rows: rows.length,
      uniqueDestinations: byDest.size,
      uniqueSources: bySource.size,
      // Concentration after the per-source cap: how much of the
      // sample the single largest source/destination still is.
      topSourceRows: bySource.size ? Math.max(...bySource.values()) : 0,
      topDestinationRows: byDest.size ? Math.max(...byDest.values()) : 0,
      assets,
      verdicts: summarize(results),
      verdictsByAssetClass,
      findingsByCode,
      // Artefact guards: with independent-row re-check these must be
      // zero; a non-zero count means batch semantics leaked in.
      aggregateOrDuplicateFindings: (findingsByCode.aggregate_op_line_full || 0)
        + (findingsByCode.aggregate_op_underfunded || 0)
        + (findingsByCode.duplicate_payment || 0),
      sampledSpanSeconds: sampledTimes.length > 1
        ? Math.round((Math.max(...sampledTimes)
          - Math.min(...sampledTimes)) / 1000) : 0,
      recheckLedgerRange: ledgerSeqs.length
        ? { min: Math.min(...ledgerSeqs), max: Math.max(...ledgerSeqs) }
        : null,
      elapsedMs,
      recheckRowsPerSec: elapsedMs > 0
        ? Math.round((rows.length / (elapsedMs / 1000)) * 10) / 10 : null,
    },
    rows: rows.map((r, i) => ({
      source: r.source, destination: r.destination, amount: r.amount,
      assetCode: r.assetCode, assetIssuer: r.assetIssuer,
      sampledTxHash: r.sampledTxHash, sampledAt: r.sampledAt,
      verdictNow: results[i]?.status ?? null,
      findingCodes: (results[i]?.findings || [])
        .filter((f) => f.severity !== "info").map((f) => f.code),
      ledgerSequence: results[i]?.provenance?.ledgerSequence ?? null,
    })),
  };
}

function seededReference() {
  // Referenced, never merged: seeded testnet ground truth is a
  // different evidence class from this wild measurement.
  const read = (f) => {
    try { return JSON.parse(readFileSync(new URL(`../data/${f}`, import.meta.url), "utf8")); }
    catch { return null; }
  };
  const v = read("validation.json"), s = read("sender-validation.json"),
    r = read("repair-validation.json"), c = read("claimable-validation.json");
  const part = (d, okKey) => d ? { correct: d[okKey] ?? null, total: d.total ?? null,
    network: d.network ?? null, generatedAt: d.generatedAt || d.ranAt || null } : null;
  return {
    note: "Seeded testnet ground truth (verdict before real attempt), kept separate from the wild measurement above; do not combine.",
    recipient: part(v, "correct"), sender: part(s, "correct"),
    repair: part(r, "passed"), claimable: part(c, "passed"),
  };
}

async function fetchPage(url, stats) {
  // Sequential, polite paging with bounded retry on 429/5xx
  // (Retry-After honoured to a 30 s cap). A page that still fails
  // aborts the run: a silently truncated sample would misstate the
  // sampling frame.
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, { headers: { accept: "application/json" } });
    if (res.ok) return res.json();
    if ((res.status === 429 || res.status >= 500) && attempt < 3) {
      stats.pageRetries++;
      const retryAfter = Number(res.headers.get("retry-after"));
      const waitMs = Number.isFinite(retryAfter) && retryAfter > 0
        ? Math.min(retryAfter * 1000, 30000) : 1000 * 2 ** attempt;
      await new Promise((r) => setTimeout(r, waitMs));
      continue;
    }
    throw new Error(`Horizon /payments HTTP ${res.status}`);
  }
}

async function main() {
  const opts = parseWildArgs(process.argv.slice(2));
  const base = "https://horizon.stellar.org";
  let url = `${base}/payments?order=desc&limit=200`;
  const sampler = createRowSampler(opts.cap, opts.perSource);
  const stats = { pageRetries: 0 };
  let pages = 0, recordsScanned = 0, extracted = 0;
  const sampleT0 = Date.now();
  while (url && pages < opts.pages && !sampler.full) {
    const page = await fetchPage(url, stats);
    const recs = page?._embedded?.records || [];
    recordsScanned += recs.length;
    const rows = extractPaymentRows(recs);
    extracted += rows.length;
    sampler.add(rows);
    pages++;
    url = recs.length ? (page?._links?.next?.href || null) : null;
  }
  const samplingElapsedMs = Date.now() - sampleT0;
  const rows = sampler.rows;
  const sampling = {
    endpoint: "GET https://horizon.stellar.org/payments?order=desc&limit=200",
    pagesFetched: pages, pageCap: opts.pages, pageRetries: stats.pageRetries,
    recordsScanned, paymentOpsExtracted: extracted,
    uniqueRowsRechecked: rows.length,
    cap: opts.cap, perSourceCap: opts.perSource,
    snapshotChunkSize: opts.chunk, aggregateCapacity: false,
    samplingElapsedMs,
    sampledAtRange: rows.length
      ? { newest: rows[0].sampledAt, oldest: rows[rows.length - 1].sampledAt } : null,
  };
  const client = new HorizonClient("mainnet");
  const t0 = Date.now();
  const results = await preflightBatch(rows, client, {
    snapshotChunkSize: opts.chunk,
    aggregateCapacity: false,
    onProgress: (done, total) => {
      if (done % 50 === 0 || done === total)
        console.error(`wild-accounts recheck ${done}/${total}`);
    },
  });
  const elapsedMs = Date.now() - t0;
  const out = { ...summarizeWild(rows, results, sampling, elapsedMs),
    providerStats: typeof client.statsSnapshot === "function"
      ? client.statsSnapshot() : null,
    seededGroundTruthSeparate: seededReference() };
  const outPath = opts.out ? resolve(opts.out)
    : new URL("../data/wild-accounts.json", import.meta.url);
  writeFileSync(outPath, JSON.stringify(out, null, 2) + "\n");
  console.log(`wild-accounts -> ${opts.out || "data/wild-accounts.json"} rows=${rows.length} ` +
    `pages=${pages} records=${recordsScanned} ` +
    `verdicts=${JSON.stringify(out.measured.verdicts)} ` +
    `findings=${JSON.stringify(out.measured.findingsByCode)} ${elapsedMs}ms`);
  console.log("measurement only — not ground truth, not accuracy (see limitations in the data file)");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => { console.error(`wild-accounts failed: ${e.message || e}`); process.exit(1); });
}
