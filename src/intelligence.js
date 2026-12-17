// Payment Intelligence Engine: batch-wide understanding on top of verdicts.
// Pure functions over gatecheck results (+repair plans). No network, no keys.
import { parseInputAmountStroops, fmtStroops } from "./core.js";
import { csvEscape } from "./csv.js";

const RESPONSIBLE = {
  op_no_trust: "recipient", op_line_full: "recipient", aggregate_op_line_full: "recipient",
  op_no_destination: "recipient", memo_required_missing: "sender",
  op_not_authorized: "issuer", op_src_not_authorized: "issuer",
  op_underfunded: "sender", aggregate_op_underfunded: "sender",
  op_src_no_trust: "sender", source_not_found: "sender", sender_fee_underfunded: "sender",
  lookalike_issuer: "sender", lookalike_native: "sender", asset_code_casing: "sender",
  duplicate_payment: "operator", invalid_destination: "operator", invalid_amount: "operator",
  invalid_asset_code: "operator", invalid_issuer: "operator", invalid_memo: "operator",
  invalid_source: "operator", issuer_not_found: "operator", horizon_error: "infrastructure",
  base_reserve_unavailable: "infrastructure", fee_estimate_unavailable: "infrastructure",
  ledger_unavailable: "infrastructure", stale_ledger_data: "infrastructure",
  snapshot_inconsistent: "infrastructure", issuer_flags_unavailable: "infrastructure",
  source_unavailable: "infrastructure", lookalike_native: "sender",
  tx_bad_auth: "sender", op_bad_auth: "sender",
  fee_headroom_below_p90: "sender", aggregate_fee_headroom_below_p90: "sender",
  signer_threshold_unmet: "sender", signer_preauth_unverified: "sender",
  sep8_approval_required: "issuer", issuer_clawback: "issuer",
  contract_destination_not_classic_payment: "operator",
  muxed_contract_destination_not_classic_payment: "operator",
  stale_account_cache: "infrastructure",
};
export const responsibleParty = (code) => RESPONSIBLE[code] || "unknown";

const REPAIRABLE = new Set(Object.keys(RESPONSIBLE).filter((c) =>
  !["horizon_error", "base_reserve_unavailable", "fee_estimate_unavailable", "ledger_unavailable",
    "stale_ledger_data", "snapshot_inconsistent", "issuer_flags_unavailable", "source_unavailable"].includes(c)));
export function repairability(result, plan) {
  if (result.status === "GO") return { class: "none_needed", reason: "Payment is ready as-is at the checked ledger." };
  if (result.status === "ERROR") return { class: "unknown", reason: "No verdict was reached (infrastructure); retry before classifying." };
  if (plan) {
    if (plan.status === "GO_AFTER_REPAIR") return { class: "sender_repairable", reason: "All repair steps are sender-signed." };
    if (plan.status === "BLOCKED_ON_RECIPIENT") return { class: "recipient_blocked", reason: "Repair exists but requires the recipient to sign." };
    if (plan.status === "BLOCKED_ON_ISSUER") return { class: "issuer_blocked", reason: "Repair exists but requires the issuer to act." };
    if (plan.status === "WILL_FAIL_NO_REPAIR") return { class: "unrepairable", reason: "No safe repair is known; fix the input or abandon the row." };
  }
  const fails = (result.findings || []).filter((f) => f.severity === "fail");
  if (!fails.length) return { class: "risk_only", reason: "No hard failure; risk findings need operator judgement." };
  if (fails.every((f) => REPAIRABLE.has(f.code))) return { class: "repairable_unplanned", reason: "Failure classes have known repairs; build a repair plan for steps." };
  return { class: "unknown", reason: "Failure class not in the repair taxonomy." };
}

// Explainable risk: every point is traceable to a finding code. This is a
// triage score for operators, NOT a probability of failure.
const WEIGHTS = { fail: 40, risk: 15, info: 0 };
export function explainableRisk(result) {
  const factors = (result.findings || []).filter((f) => WEIGHTS[f.severity] > 0).map((f) => ({
    code: f.code, severity: f.severity, points: WEIGHTS[f.severity],
    responsible: responsibleParty(f.code), explanation: f.message,
  }));
  const score = Math.min(100, factors.reduce((s, f) => s + f.points, 0));
  return { score, band: score >= 40 ? "high" : score >= 15 ? "medium" : "low", factors,
    note: "Triage score from finding severities; not a failure probability." };
}

