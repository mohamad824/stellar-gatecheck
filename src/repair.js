// Repair Plan Engine: pure planner. Turns a verdict into an ordered,
// signer-labelled repair plan. No keys, no signing, no execution — every
// step is an unsigned-XDR specification (built in src/xdr.js) or an
// explicit instruction when no transaction can fix it.
import { KNOWN_ISSUERS, lookupKnownIssuer, toStroops, parseInputAmountStroops, canonicalInputAmount, fmtStroops, validateAddress, muxedBaseAccount, canonicalJson, sha256Hex, gatecheckOne } from "./core.js";
import { csvEscape } from "./csv.js";
import { pathQuoteAdvisoryOption } from "./path-quote.js";

const MAX_LIMIT = "922337203685.4775807";
let seq = 0;
function step(kind, signerRole, signer, title, detail, extra = {}) {
  return {
    id: `${kind}-${++seq}`,
    kind, signerRole, signer: signer || null, title, detail,
    status: "unsigned", // unsigned -> submitted -> confirmed (tracking)
    // Preserve an explicit null (base reserve unreadable): coercing
    // it to "0" would claim no reserve is locked when it is unknown.
    reserveLockedXlm: extra.reserveLockedXlm === undefined ? "0" : extra.reserveLockedXlm,
    feePayer: extra.feePayer || signerRole,
    prerequisites: extra.prerequisites || [],
    params: extra.params || {},
    warning: extra.warning || null,
    idempotencyKey: extra.idempotencyKey || null,
    // Exclusive execution model: "primary" steps are the one path the
    // plan issues signing material for by default. An "alternative"
    // step (claimable fallback / split tranches) delivers the SAME
    // payment by another route: it is mutually exclusive with the
    // primary delivery step in its exclusiveGroup and must never be
    // signed in addition to it (that would pay twice). Bulk material
    // issuers (CLI/MCP handoff) withhold alternative XDR; choosing an
    // alternative is an explicit operator decision (e.g.
    // preferClaimable makes claimable the primary path).
    execution: extra.execution || "primary",
    exclusiveGroup: extra.exclusiveGroup || null,
  };
}
function idem(parts) { return parts.filter(Boolean).join("|"); }

