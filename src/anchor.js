// Receipt Anchor (Soroban) — optional on-chain binding for verdict
// receipt digests. The contract (contracts/receipt-anchor) stores only
// the 32-byte SHA-256 digest, a verdict code, the anchoring address and
// the first-anchor ledger/timestamp. No payment details go on-chain.
//
// Honesty rules, same as the rest of the product:
// - Anchoring proves the digest existed no later than the anchor ledger.
//   It does NOT prove the verdict was correct and is not a guarantee.
// - Verification is fail-closed: any RPC/SDK/parse failure, a missing
//   record, or insufficient evidence returns UNKNOWN — never a guess.
// - This module never signs. It builds an UNSIGNED anchor transaction
//   for the caller's own wallet, and reads via simulation only.
// - Dependency-free: the caller injects @stellar/stellar-sdk (opts.sdk)
//   or a prebuilt rpc.Server (opts.rpcServer), mirroring provider.js.

export const VERDICT_CODES = { GO: 0, RISKY: 1, WILL_FAIL: 2, ERROR: 3 };
export const VERDICT_BY_CODE = ["GO", "RISKY", "WILL_FAIL", "ERROR"];

export function verdictCode(status) {
  return Object.prototype.hasOwnProperty.call(VERDICT_CODES, status)
    ? VERDICT_CODES[status]
    : null;
}

export function isReceiptDigest(digest) {
  return typeof digest === "string" && /^[0-9a-f]{64}$/.test(digest);
}

function unknown(reason, extra = {}) {
  return { state: "UNKNOWN", reason, safetyLabel: null, ...extra };
}

function resolveServer(opts) {
  if (opts.rpcServer) return opts.rpcServer;
  if (opts.sdk && opts.sdk.rpc && opts.sdk.rpc.Server && opts.rpcUrl)
    return new opts.sdk.rpc.Server(opts.rpcUrl);
  return null;
}

// Build an unsigned `anchor(anchorer, digest, verdict)` invocation XDR
// for the anchorer's wallet to review and sign. Simulation/assembly is
// done against the injected RPC server; on any failure this throws a
// typed error rather than returning a half-built transaction.
export async function buildAnchorXdr(opts = {}) {
  const { sdk, contractId, anchorer, digest, status, networkPassphrase } = opts;
  if (!sdk) throw new Error("buildAnchorXdr requires injected opts.sdk (@stellar/stellar-sdk)");
  if (!contractId || !/^C[A-Z2-7]{55}$/.test(contractId))
    throw new Error("buildAnchorXdr requires a valid contractId (C...)");
  if (!anchorer || !/^G[A-Z2-7]{55}$/.test(anchorer))
    throw new Error("buildAnchorXdr requires a valid anchorer account (G...)");
  if (!isReceiptDigest(digest))
    throw new Error("buildAnchorXdr requires a 64-hex receipt digest");
  const code = verdictCode(status);
  if (code === null) throw new Error(`unknown verdict status: ${status}`);
  if (!networkPassphrase) throw new Error("buildAnchorXdr requires networkPassphrase");
  const server = resolveServer(opts);
  if (!server) throw new Error("buildAnchorXdr requires opts.rpcServer or opts.rpcUrl");

  const account = await server.getAccount(anchorer);
  const contract = new sdk.Contract(contractId);
  const tx = new sdk.TransactionBuilder(account, {
    fee: sdk.BASE_FEE,
    networkPassphrase,
  })
    .addOperation(
      contract.call(
        "anchor",
        sdk.Address.fromString(anchorer).toScVal(),
        sdk.xdr.ScVal.scvBytes(Buffer.from(digest, "hex")),
        sdk.xdr.ScVal.scvU32(code),
      ),
    )
    .setTimeout(300)
    .build();
  const prepared = await server.prepareTransaction(tx);
  return {
    unsignedXdr: prepared.toXDR(),
    contractId,
    digest,
    verdict: status,
    verdictCode: code,
    note: "Unsigned. Review and sign in your own wallet; anchoring proves existence by the anchor ledger, not verdict correctness.",
  };
}

// Read-only verification via simulation of `get(digest)`.
// Returns ANCHORED with the record, NOT_ANCHORED when the contract
// definitively returns None, or UNKNOWN on any insufficient evidence.
export async function verifyAnchor(opts = {}) {
  const { sdk, contractId, digest, networkPassphrase, sourceAccount } = opts;
  if (!isReceiptDigest(digest)) return unknown("invalid_digest");
  if (!contractId || !/^C[A-Z2-7]{55}$/.test(contractId))
    return unknown("invalid_contract_id");
  if (!sdk) return unknown("sdk_not_injected");
  if (!networkPassphrase) return unknown("network_passphrase_missing");
  const server = resolveServer(opts);
  if (!server) return unknown("rpc_server_missing");
  // Simulation needs a real source account; it is never charged or
  // signed. Without one we cannot simulate honestly.
  if (!sourceAccount || !/^G[A-Z2-7]{55}$/.test(sourceAccount))
    return unknown("source_account_required_for_simulation");
  try {
    const account = await server.getAccount(sourceAccount);
    const contract = new sdk.Contract(contractId);
    const tx = new sdk.TransactionBuilder(account, {
      fee: sdk.BASE_FEE,
      networkPassphrase,
    })
      .addOperation(
        contract.call("get", sdk.xdr.ScVal.scvBytes(Buffer.from(digest, "hex"))),
      )
      .setTimeout(60)
      .build();
    const sim = await server.simulateTransaction(tx);
    if (sdk.rpc.Api.isSimulationError(sim))
      return unknown("simulation_error", { detail: String(sim.error || "").slice(0, 200) });
    if (!sim.result || !sim.result.retval) return unknown("simulation_no_retval");
    const value = sdk.scValToNative(sim.result.retval);
    if (value === null || value === undefined)
      return { state: "NOT_ANCHORED", digest, contractId, safetyLabel: null,
        note: "Contract returned None: this digest was never anchored here. Absence proves nothing about the receipt." };
    const verdict = VERDICT_BY_CODE[Number(value.verdict)] || null;
    if (!value.anchorer || verdict === null) return unknown("malformed_record");
    return {
      state: "ANCHORED",
      digest,
      contractId,
      anchorer: String(value.anchorer),
      verdict,
      verdictCode: Number(value.verdict),
      ledger: Number(value.ledger),
      timestamp: Number(value.timestamp),
      anchoredAt: new Date(Number(value.timestamp) * 1000).toISOString(),
      safetyLabel: null,
      note: "Anchored digest existed no later than this ledger. This does not prove the verdict was correct.",
    };
  } catch (e) {
    return unknown("rpc_failure", { detail: String(e && e.message || e).slice(0, 200) });
  }
}