// Dependency graph: rows sharing a destination+asset compete for trustline
// capacity; rows sharing a sender+asset compete for spendable balance;
// duplicate rows conflict; a repair step for one row can unblock siblings.
export function batchDependencies(results, plans = []) {
  const edges = [];
  const group = (keyFn, type, why) => {
    const m = new Map();
    results.forEach((r, i) => { const k = keyFn(r.input || {}); if (!k) return;
      if (!m.has(k)) m.set(k, []); m.get(k).push(i); });
    for (const [k, rows] of m) if (rows.length > 1)
      edges.push({ type, key: k, rows: rows.map((i) => i + 1), explanation: why });
  };
  group((i) => i.destination && `${i.destination}|${i.assetCode || "XLM"}|${i.assetIssuer || ""}`,
    "shared_trustline_capacity", "Rows share one destination trustline capacity; order and aggregate total decide which rows fit.");
  group((i) => i.source && `${i.source}|${i.assetCode || "XLM"}|${i.assetIssuer || ""}`,
    "shared_sender_balance", "Rows share one sender spendable balance; later rows fail if the aggregate exceeds it.");
  results.forEach((r, i) => {
    if (r.findings?.some((f) => f.code === "duplicate_payment"))
      edges.push({ type: "duplicate_conflict", rows: [i + 1], explanation: "Exact duplicate of an earlier row; both can succeed on-chain (no idempotency)." });
  });
  // Repair-unblocks-siblings, de-quadratized: group rows by
  // destination+asset ONCE (O(n)) and emit at most one edge per group
  // instead of one edge per repaired row each listing every sibling
  // (O(n^2) time and output when many rows share a destination).
  // `repairRows` names the rows whose plan carries steps; `rows` is
  // the whole sibling group the repair can unblock.
  const byDestAsset = new Map();
  results.forEach((r, i) => {
    const dest = r.input?.destination;
    if (!dest) return;
    const k = `${dest}|${r.input?.assetCode || "XLM"}`;
    if (!byDestAsset.has(k)) byDestAsset.set(k, []);
    byDestAsset.get(k).push(i);
  });
  for (const rows of byDestAsset.values()) {
    if (rows.length < 2) continue;
    const repairRows = rows.filter((i) => plans[i]?.steps?.length);
    if (!repairRows.length) continue;
    edges.push({ type: "repair_unblocks_siblings",
      rows: rows.map((i) => i + 1),
      repairRows: repairRows.map((i) => i + 1),
      explanation: "A repair on the repairRows (e.g. recipient trustline) also unblocks sibling rows to the same destination+asset; dedupe before signing." });
  }
  return edges;
}

// Ordering recommendation: GO first (value at risk minimized if batch is
// interrupted), then sender-repairable, recipient/issuer-blocked, unrepairable
// last. Within a class, larger amounts first so capacity conflicts surface
// on small rows rather than the largest payment. Deterministic.
export function orderingRecommendation(results, plans = []) {
  const rank = { none_needed: 0, risk_only: 1, sender_repairable: 2, repairable_unplanned: 3,
    recipient_blocked: 4, issuer_blocked: 5, unknown: 6, unrepairable: 7 };
  const rows = results.map((r, i) => ({ row: i + 1, status: r.status,
    repairability: repairability(r, plans[i]).class,
    amountStroops: String(parseInputAmountStroops(r.input?.amount) ?? 0n) }));
  const order = [...rows].sort((a, b) =>
    (rank[a.repairability] - rank[b.repairability]) ||
    (BigInt(b.amountStroops) > BigInt(a.amountStroops) ? 1 : -1) || (a.row - b.row));
  return { recommendedOrder: order.map((r) => r.row), rows: order,
    rationale: "Ready rows first, then sender-repairable, then blocked-on-others, unrepairable last; larger amounts first within a class so capacity conflicts hit small rows. Re-run gatecheck after any repair confirms; ordering does not change aggregate capacity." };
}

// --- Batch intelligence-plus helpers -------------------------------------
// Asset identity keeps the issuer: two USDC issuers are different assets
// and their amounts must never be summed together. Native XLM (no issuer)
// is just "XLM"; an issued asset is "CODE:ISSUER".
function assetOf(input = {}) {
  const assetCode = typeof input?.assetCode === "string" && input.assetCode.trim()
    ? input.assetCode.trim() : "XLM";
  const assetIssuer = typeof input?.assetIssuer === "string" ? input.assetIssuer.trim() : "";
  return { asset: assetIssuer ? `${assetCode}:${assetIssuer}` : assetCode, assetCode, assetIssuer };
}
const amountStroopsOf = (result) => parseInputAmountStroops(result?.input?.amount) ?? 0n;
const money = (stroops) => ({ amount: fmtStroops(stroops), amountStroops: String(stroops) });
// Nested {amount, amountStroops} plus flat <name>Amount/<name>AmountStroops
// spellings, so consumers can use whichever shape they already parse.
function addMetric(obj, name, stroops) {
  obj[name] = money(stroops);
  obj[`${name}Amount`] = fmtStroops(stroops);
  obj[`${name}AmountStroops`] = String(stroops);
}
function valueByAssetList(assetMap) {
  return [...assetMap.values()]
    .sort((a, b) => (a.asset < b.asset ? -1 : a.asset > b.asset ? 1 : 0))
    .map(({ asset, assetCode, assetIssuer, stroops }) =>
      ({ asset, assetCode, assetIssuer, ...money(stroops) }));
}
function addToAssetMap(assetMap, input, stroops) {
  const a = assetOf(input);
  if (!assetMap.has(a.asset)) assetMap.set(a.asset, { ...a, stroops: 0n });
  assetMap.get(a.asset).stroops += stroops;
}

