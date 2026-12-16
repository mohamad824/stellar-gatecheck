// Stellar Disbursement Platform (SDP) adapter — EXAMPLE integration, not an
// official SDF plugin and with no access to any production SDP instance.
// SDP disbursement instruction CSV columns are a subset of
// [phone, email, id, amount, verification, paymentID, walletAddress]
// (SDP API docs, Upload Disbursement Instructions). Rows without a
// walletAddress cannot be pre-flighted: SDP invites the receiver to
// register a wallet first. Rows with one are gated BEFORE approve/send.
import { parseCsvRows, csvEscape } from "./csv.js";
import { parseInputAmountStroops, canonicalInputAmount, fmtStroops, canonicalJson } from "./core.js";

// RFC 4180 parsing via src/csv.js: quoted commas/quotes, multiline fields,
// BOM, CRLF/LF and ";"-delimited files (auto-detected from the header) all
// parse correctly; malformed CSV throws with the physical line number.
// Values are trimmed (as before); `row` is the logical record number with
// the header as row 1, so it points at the spreadsheet row unless an earlier
// quoted field spans lines. All-empty rows are skipped; a row with extra
// non-empty cells beyond the header throws instead of silently shifting
// payment data, while missing trailing cells read as "".
// Synchronous SHA-256 (FIPS 180-4) for the manifest hash: sdpGate /
// sdpManifestCsv are sync APIs and the manifest must carry a
// tamper-evident hash without forcing every caller async. Verified
// against WebCrypto sha256Hex in the regression tests.
const SHA256_K = [
  0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
  0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
  0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
  0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
  0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
  0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
  0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
  0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];
export function sha256HexSync(text) {
  const bytes = new TextEncoder().encode(String(text));
  const bitLen = bytes.length * 8;
  const padded = new Uint8Array(((bytes.length + 9 + 63) >> 6) << 6);
  padded.set(bytes); padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 4, bitLen >>> 0);
  view.setUint32(padded.length - 8, Math.floor(bitLen / 0x100000000));
  let h0=0x6a09e667,h1=0xbb67ae85,h2=0x3c6ef372,h3=0xa54ff53a,
      h4=0x510e527f,h5=0x9b05688c,h6=0x1f83d9ab,h7=0x5be0cd19;
  const w = new Uint32Array(64);
  const rotr = (x,n) => (x >>> n) | (x << (32 - n));
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i-15],7) ^ rotr(w[i-15],18) ^ (w[i-15] >>> 3);
      const s1 = rotr(w[i-2],17) ^ rotr(w[i-2],19) ^ (w[i-2] >>> 10);
      w[i] = (w[i-16] + s0 + w[i-7] + s1) | 0;
    }
    let a=h0,b=h1,c=h2,d=h3,e=h4,f=h5,g=h6,h=h7;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e,6) ^ rotr(e,11) ^ rotr(e,25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + SHA256_K[i] + w[i]) | 0;
      const S0 = rotr(a,2) ^ rotr(a,13) ^ rotr(a,22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) | 0;
      h=g; g=f; f=e; e=(d+t1)|0; d=c; c=b; b=a; a=(t1+t2)|0;
    }
    h0=(h0+a)|0; h1=(h1+b)|0; h2=(h2+c)|0; h3=(h3+d)|0;
    h4=(h4+e)|0; h5=(h5+f)|0; h6=(h6+g)|0; h7=(h7+h)|0;
  }
  return [h0,h1,h2,h3,h4,h5,h6,h7]
    .map((x) => (x >>> 0).toString(16).padStart(8, "0")).join("");
}
// Manifest hash over the canonical manifest body (binding + rows).
// Anyone holding the gate/manifest can recompute it; a row, gate,
// total, asset, source, network or expiry edited after gating
// changes the hash and the middleware refuses (fail-closed).
export function sdpManifestHash(gate) {
  const rows = (gate && Array.isArray(gate.rows)) ? gate.rows : [];
  const b = (gate && gate.binding) || {};
  return sha256HexSync(canonicalJson({
    kind: "stellar-preflight/sdp-manifest@1",
    assetCode: b.assetCode ?? gate?.assetCode ?? null,
    assetIssuer: b.assetIssuer ?? gate?.assetIssuer ?? null,
    source: b.source ?? gate?.source ?? null,
    network: b.network ?? gate?.network ?? null,
    totalAmount: b.totalAmount ?? gate?.totalAmount ?? null,
    payableTotalAmount: b.payableTotalAmount ??
      gate?.payableTotalAmount ?? null,
    generatedAt: gate?.generatedAt ?? null,
    expiresAt: gate?.expiresAt ?? null,
    rows: rows.map((r) => ({ row: r.row ?? null, id: r.id ?? null,
      paymentID: r.paymentID ?? null, amount: r.amount ?? null,
      walletAddress: r.walletAddress ?? null, gate: r.gate ?? null,
      verdict: r.verdict ?? null, codes: r.codes ?? [],
      assetCode: r.assetCode ?? null, assetIssuer: r.assetIssuer ?? null,
      source: r.source ?? null, network: r.network ?? null,
      checkedAt: r.provenance?.checkedAt ?? r.checkedAt ?? null })),
  }));
}
export const SDP_MAX_VERDICT_AGE_SECONDS = 300;
const SDP_COLUMN_ALIASES = { phone: "phone", phone_number: "phone", email: "email",
  id: "id", amount: "amount", verification: "verification",
  paymentid: "paymentID", payment_id: "paymentID",
  walletaddress: "walletAddress", wallet_address: "walletAddress", wallet: "walletAddress" };
