// Claimable-balance stranded audit + recovery planner.
//
// Anti-false-stranded design (the whole point of this module):
// A balance is labelled PROVABLY_DEAD only when it is *proven* that no
// claimant predicate can ever be satisfied at any future ledger close time,
// under every creation-time anchor consistent with the data, and the issuer
// cannot claw it back. Everything else gets a weaker, honest label:
// CLAIMABLE_NOW, RECOVERABLE_BY_SPONSOR, RECOVERABLE_BY_ISSUER, AT_RISK, or
// UNKNOWN. Inference never produces a stranded label.
//
// Predicate semantics (CAP-0023): a predicate is a boolean tree over atoms
//   unconditional        -> always true
//   abs_before(A)        -> ledgerCloseTime < A
//   rel_before(R)        -> ledgerCloseTime < creationCloseTime + R
// combined with and/or/not. Ledger close times are monotone non-decreasing
// and unbounded above, so the future is t in [now, infinity). The truth
// function is piecewise constant and can only change at atom thresholds;
// sampling the left endpoint of every interval between sorted thresholds is
// therefore an exact evaluation of "true now / true ever again / true
// always", not an approximation.
//
// The one unknown is creationCloseTime for rel_before atoms: Horizon does
// not expose it for old entries (history is pruned). But creation <=
// last_modified_time <= now, so the anchor lies in [0, anchorMax]. As the
// anchor varies, classification can only change when anchor+R crosses `now`
// or an abs_before threshold, so evaluating candidate anchors at those
// crossings (+/-1s) plus both extremes covers every region. A label is only
// asserted when it holds for ALL candidates; disagreement yields UNKNOWN
// (three-valued Kleene-style aggregation). Using anchorMax as the deadline
// bound is the conservative direction: it can delay a PROVABLY_DEAD label,
// never fabricate one.
//
// Isolated module: core verdict logic (src/core.js) is untouched.

const MAX_DEPTH = 32;
const MAX_NODES = 256;

export function parsePredicate(node, depth = 0, budget = { n: 0 }) {
  if (!node || typeof node !== "object" || Array.isArray(node)) return null;
  if (depth > MAX_DEPTH || ++budget.n > MAX_NODES) return null;
  const keys = Object.keys(node);
  const k = keys[0];
  if (k === "unconditional") return keys.length === 1 && node.unconditional === true ? { kind: "unconditional" } : null;
  if (k === "abs_before" || k === "rel_before") {
    // Horizon renders {abs_before: "<ISO>", abs_before_epoch: "<secs>"}.
    // Accept the epoch companion only when the ISO string agrees with it;
    // disagreement is malformed, never a guess. Plain numeric form (our own
    // tests / other clients) is accepted as-is.
    const epochKey = `${k}_epoch`;
    if (!keys.every((x) => x === k || x === epochKey)) return null;
    let secs;
    if (epochKey in node) {
      if (!/^\d+$/.test(String(node[epochKey]))) return null;
      secs = Number(node[epochKey]);
      // Far-future epochs (year >9999, ISO rendered "+53518-…") cannot be
      // cross-checked via Date.parse; the epoch field is authoritative and
      // such a deadline is unambiguously in the future.
      if (k === "abs_before" && secs <= 253402300799 && Math.floor(Date.parse(node[k]) / 1000) !== secs) return null;
    } else {
      if (!/^\d+$/.test(String(node[k]))) return null;
      secs = Number(node[k]);
    }
    if (!Number.isSafeInteger(secs)) return null;
    return { kind: k, seconds: secs };
  }
  if (keys.length !== 1) return null;
  if (k === "and" || k === "or") {
    if (!Array.isArray(node[k]) || node[k].length === 0) return null;
    const kids = node[k].map((c) => parsePredicate(c, depth + 1, budget));
    return kids.every(Boolean) ? { kind: k, kids } : null;
  }
  if (k === "not") {
    const kid = parsePredicate(node.not, depth + 1, budget);
    return kid ? { kind: "not", kid } : null;
  }
  return null; // unknown node kind: never guess its meaning
}

function collectAtoms(tree, abs = [], rel = []) {
  if (tree.kind === "abs_before") abs.push(tree.seconds);
  else if (tree.kind === "rel_before") rel.push(tree.seconds);
  else if (tree.kids) tree.kids.forEach((c) => collectAtoms(c, abs, rel));
  else if (tree.kid) collectAtoms(tree.kid, abs, rel);
  return { abs, rel };
}

function evalAt(tree, t, anchor) {
  switch (tree.kind) {
    case "unconditional": return true;
    case "abs_before": return t < tree.seconds;
    case "rel_before": return t < anchor + tree.seconds;
    case "and": return tree.kids.every((c) => evalAt(c, t, anchor));
    case "or": return tree.kids.some((c) => evalAt(c, t, anchor));
    case "not": return !evalAt(tree.kid, t, anchor);
  }
}

