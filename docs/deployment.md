# Deployment — Stellar Gatecheck

> Keadaan repo pada versi **2.1.0**. Dokumen ini menjelaskan mode jalan
> yang benar-benar ada di repo dan batasnya. **Tidak ada layanan hosted
> yang disediakan proyek, tidak ada paket npm yang diterbitkan, tidak ada
> Dockerfile/compose/manifest platform.** CI proyek berjalan di GitHub Actions (`.github/workflows/ci.yml`: typecheck + tes + verify:benchmarks).
> Mode hosted apa pun adalah deployment operator sendiri dengan tanggung
> jawab operasional operator.

## 1. Mode deployment yang didukung repo

| Mode | Cara jalan | Untuk siapa | Batas |
|---|---|---|---|
| Web statis | Sajikan folder repo dengan server statis apa pun, atau demo GitHub Pages yang dinyatakan README | Pemeriksaan manual di browser | Browser memanggil Horizon langsung; SDK XDR dimuat dari CDN jsDelivr 17.5.0 tanpa SRI; batch unik besar dibatasi laju Horizon publik. |
| CLI dari clone | `npm install`, lalu `node cli.mjs ...` | Operator batch, CI gate milik pengguna | Instal dari sumber; nama npm tak ber-scope milik proyek lain. |
| Library/SDK dari clone | Impor path repo / subpath ekspor `package.json` | Gateway, wallet, backend yang menyematkan | Pin commit/tag (mis. `v2.1.0`). Seluruh 35 ekspor ber-`.d.ts` (`npm run typecheck`). |
| MCP stdio | `npm run mcp` (`node mcp.mjs`) | Host agen lokal | Stdio, bukan server jaringan; host wajib membatasi persetujuan manusia; anti-replay persisten opsional via env. |
| REST loopback | `node cli.mjs rest [port]` — satu-satunya perintah REST kanonis (default 8787, host 127.0.0.1) | Integrasi lokal/sidecar | HTTP polos; limit per-IP/per-proses; bukan multi-tenant. |
| REST di belakang proxy operator | Bind non-loopback + `GATECHECK_AUTH_TOKEN`, TLS/auth/rate-limit terdistribusi di proxy operator | Tim yang meng-host sendiri | Seluruh pengerasan jaringan, observabilitas, dan penskalaan adalah pekerjaan operator; repo tidak menyediakan manifestnya. |
| Contoh SDP | `node cli.mjs sdp-gate ...` / `examples/sdp-gate.mjs` | Evaluasi alur gate disbursement | Contoh adapter, bukan plugin resmi SDF; tidak terhubung ke instans SDP produksi. |

## 2. Prasyarat

- Node `>=22.12.0` (`engines` di `package.json`).
- Akses jaringan keluar ke Horizon (`https://horizon.stellar.org` /
  `https://horizon-testnet.stellar.org`) atau, untuk `RpcProvider`, ke
  Stellar RPC (`https://mainnet.sorobanrpc.com` /
  `https://soroban-testnet.stellar.org`) dengan SDK yang diinjeksikan
  pemanggil. Pembacaan ledger keyless; tidak ada API key produk.
- Satu dependensi runtime `@stellar/stellar-sdk ^17.5.0` (override axios
  1.22.0). `npm install` dari clone; jangan `npm install
  stellar-gatecheck` (proyek lain).

```bash
git clone https://github.com/mohamad824/stellar-gatecheck
cd stellar-gatecheck
npm install
npm test                 # 495 tes (master satu commit pasca-tag v2.1.0 (nama package npm unscoped disiapkan, tanpa ubah kode produk))
node cli.mjs --version   # 2.1.0
```

## 3. Konfigurasi (variabel lingkungan yang benar-benar dibaca kode)