const SALVAGE_CATEGORIES = ["ready", "salvageableSender", "blockedRecipient",
  "blockedIssuer", "unrepairable", "unknown", "riskOnly"];
// One salvageability category per row. A repair plan, when present, is the
// authority; otherwise the category is inferred from the fail findings'
// responsible parties (issuer blocks outrank recipient blocks, which
// outrank sender-only repairs, because the external party must move first
// either way). Duplicates and operator-invalid input are "unrepairable"
// as-is: the row must be removed/fixed, never sent in its current form.
function salvageCategory(result, plan) {
  if (result?.status === "GO") return "ready";
  const findings = (result?.findings || []).filter((f) => f.severity !== "info");
  if (findings.some((f) => f.code === "duplicate_payment")) return "unrepairable";
  if (plan?.status === "GO_AFTER_REPAIR") return "salvageableSender";
  if (plan?.status === "BLOCKED_ON_RECIPIENT") return "blockedRecipient";
  if (plan?.status === "BLOCKED_ON_ISSUER") return "blockedIssuer";
  if (plan?.status === "WILL_FAIL_NO_REPAIR") return "unrepairable";
  if (result?.status === "ERROR") return "unknown";
  const fails = findings.filter((f) => f.severity === "fail");
  if (!fails.length) return findings.length || result?.status === "RISKY" ? "riskOnly" : "unknown";
  const parties = new Set(fails.map((f) => responsibleParty(f.code)));
  if (parties.has("issuer")) return "blockedIssuer";
  if (parties.has("recipient")) return "blockedRecipient";
  if (parties.has("operator")) return "unrepairable";
  if (parties.has("infrastructure")) return "unknown";
  if (parties.has("sender")) return "salvageableSender";
  return "unknown";
}

