#!/usr/bin/env node
// Live Horizon throughput measurement (read-only, mainnet): how long
// does a real disbursement-shaped batch pre-flight take against the
// public Horizon instance, at batch sizes 50/100/500?
//
// Shape measured: ONE sampled source account paying 1 USDC (Circle
// issuer from the verified registry) to N distinct real destination
// accounts sampled from the most recent successful classic payment
// operations on mainnet. That is the disbursement-file shape the
// batch checker is built for (shared source + issuer dedupe, one
// destination read per row), NOT the independent-row shape of
// scripts/wild-accounts.mjs (unique source+destination+asset per row,
// no aggregation). Verdict mix is recorded as context only; this is
// a throughput measurement, not an accuracy measurement, and no
// payment is attempted, signed, or submitted.
//
// Rate-limit manners: row concurrency is capped (default 8, half the
// product default), every HTTP request start passes a pacing gate
// (default max 20 request starts/second), sampling pages are fetched
// sequentially, and a 429 pauses the gate for the server's
// Retry-After (capped at 30 s; a longer Retry-After aborts the run
// instead of hammering) and halves the pacing rate for the rest of
// the run. The provider's own bounded retry/backoff also honours
// Retry-After. Sizes run sequentially, ascending, each with a fresh
// provider (cold cache) and a short cooldown between sizes. The
// 50/100 rows are nested subsets of the 500 destinations, so later
// sizes re-read accounts earlier sizes already read (connection and
// any upstream caching are warm; only the provider cache is cold).
//
// Outputs: data/perf-live.json + docs/perf-live.md (both generated
// from the same run). One run, from this machine's network, is not
// an SLA — see the limitations recorded in both outputs.
// Usage: node scripts/perf-live.mjs [--sizes 50,100,500]
//          [--concurrency 8] [--max-rps 20] [--page-cap 60]
//          [--out data/perf-live.json] [--doc-out docs/perf-live.md]
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { HorizonProvider, KNOWN_ISSUERS, preflightBatch, summarize }
  from "../src/core.js";

export const PERF_LIVE_SCHEMA = "stellar-preflight/perf-live@1";
export const PERF_LIVE_LIMITATIONS = [
  "Single run: each batch size was measured once, in ascending order, at one time of day. No repeat, no confidence interval, and no SLA is claimed or implied.",
  "Network-bound: numbers describe this machine's network path (VM egress) to the public SDF Horizon instance (horizon.stellar.org, no API key, shared with every other public client) at that moment. A different region, a private Horizon, or a busier hour will differ.",
  "Self-imposed caps may bind: row concurrency and the request-start pacing cap are deliberate politeness limits, so measured throughput is a floor under those caps, not Horizon's maximum. The achieved request rate vs the cap is recorded per size so a pacing-bound run is visible.",
  "Nested subsets: the 50- and 100-row batches are prefixes of the 500 destinations and run first, so the 500-row run re-reads accounts already read minutes earlier. The provider cache is cold per size; the TCP/TLS connection and any upstream caching are warm.",
  "Convenience destinations: destinations are distinct accounts seen receiving recent successful payments (bot- and pooled-account-heavy, survivorship-biased). They are real accounts with real trustline state, not a representative disbursement list.",
  "Synthetic amount and borrowed source: every row pays exactly 1 USDC from one sampled public source account (selected for a sufficient USDC balance, read-only; no payment is attempted). A real file with varied amounts/assets/sources changes the request pattern: unique sources or issuers per row multiply upstream reads (see the wild-account measurement for that shape).",
  "Verdict mix is context, not accuracy: no payment is attempted and no outcome is observed. Memo-required destinations flag on missing memo input, and a chunk whose ledger span exceeds the snapshot limit is downgraded by design, so slow batches can show fewer GO verdicts for timing reasons alone.",
  "Provider timeout is raised to 30 s for this measurement (product default 10 s) so pacing-gate queueing after a 429 does not manufacture timeouts; retry/backoff behaviour is otherwise the product default.",
];