export function buildRepairPlan(result, opts = {}) {
  seq = 0;
  const input = result.input || {};
  const ctx = result.context || {};
  const dest = (input.destination || "").trim();
  const destBase = validateAddress(dest).kind === "muxed" ? muxedBaseAccount(dest) : dest;
  const source = (input.source || opts.source || "").trim();
  const sponsor = (opts.sponsor || source || "").trim();
  const code = (input.assetCode || "XLM").trim() || "XLM";
  const issuer = (input.assetIssuer || "").trim();
  const native = code === "XLM" && !issuer;
  const amount = parseInputAmountStroops(input.amount) ?? 0n;
  // Canonical spelling for every step param / idempotency key: a
  // verdict built elsewhere may still carry "5."/"+5" verbatim.
  const amountStr = canonicalInputAmount(input.amount) ?? String(input.amount ?? "");
  const codes = new Set(result.findings.map((f) => f.code));
  const steps = [];
  const blockers = [];
  // Advisory path payment option (opts.pathQuote, pre-fetched via
  // src/path-quote.js quotePathForRepair): labelled advisory, never
  // a step — it changes no signer, status, or XDR, and an expired /
  // UNKNOWN / mismatched quote is carried as a rejected option with
  // its reason instead of being silently dropped or upgraded.
  const advisoryOptions = opts.pathQuote !== undefined
    ? [pathQuoteAdvisoryOption(opts.pathQuote, input, { now: opts.now })]
    : [];
  // Repair options that shaped this plan, recorded so a proposal can
  // bind them (digest) and a handoff rebuild uses the SAME options
  // instead of silently rebuilding a different plan (preferClaimable
  // was previously lost between propose and handoff).
  const repairOptions = {};
  for (const k of ["sponsor", "correctedMemo", "muxedDestination",
      "claimableWindowDays", "claimableWindowSeconds", "trustlineLimit"])
    if (opts[k] !== undefined && opts[k] !== null && opts[k] !== "")
      repairOptions[k] = opts[k];
  if (opts.preferClaimable === true) repairOptions.preferClaimable = true;
  if (opts.maxLimit === true) repairOptions.maxLimit = true;
  const done = (status, note) =>
    finish(result, status, steps, blockers, note,
      { advisoryOptions, repairOptions });
  const windowDays = opts.claimableWindowDays || 30;
  // baseReserve null in context means the provider read failed: reserve
  // amounts in the plan are then explicitly unknown, never assumed 0.5.
  // Absent context (pure/offline planning) keeps the documented 0.5
  // planning assumption, labelled in the plan note via reserveAssumed.
  const reserveAssumed = ctx.baseReserve === undefined && ctx.baseReserveStroops === undefined;
  const baseReserve = ctx.baseReserveStroops != null ? Number(ctx.baseReserveStroops) / 1e7
    : ctx.baseReserve !== undefined ? ctx.baseReserve : 0.5;

  // Freshness gate (P0): a plan built on a stale/insufficient verdict
  // can repair a problem that no longer exists (or miss a new one).
  // Pure planning refuses when the verdict itself declares staleness or
  // is older than maxVerdictAgeSeconds; buildRepairPlanFresh revalidates.
  const maxAge = opts.maxVerdictAgeSeconds ?? 300;
  const verdictAgeSeconds = result.checkedAt ? (Date.now() - Date.parse(result.checkedAt)) / 1000 : null;
  const declaredStale = result.provenance && result.provenance.freshness &&
    result.provenance.freshness.state !== "FRESH" && result.status !== "ERROR";
  if (!opts.allowStaleVerdict && result.provenance && (declaredStale || (verdictAgeSeconds !== null && verdictAgeSeconds > maxAge))) {
    blockers.push(`Verdict is stale or insufficient (freshness ${result.provenance.freshness ? result.provenance.freshness.state : "unknown"}, age ${verdictAgeSeconds === null ? "unknown" : Math.round(verdictAgeSeconds) + "s"} > ${maxAge}s limit): re-run gatecheck (buildRepairPlanFresh) before building a repair plan.`);
    return done("WILL_FAIL_NO_REPAIR", "Stale verdict: revalidate before repair.");
  }
  if (result.status === "GO") {
    return done("GO", "Payment is ready; no repair needed.");
  }
  if (result.status === "ERROR") {
    blockers.push("No verdict was reached (provider unavailable): retry gatecheck; there is nothing to repair yet.");
    return done("WILL_FAIL_NO_REPAIR", "Provider unavailable: retry gatecheck.");
  }
  // Contract / muxed-contract destinations are valid addresses on
  // the wrong rail: no classic repair transaction can pay them.
  if (codes.has("contract_destination_not_classic_payment") ||
      codes.has("muxed_contract_destination_not_classic_payment")) {
    const muxed = result.destinationMuxedContract;
    blockers.push(muxed
      ? `Destination is a muxed contract (W...) address for contract ${muxed.contractId} with muxed id ${muxed.muxedId}; use a SEP-41 transfer to the full W... address (simulate first, preserve the muxed id) — no classic repair plan exists.`
      : "Destination is a Soroban contract (C...) address; use a SEP-41 transfer invocation (simulate first) — no classic repair plan exists.");
    return done("WILL_FAIL_NO_REPAIR",
      "Contract destination: use the SEP-41 path, not a classic payment repair.");
  }
  // Locally invalid input can never be repaired by a transaction.
  const localBad = ["invalid_destination", "invalid_amount", "invalid_asset_code", "invalid_issuer", "invalid_memo", "invalid_source"].filter((c) => codes.has(c));
  if (localBad.length) {
    blockers.push(`Input itself is invalid (${localBad.join(", ")}); fix the data first — no repair transaction exists.`);
    return done("WILL_FAIL_NO_REPAIR", "Unrepairable input.");
  }
  if (codes.has("issuer_not_found")) {
    blockers.push("Issuer account does not exist on this network; check issuer/network. No transaction can create another issuer's asset.");
    return done("WILL_FAIL_NO_REPAIR", "Issuer does not exist.");
  }

  const acct = ctx.account;
  const tl = acct && !native ? acct.balances.find((b) => b.asset_code === code && b.asset_issuer === issuer) : null;

  // --- Destination does not exist ---
  if (codes.has("op_no_destination")) {
    if (native) {
      const start = amount >= 10000000n ? amount : 10000000n;
      steps.push(step("create_account", "sender", source, "Create destination account",
        `Create ${destBase} with ${fmtStroops(start)} XLM${amount >= 10000000n ? " (the payment itself)" : " (1 XLM minimum), then pay the remainder"}.`,
        { params: { destination: destBase, startingBalance: fmtStroops(start) }, idempotencyKey: idem(["create", destBase]) }));
      if (amount < 10000000n) steps.push(paymentStep(source, input, fmtStroops(amount), "Pay after account creation"));
    } else if (opts.preferClaimable) {
      steps.push(claimableStep(source, destBase, code, issuer, amountStr, windowDays, baseReserve, false, opts.claimableWindowSeconds));
      steps.push(changeTrustStep(destBase, code, issuer, amountStr, "Recipient opens trustline, then claims", baseReserve));
      steps.push(claimStep(destBase));
    } else {
      steps.push(step("sponsored_create_trustline", "sponsor+recipient", sponsor, "Sponsored create account + trustline (co-sign)",
        `Sponsor ${sponsor || "(set sponsor)"} locks ${baseReserve == null ? "an unverified amount of" : (3 * baseReserve).toFixed(7)} XLM reserve (account + trustline + sponsorship entries); new account starts at 0 XLM and co-signs its trustline. Reserve stays locked until revoked after the account is funded.`,
        { reserveLockedXlm: baseReserve == null ? null : (3 * baseReserve).toFixed(7), params: { destination: destBase, assetCode: code, assetIssuer: issuer, limit: opts.trustlineLimit || MAX_LIMIT },
          warning: "Sponsor reserve is locked until sponsorship is revoked; revoking while the account holds 0 XLM fails op_low_reserve.",
          idempotencyKey: idem(["sponsored-create", destBase, code, issuer]) }));
      steps.push(paymentStep(source, input, amountStr, "Pay after sponsored setup confirms"));
    }
  }

  // --- No trustline ---
  if (codes.has("op_no_trust")) {
    if (opts.preferClaimable || !destBase) {
      steps.push(claimableStep(source, destBase, code, issuer, amountStr, windowDays, baseReserve, false, opts.claimableWindowSeconds));
      steps.push(changeTrustStep(destBase, code, issuer, amountStr, "Recipient opens trustline, then claims", baseReserve));
      steps.push(claimStep(destBase));
    } else {
      steps.push(changeTrustStep(destBase, code, issuer, opts.trustlineLimit ? (canonicalInputAmount(opts.trustlineLimit) ?? String(opts.trustlineLimit)) : amountStr, "Recipient opens trustline", baseReserve));
      steps.push(paymentStep(source, input, amountStr, "Pay after trustline confirms", "payment-delivery"));
      steps.push(claimableStep(source, destBase, code, issuer, amountStr, windowDays, baseReserve, true, opts.claimableWindowSeconds));
    }
  }

  // --- Trustline full: raise limit (recipient) and/or split (sender) ---
  if (codes.has("op_line_full") || codes.has("aggregate_op_line_full")) {
    const balance = tl ? (toStroops(tl.balance) ?? 0n) : 0n;
    const buying = tl ? (toStroops(tl.buying_liabilities || "0") ?? 0n) : 0n;
    const needed = balance + buying + amount + (opts.aggregateExtraStroops ? BigInt(opts.aggregateExtraStroops) : 0n);
    steps.push(step("raise_limit", "recipient", destBase, "Recipient raises trustline limit",
      `Raise ${code} limit to exactly ${fmtStroops(needed)} (balance + buying liabilities + amount)${opts.maxLimit ? ", or to the maximum if the recipient prefers" : ""}. Only the recipient can sign this; the sender may sponsor the reserve/fee.`,
      { params: { assetCode: code, assetIssuer: issuer, limit: opts.maxLimit ? MAX_LIMIT : fmtStroops(needed), exactLimit: fmtStroops(needed) },
        idempotencyKey: idem(["raise-limit", destBase, code, issuer, fmtStroops(needed)]) }));
    // Split alternative: tranches bounded by current remaining capacity.
    const remaining = tl ? (toStroops(tl.limit) ?? 0n) - balance - buying : 0n;
    if (remaining > 0n && amount > remaining) {
      const tranches = [];
      let left = amount;
      while (left > 0n && tranches.length < 100) { const t = left > remaining ? remaining : left; tranches.push(fmtStroops(t)); left -= t; }
      // Never offer a split that underpays: when ceil(amount/remaining)
      // exceeds the 100-tranche cap the tranches sum to less than the
      // payment amount, so the alternative would silently deliver a
      // smaller payment to the same destination. Withhold it then; the
      // primary raise-limit + full-payment path still stands.
      if (left === 0n) steps.push(step("split_payment", "sender", source, "Alternative: split payment into tranches",
        `Split into ${tranches.length} tranches of at most ${fmtStroops(remaining)} ${code} (current remaining capacity). Splitting does not create capacity: each later tranche only succeeds after the recipient's balance drops (spend/forward) or the limit is raised.`,
        { params: { tranches, assetCode: code, assetIssuer: issuer, destination: dest, memo: input.memo || "" },
          warning: "Tranches after the first are conditional on recipient balance reduction between tranches. EXCLUSIVE alternative: sign the tranches INSTEAD of the full payment step, never in addition to it.",
          execution: "alternative", exclusiveGroup: "payment-delivery",
          idempotencyKey: idem(["split", dest, code, issuer, amountStr]) }));
    }
    steps.push(paymentStep(source, input, amountStr, "Pay after limit raise confirms", "payment-delivery"));
  }

  // --- Unauthorized trustline: issuer must authorize ---
  if (codes.has("op_not_authorized") || codes.has("op_src_not_authorized")) {
    const trustor = codes.has("op_not_authorized") ? destBase : source;
    steps.push(step("issuer_authorize", "issuer", issuer, "Issuer authorizes trustline",
      `Issuer signs setTrustLineFlags authorizing ${trustor} for ${code}. For regulated issuers (e.g. Circle) this is an instruction to request authorization through their process, not an XDR they will sign ad hoc; for corporate/small issuers the unsigned XDR is ready to sign.`,
      { params: { trustor, assetCode: code, assetIssuer: issuer },
        warning: "Blocked on issuer: no sender/recipient action can substitute.",
        idempotencyKey: idem(["authorize", trustor, code, issuer]) }));
    steps.push(paymentStep(source, input, amountStr, "Pay after authorization confirms"));
  }

  // --- Memo required missing: corrected payment from user-supplied data ---
  if (codes.has("memo_required_missing")) {
    if (opts.correctedMemo || opts.muxedDestination) {
      steps.push(step("memo_correction", "sender", source, "Corrected payment with memo/muxed id",
        opts.muxedDestination ? `Pay to muxed destination ${opts.muxedDestination} (embedded id replaces memo).` : `Pay with memo "${opts.correctedMemo}" exactly as issued by the receiver.`,
        { params: { destination: opts.muxedDestination || dest, memo: opts.correctedMemo || "", amount: amountStr, assetCode: code, assetIssuer: issuer },
          idempotencyKey: idem(["memo-fix", dest, opts.correctedMemo || opts.muxedDestination, amountStr]) }));
    } else {
      blockers.push("Destination requires a memo (SEP-29) but no corrected memo/muxed address was supplied. The engine cannot invent the receiver's memo; supply correctedMemo or muxedDestination.");
    }
  }

  // --- Look-alike issuer / code casing: replace with known asset ---
  // Registry lookup is case-insensitive (a lowercase "usdc" look-alike must
  // repair to the exact "USDC" code + known issuer, not keep the casing).
  if (codes.has("lookalike_issuer") || codes.has("asset_code_casing")) {
    const known = lookupKnownIssuer(opts.registry || KNOWN_ISSUERS, code);
    if (!known) blockers.push(`Look-alike flagged for ${code} but no known issuer is registered; confirm the issuer out-of-band.`);
    else {
    steps.push(step("replace_issuer", "sender", source, `Replace look-alike with known ${known.name} issuer`,
      `Before: ${code}:${issuer} (not ${known.name}). After: ${known.code}:${known.issuer}. Requires sender to hold the known asset and recipient to trust it; re-check the corrected payment before signing.`,
      { params: { destination: dest, amount: amountStr, assetCode: known.code, assetIssuer: known.issuer, beforeIssuer: issuer, afterIssuer: known.issuer, memo: input.memo || "" },
        warning: "If the look-alike was intentional, confirm the issuer out-of-band instead of replacing it.",
        idempotencyKey: idem(["replace-issuer", dest, known.code, known.issuer, amountStr]) }));
    }
  }

  // --- Look-alike native: issued "XLM" -> native XLM (no issuer) ---
  if (codes.has("lookalike_native")) {
    steps.push(step("replace_issuer", "sender", source, "Replace issued XLM look-alike with native XLM",
      `Before: ${code}:${issuer} (an issued asset, not native XLM). After: native XLM (no issuer, no trustline needed). Requires sender to hold native XLM above its reserve; re-check the corrected payment before signing.`,
      { params: { destination: dest, amount: amountStr, assetCode: "XLM", assetIssuer: "", beforeIssuer: issuer, afterIssuer: "", memo: input.memo || "" },
        warning: "If the issued asset was intentional, confirm it with the receiver out-of-band instead of replacing it.",
        idempotencyKey: idem(["replace-lookalike-native", dest, amountStr]) }));
  }

  // --- Exact duplicate row in batch: no transaction fixes a double pay ---
  if (codes.has("duplicate_payment")) {
    blockers.push("Exact duplicate of an earlier batch row (duplicate_payment): remove this row or change its memo/amount if two identical payments are intended. No repair transaction exists; sending both pays the receiver twice.");
  }

  // --- Sender underfunded / fee ---
  if (codes.has("sender_fee_underfunded") && !codes.has("op_underfunded")) {
    steps.push(step("fee_bump", "sponsor", sponsor, "Fee-bump sponsored by third party",
      `Sponsor ${sponsor || "(set sponsor)"} pays the network fee via fee-bump; sender balance/reserve untouched. Order matters: sender signs the inner payment XDR first, then sponsor wraps the signed inner transaction (wrapFeeBump) and signs the wrapper.`,
      { params: { innerDestination: dest, amount: amountStr, assetCode: code, assetIssuer: issuer, memo: input.memo || "" },
        idempotencyKey: idem(["fee-bump", source, dest, amountStr]) }));
  }
  if (codes.has("op_underfunded") || codes.has("op_src_no_trust") || codes.has("source_not_found")) {
    blockers.push("Sender cannot fund this payment (balance/trustline). The engine cannot create funds: top up the sender with the exact asset (and XLM for fee/reserve), then re-check.");
    steps.push(step("top_up_sender", "sender", source, "Top up sender (instruction, no XDR)",
      "Fund the sender account with the payment asset plus XLM headroom above its minimum reserve, then re-run gatecheck. No repair transaction is generated for funds that do not exist.",
      { params: {} }));
  }
  if (codes.has("muxed_plus_memo")) {
    blockers.push("Both muxed id and memo are set; confirm with the receiver which identifier they reconcile on before sending.");
  }

  const signerRoles = new Set(steps.map((s) => s.signerRole));
  let status;
  if (blockers.length && !steps.some((s) => s.kind !== "top_up_sender")) status = "WILL_FAIL_NO_REPAIR";
  else if ([...signerRoles].some((r) => r.includes("issuer"))) status = "BLOCKED_ON_ISSUER";
  else if ([...signerRoles].some((r) => r.includes("recipient"))) status = "BLOCKED_ON_RECIPIENT";
  else if (steps.length) status = "GO_AFTER_REPAIR";
  else status = blockers.length ? "WILL_FAIL_NO_REPAIR" : "GO";
  return done(status,
    status === "GO_AFTER_REPAIR" ? "GO only after every repair step is confirmed on-chain and re-check passes."
    : status.startsWith("BLOCKED") ? "Conditional: blocked on the named signer; not GO until their step confirms and re-check passes."
    : "See blockers.");
}