export function parseSdpCsv(text) {
  const records = parseCsvRows(text === null || text === undefined ? "" : String(text));
  if (!records.length) return [];
  const head = records[0].map((h) => h.trim().toLowerCase());
  const col = {};
  head.forEach((h, i) => {
    const field = SDP_COLUMN_ALIASES[h];
    if (!field) return;
    if (col[field] !== undefined)
      throw new Error(`SDP CSV header (row 1): duplicate column for "${field}" ` +
        `("${head[col[field]]}" and "${h}"); refusing to guess which one holds the payment data`);
    col[field] = i;
  });
  if (!Object.keys(col).length)
    throw new Error(`SDP CSV header (row 1): no recognized SDP columns in ` +
      `${JSON.stringify(records[0])}; expected a subset of ` +
      `[phone, email, id, amount, verification, paymentID, walletAddress]`);
  const rows = [];
  records.slice(1).forEach((c, i) => {
    const rowNo = i + 2;
    if (c.every((v) => !v.trim())) return; // blank separator / trailing ",,,," row
    const extra = c.slice(head.length).filter((v) => v.trim());
    if (extra.length)
      throw new Error(`SDP CSV row ${rowNo}: ${c.length} cells for a ${head.length}-column ` +
        `header, extra non-empty cell(s) ${JSON.stringify(extra)}; ` +
        `quote fields containing the delimiter instead of letting columns shift`);
    const get = (k) => (col[k] !== undefined ? (c[col[k]] || "").trim() : "");
    rows.push({ row: rowNo, phone: get("phone"), email: get("email"), id: get("id"),
      amount: get("amount"), verification: get("verification"),
      paymentID: get("paymentID"), walletAddress: get("walletAddress"),
      // Distinguishes "no paymentID column" (allowed: SDP columns are a
      // subset) from "column present but this row's paymentID is empty"
      // (HOLD: the row cannot be reconciled/idempotency-checked).
      hasPaymentIdColumn: col.paymentID !== undefined });
  });
  return rows;
}
// asset: {assetCode, assetIssuer, source, network} = SDP distribution
// account + asset + network the verdicts must be bound to.
export function sdpRowsToPayments(rows, asset = {}) {
  return rows.map((r) => r.walletAddress
    ? { sdp: r, network: asset.network || null,
        payment: { destination: r.walletAddress,
        // Canonical input amount ("5."/"+5" -> "5"); the SDP row keeps
        // the operator's original spelling for reconciliation.
        amount: canonicalInputAmount(r.amount) ?? r.amount, assetCode: asset.assetCode || "XLM",
        assetIssuer: asset.assetIssuer || "", memo: "", source: asset.source || "",
        ...(asset.network ? { network: asset.network } : {}) } }
    : { sdp: r, network: asset.network || null, payment: null,
        gate: "NEEDS_REGISTRATION",
        note: "No walletAddress yet: SDP must invite/register the receiver first; pre-flight runs once a wallet address exists." });
}
// Gate decision for the operator BEFORE approving/starting the disbursement.
export const SDP_DEFAULT_POLICY = "balanced";
export function sdpGate(entries, results, opts = {}) {
  // Default entrypoint policy is balanced everywhere (CLI, workflow,
  // middleware, example, and this gate): a bare sdpGate() call must not
  // silently use stricter RISKY handling than the documented default.
  // Boolean opts are STRICT: only === true enables them. A truthy
  // string like "false" (env/JSON plumbing) must never wave RISKY
  // rows through or hold registration rows by accident.
  const merged = { ...SDP_POLICIES[SDP_DEFAULT_POLICY], ...opts };
  const allowRisky = merged.allowRisky === true;
  const holdOnNeedsRegistration = merged.holdOnNeedsRegistration === true;
  const list = entries || [], res = results || [];
  // Verdict binding + freshness: a verdict is only evidence for the
  // exact row it checked. Positional trust let a GO verdict for
  // another destination/amount/asset/source/network mark this row
  // READY, and an hours-old verdict ride along as fresh. Both now
  // HOLD (fail-closed): destination, amount (stroops), asset
  // code+issuer, source and network must match the row payment, and
  // checkedAt must be present and within maxVerdictAgeSeconds
  // (default SDP_MAX_VERDICT_AGE_SECONDS; opts.now injectable).
  const nowMs = merged.now instanceof Date ? merged.now.getTime()
    : Number.isFinite(Number(merged.now)) && merged.now !== undefined
      ? Number(merged.now) : Date.now();
  const maxAgeSeconds = Number.isFinite(Number(merged.maxVerdictAgeSeconds)) &&
      Number(merged.maxVerdictAgeSeconds) > 0
    ? Number(merged.maxVerdictAgeSeconds) : SDP_MAX_VERDICT_AGE_SECONDS;
  const expectedNetwork = merged.network ||
    list.find((e) => e?.payment?.network || e?.network)?.payment?.network ||
    list.find((e) => e?.network)?.network || null;
  const verdictBinding = (e, r) => {
    const problems = [], stale = [];
    const pay = e.payment;
    const input = r && typeof r.input === "object" && r.input !== null &&
      !Array.isArray(r.input) ? r.input : null;
    if (!input) problems.push("verdict carries no input binding");
    else {
      if (String(input.destination || "").trim() !==
          String(pay.destination || "").trim())
        problems.push(`destination ${input.destination} != row walletAddress ${pay.destination}`);
      const wantAmt = parseInputAmountStroops(pay.amount);
      const gotAmt = parseInputAmountStroops(input.amount);
      if (wantAmt === null || gotAmt === null || wantAmt !== gotAmt)
        problems.push(`amount ${input.amount} != row amount ${pay.amount}`);
      const wantCode = String(pay.assetCode || "XLM").trim() || "XLM";
      const gotCode = String(input.assetCode || "XLM").trim() || "XLM";
      if (gotCode !== wantCode ||
          String(input.assetIssuer || "").trim() !==
            String(pay.assetIssuer || "").trim())
        problems.push(`asset ${gotCode}:${input.assetIssuer || ""} != row asset ${wantCode}:${pay.assetIssuer || ""}`);
      if (String(input.source || "").trim() !==
          String(pay.source || "").trim())
        problems.push(`source ${input.source || "(none)"} != distribution source ${pay.source || "(none)"}`);
    }
    const verdictNetwork = r?.provenance?.network || r?.network || null;
    if (expectedNetwork && verdictNetwork !== expectedNetwork)
      problems.push(`network ${verdictNetwork || "(none)"} != expected ${expectedNetwork}`);
    else if (!expectedNetwork && !verdictNetwork)
      problems.push("verdict carries no network binding");
    const checkedAt = r?.checkedAt || r?.provenance?.checkedAt || null;
    const checkedMs = typeof checkedAt === "string"
      ? Date.parse(checkedAt) : NaN;
    if (Number.isNaN(checkedMs))
      stale.push("verdict checkedAt missing or invalid");
    else if (checkedMs > nowMs + 30_000)
      stale.push(`verdict checkedAt ${checkedAt} is in the future`);
    else if (nowMs - checkedMs > maxAgeSeconds * 1000)
      stale.push(`verdict is ${Math.round((nowMs - checkedMs) / 1000)}s old (max ${maxAgeSeconds}s); re-run pre-flight immediately before approving`);
    return { problems, stale, checkedAt,
      network: verdictNetwork || expectedNetwork };
  };
  // paymentID integrity: a duplicated non-empty paymentID can double-pay
  // or mis-reconcile in SDP; an empty one (when the column exists) cannot
  // be reconciled at all. Both are HOLD rows regardless of verdict.
  const pidCounts = new Map();
  for (const e of list) {
    const pid = String(e?.sdp?.paymentID ?? "").trim();
    if (pid) pidCounts.set(pid, (pidCounts.get(pid) || 0) + 1);
  }
  const pidHold = (sdp) => {
    const pid = String(sdp?.paymentID ?? "").trim();
    if (pid && pidCounts.get(pid) > 1) return "HOLD_DUPLICATE_PAYMENT_ID";
    if (!pid && sdp?.hasPaymentIdColumn === true) return "HOLD_MISSING_PAYMENT_ID";
    return null;
  };
  const rows = list.map((e, i) => {
    const hold = pidHold(e.sdp);
    const rowBinding = { assetCode: e.payment?.assetCode ||
        merged.assetCode || "XLM",
      assetIssuer: e.payment?.assetIssuer ?? merged.assetIssuer ?? "",
      source: e.payment?.source ?? merged.source ?? "",
      network: e.payment?.network || e.network || expectedNetwork || null };
    if (!e.payment) return { ...pick(e.sdp), ...rowBinding,
      gate: hold || "NEEDS_REGISTRATION", verdict: null, codes: [],
      provenance: null,
      note: hold ? `paymentID integrity: ${hold}; fix the disbursement file before approving. ${e.note || ""}`.trim() : e.note };
    const r = res[i];
    const binding = r ? verdictBinding(e, r)
      : { problems: [], stale: [], checkedAt: null, network: rowBinding.network };
    const codes = [...(r && Array.isArray(r.findings)
        ? r.findings.map((f) => f.code) : []),
      ...(binding.problems.length ? ["verdict_mismatch"] : []),
      ...(binding.stale.length ? ["verdict_stale"] : [])];
    // provider_data_malformed means the verdict rests on unreadable
    // provider data: never READY_WITH_RISK under balanced (or any
    // allowRisky policy) — hold until a healthy provider re-checks.
    const malformed = r && r.status === "RISKY" && codes.includes("provider_data_malformed");
    // ERROR, a missing verdict, and any UNKNOWN verdict status are
    // HOLD: a row nobody checked (or checked into a state this gate
    // does not understand) must never ride along as a mere warning
    // under ALLOW_READY_WITH_WARNINGS.
    // ERROR / missing / unknown verdicts keep their hard-block gate
    // names even when they also fail binding: middleware hard-blocks
    // HOLD_ERROR/HOLD_UNKNOWN_VERDICT under every policy.
    const gate = hold || (!r || r.status === "ERROR" ? "HOLD_ERROR"
      : !["GO", "RISKY", "WILL_FAIL"].includes(r.status)
        ? "HOLD_UNKNOWN_VERDICT"
      : binding.problems.length ? "HOLD_VERDICT_MISMATCH"
      : binding.stale.length ? "HOLD_VERDICT_STALE"
      : malformed ? "HOLD_PROVIDER_DATA_MALFORMED"
      : r.status === "GO" ? "READY"
      : r.status === "RISKY" ? (allowRisky ? "READY_WITH_RISK" : "HOLD_RISKY")
      : "HOLD_REPAIRABLE_OR_FIX_DATA");
    const note = !r ? "No pre-flight verdict for this row; held until it is checked."
      : binding.problems.length && gate === "HOLD_VERDICT_MISMATCH"
        ? `Verdict is not bound to this row (${binding.problems.join("; ")}); held fail-closed until this exact row is checked.`
      : binding.stale.length && gate === "HOLD_VERDICT_STALE"
        ? `Verdict freshness: ${binding.stale.join("; ")}.`
      : gate === "HOLD_UNKNOWN_VERDICT"
        ? `Unknown verdict status ${JSON.stringify(r.status ?? null)}; held fail-closed.`
        : gate === "HOLD_ERROR" && !hold
          ? "Pre-flight reached no verdict (ERROR); held until a healthy provider re-checks."
          : undefined;
    return { ...pick(e.sdp), ...rowBinding,
      network: binding.network || rowBinding.network,
      gate, verdict: r ? r.status ?? null : null, codes,
      ...(note ? { note } : {}),
      provenance: r && r.provenance ? { ledgerSequence: r.provenance.ledgerSequence,
        checkedAt: binding.checkedAt, network: binding.network } : null };
  });
  // Duplicate wallet+amount among PAYABLE rows: the same wallet paid
  // the same amount twice in one disbursement is the classic paste /
  // double-pay error (Stellar has no payment idempotency; distinct
  // paymentIDs do not prove intent). Repeats after the first payable
  // copy are READY_WITH_RISK under allowRisky policies and HOLD under
  // strict. Held/failed rows do not count as the first copy — they
  // will not pay. Amounts compare in stroops via the input parser,
  // so "5." duplicates "+5.0".
  const seenPayable = new Map();
  for (const row of rows) {
    if (row.gate !== "READY" && row.gate !== "READY_WITH_RISK") continue;
    const wallet = String(row.walletAddress ?? "").trim();
    const stroops = parseInputAmountStroops(row.amount);
    if (!wallet || stroops === null || stroops <= 0n) continue;
    const k = `${wallet}|${stroops}`;
    if (!seenPayable.has(k)) { seenPayable.set(k, row.row); continue; }
    row.codes = [...row.codes, "duplicate_wallet_amount"];
    row.note = `Duplicate wallet+amount of row ${seenPayable.get(k)}: same walletAddress and amount in one disbursement can double-pay (no Stellar payment idempotency). Confirm the repeat is intended (e.g. distinct instalments) before approving.`;
    row.gate = allowRisky ? "READY_WITH_RISK" : "HOLD_DUPLICATE_WALLET_AMOUNT";
  }
  const holds = rows.filter((r) => r.gate.startsWith("HOLD") || (holdOnNeedsRegistration && r.gate === "NEEDS_REGISTRATION"));
  // An empty batch must never read as approval: zero rows usually means the
  // wrong file, a header-only export, or a parse that dropped everything.
  const empty = rows.length === 0;
  // APPROVE_TO_SEND only when every row is plain READY: any
  // NEEDS_REGISTRATION / READY_WITH_RISK row is a warning the
  // operator must see, never a clean approval label. ERROR/unknown
  // rows are HOLD above, so they block outright.
  const warnings = rows.filter((r) => r.gate !== "READY");
  // Manifest binding: asset/source/network/total/hash/expiry travel
  // with the gate and the CSV manifest, so an approver can see (and
  // the middleware can verify) exactly which disbursement, on which
  // network, for how much, this gate decision covers — and until
  // when. Mixed asset/source/network across rows is itself a
  // binding failure recorded here (rows already HOLD on mismatch
  // against the expected network; totals still sum per-row amounts).
  const payableRows = rows.filter((r) =>
    r.gate === "READY" || r.gate === "READY_WITH_RISK");
  const heldRows = rows.filter((r) => r.gate.startsWith("HOLD"));
  const sumRows = (rs) => {
    let total = 0n;
    for (const r of rs) {
      const v = parseInputAmountStroops(r.amount);
      if (v === null) return null;
      total += v;
    }
    return fmtStroops(total);
  };
  const firstPayable = list.find((e) => e?.payment)?.payment;
  const checkedTimes = rows.map((r) => Date.parse(r.provenance?.checkedAt || ""))
    .filter((t) => Number.isFinite(t));
  const generatedAt = new Date(nowMs).toISOString();
  const expiresMs = Math.min(nowMs + maxAgeSeconds * 1000,
    ...(checkedTimes.length
      ? [Math.min(...checkedTimes) + maxAgeSeconds * 1000] : []));
  const binding = {
    assetCode: firstPayable?.assetCode || merged.assetCode || "XLM",
    assetIssuer: firstPayable?.assetIssuer ?? merged.assetIssuer ?? "",
    source: firstPayable?.source ?? merged.source ?? "",
    network: expectedNetwork ||
      rows.find((r) => r.network)?.network || null,
    totalAmount: sumRows(rows),
    payableTotalAmount: sumRows(payableRows),
    maxVerdictAgeSeconds: maxAgeSeconds,
  };
  const gateOut = {
    decision: empty ? "HOLD_EMPTY_BATCH" : holds.length ? "HOLD_DO_NOT_APPROVE_YET"
      : warnings.length ? "ALLOW_READY_WITH_WARNINGS" : "APPROVE_TO_SEND",
    summary: rows.reduce((m, r) => ((m[r.gate] = (m[r.gate] || 0) + 1), m), {}),
    rows,
    // Filtered payable list: the ONLY rows a READY call may cover
    // when HOLD rows exist (see sdpMiddlewareDecision). Held rows
    // must be excluded into a separate disbursement, never paid by
    // calling READY on the original batch.
    payableRows, heldRows,
    binding,
    assetCode: binding.assetCode, assetIssuer: binding.assetIssuer,
    source: binding.source, network: binding.network,
    totalAmount: binding.totalAmount,
    payableTotalAmount: binding.payableTotalAmount,
    generatedAt, expiresAt: new Date(expiresMs).toISOString(),
    operatorNote: empty
      ? "Empty batch: no disbursement rows were parsed, so there is nothing to approve. Check the file and its header, then re-run. Example adapter gate, not an official SDP plugin."
      : "Example adapter gate, not an official SDP plugin. HOLD rows: fix data, run the repair grouping per signer, or let SDP registration complete, then re-run pre-flight immediately before approving (ledger state changes). When HOLD rows exist, a READY call may cover only the filtered payableRows in a separate disbursement — never the original batch containing held rows.",
  };
  gateOut.manifestHash = sdpManifestHash(gateOut);
  return gateOut;
}
function pick(r) { return { row: r.row, id: r.id, paymentID: r.paymentID, email: r.email, phone: r.phone, amount: r.amount, walletAddress: r.walletAddress, hasPaymentIdColumn: r.hasPaymentIdColumn === true }; }
export function sdpManifestCsv(gate) {
  // Manifest columns carry the gate binding on every row (asset,
  // source, network, totals, generated/expiry, manifest hash) so the
  // CSV alone identifies which disbursement it covers and until
  // when; sdpManifestHash(gate) recomputes the hash from the
  // canonical manifest body for tamper checks.
  const head = "row,id,paymentID,email,phone,amount,walletAddress,gate,verdict,codes,ledgerSequence,checkedAt,assetCode,assetIssuer,source,network,totalAmount,payableTotalAmount,generatedAt,expiresAt,manifestHash";
  // csvEscape (src/csv.js): RFC 4180 quoting plus formula-injection defence —
  // a receiver-controlled id/email/paymentID starting with = + - @ (or tab/CR)
  // is apostrophe-prefixed so opening the manifest in a spreadsheet can never
  // execute it as a formula. Legit "+62..." phones gain the apostrophe too;
  // spreadsheets hide it and show the number as text.
  const rows = (gate && gate.rows) || [];
  const b = (gate && gate.binding) || {};
  const manifestHash = gate?.manifestHash || sdpManifestHash(gate);
  return [head, ...rows.map((r) => [r.row, r.id, r.paymentID, r.email, r.phone, r.amount, r.walletAddress, r.gate, r.verdict || "", (r.codes || []).join(";"),
    r.provenance ? r.provenance.ledgerSequence : "", r.provenance ? r.provenance.checkedAt : "",
    r.assetCode ?? b.assetCode ?? gate?.assetCode ?? "",
    r.assetIssuer ?? b.assetIssuer ?? gate?.assetIssuer ?? "",
    r.source ?? b.source ?? gate?.source ?? "",
    r.network ?? b.network ?? gate?.network ?? "",
    b.totalAmount ?? gate?.totalAmount ?? "",
    b.payableTotalAmount ?? gate?.payableTotalAmount ?? "",
    gate?.generatedAt ?? "", gate?.expiresAt ?? "", manifestHash]
    .map((v) => csvEscape(v)).join(","))].join("\n") + "\n";
}