// Exact future-truth analysis for one fixed anchor.
function analyzeForAnchor(tree, now, anchor) {
  const { abs, rel } = collectAtoms(tree);
  const thresholds = [...abs, ...rel.map((r) => anchor + r)].filter((x) => x > now);
  const points = [...new Set([now, ...thresholds])].sort((a, b) => a - b);
  // Segments [points[i], points[i+1]) and [points[last], infinity); truth is
  // constant on each, sampled at its left endpoint.
  const seg = points.map((p, i) => ({
    from: p,
    until: i + 1 < points.length ? points[i + 1] : Infinity,
    value: evalAt(tree, p, anchor),
  }));
  const trueSegs = seg.filter((s) => s.value);
  return {
    trueNow: seg[0].value,
    everTrue: trueSegs.length > 0,
    alwaysTrue: trueSegs.length === seg.length,
    firstTrueAt: trueSegs.length ? trueSegs[0].from : null,
    // End of the last true segment; Infinity = no expiry; null = never true.
    trueUntil: trueSegs.length ? trueSegs[trueSegs.length - 1].until : null,
  };
}

const tri = (vals) => vals.every((v) => v === true) ? true : vals.every((v) => v === false) ? false : "unknown";

// Analyze one claimant predicate. opts: { now, anchorMax, createdAt }
// now/anchorMax/createdAt are unix seconds. Returns three-valued fields:
// true/false only when proven for every anchor consistent with the data.
export function analyzePredicate(predicateJson, opts) {
  const now = opts.now;
  const tree = parsePredicate(predicateJson);
  if (!tree) return { malformed: true, trueNow: "unknown", everTrue: "unknown", alwaysTrue: "unknown", firstTrueAt: null, trueUntil: null, anchorKnown: false };
  const { abs, rel } = collectAtoms(tree);
  let anchors;
  let anchorKnown = true;
  if (rel.length === 0) anchors = [0];
  else if (Number.isFinite(opts.createdAt)) anchors = [opts.createdAt];
  else {
    anchorKnown = false;
    const anchorMax = Math.min(Number.isFinite(opts.anchorMax) ? opts.anchorMax : now, now);
    const cand = new Set([0, anchorMax]);
    for (const r of rel) {
      for (const cross of [now, ...abs]) {
        for (const d of [-1, 0, 1]) {
          const a = cross - r + d;
          if (a >= 0 && a <= anchorMax) cand.add(a);
        }
      }
    }
    anchors = [...cand];
  }
  const runs = anchors.map((a) => analyzeForAnchor(tree, now, a));
  const untils = runs.map((r) => r.trueUntil).filter((x) => x !== null);
  return {
    malformed: false,
    anchorKnown,
    trueNow: tri(runs.map((r) => r.trueNow)),
    everTrue: tri(runs.map((r) => r.everTrue)),
    alwaysTrue: tri(runs.map((r) => r.alwaysTrue)),
    firstTrueAt: runs.every((r) => r.firstTrueAt === runs[0].firstTrueAt) ? runs[0].firstTrueAt : null,
    // Conservative expiry: the latest time it could still be true. Only
    // finite when bounded under every anchor.
    trueUntil: untils.length === runs.length ? Math.max(...untils) : null,
    tree,
  };
}

export function describePredicate(node) {
  const tree = parsePredicate(node);
  if (!tree) return "unrecognized predicate";
  const iso = (s) => new Date(s * 1000).toISOString().slice(0, 10);
  const walk = (t) => {
    switch (t.kind) {
      case "unconditional": return "any time";
      case "abs_before": return `before ${iso(t.seconds)}`;
      case "rel_before": return `within ${t.seconds}s of creation`;
      case "and": return `(${t.kids.map(walk).join(" AND ")})`;
      case "or": return `(${t.kids.map(walk).join(" OR ")})`;
      case "not": return `NOT ${walk(t.kid)}`;
    }
  };
  return walk(tree);
}

function parseAsset(asset) {
  if (asset === "native") return { code: "XLM", issuer: "" };
  const i = String(asset).indexOf(":");
  return i < 0 ? { code: String(asset), issuer: "" } : { code: asset.slice(0, i), issuer: asset.slice(i + 1) };
}