// Plain-language templates for the common finding codes, EN + ID.
// Each entry is [explanation, next action]. Codes without a template fall
// back to the finding's own message + fix (see explainVerdict), so a new
// core code never produces an empty explanation.
const EXPLAIN_TEMPLATES = {
  op_no_trust: {
    en: ["The recipient has no trustline for this asset, so the payment would fail with op_no_trust.",
      "Ask the recipient to add a trustline for this exact asset and issuer, then re-check before sending."],
    id: ["Penerima belum memiliki trustline untuk aset ini, sehingga pembayaran akan gagal dengan op_no_trust.",
      "Minta penerima menambahkan trustline untuk aset dan issuer yang tepat ini, lalu periksa ulang sebelum mengirim."] },
  op_line_full: {
    en: ["The recipient's trustline is too full to receive this amount, so the payment would fail with op_line_full.",
      "Ask the recipient to raise the trustline limit (or free capacity), or split/reduce the payment, then re-check."],
    id: ["Trustline penerima terlalu penuh untuk menerima jumlah ini, sehingga pembayaran akan gagal dengan op_line_full.",
      "Minta penerima menaikkan limit trustline (atau membebaskan kapasitas), atau pecah/kurangi pembayaran, lalu periksa ulang."] },
  aggregate_op_line_full: {
    en: ["Earlier rows in this batch already use the recipient's trustline capacity, so this row would fail with op_line_full when the batch runs in order.",
      "Raise the recipient's trustline limit, reduce earlier rows, or move this row to a later batch, then re-check the whole batch."],
    id: ["Baris-baris sebelumnya dalam batch ini sudah memakai kapasitas trustline penerima, sehingga baris ini akan gagal dengan op_line_full bila batch berjalan berurutan.",
      "Naikkan limit trustline penerima, kurangi baris sebelumnya, atau pindahkan baris ini ke batch berikutnya, lalu periksa ulang seluruh batch."] },
  op_no_destination: {
    en: ["The destination account does not exist yet, so a non-native payment cannot land there.",
      "Confirm the destination address; if it is correct, fund/create the account first (or pay native XLM to create it), then re-check."],
    id: ["Akun tujuan belum ada, sehingga pembayaran non-native tidak dapat masuk ke sana.",
      "Pastikan alamat tujuan benar; jika benar, danai/buat akunnya dulu (atau bayar XLM native untuk membuatnya), lalu periksa ulang."] },
  op_not_authorized: {
    en: ["The issuer has not authorized the recipient's trustline for this asset, so the payment would fail with op_not_authorized.",
      "Ask the recipient/issuer to complete authorization (KYC/allowlist) for this trustline, then re-check."],
    id: ["Issuer belum mengotorisasi trustline penerima untuk aset ini, sehingga pembayaran akan gagal dengan op_not_authorized.",
      "Minta penerima/issuer menyelesaikan otorisasi (KYC/allowlist) untuk trustline ini, lalu periksa ulang."] },
  op_src_not_authorized: {
    en: ["The issuer has not authorized the sender's trustline for this asset, so the sender cannot send it yet.",
      "Complete issuer authorization for the sender's trustline, then re-check."],
    id: ["Issuer belum mengotorisasi trustline pengirim untuk aset ini, sehingga pengirim belum dapat mengirimnya.",
      "Selesaikan otorisasi issuer untuk trustline pengirim, lalu periksa ulang."] },
  op_underfunded: {
    en: ["The sender's spendable balance does not cover this amount, so the payment would fail with op_underfunded.",
      "Top up the sender with this asset or reduce the amount, then re-check."],
    id: ["Saldo pengirim yang dapat dibelanjakan tidak mencukupi jumlah ini, sehingga pembayaran akan gagal dengan op_underfunded.",
      "Isi saldo pengirim dengan aset ini atau kurangi jumlahnya, lalu periksa ulang."] },
  aggregate_op_underfunded: {
    en: ["Earlier rows in this batch already spend the sender's balance, so this row would fail with op_underfunded when the batch runs in order.",
      "Top up the sender, reduce earlier rows, or move this row to a later batch, then re-check the whole batch."],
    id: ["Baris-baris sebelumnya dalam batch ini sudah membelanjakan saldo pengirim, sehingga baris ini akan gagal dengan op_underfunded bila batch berjalan berurutan.",
      "Isi saldo pengirim, kurangi baris sebelumnya, atau pindahkan baris ini ke batch berikutnya, lalu periksa ulang seluruh batch."] },
  op_src_no_trust: {
    en: ["The sender has no trustline for this asset, so the sender cannot hold or send it yet.",
      "Add a sender trustline for this exact asset and issuer and fund it, then re-check."],
    id: ["Pengirim belum memiliki trustline untuk aset ini, sehingga pengirim belum dapat memegang atau mengirimnya.",
      "Tambahkan trustline pengirim untuk aset dan issuer yang tepat ini lalu isi saldonya, kemudian periksa ulang."] },
  source_not_found: {
    en: ["The sender (source) account was not found, so there is nothing to debit.",
      "Confirm the source address and fund/create the account, then re-check."],
    id: ["Akun pengirim (source) tidak ditemukan, sehingga tidak ada yang dapat didebit.",
      "Pastikan alamat source benar lalu danai/buat akunnya, kemudian periksa ulang."] },
  sender_fee_underfunded: {
    en: ["The sender does not have enough spendable XLM above its reserve to pay even the minimum network fee.",
      "Top up the sender with XLM for fees/reserve, then re-check."],
    id: ["Pengirim tidak memiliki cukup XLM yang dapat dibelanjakan di atas cadangannya untuk membayar fee jaringan minimum sekalipun.",
      "Isi pengirim dengan XLM untuk fee/cadangan, lalu periksa ulang."] },
  fee_headroom_below_p90: {
    en: ["The sender covers the minimum fee but not the current p90 fee estimate, so the payment may be delayed or rejected if fees surge.",
      "Top up sender XLM so the p90 fee fits above reserve, or accept a low fee bid and possible delay, then re-check."],
    id: ["Pengirim mencukupi fee minimum tetapi tidak estimasi fee p90 saat ini, sehingga pembayaran dapat tertunda atau ditolak bila fee melonjak.",
      "Isi XLM pengirim agar fee p90 muat di atas cadangan, atau terima bid fee rendah dan kemungkinan tertunda, lalu periksa ulang."] },
  aggregate_fee_headroom_below_p90: {
    en: ["After earlier rows in this batch, the sender covers the minimum fee but not the p90 fee estimate for this row.",
      "Top up sender XLM, or accept a low fee bid and possible delay, then re-check the whole batch."],
    id: ["Setelah baris-baris sebelumnya dalam batch ini, pengirim mencukupi fee minimum tetapi tidak estimasi fee p90 untuk baris ini.",
      "Isi XLM pengirim, atau terima bid fee rendah dan kemungkinan tertunda, lalu periksa ulang seluruh batch."] },
  memo_required_missing: {
    en: ["The destination requires a memo (for example an exchange deposit tag) and none was provided; sending without it can strand the funds.",
      "Add the exact memo the recipient requires, then re-check."],
    id: ["Tujuan mewajibkan memo (misalnya tag deposit exchange) dan memo tidak diberikan; mengirim tanpa memo dapat membuat dana tersangkut.",
      "Tambahkan memo persis yang diwajibkan penerima, lalu periksa ulang."] },
  duplicate_payment: {
    en: ["This row exactly duplicates an earlier row. Stellar has no payment idempotency, so both copies can succeed and the recipient would be paid twice.",
      "Hold this row: remove the duplicate unless paying twice is intended and documented, then re-check."],
    id: ["Baris ini menduplikasi persis baris sebelumnya. Stellar tidak memiliki idempotensi pembayaran, sehingga kedua salinan dapat berhasil dan penerima dibayar dua kali.",
      "Tahan baris ini: hapus duplikatnya kecuali membayar dua kali memang disengaja dan terdokumentasi, lalu periksa ulang."] },
  invalid_destination: {
    en: ["The destination address is not a valid Stellar address for a classic payment.",
      "Fix the destination address from a trusted source, then re-check; do not guess or repair it by hand."],
    id: ["Alamat tujuan bukan alamat Stellar yang valid untuk pembayaran klasik.",
      "Perbaiki alamat tujuan dari sumber tepercaya, lalu periksa ulang; jangan menebak atau memperbaikinya manual."] },
  invalid_amount: {
    en: ["The amount is not a valid Stellar amount (plain decimal, at most 7 decimal places, above zero).",
      "Fix the amount in the input, then re-check."],
    id: ["Jumlahnya bukan jumlah Stellar yang valid (desimal biasa, maksimal 7 angka desimal, di atas nol).",
      "Perbaiki jumlah pada input, lalu periksa ulang."] },
  invalid_asset_code: {
    en: ["The asset code is not a valid Stellar asset code.",
      "Use the exact asset code as issued (codes are case-sensitive), then re-check."],
    id: ["Kode aset bukan kode aset Stellar yang valid.",
      "Gunakan kode aset persis seperti diterbitkan (kode peka huruf besar/kecil), lalu periksa ulang."] },
  invalid_issuer: {
    en: ["The asset issuer is not a valid Stellar account address.",
      "Use the issuer address from the asset's official source, then re-check."],
    id: ["Issuer aset bukan alamat akun Stellar yang valid.",
      "Gunakan alamat issuer dari sumber resmi aset tersebut, lalu periksa ulang."] },
  issuer_not_found: {
    en: ["The asset issuer account was not found, so this asset identity cannot be trusted as entered.",
      "Verify the asset code and issuer from an official source, then re-check."],
    id: ["Akun issuer aset tidak ditemukan, sehingga identitas aset ini tidak dapat dipercaya seperti dimasukkan.",
      "Verifikasi kode aset dan issuer dari sumber resmi, lalu periksa ulang."] },
  lookalike_issuer: {
    en: ["The asset code matches a known asset but the issuer differs — this may be a lookalike/scam asset, not the asset you intend.",
      "Do not send until the issuer is verified against the official source; correct it if needed, then re-check."],
    id: ["Kode aset cocok dengan aset yang dikenal tetapi issuer-nya berbeda — ini mungkin aset tiruan/penipuan, bukan aset yang Anda maksud.",
      "Jangan kirim sampai issuer terverifikasi dari sumber resmi; perbaiki bila perlu, lalu periksa ulang."] },
  lookalike_native: {
    en: ["This looks like native XLM but is issued by an account — it is not native XLM.",
      "Use native XLM (no issuer) if that is what you intend, then re-check."],
    id: ["Ini terlihat seperti XLM native tetapi diterbitkan oleh sebuah akun — ini bukan XLM native.",
      "Gunakan XLM native (tanpa issuer) bila itu yang Anda maksud, lalu periksa ulang."] },
  horizon_error: {
    en: ["The check could not read the network (Horizon/provider error), so no verdict was reached.",
      "Retry the check; do not send on an ERROR verdict."],
    id: ["Pemeriksaan tidak dapat membaca jaringan (error Horizon/provider), sehingga tidak ada putusan yang tercapai.",
      "Ulangi pemeriksaan; jangan kirim berdasarkan putusan ERROR."] },
  stale_ledger_data: {
    en: ["The ledger data behind this verdict is stale, so balances/capacity may already have changed.",
      "Re-check against fresh ledger data immediately before signing."],
    id: ["Data ledger di balik putusan ini sudah basi, sehingga saldo/kapasitas mungkin sudah berubah.",
      "Periksa ulang dengan data ledger segar tepat sebelum menandatangani."] },
};