function paymentStep(source, input, amount, title, exclusiveGroup = null) {
  return step("payment", "sender", source, title,
    `Pay ${amount} ${input.assetCode || "XLM"} to ${input.destination} after prerequisites confirm.`,
    { params: { destination: input.destination, amount: String(amount), assetCode: input.assetCode || "XLM", assetIssuer: input.assetIssuer || "", memo: input.memo || "" },
      prerequisites: ["all prior repair steps confirmed on-chain", "re-check returns GO"],
      exclusiveGroup,
      idempotencyKey: idem(["pay", source, input.destination, input.assetCode, input.assetIssuer, String(amount), input.memo || ""]) });
}
function changeTrustStep(destBase, code, issuer, limit, title, baseReserve = 0.5) {
  return step("change_trust", "recipient", destBase, title,
    `Recipient signs changeTrust for ${code}:${issuer} with limit ${limit}. Sender cannot open a trustline for someone else; sender may sponsor reserve/fee.`,
    { reserveLockedXlm: baseReserve == null ? null : Number(baseReserve).toFixed(7), params: { assetCode: code, assetIssuer: issuer, limit: String(limit) },
      idempotencyKey: idem(["change-trust", destBase, code, issuer]) });
}
function claimableStep(source, destBase, code, issuer, amount, windowDays, baseReserve, alternative = false, windowSeconds = null) {
  return step("claimable_fallback", "sender", source,
    alternative ? "Alternative: claimable balance fallback (sender-only)" : "Claimable balance fallback (sender-only)",
    `Sender creates a claimable balance of ${amount} ${code} for ${destBase}: recipient may claim for ${windowDays} days (after opening a trustline); after that only the sender may reclaim. Reserve locked: ${baseReserve == null ? "unverified (base reserve unreadable)" : (2 * baseReserve).toFixed(7) + " XLM"} until claimed/reclaimed. No design gives the recipient an eternal right and the sender an exclusive reclaim right — the window is the explicit tradeoff.`,
    { reserveLockedXlm: baseReserve == null ? null : (2 * baseReserve).toFixed(7),
      params: { destination: destBase, amount: String(amount), assetCode: code, assetIssuer: issuer, windowDays, windowSeconds },
      warning: "Claimable balances are public on-chain; memo per row does not carry into a claimable balance." +
        (alternative ? " EXCLUSIVE alternative: sign this INSTEAD of the payment step, never in addition to it (signing both pays twice)." : ""),
      execution: alternative ? "alternative" : "primary",
      exclusiveGroup: alternative ? "payment-delivery" : null,
      idempotencyKey: idem(["claimable", source, destBase, code, issuer, String(amount)]) });
}
function claimStep(destBase) {
  return step("claim_balance", "recipient", destBase, "Recipient claims the balance",
    "After the trustline exists, recipient signs claimClaimableBalance with the balance id from the confirmed create transaction.",
    { params: {}, prerequisites: ["claimable balance created", "recipient trustline open"] });
}