export function parsePerfLiveArgs(argv) {
  const opts = { sizes: [50, 100, 500], concurrency: 8, maxRps: 20,
    pageCap: 60, out: null, docOut: null };
  const intIn = (name, raw, min, max) => {
    const n = Number(raw);
    if (!Number.isSafeInteger(n) || n < min || n > max)
      throw new Error(`${name} must be an integer ${min}..${max}, got "${raw}"`);
    return n;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--sizes") {
      const parts = String(argv[++i] || "").split(",").filter(Boolean)
        .map((s) => intIn("--sizes", s, 1, 1000));
      if (!parts.length) throw new Error("--sizes needs e.g. 50,100,500");
      opts.sizes = [...new Set(parts)].sort((x, y) => x - y);
    } else if (a === "--concurrency")
      opts.concurrency = intIn("--concurrency", argv[++i], 1, 16);
    else if (a === "--max-rps")
      opts.maxRps = intIn("--max-rps", argv[++i], 1, 50);
    else if (a === "--page-cap")
      opts.pageCap = intIn("--page-cap", argv[++i], 1, 200);
    else if (a === "--out") {
      if (!argv[i + 1]) throw new Error("--out needs a path");
      opts.out = argv[++i];
    } else if (a === "--doc-out") {
      if (!argv[i + 1]) throw new Error("--doc-out needs a path");
      opts.docOut = argv[++i];
    } else throw new Error(`unknown argument "${a}" (see header usage)`);
  }
  return opts;
}