// --- SDP middleware prototype (operator-side wrapper, NOT an SDP plugin) ---
// SDP has no synchronous veto hook: the gate works because the operator's
// wrapper does not call PATCH /disbursements/{id}/status (DRAFT->READY)
// until the policy passes. Webhooks are async reconciliation triggers only.
export const SDP_POLICIES = {
  strict: { allowRisky: false, holdOnNeedsRegistration: true, maxHoldSharePct: 0 },
  balanced: { allowRisky: true, holdOnNeedsRegistration: false, maxHoldSharePct: 5 },
  warn_only: { allowRisky: true, holdOnNeedsRegistration: false, maxHoldSharePct: 100 },
};
// Fail closed on an unknown policy name: a typo ("balancd", "Strict", null)
// must never silently degrade to "balanced" and wave a disbursement through.
function sdpPolicy(policyName) {
  const policy = SDP_POLICIES[policyName];
  if (!policy)
    throw new Error(`Unknown SDP policy ${JSON.stringify(policyName)}: expected one of ` +
      `${Object.keys(SDP_POLICIES).join(", ")} (fail-closed: refusing to fall back to "balanced")`);
  return policy;
}
export function sdpMiddlewareDecision(gate, policyName = SDP_DEFAULT_POLICY, opts = {}) {
  const policy = sdpPolicy(policyName);
  const gateRows = (gate && Array.isArray(gate.rows)) ? gate.rows : [];
  const total = gateRows.length;
  // Gate classification is fail-closed: only READY / READY_WITH_RISK
  // are payable, NEEDS_REGISTRATION is known-nonpayable, HOLD_* is a
  // hold. Anything else — "ERROR", an unknown gate string, a missing
  // or non-string gate — is an UNKNOWN gate and holds the batch; it
  // must never be waved through as a warning beside READY rows.
  const gateOf = (r) => (r && typeof r.gate === "string" ? r.gate : "");
  const isHold = (r) => gateOf(r).startsWith("HOLD");
  const isPayable = (r) => gateOf(r) === "READY" || gateOf(r) === "READY_WITH_RISK";
  const isUnknownGate = (r) => !isHold(r) && !isPayable(r) &&
    gateOf(r) !== "NEEDS_REGISTRATION";
  const unknownGateRows = gateRows.filter(isUnknownGate).map((r) => r.row ?? null);
  // ERROR / unknown-verdict rows hard-block EVERY policy including
  // warn_only (like duplicate paymentID): the row was never checked,
  // so calling READY would pay it blind. Ordinary HOLD_* rows remain
  // policy-governed warnings under warn_only.
  const errorGateRows = gateRows
    .filter((r) => gateOf(r) === "HOLD_ERROR" ||
      gateOf(r) === "HOLD_UNKNOWN_VERDICT")
    .map((r) => r.row ?? null);
  const holds = gateRows.filter((r) => isHold(r) || isUnknownGate(r) ||
    (policy.holdOnNeedsRegistration === true && gateOf(r) === "NEEDS_REGISTRATION")).length;
  // Exact share, no rounding: 21/416 = 5.048% exceeds a 5% cap even
  // though it rounds to 5.0 at one decimal. Compare in integers
  // (holds*100 > cap*total) so the boundary cannot round away.
  const holdSharePct = total ? 100 * holds / total : 0;
  const shareExceeded = total > 0 && holds * 100 > policy.maxHoldSharePct * total;
  // Empty batch: nothing was checked, so READY must not be called either.
  const empty = total === 0;
  // Zero payable (READY*) rows: e.g. every row NEEDS_REGISTRATION under
  // balanced/warn_only previously read as ALLOW with nothing to pay.
  const payable = gateRows.filter(isPayable).length;
  const noPayable = !empty && payable === 0;
  // Duplicate paymentID hard-blocks EVERY policy including warn_only:
  // it can double-pay / mis-reconcile in SDP, so it is never a mere
  // warning. Missing paymentID blocks strict/balanced outright.
  const pidCounts = new Map();
  for (const r of gateRows) {
    const pid = String(r.paymentID ?? "").trim();
    if (pid) pidCounts.set(pid, (pidCounts.get(pid) || 0) + 1);
  }
  const duplicatePaymentIds = [...pidCounts.entries()].filter(([, n]) => n > 1).map(([pid]) => pid);
  const missingPaymentId = gateRows.some((r) =>
    !String(r.paymentID ?? "").trim() && r.hasPaymentIdColumn === true);
  const pidBlocked = duplicatePaymentIds.length > 0 ||
    (policyName !== "warn_only" && missingPaymentId);
  // Duplicate wallet+amount among payable rows (same rule as sdpGate,
  // re-checked here so a hand-built gate cannot bypass it): a warning
  // under allowRisky policies, a hard hold under strict.
  const seenPayable = new Map(), duplicateWalletAmountRows = [];
  for (const r of gateRows) {
    if (!isPayable(r)) continue;
    const wallet = String(r.walletAddress ?? "").trim();
    const stroops = parseInputAmountStroops(r.amount);
    if (!wallet || stroops === null || stroops <= 0n) continue;
    const k = `${wallet}|${stroops}`;
    if (seenPayable.has(k)) duplicateWalletAmountRows.push(r.row ?? null);
    else seenPayable.set(k, r.row ?? null);
  }
  const duplicateWalletBlocked = duplicateWalletAmountRows.length > 0 &&
    policy.allowRisky !== true;
  // Manifest expiry + hash: a gate decision is evidence about a
  // specific batch until expiresAt. An expired manifest, or one
  // whose rows/binding were edited after gating (hash mismatch),
  // must not authorize READY under any policy.
  const nowMs = opts.now instanceof Date ? opts.now.getTime()
    : Number.isFinite(Number(opts.now)) && opts.now !== undefined
      ? Number(opts.now) : Date.now();
  const expiresMs = gate?.expiresAt ? Date.parse(gate.expiresAt) : NaN;
  const manifestExpired = Number.isFinite(expiresMs) && expiresMs <= nowMs;
  const manifestHashMismatch = Boolean(gate?.manifestHash) &&
    gate.manifestHash !== sdpManifestHash(gate);
  // Filtered payable list: calling READY on the ORIGINAL SDP
  // disbursement pays its HOLD rows too. Balanced previously allowed
  // READY with up to 5% holds and no filtered list — that would pay
  // the held rows. Now any HOLD row requires a filtered payable
  // list (gate.payableRows from sdpGate) that exactly matches the
  // READY rows, and the allowance covers ONLY a separate
  // disbursement containing those rows. Without it: fail-closed.
  const payableGateRows = gateRows.filter(isPayable);
  const filtered = gate?.payableRows || gate?.filteredPayableRows || null;
  const rowKey = (r) => `${r?.row ?? ""}|${r?.paymentID ?? ""}`;
  const filteredValid = Array.isArray(filtered) &&
    filtered.length === payableGateRows.length &&
    filtered.every((r) => isPayable(r)) &&
    JSON.stringify(filtered.map(rowKey).sort()) ===
      JSON.stringify(payableGateRows.map(rowKey).sort());
  const holdsPresent = gateRows.some((r) => isHold(r) || isUnknownGate(r));
  const unfilteredHolds = holdsPresent && !filteredValid;
  const blocked = empty || unknownGateRows.length > 0 ||
    errorGateRows.length > 0 || noPayable || pidBlocked ||
    duplicateWalletBlocked || manifestExpired ||
    manifestHashMismatch || unfilteredHolds ||
    (policyName !== "warn_only" && shareExceeded);
  const reason = empty ? "EMPTY_BATCH"
    : manifestHashMismatch ? "HOLD_MANIFEST_HASH_MISMATCH"
    : manifestExpired ? "HOLD_MANIFEST_EXPIRED"
    : unknownGateRows.length ? "HOLD_UNKNOWN_GATE"
    : errorGateRows.length ? "HOLD_ERROR"
    : noPayable ? "HOLD_NO_PAYABLE_ROWS"
    : pidBlocked ? (duplicatePaymentIds.length
        ? "HOLD_DUPLICATE_PAYMENT_ID" : "HOLD_MISSING_PAYMENT_ID")
    : duplicateWalletBlocked ? "HOLD_DUPLICATE_WALLET_AMOUNT"
    : policyName !== "warn_only" && shareExceeded ? "HOLD_SHARE_EXCEEDED"
    : unfilteredHolds ? "HOLD_ROWS_NOT_FILTERED"
    : blocked ? "HOLD_SHARE_EXCEEDED" : null;
  return { policy: policyName, holds, total, holdSharePct, payable,
    // Scope of any allowance: with HOLD rows present it covers only
    // the filtered payableRows in a separate disbursement, never
    // READY on the original batch.
    scope: holdsPresent ? "filtered_payable_only" : "full_batch",
    payableRows: filteredValid ? filtered : payableGateRows,
    ...(gate?.manifestHash ? { manifestHash: gate.manifestHash } : {}),
    ...(gate?.expiresAt ? { expiresAt: gate.expiresAt } : {}),
    ...(gate?.binding ? { binding: gate.binding } : {}),
    ...(duplicatePaymentIds.length ? { duplicatePaymentIds } : {}),
    ...(duplicateWalletAmountRows.length ? { duplicateWalletAmountRows } : {}),
    ...(unknownGateRows.length ? { unknownGateRows } : {}),
    ...(errorGateRows.length ? { errorGateRows } : {}),
    ...(reason ? { reason } : {}),
    action: blocked ? "HOLD_DO_NOT_CALL_READY" : "ALLOW_READY_WITH_WARNINGS",
    nextSdpCall: blocked ? null
      : holdsPresent
        ? "Create a SEPARATE disbursement containing only payableRows, then PATCH /disbursements/{filteredId}/status (operator wrapper, after re-pre-flight); do NOT call READY on the original batch containing HOLD rows"
        : "PATCH /disbursements/{id}/status (operator wrapper, after re-pre-flight)",
    auditNote: (empty ? "Empty batch: no rows were gated; do not call READY. "
      : unknownGateRows.length ? `Unknown gate on row(s) ${unknownGateRows.join(", ")}; held fail-closed, do not call READY. `
      : errorGateRows.length ? `ERROR/unknown verdict on row(s) ${errorGateRows.join(", ")}: the row was never checked; held under every policy, do not call READY. `
      : noPayable ? "No payable (READY) rows: nothing can be paid yet; do not call READY. "
      : manifestHashMismatch ? "Manifest hash mismatch: gate rows/binding were edited after gating; re-run the gate. "
      : manifestExpired ? "Gate manifest expired; re-run pre-flight and the gate immediately before approving. "
      : unfilteredHolds ? "HOLD rows present without a valid filtered payableRows list: calling READY on the original disbursement would pay held rows; held fail-closed. "
      : pidBlocked ? "paymentID integrity failure (duplicate or missing paymentID); fix the file and re-run. "
      : duplicateWalletAmountRows.length ? `Duplicate wallet+amount on payable row(s) ${duplicateWalletAmountRows.join(", ")}: confirm the repeat is intended before approving. ` : "") +
      "Attach gate manifest + verdict receipts to the Approver review package; SDP does not store Pre-Flight receipts.",
    endorsement: "Independent example adapter; not an official SDF plugin, no production SDP access." };
}
// Reconcile predicted gate rows against observed SDP payment outcomes
// [{paymentID, status: SUCCESS|FAILED|...}] for audit/drift detection.
export function sdpReconcile(gate, outcomes) {
  const byId = new Map(outcomes.map((o) => [o.paymentID || o.id, o.status]));
  const rows = gate.rows.map((r) => {
    const observed = byId.get(r.paymentID) || byId.get(r.id) || null;
    const predictedReady = typeof r.gate === "string" && r.gate.startsWith("READY");
    const drift = observed === "FAILED" && predictedReady ? "predicted_ready_but_failed"
      : observed === "SUCCESS" && typeof r.gate === "string" && r.gate.startsWith("HOLD") ? "held_but_succeeded_elsewhere" : null;
    return { paymentID: r.paymentID, gate: r.gate, observed, drift };
  });
  return { rows, driftCount: rows.filter((r) => r.drift).length,
    note: "Drift means ledger state changed between gate and execution, or outcomes came from another path; investigate, do not auto-retry blindly." };
}

