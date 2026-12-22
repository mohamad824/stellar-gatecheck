# Video demo script — Stellar Gatecheck (75–90 seconds)

> **SUPERSEDED shooting script — do not record from this.** Every
> "npm not published" / version statement in the script body describes
> the first cut's era and is false today: v2.1.7 was published to npm
> 2026-12-17 and the current video (below) shows v2.1.7. Kept only as
> the dated production record.
>
> Status 2026-12-21: the current uploaded demo video
> (https://youtu.be/Q1wrjvLM3ss, 104 s) shows **v2.1.7** and supersedes the
> 2026-12-17 cut (https://youtu.be/klN1d2jGaEA). The script below
> is the original v2.1.0 shooting script (first video
> https://youtu.be/SiaqKQJXb9A); statements in it about npm
> ("not published", "v2.1.0 on npm") describe that first cut.
> v2.1.7 was published to npm 2026-12-17, maintainer mzul7734.

Final shooting script for the hackathon demo video. Target runtime
**≈85 seconds** at a normal speaking pace (~150 words/minute; the
narration below is ~185 words ≈ 74 seconds of speech, leaving room
for pauses, command runtime, and transitions). Record the screen at 1080p, terminal
font large enough to read on a phone, and burn in captions — many
judges watch muted.

> Honesty rules for this video (do not cut them for time): the demo is
> **live mainnet read-only** — nothing is signed or sent. **GO is not a
> guarantee.** Adoption is **not ready**: zero pilots, npm not
> published *(superseded — npm v2.1.7 published 2026-12-17; see status
> above)*. If a number is shown on screen, it must be the number the
> command actually printed in that take.

## Before recording

```bash
git clone https://github.com/mohamad824/stellar-gatecheck
cd stellar-gatecheck
npm install
npm run demo   # rehearse once; exits 1 by design (a WILL_FAIL row is included)
```

- Pre-open two tabs: the live demo
  (https://mohamad824.github.io/stellar-gatecheck/) and a terminal in
  the clone. Pre-type nothing secret — the demo needs no keys, ever.
- Create `demo-batch.csv` in the clone root for shot 4 (the shipped
  `sample-payments.csv` is all-GO, so its repair manifest is empty;
  this file adds the look-alike row so the manifest shows real steps):

  ```csv
  destination,asset_code,asset_issuer,amount,memo,source
  GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH,USDC,GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN,25,,
  GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH,USDC,GAVU7F5JQFKGWNJXAEML466TBS6J6APVWRWOVN5KWOTPBPMRFJF2NX5Y,25,,
  ```
- `npm run demo` reads live mainnet Horizon data, so verdicts can
  differ between takes. That is fine; narrate what is on screen. If
  Horizon is unreachable during recording, say so on camera and fall
  back to `npm test` (offline) plus the evidence page — never fake a
  verdict or reuse an old screenshot as if it were live.
- Do **not** show `npm install stellar-gatecheck`: this project is not
  published to npm yet *(superseded — published 2026-12-17, now
  v2.1.7; see status above)* (see [npm-publishing.md](npm-publishing.md)).

## Shot list + narration (85 s)

| # | Time | Shot (what is on screen) | Narration (read verbatim or close) |
|---|---|---|---|
| 1 | 0:00–0:10 | Title card: "Stellar Gatecheck — the check a Stellar payment should pass before it is sent." Then the live demo page. | "Stellar payments fail at send time: no trustline, a full trustline, a missing memo, or a look-alike asset — anyone can issue a token called USDC." |
| 2 | 0:10–0:25 | Terminal: run `npm run demo`. Zoom/highlight the three verdicts as they print (known-issuer USDC, look-alike USDC, XLM). | "Gatecheck checks recipient and sender readiness before anything is signed. This live, read-only demo catches the look-alike USDC issuer as WILL FAIL — the payment would have succeeded with the wrong asset." |
| 3 | 0:25–0:40 | Same terminal output: highlight a finding's reason + fix, the provenance line (ledger sequence, checked-at, validity), and the SHA-256 receipt. | "Every verdict — GO, RISKY, or WILL FAIL — carries the exact reason, the fix, ledger provenance, and a receipt digest. And GO is not a guarantee: re-check immediately before signing." |
| 4 | 0:40–0:58 | Terminal: `node cli.mjs batch demo-batch.csv --repair --manifest repair.csv` (exits 1: one row WILL_FAIL), then show the manifest rows grouped by signer — recipient `change_trust`, sender payment / claimable fallback / replace-issuer. (If live data makes this slow, show the manifest from the rehearsal and say it was generated minutes earlier.) | "For a disbursement batch, non-GO rows get a Repair Plan: ordered steps labelled by signer — recipient, sender, issuer — with unsigned XDR each signer signs in their own wallet. No keys, no custody, no execution." |
| 5 | 0:58–1:12 | Quick montage (3–4 s each): web UI batch view; `npm run mcp` starting (19 tools); evidence page (evidence.html) with per-tier benchmark numbers. | "Same engines, four surfaces: web, CLI, SDK, and an MCP server for AI agents that must ask a human before any signing handoff. Evidence is published per tier, misses included." |
| 6 | 1:12–1:25 | End card: repo URL, live demo URL, "v2.1.0 · MIT · zero pilots yet — pilot program open" (link to docs/pilot-program.md). | "Honest status: v2.1.0 on npm, zero pilots so far. Clone it, run the demo, and if you disburse on Stellar, join the pilot program. Thank you." |

Total: **1:25 (85 seconds)**. If a take runs long, trim shot 5's
montage first — never trim the honesty lines in shots 3 and 6.

## On-screen text (captions / lower thirds)

- Shot 2: `npm run demo — live mainnet, read-only, exits 1 by design`
- Shot 3: `GO ≠ guarantee · provenance + receipt on every verdict`
- Shot 4: `Repair Plan: unsigned XDR per signer · no keys, no custody`
- Shot 6: `github.com/mohamad824/stellar-gatecheck · pilot program: docs/pilot-program.md`

## Do not say / do not show

- Do not claim pilots, customers, integrations, partnerships, or
  savings figures. The savings calculator is a labelled simulation,
  not proven savings, and it is not in this video.
- Do not combine the mock and testnet benchmark tiers into one
  accuracy headline; if a benchmark number appears, label its tier
  and date exactly as in [benchmark.md](benchmark.md).
- Do not sign or submit anything on camera, and do not show a secret
  key, seed phrase, or a real recipient list. The demo rows are
  public mainnet accounts chosen for the demo.
- Do not present the SDP adapter as an official SDF plugin; it is an
  example adapter (not shown in this cut).

## Accessibility + publishing checklist

- [ ] Captions burned in and checked against the narration.
- [ ] Terminal text readable at 480p (large font, high contrast).
- [ ] Description links: repo, live demo, evidence page, pilot
      program, developer quickstart.
- [ ] Description states the version shown (v2.1.0) and that the
      demo is read-only with nothing signed or sent.
- [ ] Runtime verified between 75 and 90 seconds before upload.
