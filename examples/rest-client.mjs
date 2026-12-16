// REST client example: node cli.mjs rest 8787, then node examples/rest-client.mjs
const base = process.env.GATECHECK_REST || "http://127.0.0.1:8787";
const post = async (path, body) => (await fetch(base + path, { method: "POST",
  headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json();
console.log(await post("/v1/asset", { assetCode: "USDC",
  assetIssuer: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN" }));
console.log(await post("/v1/failure-classify", { code: "op_no_trust" }));
