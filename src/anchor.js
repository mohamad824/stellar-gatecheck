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

// Deployed Receipt Anchor (testnet only; recorded in
// data/anchor.json, which the regression test cross-checks). There
// is NO mainnet deployment claimed: a mainnet status request without
// a host-configured contract is UNKNOWN, never silently redirected
// to the testnet contract.
export const DEFAULT_ANCHOR = Object.freeze({
  network: "testnet",
  contractId: "CDOVYVW55L2LN2CGDDLBKI2YMK34R7ASFLHDPANUGSD7PCLIFUYGG2KC",
  // Simulation source only (never charged, never signs): the
  // deployer account recorded in data/anchor.json.
  sourceAccount: "GDC7SZZBCCFMVMAX34WZE27GQFKZNSFESRTG4CFSMMK3IRBQHSZF5QKB",
  rpcUrl: "https://soroban-testnet.stellar.org",
  networkPassphrase: "Test SDF Network ; September 2015",
});
const ANCHOR_NETWORKS = {
  testnet: { rpcUrl: "https://soroban-testnet.stellar.org",
    networkPassphrase: "Test SDF Network ; September 2015" },
  mainnet: { rpcUrl: "https://mainnet.sorobanrpc.com",
    networkPassphrase: "Public Global Stellar Network ; September 2015" },
};

// Host-only anchor configuration. Contract id, RPC URL, network and
// simulation source come from the HOST environment, never from tool
// arguments (the guardian refuses those keys): a caller who could
// point verification at their own contract/RPC could fabricate an
// ANCHORED answer. Env: GATECHECK_ANCHOR_NETWORK (testnet|mainnet),
// GATECHECK_ANCHOR_CONTRACT_ID, GATECHECK_ANCHOR_RPC_URL,
// GATECHECK_ANCHOR_SOURCE_ACCOUNT. Any invalid host value fails
// closed (configured:false with a reason) instead of falling back.
export function resolveAnchorConfig(env = {}) {
  const network = String(env.GATECHECK_ANCHOR_NETWORK ||
    DEFAULT_ANCHOR.network).trim();
  if (!ANCHOR_NETWORKS[network])
    return { configured: false, network,
      reason: "anchor_network_invalid",
      detail: `GATECHECK_ANCHOR_NETWORK must be testnet|mainnet, got "${network}"` };
  const contractId = String(env.GATECHECK_ANCHOR_CONTRACT_ID ||
    (network === "testnet" ? DEFAULT_ANCHOR.contractId : "")).trim();
  if (!contractId)
    return { configured: false, network,
      reason: "anchor_not_configured_for_network",
      detail: `no Receipt Anchor contract is configured for ${network} (testnet deployment only; set GATECHECK_ANCHOR_CONTRACT_ID host-side for another deployment)` };
  if (!/^C[A-Z2-7]{55}$/.test(contractId))
    return { configured: false, network,
      reason: "anchor_contract_id_invalid",
      detail: "GATECHECK_ANCHOR_CONTRACT_ID is not a valid C... contract id" };
  const rpcUrl = String(env.GATECHECK_ANCHOR_RPC_URL ||
    ANCHOR_NETWORKS[network].rpcUrl).trim();
  if (!/^https:\/\//.test(rpcUrl) &&
      !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(rpcUrl))
    return { configured: false, network,
      reason: "anchor_rpc_url_invalid",
      detail: "GATECHECK_ANCHOR_RPC_URL must be https (http only for loopback)" };
  const sourceAccount = String(env.GATECHECK_ANCHOR_SOURCE_ACCOUNT ||
    (network === "testnet" ? DEFAULT_ANCHOR.sourceAccount : "")).trim();
  if (sourceAccount && !/^G[A-Z2-7]{55}$/.test(sourceAccount))
    return { configured: false, network,
      reason: "anchor_source_account_invalid",
      detail: "GATECHECK_ANCHOR_SOURCE_ACCOUNT is not a valid G... account" };
  return { configured: true, network, contractId, rpcUrl,
    sourceAccount: sourceAccount || null,
    networkPassphrase: ANCHOR_NETWORKS[network].networkPassphrase };
}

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

// Read-only anchor status for one receipt digest, using HOST
// configuration only (resolveAnchorConfig). This is the MCP
// receipt_anchor_status backend: it simulates `get(digest)` and
// nothing else — no anchor transaction is built, signed, or
// submitted here, and there is no automatic anchoring anywhere in
// the MCP flow. opts: { env, config, sdk, rpcServer, verifyFn }
// (sdk/rpcServer/verifyFn are host/test injection, mirroring
// verifyAnchor). Never throws; every failure is UNKNOWN.
export async function receiptAnchorStatus(digest, opts = {}) {
  const config = opts.config || resolveAnchorConfig(opts.env || {});
  const signing = "none: read-only simulation only; no anchor " +
    "transaction was built, signed, or submitted";
  if (!config.configured)
    return { state: "UNKNOWN", reason: config.reason,
      detail: config.detail || null, digest: digest ?? null,
      anchorNetwork: config.network ?? null, contractId: null,
      configured: false, safetyLabel: null, signing,
      note: "Anchor status is UNKNOWN, not NOT_ANCHORED: absence of " +
        "configuration proves nothing about the receipt." };
  const verify = opts.verifyFn || verifyAnchor;
  let result;
  try {
    result = await verify({ sdk: opts.sdk, rpcServer: opts.rpcServer,
      rpcUrl: config.rpcUrl, contractId: config.contractId, digest,
      networkPassphrase: config.networkPassphrase,
      sourceAccount: config.sourceAccount });
  } catch (e) {
    result = unknown("rpc_failure",
      { detail: String(e && e.message || e).slice(0, 200) });
  }
  if (!result || typeof result !== "object" ||
      !["ANCHORED", "NOT_ANCHORED", "UNKNOWN"].includes(result.state))
    result = unknown("malformed_anchor_result");
  return { ...result, digest: digest ?? null,
    anchorNetwork: config.network, contractId: config.contractId,
    configured: true, safetyLabel: null, signing };
}