// --- Ranked repair options -------------------------------------------------
// Every complete way to deliver the payment is scored on the same
// transparent weights so the recommendation is auditable, not a black
// box: score = 100 - 12*externalSignerRoles - 4*steps
// - 6*reserveLockedXlm (10 when the reserve is unknown) - riskScore
// - transactionCount. Higher is better. riskScore adds deterministic
// penalties for step warnings (+5 each), conditional split tranches
// (+40: later tranches only succeed after the recipient's balance
// drops, so a split is never a certain delivery), a claimable
// balance's public/window tradeoff (+20), issuer (+20) / recipient
// (+10) / sponsor (+8) dependency, unknown reserve (+10), and the
// exclusivity hazard of an alternative (+5: signing it in addition
// to the primary delivery pays twice).
const STEP_LABELS = {
  create_account: "create destination account",
  sponsored_create_trustline: "sponsored create account + trustline",
  change_trust: "recipient opens trustline",
  payment: "pay",
  claimable_fallback: "claimable balance fallback",
  claim_balance: "recipient claims balance",
  raise_limit: "recipient raises trustline limit",
  issuer_authorize: "issuer authorizes trustline",
  memo_correction: "corrected payment with memo/muxed id",
  replace_issuer: "replace look-alike asset",
  fee_bump: "fee-bump by sponsor",
  top_up_sender: "top up sender",
};
const EXTERNAL_ROLES = ["recipient", "issuer", "sponsor"];
// Primary steps an alternative delivery bypasses rather than needs:
// a claimable balance is created before (and without) the recipient's
// trustline, and split tranches exist precisely to avoid raising the
// limit. Other primary delivery steps are likewise excluded from an
// alternative option — including them would deliver the payment twice.
const ALTERNATIVE_BYPASSES = {
  claimable_fallback: ["change_trust"],
  split_payment: ["raise_limit"],
};
const DELIVERY_KINDS = new Set(["payment", "memo_correction",
  "replace_issuer", "split_payment", "claimable_fallback"]);
