import { HorizonClient, preflightOne, preflightBatch, parseCsv, summarize, sep7PayLink, KNOWN_ISSUERS } from "./src/core.js";

const $ = (id) => document.getElementById(id);
let lastResults = [];

function esc(s) { return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }

function render(results) {
  lastResults = results;
  const s = summarize(results);
  $("summary").textContent = `— ${s.total} checked · ${s.GO} GO · ${s.RISKY} RISKY · ${s.WILL_FAIL} WILL FAIL · ${s.ERROR} ERROR`;
  $("results").innerHTML = results.map((r) => `
    <article class="verdict ${r.status}">
      <div><span class="badge">${r.status.replace("_", " ")}</span>
        ${esc(r.input.amount)} ${esc(r.input.assetCode)} → <span class="mono">${esc(r.input.destination)}</span></div>
      ${r.findings.map((f) => `<div class="finding">[${esc(f.severity)}] <strong>${esc(f.code)}</strong>: ${esc(f.message)}
        <div class="fix">Fix: ${esc(f.fix)}<br><span class="sub">Source: ${esc(f.source)} · ${esc(f.checkedAt)}</span></div></div>`).join("")}
      ${r.status === "GO" ? `<div class="mono">SEP-7: ${esc(sep7PayLink(r.input))}</div>
        <button class="ghost xdr" data-i="${results.indexOf(r)}">Build unsigned XDR</button><div class="mono xdrOut"></div>` : ""}
    </article>`).join("");
  $("resultsCard").hidden = false;
  document.querySelectorAll(".xdr").forEach((btn) => btn.addEventListener("click", async () => {
    const out = btn.nextElementSibling;
    out.textContent = "Building…";
    try { out.textContent = await buildUnsignedXdr(lastResults[Number(btn.dataset.i)].input, $("network").value); }
    catch (e) { out.textContent = `XDR build unavailable in browser (${e.message}); use the SEP-7 link above or the CLI.`; }
  }));
}

async function buildUnsignedXdr(input, network) {
  const SDK = await import("https://cdn.jsdelivr.net/npm/@stellar/stellar-sdk@17.5.0/+esm");
  const server = new SDK.Horizon.Server(network === "testnet" ? "https://horizon-testnet.stellar.org" : "https://horizon.stellar.org");
  // Source is a placeholder read-only account; the signer replaces it in their wallet.
  const source = await server.loadAccount("GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF");
  const asset = input.assetCode === "XLM" ? SDK.Asset.native() : new SDK.Asset(input.assetCode, input.assetIssuer);
  let tx = new SDK.TransactionBuilder(source, {
    fee: SDK.BASE_FEE,
    networkPassphrase: network === "testnet" ? SDK.Networks.TESTNET : SDK.Networks.PUBLIC,
  }).addOperation(SDK.Operation.payment({ destination: input.destination, asset, amount: String(input.amount) }));
  if (input.memo) tx = tx.addMemo(SDK.Memo.text(input.memo));
  return tx.setTimeout(300).build().toXDR();
}

$("single").addEventListener("submit", async (e) => {
  e.preventDefault();
  const input = { destination: $("dest").value, amount: $("amount").value, assetCode: $("code").value || "XLM", assetIssuer: $("issuer").value, memo: $("memo").value };
  render([await preflightOne(input, new HorizonClient($("network").value))]);
});

$("demoBtn").addEventListener("click", async () => {
  const usdc = KNOWN_ISSUERS.USDC.issuer;
  const holder = "GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH";
  const rows = [
    { destination: holder, amount: "25", assetCode: "USDC", assetIssuer: usdc, memo: "" },
    { destination: holder, amount: "25", assetCode: "USDC", assetIssuer: "GAVU7F5JQFKGWNJXAEML466TBS6J6APVWRWOVN5KWOTPBPMRFJF2NX5Y", memo: "" },
    { destination: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF", amount: "5", assetCode: "XLM", assetIssuer: "", memo: "" },
  ];
  $("network").value = "mainnet";
  render(await preflightBatch(rows, new HorizonClient("mainnet")));
});

$("csvFile").addEventListener("change", async (e) => {
  if (e.target.files[0]) $("csvText").value = await e.target.files[0].text();
});
$("batchBtn").addEventListener("click", async () => {
  const inputs = parseCsv($("csvText").value);
  if (!inputs.length) { $("progress").textContent = "No rows parsed."; return; }
  const results = await preflightBatch(inputs, new HorizonClient($("network").value), {
    onProgress: (d, t) => { $("progress").textContent = `checked ${d}/${t}`; },
  });
  $("progress").textContent = "";
  render(results);
});

function download(name, text, type) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click();
  URL.revokeObjectURL(a.href);
}
$("exportJson").addEventListener("click", () => download("preflight-report.json", JSON.stringify({ summary: summarize(lastResults), results: lastResults }, null, 2), "application/json"));
$("exportCsv").addEventListener("click", () => {
  const lines = ["destination,asset_code,asset_issuer,amount,memo,verdict,codes"];
  for (const r of lastResults) lines.push([r.input.destination, r.input.assetCode, r.input.assetIssuer, r.input.amount, r.input.memo, r.status, r.findings.map((f) => f.code).join(";")].map((x) => `"${String(x ?? "").replace(/"/g, '""')}"`).join(","));
  download("preflight-report.csv", lines.join("\n"), "text/csv");
});
