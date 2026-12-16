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
// No keys, no signing, no submission. Public Horizon reads only.
import { readFileSync, writeFileSync } from "node:fs";
import { HorizonClient, preflightBatch, summarize } from "../src/core.js";

export const WILD_SCHEMA = "stellar-preflight/wild-accounts@1";
export const WILD_LIMITATIONS = [
  "Not ground truth and not an accuracy measurement: no payment is attempted and no outcome is observed.",
  "Survivorship bias: the sampling frame is successful public payment operations; failed payments never appear.",
  "State drift: verdicts describe ledger state at re-check time, not at the original payment's ledger.",
  "Memo unknown: the Horizon payments endpoint does not carry the transaction memo, so rows are re-checked without one; memo-required findings reflect missing input.",
  "Bot/exchange dominated: recent mainnet payments over-represent automated and pooled accounts versus disbursement recipients.",
  "Small, time-boxed sample from one Horizon instance; rates carry wide uncertainty and are reported as counts.",
];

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

export function dedupeRows(rows, cap, perSourceCap = 3) {
  // Per-source cap: one dust bot spraying 1-stroop payments must not
  // become the whole sample. The cap is a sampling choice, stated in
  // the methodology — it does not make the sample representative.
  const seen = new Set(), perSource = new Map(), out = [];
  for (const r of rows) {
    const k = [r.source, r.destination, r.amount, r.assetCode, r.assetIssuer].join("|");
    if (seen.has(k)) continue;
    if ((perSource.get(r.source) || 0) >= perSourceCap) continue;
    seen.add(k);
    perSource.set(r.source, (perSource.get(r.source) || 0) + 1);
    out.push(r);
    if (out.length >= cap) break;
  }
  return out;
}

export function summarizeWild(rows, results, sampling, elapsedMs) {
  const findingsByCode = {};
  for (const r of results) for (const f of r.findings || [])
    if (f.severity !== "info") findingsByCode[f.code] = (findingsByCode[f.code] || 0) + 1;
  const assets = {};
  for (const r of rows) {
    const k = r.assetIssuer ? `${r.assetCode}:${r.assetIssuer}` : r.assetCode;
    assets[k] = (assets[k] || 0) + 1;
  }
  return {
    schema: WILD_SCHEMA,
    generatedAt: new Date().toISOString(),
    network: "mainnet",
    kind: "wild_account_measurement_not_ground_truth",
    methodology: {
      samplingFrame: "Most recent successful classic payment operations from public Horizon GET /payments (order=desc), paged until the unique-row cap or page cap; at most 3 rows per source account so one dust bot cannot dominate.",
      recheck: "Each sampled source/destination/asset/amount is re-checked with preflightBatch (chunks of 10, each chunk one snapshot window) against current mainnet state, memo-less (memo not exposed by the payments endpoint).",
      measures: "Verdict mix, finding mix, unique accounts/assets, and wall-clock/provider load on real accounts.",
      doesNotMeasure: "Accuracy, failure prediction, or the correctness of the original payments.",
    },
    limitations: WILD_LIMITATIONS,
    sampling,
    measured: {
      rows: rows.length,
      uniqueDestinations: new Set(rows.map((r) => r.destination)).size,
      uniqueSources: new Set(rows.map((r) => r.source)).size,
      assets,
      verdicts: summarize(results),
      findingsByCode,
      elapsedMs,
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

async function main() {
  const cap = Math.min(200, Math.max(1, Number(process.argv[2]) || 50));
  const maxPages = 10;
  const base = "https://horizon.stellar.org";
  let url = `${base}/payments?order=desc&limit=200`;
  const records = [];
  let pages = 0;
  while (url && pages < maxPages
      && dedupeRows(extractPaymentRows(records), cap).length < cap) {
    const res = await fetch(url, { headers: { accept: "application/json" } });
    if (!res.ok) throw new Error(`Horizon /payments HTTP ${res.status}`);
    const page = await res.json();
    const recs = page?._embedded?.records || [];
    records.push(...recs);
    pages++;
    url = recs.length ? (page?._links?.next?.href || null) : null;
  }
  const extracted = extractPaymentRows(records);
  const rows = dedupeRows(extracted, cap);
  const sampling = {
    endpoint: "GET https://horizon.stellar.org/payments?order=desc&limit=200",
    pagesFetched: pages, recordsScanned: records.length,
    paymentOpsExtracted: extracted.length, uniqueRowsRechecked: rows.length,
    cap, sampledAtRange: rows.length
      ? { newest: rows[0].sampledAt, oldest: rows[rows.length - 1].sampledAt } : null,
  };
  const client = new HorizonClient("mainnet");
  const t0 = Date.now();
  const results = [];
  for (let i = 0; i < rows.length; i += 10)
    results.push(...await preflightBatch(rows.slice(i, i + 10), client));
  const elapsedMs = Date.now() - t0;
  const out = { ...summarizeWild(rows, results, sampling, elapsedMs),
    providerStats: typeof client.statsSnapshot === "function"
      ? client.statsSnapshot() : null,
    seededGroundTruthSeparate: seededReference() };
  writeFileSync(new URL("../data/wild-accounts.json", import.meta.url),
    JSON.stringify(out, null, 2) + "\n");
  console.log(`wild-accounts -> data/wild-accounts.json rows=${rows.length} ` +
    `verdicts=${JSON.stringify(out.measured.verdicts)} ` +
    `findings=${JSON.stringify(out.measured.findingsByCode)} ${elapsedMs}ms`);
  console.log("measurement only — not ground truth, not accuracy (see limitations in the data file)");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => { console.error(`wild-accounts failed: ${e.message || e}`); process.exit(1); });
}