export function analyzeBatch(results, plans = []) {
  const categories = results.map((r, i) => salvageCategory(r, plans[i]));
  const perRow = results.map((r, i) => ({ row: i + 1, status: r.status,
    risk: explainableRisk(r), repairability: repairability(r, plans[i]),
    salvageability: categories[i], asset: assetOf(r.input).asset,
    responsibleParties: [...new Set((r.findings || []).filter((f) => f.severity !== "info").map((f) => responsibleParty(f.code)))] }));
  const byParty = {}, byCode = {};
  for (const r of results) for (const f of r.findings || []) {
    if (f.severity === "info") continue;
    byCode[f.code] = (byCode[f.code] || 0) + 1;
    const p = responsibleParty(f.code); byParty[p] = (byParty[p] || 0) + 1;
  }
  let totalStroops = 0n, atRiskStroops = 0n;
  for (const r of results) { const a = amountStroopsOf(r); totalStroops += a;
    if (r.status !== "GO") atRiskStroops += a; }

  // Failure groups: one entry per non-info finding code. A row carrying
  // the same code twice counts once (rows/count/value), unlike the legacy
  // findingsByCode occurrence count above, which is kept unchanged.
  const severityRank = { fail: 0, risk: 1 };
  const groupMap = new Map();
  results.forEach((r, i) => {
    const seenInRow = new Set();
    for (const f of r.findings || []) {
      if (f.severity === "info" || !f.code) continue;
      if (!groupMap.has(f.code)) groupMap.set(f.code, { code: f.code,
        responsibleParty: responsibleParty(f.code), rows: [], severities: new Set(), assets: new Map() });
      const g = groupMap.get(f.code);
      g.severities.add(f.severity);
      if (seenInRow.has(f.code)) continue;
      seenInRow.add(f.code);
      g.rows.push(i + 1);
      addToAssetMap(g.assets, r.input, amountStroopsOf(r));
    }
  });
  const failureGroups = [...groupMap.values()]
    .map((g) => ({ code: g.code, responsibleParty: g.responsibleParty,
      severity: [...g.severities].sort((a, b) =>
        (severityRank[a] ?? 2) - (severityRank[b] ?? 2))[0],
      severities: [...g.severities].sort((a, b) =>
        (severityRank[a] ?? 2) - (severityRank[b] ?? 2)),
      rows: g.rows, count: g.rows.length, valueByAsset: valueByAssetList(g.assets) }))
    .sort((a, b) => ((severityRank[a.severity] ?? 2) - (severityRank[b.severity] ?? 2)) ||
      (b.count - a.count) || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));

  // Salvageability partition: every row in exactly one category.
  const salvageability = { counts: {} };
  for (const c of SALVAGE_CATEGORIES) salvageability[c] = { count: 0, rows: [] };
  categories.forEach((c, i) => { salvageability[c].rows.push(i + 1); });
  for (const c of SALVAGE_CATEGORIES) {
    salvageability[c].count = salvageability[c].rows.length;
    salvageability.counts[c] = salvageability[c].count;
  }

  // Per-asset value at risk: never summed across assets/issuers.
  // salvageable = sender-repairable + blocked-on-recipient/issuer (a repair
  // path exists); ready + notReady = total, and salvageable + unrepairable
  // + unknown + riskOnly = notReady.
  const assetRiskMap = new Map();
  results.forEach((r, i) => {
    const a = assetOf(r.input), stroops = amountStroopsOf(r), cat = categories[i];
    if (!assetRiskMap.has(a.asset)) assetRiskMap.set(a.asset, { ...a, rows: [], notReadyRows: [],
      total: 0n, ready: 0n, notReady: 0n, salvageable: 0n, unrepairable: 0n,
      salvageableSender: 0n, blockedRecipient: 0n, blockedIssuer: 0n, unknown: 0n, riskOnly: 0n });
    const e = assetRiskMap.get(a.asset);
    e.rows.push(i + 1); e.total += stroops;
    if (r.status === "GO") e.ready += stroops;
    else { e.notReady += stroops; e.notReadyRows.push(i + 1); }
    if (cat === "salvageableSender" || cat === "blockedRecipient" || cat === "blockedIssuer")
      e.salvageable += stroops;
    if (cat !== "ready") e[cat] += stroops;
  });
  const valueAtRiskByAsset = [...assetRiskMap.values()]
    .sort((a, b) => (a.asset < b.asset ? -1 : a.asset > b.asset ? 1 : 0))
    .map((e) => {
      const out = { asset: e.asset, assetCode: e.assetCode, assetIssuer: e.assetIssuer,
        rows: e.rows, rowCount: e.rows.length, notReadyRows: e.notReadyRows };
      for (const m of ["total", "ready", "notReady", "salvageable", "unrepairable",
        "salvageableSender", "blockedRecipient", "blockedIssuer", "unknown", "riskOnly"])
        addMetric(out, m, e[m]);
      return out;
    });

  // Execution plan: safe phase order, every row in exactly one phase,
  // original row order inside a phase (aggregate capacity/balance verdicts
  // were evaluated in that order).
  const phaseDefs = [
    { id: "ready", title: "Ready rows", categories: ["ready"], hold: false,
      action: "Send only after a final re-check immediately before signing; GO is not a guarantee." },
    { id: "sender_repairs_recheck", title: "Sender repairs, then re-check",
      categories: ["salvageableSender"], hold: true,
      action: "Apply the sender-signed repairs, wait for confirmation, re-run gatecheck, and send only rows that return GO." },
    { id: "recipient_issuer_hold", title: "Hold for recipient/issuer",
      categories: ["blockedRecipient", "blockedIssuer"], hold: true,
      action: "Do not send yet. Ask the recipient/issuer to act, then re-run gatecheck before signing." },
    { id: "review_unknown_risk", title: "Hold for review / retry",
      categories: ["unknown", "riskOnly"], hold: true,
      action: "Do not send on this verdict: retry infrastructure errors and get an operator decision on risk-only rows, then re-check." },
    { id: "duplicates_unrepairable_hold", title: "Hold duplicates / unrepairable",
      categories: ["unrepairable"], hold: true,
      action: "Do not send as-is. Remove duplicates or fix/abandon the input, then re-check any replacement row." },
  ];
  const phases = phaseDefs.map((def, idx) => {
    const rows = categories.map((c, i) => (def.categories.includes(c) ? i + 1 : 0)).filter(Boolean);
    const assets = new Map();
    for (const row of rows) addToAssetMap(assets, results[row - 1].input, amountStroopsOf(results[row - 1]));
    return { phase: idx + 1, id: def.id, title: def.title, action: def.action,
      hold: def.hold, rows, count: rows.length, valueByAsset: valueByAssetList(assets) };
  });
  const executionPlan = { phases,
    rationale: "Safe order: ready rows, sender repairs with re-check, recipient/issuer hold, unknown/risk review hold, duplicates/unrepairable hold. Every row appears in exactly one phase; original row order is preserved inside a phase. Re-check after any repair or external action — a phase is not a send guarantee." };

  // Top actions: grouped by responsible party + code (one per failure
  // group), fail before risk, parties the operator can move first
  // (sender, operator) before external parties, larger groups first.
  const partyRank = { sender: 0, operator: 1, recipient: 2, issuer: 3, infrastructure: 4, unknown: 5 };
  const partyFallbackAction = {
    sender: "Sender: fix this, then re-check the affected rows before sending.",
    operator: "Operator: fix or remove the affected input rows, then re-check.",
    recipient: "Recipient must act first; hold the affected rows, then re-check.",
    issuer: "Issuer must act first; hold the affected rows, then re-check.",
    infrastructure: "Retry the check against fresh data; do not send on this verdict.",
    unknown: "Investigate this finding and re-check; do not send on this verdict.",
  };
  const topActions = [...failureGroups]
    .sort((a, b) => ((severityRank[a.severity] ?? 2) - (severityRank[b.severity] ?? 2)) ||
      ((partyRank[a.responsibleParty] ?? 5) - (partyRank[b.responsibleParty] ?? 5)) ||
      (b.count - a.count) || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0))
    .map((g, i) => ({ priority: i + 1, code: g.code, responsibleParty: g.responsibleParty,
      severity: g.severity, rows: g.rows, count: g.count, valueByAsset: g.valueByAsset,
      action: EXPLAIN_TEMPLATES[g.code]?.en?.[1] ||
        partyFallbackAction[g.responsibleParty] || partyFallbackAction.unknown }));

  return {
    rows: results.length, perRow, findingsByCode: byCode, findingsByResponsibleParty: byParty,
    failureGroups, valueAtRiskByAsset, salvageability, executionPlan, topActions,
    dependencies: batchDependencies(results, plans),
    ordering: orderingRecommendation(results, plans),
    valueAtRisk: { totalAmountStroops: String(totalStroops), notReadyAmountStroops: String(atRiskStroops),
      note: "Amounts summed across assets for triage only; not a fiat value. Prefer valueAtRiskByAsset." },
    generatedAt: new Date().toISOString(),
    limitations: ["Risk score is triage, not probability.", "Analysis is only as fresh as each verdict's ledger sequence; re-check before signing.",
      "valueAtRiskByAsset never sums across assets/issuers; salvageable includes rows blocked on recipient/issuer action."],
  };
}
// Sectioned, tidy CSV of an analyzeBatch() result: one header, one row per
// failure-group asset value / asset-risk metric / salvageability category /
// execution phase. Every cell goes through csvEscape (RFC 4180 quoting +
// spreadsheet formula-injection defence). Tolerates partial analyses
// (missing sections simply produce no rows for that section).
export function batchIntelligenceCsv(analysis = {}) {
  const a = analysis && typeof analysis === "object" ? analysis : {};
  const lines = [["section", "item", "responsible_party", "severity", "count",
    "rows", "asset", "metric", "amount", "amount_stroops", "detail"]
    .map((v) => csvEscape(v)).join(",")];
  const push = (cells) => lines.push(cells.map((v) => csvEscape(v ?? "")).join(","));
  const joinRows = (rows) => (Array.isArray(rows) ? rows.join(";") : rows ?? "");

  for (const g of Array.isArray(a.failureGroups) ? a.failureGroups : []) {
    const values = Array.isArray(g?.valueByAsset) && g.valueByAsset.length ? g.valueByAsset : [{}];
    for (const v of values)
      push(["failure_group", g?.code, g?.responsibleParty, g?.severity, g?.count,
        joinRows(g?.rows), v?.asset, "affected", v?.amount, v?.amountStroops, ""]);
  }
  for (const e of Array.isArray(a.valueAtRiskByAsset) ? a.valueAtRiskByAsset : []) {
    for (const metric of ["total", "ready", "notReady", "salvageable", "unrepairable"]) {
      const amount = e?.[metric]?.amount ?? e?.[`${metric}Amount`];
      const stroops = e?.[metric]?.amountStroops ?? e?.[`${metric}AmountStroops`];
      if (amount === undefined && stroops === undefined) continue;
      push(["asset_risk", e?.asset, "", "", e?.rowCount ?? (Array.isArray(e?.rows) ? e.rows.length : ""),
        joinRows(e?.rows), e?.asset, metric, amount, stroops, ""]);
    }
  }
  const salvage = a.salvageability && typeof a.salvageability === "object" ? a.salvageability : {};
  const salvageKeys = [...SALVAGE_CATEGORIES.filter((c) => c in salvage),
    ...Object.keys(salvage).filter((c) => c !== "counts" && !SALVAGE_CATEGORIES.includes(c))];
  for (const c of salvageKeys) {
    const v = salvage[c];
    const count = typeof v === "number" ? v : v?.count ?? (Array.isArray(v?.rows) ? v.rows.length : "");
    push(["salvageability", c, "", "", count, joinRows(v?.rows), "", "", "", "", ""]);
  }
  const phases = Array.isArray(a.executionPlan?.phases) ? a.executionPlan.phases
    : Array.isArray(a.executionPlan) ? a.executionPlan
    : Array.isArray(a.phases) ? a.phases : [];
  for (const p of phases)
    push(["execution_phase", p?.id ?? p?.phase, "", "", p?.count ??
      (Array.isArray(p?.rows) ? p.rows.length : ""), joinRows(p?.rows), "", "", "", "",
      [p?.title, p?.action].filter(Boolean).join(" — ")]);
  return lines.join("\n") + "\n";
}