function stepLabel(s) {
  if (s.kind === "split_payment")
    return `split payment into ${(s.params.tranches || []).length || 1} tranches`;
  return STEP_LABELS[s.kind] || s.kind.replaceAll("_", " ");
}
function fmtXlm(n) { return n === null ? "unknown" : n.toFixed(7); }
function reserveText(n) {
  return n === null ? "reserve locked unknown (base reserve unreadable)"
    : n === 0 ? "no reserve locked" : `${fmtXlm(n)} XLM reserve locked`;
}
function makeOption(id, kind, title, steps) {
  const signerRoles = [...new Set(steps.map((s) => s.signerRole))];
  const externalRoles = EXTERNAL_ROLES.filter((r) =>
    steps.some((s) => s.signerRole.split("+").includes(r)));
  const txCount = steps.reduce((n, s) => n + (s.kind === "top_up_sender" ? 0
    : s.kind === "split_payment" ? (s.params.tranches || []).length || 1 : 1), 0);
  const estimatedFeeStroops = txCount * 100;
  const reserveLockedXlm = steps.some((s) => s.reserveLockedXlm == null ||
      Number.isNaN(Number(s.reserveLockedXlm))) ? null
    : Math.round(steps.reduce((n, s) => n + Number(s.reserveLockedXlm), 0) * 1e7) / 1e7;

  let riskScore = 0;
  const riskReasons = [];
  const addRisk = (points, reason) => {
    riskScore += points; riskReasons.push(`${reason} (+${points} risk)`);
  };
  for (const s of steps) if (s.warning)
    addRisk(5, `warning on ${s.kind}: ${s.warning}`);
  if (steps.some((s) => s.kind === "split_payment"))
    addRisk(40, "conditional split tranches: each later tranche only succeeds after the recipient's balance drops or the limit is raised");
  const claimable = steps.find((s) => s.kind === "claimable_fallback");
  if (claimable)
    addRisk(20, `claimable window/public tradeoff: the balance is public on-chain and the recipient must claim within ${claimable.params.windowSeconds ? claimable.params.windowSeconds + " seconds" : (claimable.params.windowDays || 30) + " days"} before only the sender may reclaim`);
  if (externalRoles.includes("issuer"))
    addRisk(20, "issuer dependency: blocked until the issuer signs");
  if (externalRoles.includes("recipient"))
    addRisk(10, "recipient dependency: blocked until the recipient signs");
  if (externalRoles.includes("sponsor"))
    addRisk(8, "sponsor dependency: a sponsor must sign and/or lock reserve");
  if (reserveLockedXlm === null)
    addRisk(10, "reserve locked is unknown because the base reserve could not be read");
  if (kind === "alternative")
    addRisk(5, "alternative exclusivity: must be signed instead of the primary delivery step, never in addition to it");

  const externalPenalty = externalRoles.length * 12;
  const stepPenalty = steps.length * 4;
  const reservePenalty = reserveLockedXlm === null ? 10 : reserveLockedXlm * 6;
  const score = Math.round((100 - externalPenalty - stepPenalty -
    reservePenalty - riskScore - txCount) * 100) / 100;
  const reasons = [
    steps.length === 0 ? "no signers needed"
      : externalRoles.length
        ? `needs ${externalRoles.length} external signer role(s): ${externalRoles.join(", ")}`
        : "sender-only: no external signer needed",
    steps.length === 0 ? "0 steps: payment is already ready"
      : `${steps.length} step(s): ${steps.map((s) => s.kind).join(", ")}`,
    `estimated fee ${estimatedFeeStroops} stroops (${txCount} transaction(s) at 100 stroops each${steps.some((s) => s.kind === "split_payment") ? ", split counted per tranche" : ""}${steps.some((s) => s.kind === "top_up_sender") ? ", top_up_sender is an instruction at 0" : ""})`,
    reserveText(reserveLockedXlm),
    ...riskReasons,
    `score = 100 - ${externalPenalty} (external signers) - ${stepPenalty} (steps) - ${Math.round(reservePenalty * 100) / 100} (reserve) - ${riskScore} (risk) - ${txCount} (transactions) = ${score}`,
  ];
  return {
    id, kind, title,
    stepIds: steps.map((s) => s.id),
    stepCount: steps.length,
    signerRoles,
    externalSigners: externalRoles.length,
    estimatedFeeStroops,
    reserveLockedXlm,
    riskScore, score,
    rank: null, recommended: false,
    reasons,
  };
}
function rankRepairOptions(status, steps, blockers) {
  // A plan with blockers cannot complete the payment by any option,
  // and a plan with no steps offers nothing to rank: no recommendation
  // is safer than recommending an incomplete repair. GO is the one
  // exception — "do nothing" is itself the ranked option.
  if (status !== "GO" && (blockers.length || !steps.length))
    return { rankedOptions: [], recommendation: null };
  const options = status === "GO"
    ? [makeOption("no-repair", "no_repair", "No repair needed", [])]
    : [];
  if (status !== "GO") {
    const primary = steps.filter((s) => s.execution !== "alternative");
    if (primary.length) options.push(makeOption("primary", "primary",
      `Primary: ${primary.map(stepLabel).join(", then ")}`, primary));
    for (const alt of steps.filter((s) => s.execution === "alternative")) {
      const bypassed = new Set(ALTERNATIVE_BYPASSES[alt.kind] || []);
      const optionSteps = steps.filter((s) => s === alt ||
        (s.execution !== "alternative" &&
          !(alt.exclusiveGroup && s.exclusiveGroup === alt.exclusiveGroup) &&
          !bypassed.has(s.kind) && !DELIVERY_KINDS.has(s.kind)));
      options.push(makeOption(`alternative-${alt.id}`, "alternative",
        `Alternative: ${optionSteps.map(stepLabel).join(", then ")}`, optionSteps));
    }
  }
  if (!options.length) return { rankedOptions: [], recommendation: null };
  const kindOrder = { primary: 0, alternative: 1, no_repair: 2 };
  options.sort((a, b) => b.score - a.score || a.riskScore - b.riskScore ||
    a.externalSigners - b.externalSigners || a.stepCount - b.stepCount ||
    (a.reserveLockedXlm ?? Infinity) - (b.reserveLockedXlm ?? Infinity) ||
    kindOrder[a.kind] - kindOrder[b.kind] || a.id.localeCompare(b.id));
  options.forEach((o, i) => {
    o.rank = i + 1;
    o.recommended = i === 0;
    if (options.length > 1) o.reasons.push(i === 0
      ? `ranked first of ${options.length}: highest score (${o.score}) under the stated weights`
      : `ranked ${i + 1} of ${options.length}: score ${o.score} vs ${options[0].score} for the recommended option`);
  });
  const rec = options[0];
  const runner = options[1] || null;
  const recSteps = steps.filter((s) => rec.stepIds.includes(s.id));
  const externalList = EXTERNAL_ROLES.filter((r) =>
    recSteps.some((s) => s.signerRole.split("+").includes(r)));
  const why = `${rec.title} ranks first with score ${rec.score} (risk ${rec.riskScore}): ` +
    `${rec.externalSigners} external signer role(s)${externalList.length ? ` (${externalList.join(", ")})` : ""}, ` +
    `${rec.stepCount} step(s), ${reserveText(rec.reserveLockedXlm)}, estimated fee ${rec.estimatedFeeStroops} stroops` +
    (runner ? `; the next option, "${runner.title}", scores ${runner.score} (risk ${runner.riskScore}) with ` +
      `${runner.externalSigners} external signer role(s), ${runner.stepCount} step(s), ` +
      `${reserveText(runner.reserveLockedXlm)}, estimated fee ${runner.estimatedFeeStroops} stroops.` : ".");
  const cautions = [];
  if (rec.kind === "no_repair")
    cautions.push("Re-check before sending if ledger state may have changed; this assumes the verdict is still fresh.");
  else {
    if (externalList.length)
      cautions.push(`Blocked until the ${externalList.join(" and ")} signer step(s) confirm on-chain.`);
    if (recSteps.some((s) => s.kind === "claimable_fallback"))
      cautions.push("The claimable balance is public and time-windowed: the recipient must open a trustline and claim before the window closes, after which only the sender may reclaim.");
    if (recSteps.some((s) => s.kind === "split_payment"))
      cautions.push("Tranches after the first are conditional on the recipient's balance dropping between tranches; delivery of the full amount is not certain.");
    if (options.length > 1)
      cautions.push(rec.kind === "alternative"
        ? "Explicitly choose this alternative instead of the primary delivery step and never sign both (that pays twice); bulk XDR issuance withholds alternative material by default."
        : "Sign only this option's steps; do not also sign an exclusive alternative (that pays twice).");
    cautions.push("Not GO until every step in this option confirms on-chain and a re-check passes.");
  }
  return {
    rankedOptions: options,
    recommendation: { optionId: rec.id, title: rec.title, why,
      caution: cautions.join(" ") },
  };
}