| Variabel | Dibaca di | Arti |
|---|---|---|
| `HOST` | `cli.mjs` (perintah `rest`) | Host bind REST. Default `127.0.0.1`. Non-loopback tanpa token ditolak. |
| `GATECHECK_AUTH_TOKEN` | `cli.mjs` (perintah `rest`) | Bearer token REST; wajib untuk semua route kecuali `GET /health` bila diatur, dan wajib ada untuk bind non-loopback. |
| `GATECHECK_NONCE_STORE_PATH` | `mcp.mjs` | Path file nonce store persisten anti-replay handoff MCP. Tanpa ini, anti-replay hanya per-proses. File korup → handoff ditolak (fail-closed), tool read-only tetap jalan. |
| `GATECHECK_MCP_CONCURRENCY` | `mcp.mjs` | Ukuran antrean tool MCP. Default 4. |
| `GATECHECK_MCP_UPSTREAM_PER_MINUTE` | `mcp.mjs` | Budget upstream per-baris MCP. Default 2.000 baris/menit. |
| `GATECHECK_POLICY_PATH` | `mcp.mjs` | File policy host untuk policy gate MCP server-side (fail-closed bila rusak). Tanpa ini tidak ada policy yang ditegakkan. |
| `GATECHECK_SPENDING_RESERVATION_PATH` | `mcp.mjs` | Store reservasi spend persisten untuk policy gate; tanpa ini reservasi hanya di memori proses. |
| `GATECHECK_ANCHOR_CONTRACT_ID` / `GATECHECK_ANCHOR_NETWORK` / `GATECHECK_ANCHOR_RPC_URL` / `GATECHECK_ANCHOR_SOURCE_ACCOUNT` | `mcp.mjs` | Konfigurasi host untuk tool read-only `receipt_anchor_status`; tidak pernah dari argumen tool. |
| `GATECHECK_MCP_MAX_PENDING` / `GATECHECK_MCP_MAX_LINE_BYTES` | `mcp.mjs` | Batas antrean pending dan ukuran baris stdio MCP. |
| `GATECHECK_WEBHOOK_URL` / `GATECHECK_WEBHOOK_SECRET` / `GATECHECK_WEBHOOK_ALLOWED_HOSTS` | `src/webhooks.js` (host) | Konfigurasi webhook keluar opt-in host-only; secret tidak pernah dilog. |
| `GATECHECK_REST` | `examples/rest-client.mjs` saja | Base URL untuk contoh klien, bukan konfigurasi server. |

Tidak ada file `.env` yang dibaca produk; `.env*` di-gitignore. Jangan
taruh secret key Stellar di variabel lingkungan mana pun — produk tidak
membutuhkannya.

Opsi programatik yang relevan untuk embedder: provider/factory dan token
REST (`createRestServer(opts)`), `nonceStore`/`trustedVerifier` untuk
approval, serta opsi provider (timeout, TTL cache, retry, circuit breaker)
— lihat `docs/api.md`, `docs/security-model.md`, dan sumber modulnya.

## 4. Menjalankan tiap mode

### Web statis

Sajikan `index.html`, `app.js`, `styles.css`, `evidence.html`, dan `src/`
apa adanya. Aset memakai query cache-busting versi di `index.html`/`app.js`.
Tidak ada langkah build. Perhatikan: halaman memuat SDK dari CDN untuk
membangun XDR; lingkungan yang melarang CDN akan kehilangan pembangunan
XDR di browser (verdict dan SEP-7 tetap jalan; CLI adalah jalan keluar
yang dinyatakan UI).

### CLI / CI gate

```bash
DEST=GA2226DVH7XAGTRL7LELZ35V5QEAJDVQZLZOEKEIMXBGHB3CB5FCYYPH  # ganti dengan tujuan Anda
SENDER=YOUR_SENDER_G_ADDRESS  # ganti dengan alamat G pengirim
node cli.mjs check "$DEST" 25 USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN --from "$SENDER" --repair --xdr
node cli.mjs batch sample-payments.csv --json        # exit 1 bila ada WILL_FAIL/ERROR
node cli.mjs batch sample-payments.csv --repair --manifest repair.csv  # sample rows are GO; use your disbursement CSV for a real gate
SPONSOR=YOUR_SPONSOR_G_ADDRESS
node cli.mjs audit-claimable "$SPONSOR" --xdr  # tambah --role claimant bila perlu
npm run demo                                  # exit 1 secara desain
```

Contoh workflow GitHub Actions untuk gate batch ada di
`examples/ci-cd/` — itu contoh untuk disalin ke repo pengguna, bukan CI
aktif proyek ini. Workflow CI proyek sendiri (`.github/workflows/ci.yml`,
`npm ci` + `npm test` + `npm run verify:benchmarks` di Node 22) ada di working tree tetapi **belum
ter-track**, sehingga tidak berjalan dari repo hari ini.

### MCP

```bash
npm run mcp
# dengan anti-replay persisten:
GATECHECK_NONCE_STORE_PATH=/path/aman/nonces.jsonl npm run mcp
```

Konfigurasi klien contoh: `examples/mcp-agent/`. Satu proses MCP per file
nonce store. Host wajib membatasi persetujuan ke manusia terautentikasi
(lihat `docs/security-model.md` §3 Lapisan B).

### REST

```bash
node cli.mjs rest 8787                        # loopback saja
curl http://127.0.0.1:8787/health
curl http://127.0.0.1:8787/v1/schema
```

Untuk eksposur di luar loopback (tanggung jawab operator sepenuhnya):

```bash
HOST=0.0.0.0 GATECHECK_AUTH_TOKEN='<token-kuat>' node cli.mjs rest 8787
```

