# CLI / CI-CD examples

Gate a payout file before it reaches your signer. The CLI exits `1` if
any row is `WILL FAIL`, so any CI system can enforce it:

```bash
node cli.mjs batch sample-payments.csv --json          # machine-readable verdicts
node cli.mjs batch sample-payments.csv --repair --manifest repair.csv  # sample rows are GO; use your disbursement CSV for a real gate
DEST=GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH
SENDER=YOUR_SENDER_G_ADDRESS
node cli.mjs check "$DEST" 25 USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN --from "$SENDER" --repair --xdr
node cli.mjs simulate-savings --monthly-volume 10000 --payments 500 \
  --failure-rate 0.05 --cost-per-failure 12 --prevention 0.9
```

CSV columns: `destination,asset_code,asset_issuer,amount,memo,source`
(see `sample-payments.csv` in the repo root).

- `preflight-gate.example.yml` — GitHub Actions **example file**. It is
  not an active workflow in this repo; copy it into your own repo's
  `.github/workflows/` to activate, then adjust the CSV path.
- Generic CI: run the batch command as a step; a non-zero exit blocks
  the pipeline. Upload the JSON report as a build artifact so operators
  can see finding codes + provenance per row.
- Notes: checks call Horizon (keyless). Large unique batches take
  minutes at public Horizon rates — dedupe helps real disbursement
  files. `ERROR` rows (network/429) also fail the gate: retry the job,
  never override ERROR into a send. Re-run pre-flight immediately before
  signing if the payout is released later than the CI check.