function finish(result, status, steps, blockers, note, extra = {}) {
  // Idempotency: identical steps (same key) collapse to one.
  const seen = new Set(); const deduped = [];
  for (const s of steps) {
    if (s.idempotencyKey && seen.has(s.idempotencyKey)) continue;
    if (s.idempotencyKey) seen.add(s.idempotencyKey);
    deduped.push(s);
  }
  const alternatives = deduped.filter((s) => s.execution === "alternative");
  const { rankedOptions, recommendation } =
    rankRepairOptions(status, deduped, blockers);
  return {
    status, // GO | GO_AFTER_REPAIR | BLOCKED_ON_RECIPIENT | BLOCKED_ON_ISSUER | WILL_FAIL_NO_REPAIR
    verdictStatus: result.status,
    input: result.input,
    steps: deduped, blockers, note,
    // Alternative delivery steps, modelled exclusive: they remain in
    // `steps` for display/back-compat, but signing material is issued
    // for the primary path only unless the operator explicitly
    // chooses an alternative instead (never in addition).
    alternatives,
    ...(alternatives.length ? { executionNote:
      "Exclusive alternatives present: sign either the primary payment step or ONE alternative delivery step, never both — signing both pays the recipient twice. Bulk XDR issuance withholds alternative material by default." } : {}),
    signerSummary: summarizeSigners(deduped),
    verdictCheckedAt: result.checkedAt || null,
    verdictLedgerSequence: result.provenance ? result.provenance.ledgerSequence : null,
    ...extra,
    // Ranked complete delivery options (primary + each exclusive
    // alternative, or no_repair on GO) and the recommendation among
    // them; empty/null when blockers mean no option can complete.
    rankedOptions, recommendation,
    createdAt: new Date().toISOString(),
  };
}
export function summarizeSigners(steps) {
  const out = {};
  for (const s of steps) out[s.signerRole] = (out[s.signerRole] || 0) + 1;
  return out;
}