lalu letakkan di belakang reverse proxy yang menyediakan TLS, autentikasi
tambahan bila perlu, dan rate limiting terdistribusi. Tanpa token, server
menolak bind non-loopback. Route dan kode error: `docs/api.md`,
`docs/error-codes.md`. Kapabilitas provider yang tidak tersedia
mengembalikan 501 `capability_unavailable`, bukan data parsial.

## 5. Penskalaan dan batas operasional yang diketahui

- **Provider adalah bottleneck.** Horizon publik membatasi laju dan
  throughput bervariasi: satu run terukur 500 baris bentuk disbursement
  dalam 27,31 dtk di bawah cap pacing sendiri 20 req/dtk
  (`docs/perf-live.md`, bukan SLA), run wild lebih awal melihat
  ~2,2 req/dtk dari lingkungan yang sama, dan batch 500 tujuan unik
  dapat memakan menit. Dedupe
  per-chunk, cache TTL 15 detik, dan concurrency batch (clamp 1–32,
  default 16) membantu file disbursement nyata yang mengulang
  tujuan/aset, tetapi tidak mengubah kuota upstream.
- **Limit MCP/REST bersifat per-proses/per-IP** (120/menit; budget
  upstream 2.000 baris/menit). Menjalankan banyak replika melipatgandakan
  limit efektif dan memecah cache/circuit breaker per proses.
- **Nonce store file berasumsi satu penulis.** Multi-proses/host wajib
  store host dengan consume atomik; jika tidak, anti-replay tidak
  terjamin lintas replika.
- **Tidak ada observabilitas bawaan** selain log konsol dan
  `statsSnapshot()` provider (requests/cacheHits/retries/errors) untuk
  embedder. Tidak ada endpoint metrik, tracing, atau health selain
  `GET /health` (liveness + versi). SLO, alerting, dan dashboard adalah
  pekerjaan operator dan belum terverifikasi di repo.
- **Tidak ada persistensi produk** selain nonce store opsional. Verdict,
  proposal, dan tracker hidup di memori pemanggil; menyimpan receipt/
  manifest adalah tanggung jawab pemanggil.
- **RPC parsial**: claimable listing, statistik aset, dan konfirmasi
  level operasi tidak tersedia via RPC (error bertipe). Deployment yang
  membutuhkan itu harus memakai Horizon untuk route tersebut.

## 6. Keamanan deployment (ringkas)

Ikuti `docs/security-model.md` §4. Poin yang paling sering menentukan:
jangan ekspos REST tanpa token+TLS; aktifkan nonce store persisten untuk
handoff MCP; batasi persetujuan agen ke manusia; pin commit/tag; jalankan
`npm test` setelah upgrade; jalankan `npm audit` dari jaringan tak
terbatas (di lingkungan build proyek, endpoint audit registry mengembalikan
403 sehingga status dependensi belum terverifikasi); instal hanya dari
clone sampai publikasi npm ber-scope diumumkan.

## 7. Upgrade dan rollback

Hanya rilis/commit terbaru di branch default yang didukung
(`SECURITY.md`). Embedder sebaiknya pin tag/commit (tag yang ada di repo:
`v0.8.1`, `v0.9.0`–`v0.9.3`, `v1.0.0-rc.1`–`v1.0.0-rc.8`, `v2.0.0`, `v2.0.1`, `v2.0.2`, `v2.0.3`, `v2.1.0`),
membaca `CHANGELOG.md` dan `docs/migration-guide.md`, lalu menjalankan
`npm test`. Rollback adalah kembali ke pin sebelumnya; tidak ada migrasi
data produk selain format nonce store JSONL dan skema `rest@1` yang
aditif dalam minor version. Proposal/approval format v2 dan payload
persetujuan v1 dinyatakan kompatibel lintas versi di
`docs/version-compatibility.md`.

## 8. Verifikasi pasca-deploy (smoke check operator)

1. `node cli.mjs --version` mencetak versi yang dipin (2.1.0 untuk repo
   ini).
2. `npm test` lulus 495/495 pada master dan pin tag `v2.1.0`.
3. REST: `GET /health` mengembalikan versi; `GET /v1/schema` (dengan
   token bila diatur) mencantumkan route `rest@1`; request tanpa token ke
   route terlindungi mengembalikan 401.
4. MCP: `tools/list` mencantumkan 19 tool; panggilan read-only
   `gatecheck_check` terhadap tujuan testnet mengembalikan verdict
   ber-provenance.
5. Satu pemeriksaan batch kecil yang diketahui hasilnya (mis. baris
   look-alike `RISKY` dari `npm run demo`) menghasilkan verdict yang
   diharapkan dan exit code yang benar.

Smoke check ini memverifikasi instalasi operator, bukan kesiapan produksi
layanan hosted — yang memang belum diklaim.