// Claimant readiness from an optional Horizon account record. Readiness is a
// separate dimension from predicate truth: a missing trustline blocks the
// claim op today but is fixable by the claimant, so it never makes a
// balance "stranded".
export function claimantReadiness(balance, account) {
  const { code, issuer } = parseAsset(balance.asset);
  if (account === undefined) return { state: "unknown", blockers: [] };
  if (!account) return { state: "blocked", blockers: ["account_does_not_exist"] };
  if (!issuer) return { state: "ready", blockers: [] };
  const tl = (account.balances || []).find((b) => b.asset_code === code && b.asset_issuer === issuer);
  if (!tl) return { state: "blocked", blockers: ["op_no_trust"] };
  if (tl.is_authorized === false) return { state: "blocked", blockers: ["op_not_authorized"] };
  const headroom = Number(tl.limit) - Number(tl.balance) - Number(tl.buying_liabilities || 0);
  if (headroom < Number(balance.amount)) return { state: "blocked", blockers: ["op_line_full"] };
  return { state: "ready", blockers: [] };
}

// Classify one Horizon claimable-balance record.
// ctx: { now (unix s, latest ledger close), baseReserveXlm, claimantAccounts?: Map<addr, account|null> }
export function auditBalance(balance, ctx) {
  const now = ctx.now;
  const baseReserve = ctx.baseReserveXlm ?? 0.5;
  const claimants = Array.isArray(balance.claimants) ? balance.claimants : [];
  const lastMod = balance.last_modified_time ? Math.floor(Date.parse(balance.last_modified_time) / 1000) : null;
  const clawback = Boolean(balance.flags && balance.flags.clawback_enabled);
  const per = claimants.map((c) => {
    const a = analyzePredicate(c.predicate, { now, anchorMax: lastMod ?? now, createdAt: balance._createdAt });
    const readiness = claimantReadiness(balance, ctx.claimantAccounts ? ctx.claimantAccounts.get(c.destination) : undefined);
    return {
      destination: c.destination,
      isSponsor: c.destination === balance.sponsor,
      predicate: describePredicate(c.predicate),
      trueNow: a.trueNow, everTrue: a.everTrue, alwaysTrue: a.alwaysTrue,
      firstTrueAt: a.firstTrueAt, trueUntil: a.trueUntil === Infinity ? null : a.trueUntil,
      neverExpires: a.trueUntil === Infinity,
      anchorKnown: a.anchorKnown, malformed: a.malformed,
      readiness: readiness.state, blockers: readiness.blockers,
    };
  });
  const reserveLockedXlm = claimants.length * baseReserve;
  const reasons = [];
  let cls;
  const anyTrueNow = (list) => list.some((c) => c.trueNow === true);
  const sponsorPer = per.filter((c) => c.isSponsor);
  const otherPer = per.filter((c) => !c.isSponsor);
  if (!claimants.length || per.some((c) => c.malformed)) {
    cls = "UNKNOWN";
    reasons.push("claimant list empty or predicate unrecognized; refusing to guess");
  } else if (per.every((c) => c.everTrue === false)) {
    // The only path to a stranded label: proven dead for every claimant,
    // under every creation anchor consistent with the data.
    if (clawback) {
      cls = "RECOVERABLE_BY_ISSUER";
      reasons.push("every claimant predicate is provably unsatisfiable forever, but clawback is enabled: the issuer can still recover the funds");
    } else {
      cls = "PROVABLY_DEAD";
      reasons.push("every claimant predicate is provably unsatisfiable at any future ledger time (exact threshold-interval evaluation, all creation anchors), and clawback is disabled: funds and reserve are locked forever");
    }
  } else if (anyTrueNow(otherPer)) {
    cls = "CLAIMABLE_NOW";
    const ready = otherPer.filter((c) => c.trueNow === true);
    if (ready.some((c) => c.blockers.length)) reasons.push(`predicate satisfied now; claim blocked today by ${[...new Set(ready.flatMap((c) => c.blockers))].join(", ")} (fixable by claimant, not stranded)`);
    else reasons.push("a claimant predicate is satisfied at the latest ledger time");
    if (anyTrueNow(sponsorPer)) reasons.push("sponsor can also reclaim right now (race: whoever claims first wins)");
  } else if (anyTrueNow(sponsorPer)) {
    cls = "RECOVERABLE_BY_SPONSOR";
    reasons.push("sponsor is a claimant whose predicate is satisfied now; sponsor can reclaim with a claim op");
  } else if (per.some((c) => c.everTrue === true)) {
    cls = "AT_RISK";
    const fut = per.filter((c) => c.everTrue === true);
    reasons.push(`no claimant can claim now, but a predicate becomes satisfiable later (${fut.map((c) => `${c.isSponsor ? "sponsor" : "claimant"} from ${c.firstTrueAt ? new Date(c.firstTrueAt * 1000).toISOString() : "an unknown time"}`).join("; ")})`);
  } else {
    cls = "UNKNOWN";
    reasons.push("predicate outcome depends on the unknown creation-time anchor or missing data; not labelled stranded");
  }
  const expires = per.filter((c) => c.trueNow === true && c.trueUntil).map((c) => c.trueUntil);
  return {
    id: balance.id, asset: balance.asset, amount: balance.amount, sponsor: balance.sponsor,
    clawbackEnabled: clawback, reserveLockedXlm,
    lastModifiedLedger: balance.last_modified_ledger ?? null,
    class: cls, reasons,
    expiresAt: expires.length ? Math.min(...expires) : null,
    sponsorCanReclaimNow: anyTrueNow(sponsorPer),
    claimants: per,
  };
}