// Batch: dedupe identical repair steps across rows, group by signer.
export function buildBatchRepairPlan(results, opts = {}) {
  const plans = results.map((r) => buildRepairPlan(r, opts));
  const byKey = new Map(); const grouped = {}; const alternativeSteps = [];
  let dedupedCount = 0;
  for (const p of plans) for (const s of p.steps) {
    // Alternative delivery steps are not grouped as signing material:
    // grouping them beside the primary payment invites signing both.
    if (s.execution === "alternative") { alternativeSteps.push(s); continue; }
    if (s.idempotencyKey && byKey.has(s.idempotencyKey)) { dedupedCount++; continue; }
    if (s.idempotencyKey) byKey.set(s.idempotencyKey, s);
    (grouped[s.signerRole] ||= []).push(s);
  }
  const counts = {};
  for (const p of plans) counts[p.status] = (counts[p.status] || 0) + 1;
  return { plans, groupedBySigner: grouped, alternativeSteps,
    dedupedSteps: dedupedCount, counts,
    summary: `${plans.length} rows: ${Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(", ")}; ${byKey.size} unique primary repair steps (${dedupedCount} duplicates removed)` +
      (alternativeSteps.length
        ? `; ${alternativeSteps.length} exclusive alternative step(s) withheld from signing groups (sign instead of, never in addition to, the primary payment)` : "") };
}