// Nearest-rank percentile; median is the p50 of the same definition
// so the two numbers are always consistent with each other.
export function percentile(sortedAsc, p) {
  if (!sortedAsc.length) return null;
  const rank = Math.max(1, Math.ceil((p / 100) * sortedAsc.length));
  return sortedAsc[Math.min(rank, sortedAsc.length) - 1];
}
export function latencyStats(samplesMs) {
  const s = [...samplesMs].sort((a, b) => a - b);
  if (!s.length) return { n: 0, medianMs: null, p95Ms: null,
    meanMs: null, minMs: null, maxMs: null };
  const r1 = (v) => Math.round(v * 10) / 10;
  return { n: s.length, medianMs: r1(percentile(s, 50)),
    p95Ms: r1(percentile(s, 95)),
    meanMs: r1(s.reduce((a, b) => a + b, 0) / s.length),
    minMs: r1(s[0]), maxMs: r1(s[s.length - 1]) };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Pacing gate: serializes request STARTS at most maxRps/second.
// A 429 pauses starts for Retry-After and halves the rate for the
// remainder of the run (recorded as an event, never silent).
export class PacingGate {
  constructor(maxRps) {
    this.spacingMs = 1000 / maxRps;
    this.initialMaxRps = maxRps;
    this.nextStartAt = 0;
    this.pauseUntil = 0;
    this.chain = Promise.resolve();
    this.totalWaitMs = 0;
    this.events = [];
  }
  acquire() {
    const run = async () => {
      const now = Date.now();
      const startAt = Math.max(now, this.nextStartAt, this.pauseUntil);
      if (startAt > now) {
        this.totalWaitMs += startAt - now;
        await sleep(startAt - now);
      }
      this.nextStartAt = Date.now() + this.spacingMs;
    };
    const p = this.chain.then(run, run);
    this.chain = p.catch(() => {});
    return p;
  }
  on429(retryAfterMs) {
    const pauseMs = retryAfterMs != null
      ? Math.min(retryAfterMs, 30000) : 5000;
    this.pauseUntil = Math.max(this.pauseUntil, Date.now() + pauseMs);
    const beforeRps = Math.round((1000 / this.spacingMs) * 10) / 10;
    this.spacingMs = Math.min(this.spacingMs * 2, 1000);
    this.events.push({ at: new Date().toISOString(),
      retryAfterMs: retryAfterMs ?? null, pauseMs,
      maxRpsBefore: beforeRps,
      maxRpsAfter: Math.round((1000 / this.spacingMs) * 10) / 10 });
    return pauseMs;
  }
  get currentMaxRps() {
    return Math.round((1000 / this.spacingMs) * 10) / 10;
  }
}

function parseRetryAfterMs(value) {
  if (value == null) return null;
  const secs = Number(value);
  if (Number.isFinite(secs) && secs >= 0) return secs * 1000;
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : null;
}

// Instrumented fetch: every HTTP attempt (sampling, overhead, and
// provider reads) passes the pacing gate and is recorded with its
// phase, status, and latency to full body read. A 429 with a
// Retry-After over 30 s aborts the run: the server asked for a
// longer backoff than this measurement will sit through, and
// continuing anyway would not be respecting the rate limit.
function makeInstrumentedFetch(gate, records, phaseRef) {
  return async (url, init = {}) => {
    await gate.acquire();
    const phase = phaseRef.current;
    const path = new URL(url).pathname
      .replace(/^\/accounts\/[^/]+$/, "/accounts/:id");
    const t0 = performance.now();
    let res;
    try {
      res = await fetch(url, { ...init,
        headers: { accept: "application/json", ...(init.headers || {}) } });
    } catch (e) {
      records.push({ phase, path, status: null,
        ms: Math.round((performance.now() - t0) * 10) / 10,
        networkError: String(e?.name || e) });
      throw e;
    }
    const headersMs = performance.now() - t0;
    if (res.status === 429) {
      const retryAfterMs = parseRetryAfterMs(
        res.headers.get("retry-after"));
      gate.on429(retryAfterMs);
      if (retryAfterMs != null && retryAfterMs > 30000)
        throw new Error(`Horizon 429 with Retry-After ${retryAfterMs}ms ` +
          "(>30s): aborting the measurement rather than continuing " +
          "against the server's requested backoff");
    }
    const record = { phase, path, status: res.status,
      headersMs: Math.round(headersMs * 10) / 10, ms: null };
    records.push(record);
    return { ok: res.ok, status: res.status, headers: res.headers,
      json: async () => {
        try { return await res.json(); }
        finally {
          record.ms = Math.round((performance.now() - t0) * 10) / 10;
        }
      } };
  };
}

function summarizeRequests(records) {
  const statusCounts = {};
  let networkErrors = 0, notFound404 = 0, rateLimited429 = 0,
    serverErrors5xx = 0, otherClientErrors = 0;
  const latencies = [];
  for (const r of records) {
    if (r.status == null) { networkErrors++; continue; }
    statusCounts[r.status] = (statusCounts[r.status] || 0) + 1;
    if (r.status === 404) notFound404++;
    else if (r.status === 429) rateLimited429++;
    else if (r.status >= 500) serverErrors5xx++;
    else if (r.status >= 400) otherClientErrors++;
    if (r.ms != null) latencies.push(r.ms);
  }
  const attempts = records.length;
  // 404 is a valid ledger answer (account does not exist), not an
  // error; it is counted separately and excluded from the rate.
  const errors = networkErrors + rateLimited429 + serverErrors5xx
    + otherClientErrors;
  return { httpAttempts: attempts, statusCounts, notFound404,
    rateLimited429, serverErrors5xx, otherClientErrors, networkErrors,
    errorRate: attempts ? Math.round((errors / attempts) * 10000) / 10000
      : null,
    requestLatency: latencyStats(latencies) };
}

async function fetchJson(fetchFn, url) {
  const res = await fetchFn(url);
  if (!res.ok) throw new Error(`GET ${new URL(url).pathname} HTTP ${res.status}`);
  return res.json();
}

async function sampleDestinations(fetchFn, base, needed, pageCap, issuer) {
  const destinations = [];
  const seen = new Set();
  const usdcSources = new Map(); // source -> sampled USDC payment count
  let url = `${base}/payments?order=desc&limit=200`;
  let pages = 0, recordsScanned = 0, paymentOps = 0;
  let newestAt = null, oldestAt = null;
  while (url && pages < pageCap && destinations.length < needed) {
    const page = await fetchJson(fetchFn, url);
    const recs = page?._embedded?.records || [];
    pages++;
    recordsScanned += recs.length;
    for (const r of recs) {
      if (!r || r.type !== "payment" || r.transaction_successful !== true)
        continue;
      paymentOps++;
      if (r.created_at) {
        if (!newestAt) newestAt = r.created_at;
        oldestAt = r.created_at;
      }
      if (r.asset_code === "USDC" && r.asset_issuer === issuer
          && typeof r.from === "string" && r.from.length === 56
          && r.from !== issuer)
        usdcSources.set(r.from, (usdcSources.get(r.from) || 0) + 1);
      const to = r.to;
      if (typeof to === "string" && to.length === 56
          && to.startsWith("G") && to !== issuer && !seen.has(to)
          && destinations.length < needed) {
        seen.add(to);
        destinations.push(to);
      }
    }
    url = recs.length ? (page?._links?.next?.href || null) : null;
  }
  if (destinations.length < needed)
    throw new Error(`sampling found only ${destinations.length} distinct ` +
      `destinations in ${pages} pages (needed ${needed}); ` +
      "raise --page-cap or lower --sizes");
  const candidates = [...usdcSources.entries()]
    .sort((a, b) => b[1] - a[1]).slice(0, 5)
    .map(([source, sampledPayments]) => ({ source, sampledPayments }));
  return { destinations, candidates,
    sampling: { endpoint: `GET ${base}/payments?order=desc&limit=200`,
      pagesFetched: pages, pageCap, recordsScanned,
      successfulPaymentOps: paymentOps,
      distinctDestinations: destinations.length,
      sampledAtRange: { newest: newestAt, oldest: oldestAt } } };
}

// Pick the disbursement source: first sampled USDC sender (by
// sampled payment count, at most 5 account reads) holding enough
// USDC for the largest batch at 1 USDC/row plus native headroom, so
// sequential capacity aggregation does not flip rows for a
// sampling artefact. Balances are selection approximations only.
async function selectSource(fetchFn, base, candidates, issuer, largest) {
  const checked = [];
  for (const c of candidates) {
    const acct = await fetchJson(fetchFn, `${base}/accounts/${c.source}`);
    const bal = (pred) => {
      const b = (acct.balances || []).find(pred);
      const v = b ? Number(b.balance) : 0;
      return Number.isFinite(v) ? v : 0;
    };
    const usdc = bal((b) => b.asset_code === "USDC"
      && b.asset_issuer === issuer);
    const native = bal((b) => b.asset_type === "native");
    checked.push({ ...c, usdcBalanceApprox: usdc,
      nativeBalanceApprox: native });
    if (usdc >= largest + 100 && native >= 10)
      return { selected: checked[checked.length - 1], checked,
        rule: `first sampled USDC source with USDC >= ${largest + 100} ` +
          "and native >= 10 XLM" };
  }
  const best = [...checked].sort(
    (a, b) => b.usdcBalanceApprox - a.usdcBalanceApprox)[0];
  if (!best) throw new Error("no sampled USDC source candidate found");
  return { selected: best, checked,
    rule: "no candidate met the balance rule; largest sampled USDC " +
      "balance used (capacity aggregation may flip rows — see verdicts)" };
}

async function latestLedger(fetchFn, base) {
  const d = await fetchJson(fetchFn, `${base}/ledgers?order=desc&limit=1`);
  const rec = d?._embedded?.records?.[0];
  return rec ? { sequence: rec.sequence, closedAt: rec.closed_at } : null;
}

function renderDoc(report) {
  const r = report;
  const rows = r.runs.map((run) =>
    `| ${run.rows} | ${run.wallSeconds} | ${run.rowsPerSec} | ` +
    `${run.requests.httpAttempts} | ${run.requestsPerSec} | ` +
    `${run.requests.requestLatency.medianMs} | ` +
    `${run.requests.requestLatency.p95Ms} | ` +
    `${run.requests.errorRate} | ${run.requests.rateLimited429} | ` +
    `${run.ledgerRange ? `${run.ledgerRange.min}–${run.ledgerRange.max}` : "n/a"} | ` +
    `${run.verdicts.GO}/${run.verdicts.RISKY}/${run.verdicts.WILL_FAIL}/${run.verdicts.ERROR} |`)
    .join("\n");
  return `# Live Horizon throughput — Stellar Pre-Flight

Read-only measurement against **public mainnet Horizon**
(\`${r.config.horizonBase}\`), run ${r.generatedAt} by
\`node scripts/perf-live.mjs\` (package ${r.packageVersion},
Node ${r.node}). Raw output: [\`data/perf-live.json\`](../data/perf-live.json)
(schema \`${r.schema}\`). No keys, no signing, no submission, no
payment attempted — public Horizon reads only.

**One run, from this machine's network, under self-imposed politeness
caps. This is not an SLA** and not a claim about Horizon's maximum
throughput; see Limitations.

## Results (batch wall time includes all provider reads for the batch)

| rows | wall (s) | rows/s | HTTP attempts | req/s | req latency median (ms) | req latency p95 (ms) | HTTP error rate | 429s | ledger range (verdict provenance) | verdicts GO/RISKY/WILL_FAIL/ERROR |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---|
${rows}

HTTP error rate excludes 404 (a valid "account does not exist"
answer, counted separately in the JSON). Request latency is
fetch-start to full body read, per HTTP attempt including retries.
Sampling (${r.sampling.requests.httpAttempts} requests,
${r.sampling.elapsedMs} ms) and source-selection/ledger overhead
(${r.overheadRequests.httpAttempts} requests) are excluded from the
per-size rows above and recorded separately in the JSON; total HTTP
attempts for the whole run: ${r.totals.requests.httpAttempts}.

## Methodology

1. **Destinations**: ${r.sampling.sampling.distinctDestinations} distinct
   real mainnet accounts sampled from the most recent successful
   classic \`payment\` operations
   (\`GET /payments?order=desc&limit=200\`, ${r.sampling.sampling.pagesFetched}
   pages fetched sequentially, ${r.sampling.sampling.recordsScanned}
   records scanned, sampled payments
   ${r.sampling.sampling.sampledAtRange.oldest} to
   ${r.sampling.sampling.sampledAtRange.newest}).
2. **Batch shape**: one sampled source account
   (\`${r.sourceSelection.selected.source}\`, selected by: ${r.sourceSelection.rule})
   paying exactly 1 USDC (Circle issuer
   \`${r.config.assetIssuer}\`) per row — the disbursement-file shape,
   with normal batch semantics (snapshot windows of
   ${r.config.snapshotChunkSize} rows, sequential capacity aggregation,
   duplicate flagging). Sizes ${r.config.sizes.join("/")} are nested
   prefixes of the destination list, run sequentially in ascending
   order, each with a fresh provider (cold cache) and a
   ${r.config.cooldownMs} ms cooldown between sizes.
3. **Rate-limit manners**: row concurrency ${r.config.concurrency},
   pacing gate max ${r.config.maxRps} request starts/second for every
   HTTP attempt (sampling included), sequential sampling pages, and
   on 429 the gate pauses for Retry-After (cap 30 s, longer aborts
   the run) and halves the pacing rate for the rest of the run.
   429 events this run: ${r.totals.pacingGate.events.length}.
   Provider retry/backoff/circuit-breaker are product defaults;
   provider timeout is ${r.config.providerTimeoutMs} ms for this
   measurement (see Limitations).
4. **Measures per size**: wall time, rows/second, HTTP attempts and
   achieved requests/second vs the pacing cap, request-latency
   median/p95/mean/min/max, HTTP error rate (429/5xx/other-4xx/
   network; 404 separate), provider stats (cache hits, retries,
   errors), verdict mix, and ledger range from verdict provenance
   plus explicit before/after ledger reads.

Reproduce: \`node scripts/perf-live.mjs\` (options
\`--sizes/--concurrency/--max-rps/--page-cap/--out/--doc-out\`).
Re-running overwrites both outputs with the new run; numbers will
differ — that variance is part of the point.

## Limitations

${r.limitations.map((l) => `- ${l}`).join("\n")}

## Relation to other measurements

- \`data/perf-batch.json\`: deterministic mock Horizon (fixed
  per-request latency, no network) — isolates checker-side scaling
  from network variance; not comparable as a live number.
- \`data/wild-accounts.json\`: independent-row shape (unique
  source/destination/asset, aggregation off, snapshot chunk 5) —
  more upstream reads per row than the disbursement shape here.
- Seeded testnet ground truth and benchmark tiers measure verdict
  correctness, not throughput, and are never merged with this file.
`;
}

async function main() {
  const opts = parsePerfLiveArgs(process.argv.slice(2));
  const base = "https://horizon.stellar.org";
  const issuer = KNOWN_ISSUERS.USDC.issuer;
  const largest = Math.max(...opts.sizes);
  const gate = new PacingGate(opts.maxRps);
  const records = [];
  const phaseRef = { current: "sampling" };
  const fetchFn = makeInstrumentedFetch(gate, records, phaseRef);
  const runStartedAt = new Date().toISOString();
  const totalT0 = performance.now();

  const sampleT0 = performance.now();
  const { destinations, candidates, sampling } =
    await sampleDestinations(fetchFn, base, largest, opts.pageCap, issuer);
  const samplingElapsedMs = Math.round(performance.now() - sampleT0);
  console.error(`perf-live sampled ${destinations.length} destinations ` +
    `in ${sampling.pagesFetched} pages (${samplingElapsedMs}ms)`);

  phaseRef.current = "overhead";
  const sourceSelection = await selectSource(
    fetchFn, base, candidates, issuer, largest);
  const source = sourceSelection.selected.source;
  console.error(`perf-live source ${source} ` +
    `(USDC ~${sourceSelection.selected.usdcBalanceApprox})`);

  const runs = [];
  for (const [idx, n] of opts.sizes.entries()) {
    if (idx > 0) await sleep(2000);
    phaseRef.current = "overhead";
    const ledgerBefore = await latestLedger(fetchFn, base);
    const rows = destinations.slice(0, n).map((destination) => ({
      destination, amount: "1", assetCode: "USDC",
      assetIssuer: issuer, source }));
    const provider = new HorizonProvider("mainnet", fetchFn,
      { timeoutMs: 30000 });
    phaseRef.current = `batch-${n}`;
    const recordMark = records.length;
    const completionsMs = [];
    const t0 = performance.now();
    const results = await preflightBatch(rows, provider, {
      concurrency: opts.concurrency,
      onProgress: () => completionsMs.push(performance.now() - t0),
    });
    const wallMs = performance.now() - t0;
    phaseRef.current = "overhead";
    const ledgerAfter = await latestLedger(fetchFn, base);
    const batchRecords = records.slice(recordMark)
      .filter((r) => r.phase === `batch-${n}`);
    const requests = summarizeRequests(batchRecords);
    const ledgerSeqs = results
      .map((r) => r?.provenance?.ledgerSequence)
      .filter((v) => Number.isSafeInteger(v));
    const verdicts = summarize(results);
    const run = {
      rows: n,
      startedAt: new Date(Date.now() - wallMs).toISOString(),
      wallMs: Math.round(wallMs),
      wallSeconds: Math.round((wallMs / 1000) * 100) / 100,
      rowsPerSec: Math.round((n / (wallMs / 1000)) * 10) / 10,
      requestsPerSec: Math.round(
        (requests.httpAttempts / (wallMs / 1000)) * 10) / 10,
      pacingCapRpsAtStart: gate.initialMaxRps,
      requests,
      providerStats: provider.statsSnapshot(),
      verdicts,
      errorVerdictRate: Math.round((verdicts.ERROR / n) * 10000) / 10000,
      ledgerBefore, ledgerAfter,
      ledgerRange: ledgerSeqs.length
        ? { min: Math.min(...ledgerSeqs), max: Math.max(...ledgerSeqs) }
        : null,
      rowCompletionMs: latencyStats(completionsMs),
    };
    runs.push(run);
    console.error(`perf-live batch-${n}: ${run.wallSeconds}s ` +
      `${run.rowsPerSec} rows/s attempts=${requests.httpAttempts} ` +
      `median=${requests.requestLatency.medianMs}ms ` +
      `p95=${requests.requestLatency.p95Ms}ms ` +
      `err=${requests.errorRate} 429=${requests.rateLimited429} ` +
      `verdicts=${JSON.stringify(verdicts)}`);
  }

  const { VERSION: version } = await import("../src/version.js")
    .catch(() => ({ VERSION: "unknown" }));
  const report = {
    schema: PERF_LIVE_SCHEMA,
    generatedAt: runStartedAt,
    finishedAt: new Date().toISOString(),
    network: "mainnet",
    kind: "live_horizon_throughput_measurement_not_sla",
    packageVersion: version,
    node: process.version,
    config: { horizonBase: base, sizes: opts.sizes,
      concurrency: opts.concurrency, maxRps: opts.maxRps,
      snapshotChunkSize: 100, cooldownMs: 2000,
      providerTimeoutMs: 30000, assetCode: "USDC",
      assetIssuer: issuer, amountPerRow: "1",
      batchShape: "one sampled source, distinct sampled destinations, " +
        "normal batch semantics (aggregation on)" },
    methodology: {
      sampling: "Distinct destination accounts from most recent " +
        "successful classic payment operations, paged sequentially.",
      batches: "Nested destination prefixes, ascending sizes, fresh " +
        "provider (cold cache) per size, sequential execution.",
      rateLimit: "Pacing gate on every HTTP request start; 429 " +
        "pauses for Retry-After (cap 30s, longer aborts) and halves " +
        "the pacing rate; provider retry/backoff product defaults.",
      latency: "Per HTTP attempt, fetch start to full body read; " +
        "median/p95 nearest-rank. Row completion times from batch " +
        "progress callbacks, relative to batch start.",
      errorRate: "HTTP attempts ending 429/5xx/other-4xx/network " +
        "divided by all attempts in the phase; 404 excluded and " +
        "counted separately. Verdict ERROR rate reported separately.",
    },
    limitations: PERF_LIVE_LIMITATIONS,
    sampling: { sampling, elapsedMs: samplingElapsedMs,
      requests: summarizeRequests(
        records.filter((r) => r.phase === "sampling")) },
    sourceSelection,
    overheadRequests: summarizeRequests(
      records.filter((r) => r.phase === "overhead")),
    runs,
    totals: {
      wallMs: Math.round(performance.now() - totalT0),
      requests: summarizeRequests(records),
      pacingGate: { initialMaxRps: gate.initialMaxRps,
        finalMaxRps: gate.currentMaxRps,
        totalWaitMs: Math.round(gate.totalWaitMs),
        events: gate.events },
    },
  };
  const outPath = opts.out ? resolve(opts.out)
    : new URL("../data/perf-live.json", import.meta.url);
  const docPath = opts.docOut ? resolve(opts.docOut)
    : new URL("../docs/perf-live.md", import.meta.url);
  writeFileSync(outPath, JSON.stringify(report, null, 2) + "\n");
  writeFileSync(docPath, renderDoc(report));
  console.log(`perf-live -> ${opts.out || "data/perf-live.json"} + ` +
    `${opts.docOut || "docs/perf-live.md"}`);
  for (const run of runs)
    console.log(`rows=${run.rows} wall=${run.wallSeconds}s ` +
      `rowsPerSec=${run.rowsPerSec} attempts=${run.requests.httpAttempts} ` +
      `reqPerSec=${run.requestsPerSec} ` +
      `latencyMedianMs=${run.requests.requestLatency.medianMs} ` +
      `latencyP95Ms=${run.requests.requestLatency.p95Ms} ` +
      `errorRate=${run.requests.errorRate} ` +
      `429=${run.requests.rateLimited429} ` +
      `ledger=${run.ledgerRange?.min}-${run.ledgerRange?.max} ` +
      `verdicts=${JSON.stringify(run.verdicts)}`);
  console.log("measurement only — one run, this network, self-imposed " +
    "caps; not an SLA (see limitations in the outputs)");
}

if (import.meta.url === `file://${process.argv[1]}`)
  main().catch((e) => {
    console.error(`perf-live failed: ${e.message || e}`);
    process.exit(1);
  });