// Plain-language verdict explanation (EN/ID) for operators and recipients.
// One paragraph per non-info finding (template for common codes, the
// finding's own message + fix as fallback), or a GO paragraph that states
// plainly that GO is not a guarantee and a re-check is required.
export function explainVerdict(result = {}, opts = {}) {
  const requested = typeof opts === "string" ? opts : opts?.lang;
  const lang = requested === "id" ? "id" : "en";
  const status = result?.status || "UNKNOWN";
  const findings = (result?.findings || []).filter((f) => f.severity !== "info");
  const headlines = {
    GO: { en: "Ready to send — with a final re-check",
      id: "Siap dikirim — dengan pemeriksaan ulang terakhir" },
    WILL_FAIL: { en: "Do not send yet: this payment would fail",
      id: "Jangan kirim dulu: pembayaran ini akan gagal" },
    RISKY: { en: "Send only with caution: risks need a decision",
      id: "Kirim hanya dengan hati-hati: risiko perlu keputusan" },
    ERROR: { en: "No verdict yet: the check could not complete",
      id: "Belum ada putusan: pemeriksaan tidak dapat selesai" },
  };
  const headline = (headlines[status] || {
    en: `Verdict ${status}: review before sending`,
    id: `Putusan ${status}: tinjau sebelum mengirim` })[lang];
  const nextLabel = lang === "id" ? "Langkah berikutnya" : "Next";
  const explainFinding = (f) => {
    const t = EXPLAIN_TEMPLATES[f.code]?.[lang];
    if (t) return { paragraph: `(${f.code}) ${t[0]} ${nextLabel}: ${t[1]}`, action: t[1] };
    const message = f.message || f.code || (lang === "id" ? "Temuan tanpa pesan." : "Finding without a message.");
    const fix = f.fix || "";
    const paragraph = lang === "id"
      ? `(${f.code}) Temuan: ${message}${fix ? ` Perbaikan: ${fix}` : ""}`
      : `(${f.code}) ${message}${fix ? ` Fix: ${fix}` : ""}`;
    return { paragraph, action: fix || (lang === "id"
      ? "Tinjau temuan ini dan periksa ulang sebelum mengirim."
      : "Review this finding and re-check before sending.") };
  };
  const explained = findings.map(explainFinding);
  const paragraphs = explained.map((e) => e.paragraph);
  let nextAction;
  if (status === "GO") {
    const a = assetOf(result?.input);
    const amount = parseInputAmountStroops(result?.input?.amount);
    const what = amount !== null ? `${fmtStroops(amount)} ${a.asset}` : a.asset;
    paragraphs.push(lang === "id"
      ? `Pembayaran ${what} ini lolos pemeriksaan pada ledger yang dicek. GO bukan jaminan: saldo, trustline, dan fee dapat berubah sesudah pemeriksaan, jadi periksa ulang tepat sebelum menandatangani dan pastikan jumlah, aset, dan tujuan sudah benar.`
      : `This ${what} payment passed the check at the checked ledger. GO is not a guarantee: balances, trustlines, and fees can change after the check, so re-check immediately before signing and confirm the amount, asset, and destination.`);
    nextAction = lang === "id"
      ? "Periksa ulang tepat sebelum menandatangani; kirim hanya bila hasilnya tetap GO."
      : "Re-check immediately before signing; send only if it is still GO.";
  } else if (explained.length) {
    const firstFail = findings.findIndex((f) => f.severity === "fail");
    nextAction = explained[firstFail >= 0 ? firstFail : 0].action;
  } else {
    paragraphs.push(lang === "id"
      ? "Tidak ada temuan terperinci pada putusan ini, jadi penyebabnya tidak dapat dijelaskan dari hasil ini saja."
      : "This verdict carries no detailed finding, so the cause cannot be explained from this result alone.");
    nextAction = lang === "id"
      ? "Jangan kirim berdasarkan putusan ini; periksa ulang dan tinjau hasilnya."
      : "Do not send on this verdict; re-check and review the result.";
  }
  return { lang, status, headline, paragraphs, nextAction,
    codes: findings.map((f) => f.code) };
}
export { fmtStroops };