export async function repairReceipt(plan, network) {
  const body = { v: 1, network, createdAt: plan.createdAt, status: plan.status, verdictStatus: plan.verdictStatus,
    payment: plan.input, steps: plan.steps.map((s) => ({ kind: s.kind, signerRole: s.signerRole, signer: s.signer, idempotencyKey: s.idempotencyKey, params: s.params,
      execution: s.execution || "primary", exclusiveGroup: s.exclusiveGroup || null })),
    ...(plan.repairOptions && Object.keys(plan.repairOptions).length
      ? { repairOptions: plan.repairOptions } : {}),
    // Ranked options + recommendation are digest-bound (summary
    // fields, not the full reasons) so the recommendation shown with
    // the plan cannot be swapped after the fact. Absent only on
    // plans built before ranking existed, keeping their receipts
    // byte-identical; every plan finish() builds now carries them.
    ...(Array.isArray(plan.rankedOptions)
      ? { rankedOptions: plan.rankedOptions.map((o) => ({
          id: o.id, kind: o.kind, title: o.title, stepIds: o.stepIds,
          stepCount: o.stepCount, signerRoles: o.signerRoles,
          externalSigners: o.externalSigners,
          estimatedFeeStroops: o.estimatedFeeStroops,
          reserveLockedXlm: o.reserveLockedXlm,
          riskScore: o.riskScore, score: o.score, rank: o.rank,
          recommended: o.recommended })) } : {}),
    ...(plan.recommendation ? { recommendation: plan.recommendation } : {}),
    // Advisory options are digest-bound when present, so a quote
    // shown with the plan cannot be swapped after the fact; absent
    // (not empty) when none, keeping old receipts byte-identical.
    ...(plan.advisoryOptions?.length
      ? { advisoryOptions: plan.advisoryOptions } : {}) };
  return { ...body, digest: await sha256Hex(canonicalJson(body)) };
}

export function repairManifestCsv(batch) {
  const lines = ["row,status,step,kind,signer_role,signer,reserve_locked_xlm,idempotency_key,title,execution,exclusive_group"];
  batch.plans.forEach((p, i) => {
    if (!p.steps.length) lines.push([i + 1, p.status, "", "", "", "", "", "", p.blockers.join(" "), "", ""].map((v) => csvEscape(v)).join(","));
    p.steps.forEach((s, j) => lines.push([i + 1, p.status, j + 1, s.kind, s.signerRole, s.signer || "", s.reserveLockedXlm, s.idempotencyKey || "", s.title,
      s.execution || "primary", s.exclusiveGroup || ""].map((v) => csvEscape(v)).join(",")));
  });
  return lines.join("\n");
}

// Revalidating repair entry point (P0): re-runs gatecheck against the
// provider immediately before planning, so the plan is built on fresh
// ledger state, not on a verdict that may be minutes/hours old. The
// returned plan records both verdicts; if the fresh verdict is GO the
// plan is GO with no steps (the original problem no longer exists).
export async function buildRepairPlanFresh(resultOrInput, client, opts = {}) {
  const input = resultOrInput && resultOrInput.input ? resultOrInput.input : resultOrInput;
  const previousStatus = resultOrInput && resultOrInput.status ? resultOrInput.status : null;
  const fresh = await gatecheckOne(input, client, { includeContext: true, registry: opts.registry });
  const plan = buildRepairPlan(fresh, opts);
  plan.revalidation = {
    revalidated: true,
    previousStatus,
    freshStatus: fresh.status,
    ledgerSequence: fresh.provenance ? fresh.provenance.ledgerSequence : null,
    freshness: fresh.provenance ? fresh.provenance.freshness : null,
    checkedAt: fresh.checkedAt,
  };
  plan.freshResult = fresh;
  return plan;
}