export function summarizeAudit(rows) {
  const byClass = {};
  let reserve = 0, deadReserve = 0;
  for (const r of rows) {
    byClass[r.class] = (byClass[r.class] || 0) + 1;
    reserve += r.reserveLockedXlm;
    if (r.class === "PROVABLY_DEAD") deadReserve += r.reserveLockedXlm;
  }
  return { total: rows.length, byClass, reserveLockedXlm: reserve, provablyDeadReserveXlm: deadReserve };
}

// Fetch + audit claimable balances for a sponsor or claimant address.
// client: HorizonClient from core.js (keyless). Read-only.
export async function auditClaimable(client, { sponsor = "", claimant = "", limit = 200, withReadiness = true } = {}) {
  if (!sponsor && !claimant) throw new Error("provide sponsor or claimant address");
  const ledger = await client.get("/ledgers?order=desc&limit=1");
  const rec = ledger?._embedded?.records?.[0];
  if (!rec) throw new Error("could not read latest ledger from Horizon");
  const now = Math.floor(Date.parse(rec.closed_at) / 1000);
  const baseReserveXlm = rec.base_reserve_in_stroops / 1e7;
  const records = [];
  let path = `/claimable_balances?limit=200&order=asc${sponsor ? `&sponsor=${sponsor}` : ""}${claimant ? `&claimant=${claimant}` : ""}`;
  while (path && records.length < limit) {
    const page = await client.get(path);
    const recs = page?._embedded?.records || [];
    records.push(...recs);
    const next = page?._links?.next?.href;
    path = next && recs.length ? next.replace(/^https?:\/\/[^/]+/, "") : null;
    // Horizon next links are absolute; client.get prepends base, so strip host.
    if (path && !path.startsWith("/claimable_balances")) path = null;
  }
  const sliced = records.slice(0, limit);
  let claimantAccounts;
  if (withReadiness) {
    claimantAccounts = new Map();
    const addrs = [...new Set(sliced.flatMap((b) => (b.claimants || []).map((c) => c.destination)))].slice(0, 100);
    await Promise.all(addrs.map(async (a) => {
      try { claimantAccounts.set(a, await client.account(a)); }
      catch { claimantAccounts.set(a, undefined); }
    }));
  }
  const rows = sliced.map((b) => auditBalance(b, { now, baseReserveXlm, claimantAccounts }));
  return {
    network: client.network, sponsor: sponsor || null, claimant: claimant || null,
    ledgerCloseTime: rec.closed_at, ledger: rec.sequence, baseReserveXlm,
    truncated: records.length > limit,
    summary: summarizeAudit(rows), rows,
  };
}

// Reclaim plan: balances the signer can claim right now (predicate proven
// true at latest ledger), grouped into unsigned XDR chunks of <=100 ops.
// Never includes PROVABLY_DEAD or UNKNOWN balances.
export function buildReclaimPlan(rows, signer) {
  const eligible = rows.filter((r) =>
    r.claimants.some((c) => c.destination === signer && c.trueNow === true));
  const chunks = [];
  for (let i = 0; i < eligible.length; i += 100) chunks.push(eligible.slice(i, i + 100).map((r) => r.id));
  return {
    signer, eligibleCount: eligible.length,
    reserveRecoveredXlm: eligible.reduce((s, r) => s + r.reserveLockedXlm, 0),
    balanceIds: eligible.map((r) => r.id), chunks,
    note: "Unsigned claim transactions; signer signs in their own wallet. Rebuild after any sequence change; re-audit before signing because predicates are time-based.",
  };
}

export async function buildReclaimXdr(balanceIds, signer, client, SDK, opts = {}) {
  if (!balanceIds.length) throw new Error("no eligible balances to reclaim");
  if (balanceIds.length > 100) throw new Error("max 100 claim ops per transaction; use plan chunks");
  const acct = await client.account(signer);
  if (!acct) throw new Error(`signer account ${signer} does not exist on ${client.network}`);
  const pass = client.network === "testnet" ? SDK.Networks.TESTNET : SDK.Networks.PUBLIC;
  let tx = new SDK.TransactionBuilder(new SDK.Account(signer, acct.sequence), {
    fee: String(opts.feeStroops || SDK.BASE_FEE), networkPassphrase: pass,
  });
  for (const id of balanceIds) tx = tx.addOperation(SDK.Operation.claimClaimableBalance({ balanceId: id }));
  return tx.setTimeout(opts.timeoutSeconds || 300).build().toXDR();
}