// --- P2: SDP workflow prototype (operator-side, not an SDP plugin) ---
// Stages: batch -> analysis -> repair -> review -> revalidation -> decision.
// The wrapper must NOT call SDP READY until review approves AND a fresh
// revalidation (immediately before approving) still passes policy.
export const SDP_WORKFLOW_STAGES = ["batch", "analysis", "repair", "review",
  "revalidation", "decision"];
export function sdpWorkflowState(entries, gate, repairSummary, policyName = SDP_DEFAULT_POLICY) {
  const decision = sdpMiddlewareDecision(gate, policyName);
  return { schema: "stellar-preflight/sdp-workflow@1",
    stage: "review", stages: SDP_WORKFLOW_STAGES,
    rows: entries.length, gateSummary: gate.summary,
    repairGroupedBySigner: repairSummary || {},
    policy: policyName, provisionalDecision: decision,
    reviewChecklist: [
      "HOLD rows reviewed: fix data, complete receiver registration, or accept exclusion",
      "Repair steps grouped by signer assigned to sender/recipient/issuer owners",
      "Manifest + verdict receipts attached to the Approver review package",
      "Revalidation scheduled immediately before PATCH status READY (ledger state moves)"],
    nextStage: "revalidation",
    endorsement: "Independent example adapter; not an official SDF plugin, no production SDP access." };
}
// Full prototype run with injected preflight (keeps this module network-
// free and testable): preflightFn(payments) -> results; buildRepairFn
// (results) -> {plans, groupedBySigner}; reviewFn(state) -> {approved,
// reviewer} (human/operator decision, never auto-approved here).
export async function runSdpWorkflow({ rows, asset, policyName = SDP_DEFAULT_POLICY,
    preflightFn, buildRepairFn, reviewFn, now, maxVerdictAgeSeconds }) {
  const policy = sdpPolicy(policyName); // typo throws before any preflight runs
  const entries = sdpRowsToPayments(rows, asset);
  const payable = entries.filter((e) => e.payment);
  const runGate = async () => {
    const results = await preflightFn(payable.map((e) => e.payment));
    let i = 0;
    const gate = sdpGate(entries, entries.map((e) => e.payment ? results[i++] : null),
      { ...policy, network: asset?.network, now, maxVerdictAgeSeconds });
    return { results, gate };
  };
  const first = await runGate();
  const repair = buildRepairFn ? buildRepairFn(first.results) : null;
  const repairSummary = repair ? Object.fromEntries(
    Object.entries(repair.groupedBySigner || {}).map(([k, v]) => [k, v.length])) : {};
  const state = sdpWorkflowState(entries, first.gate, repairSummary, policyName);
  const rawReview = reviewFn ? await reviewFn(state) : { approved: false,
    reviewer: null, note: "no reviewFn supplied: held for human review" };
  // Strict boolean: only approved === true approves. A truthy string
  // ("false" from env/JSON plumbing) or a non-object review is a hold,
  // and the echoed review carries the normalized boolean so no
  // downstream truthiness check can resurrect the approval.
  const review = rawReview && typeof rawReview === "object" && !Array.isArray(rawReview)
    ? { ...rawReview, approved: rawReview.approved === true }
    : { approved: false, reviewer: null,
        note: "reviewFn returned a non-object review: held for human review" };
  if (!review.approved) return { ...state, stage: "review", review,
    finalDecision: "HOLD_AWAITING_REVIEW", revalidated: false };
  // Revalidation: fresh preflight immediately before the READY decision.
  const second = await runGate();
  const decision = sdpMiddlewareDecision(second.gate, policyName, { now });
  return { ...state, stage: "decision", review, revalidated: true,
    revalidationGateSummary: second.gate.summary,
    drift: sdpReconcile(first.gate, second.gate.rows.map((r) => ({
      paymentID: r.paymentID, status: r.gate.startsWith("READY") ? "SUCCESS" : "FAILED" }))),
    finalDecision: decision.action, decision,
    payableRows: second.gate.payableRows, heldRows: second.gate.heldRows,
    binding: second.gate.binding, manifestHash: second.gate.manifestHash,
    expiresAt: second.gate.expiresAt,
    manifestCsv: sdpManifestCsv(second.gate) };
}
