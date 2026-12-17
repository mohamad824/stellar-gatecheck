# Model Keamanan — Stellar Gatecheck

> Pasangan `docs/threat-model.md` (ancaman) — dokumen ini menyatakan
> prinsip, invarian, dan kontrol yang diimplementasikan repo pada versi
> **2.1.7** (npm v2.1.7 terbit 17 Des 2026), plus tanggung jawab operator/host. Kebijakan pelaporan ada di
> `SECURITY.md`; laporan audit self-audit ada di `docs/security-v091.md`
> dan `docs/security-audit.md`. Tidak ada klaim audit eksternal atau
> siap produksi hosted.

## 1. Prinsip

1. **Tanpa kunci, tanpa kustodi, tanpa eksekusi.** Tidak ada jalur kode
   secret-key di produk; semua XDR output unsigned; penandatanganan dan
   pengiriman tetap di wallet/signer pengguna.
2. **Fail-closed.** Data tidak terbaca, basi, malformed, kapabilitas
   provider tidak ada, verifier tidak afirmatif, atau nonce store error
   menghasilkan penolakan/`RISKY`/`ERROR` — tidak pernah `GO` atau
   persetujuan diam-diam.
3. **GO bukan jaminan.** Verdict mendeskripsikan keadaan ledger pada
   sequence yang diperiksa (provenance); periksa ulang tepat sebelum
   menandatangani.
4. **String tak tepercaya adalah data.** Memo, kode aset, dan sel CSV tidak
   pernah diperlakukan sebagai instruksi.
5. **Manusia adalah titik kontrol dana.** Alur agen berhenti pada proposal;
   handoff mensyaratkan record persetujuan manusia yang dibatasi host.
6. **Kejujuran label.** Registry aset tidak pernah berlabel "aman";
   `PROVABLY_DEAD` hanya untuk yang terbukti; simulasi dilabeli simulasi;
   angka benchmark per-tier dengan miss diterbitkan.

## 2. Invarian keamanan

| Invarian | Ditegakkan di |
|---|---|
| `GO` hanya pada data terbaca dan segar (reserve/fee/ledger/flag; ledger basi >60 dtk menurunkan verdict). | `src/provider.js` (freshness), `src/core.js` |
| Nilai yang tidak diketahui tetap `null`/tidak pasti, tidak diganti default yang nyaman (mis. reserve 0,5 XLM atau fee 100 stroops tidak diasumsikan; fee malformed di bawah floor protokol 100 stroops ditolak sebagai malformed). | `src/provider.js`, `src/core.js`, `src/batch-optimizer.js` |
| Kapabilitas provider yang tidak ada → `ProviderError` bertipe `CAPABILITY_UNAVAILABLE` / REST 501, bukan data parsial. | `src/provider.js`, `src/rest.js` |
| Network kustom untuk XDR wajib passphrase eksplisit; default PUBLIC diam-diam ditolak. | `resolveNetworkPassphrase` di `src/provider.js`, `src/xdr.js` |
| Argumen berbentuk secret dan parameter reserved host-only ditolak di permukaan MCP/REST sebelum pembacaan ledger. | `src/guardian.js` |
| Label `approvedBy` saja tidak pernah cukup; persetujuan terikat digest proposal/pembayaran/langkah/XDR persis/network/nonce. | `src/approval.js` |
| Error nonce store = handoff ditolak, bukan "belum pernah diputar ulang". | `src/approval.js`, `src/nonce-store.js` |
| XDR bertanda tangan, kedaluwarsa, ber-operasi di luar allowlist, atau ber-sumber asing tidak lolos validator struktural. | `validateUnsignedXdr` di `src/guardian.js` |
| `PROVABLY_DEAD`/`UNKNOWN` tidak masuk rencana reclaim claimable. | `src/claimable.js` |
| Record kegagalan historis hanya menyimpan field klasifikasi. | `sanitizeFailureRecord` di `src/failure-intelligence.js` |

## 3. Kontrol per lapisan

Pemetaan lapisan A–F didefinisikan di `docs/architecture.md`.

### Lapisan A — Permukaan (web, CLI, MCP, REST, SDK)

- **Web**: statis, tanpa kunci/akun; browser memanggil Horizon langsung.
  Batch web dibatasi 500 baris / 1 MB per run (ditolak dengan
  peringatan, baris tidak pernah dibuang diam-diam), preview CSV
  di-debounce, badge GO/RISKY menua menjadi STALE sesudah 60 dtk, dan
  repair/optimizer hanya dihitung untuk jendela tampil (ekspor
  menghitung semua baris saat diklik). SDK untuk membangun XDR dimuat
  dari CDN jsDelivr 17.5.0 tanpa SRI — risiko rantai pasok yang
  diketahui (lihat §7).
- **CLI**: exit code membedakan hasil (`WILL_FAIL`/`ERROR` → 1; kesalahan
  penggunaan → 2); pesan error menyatakan jangan mengirim berdasarkan
  hasil yang tidak mencapai verdict.
- **MCP**: 19 tool dengan kebijakan `TOOL_POLICY` — 17 `read_only`, 1
  membuat proposal, 1 mensyaratkan record persetujuan manusia. Antrean
  tool terbatas (default 4, `GATECHECK_MCP_CONCURRENCY`), handoff
  diserialkan mutex, budget upstream per-baris (default 2.000
  baris/menit, `GATECHECK_MCP_UPSTREAM_PER_MINUTE`) di samping limit
  120 panggilan/menit per-proses.
- **REST** (`rest@1`): bind default 127.0.0.1; non-loopback tanpa token
  ditolak saat konstruksi maupun `listen()` eksplisit; Bearer token
  (`GATECHECK_AUTH_TOKEN`) wajib untuk semua route kecuali `GET /health`;
  limit 120 request/menit/IP, budget upstream 2.000 baris/menit/IP,
  body maks. 1 MB default dihitung dalam **byte**, cap konkurensi 32
  request kerja (`GET /health` di luar cap agar liveness tetap
  terjawab saat jenuh, tetap kena rate limit), deadline per-request
  (default 30 dtk → `504 deadline_exceeded` + abort kerja batch
  kooperatif); error terstruktur `{error, code, schema}` dan error
  tak terduga bersifat generik — pesan upstream/URL provider
  ber-kredensial tidak pernah dipantulkan (lihat
  `docs/error-codes.md`). Transport HTTP polos — TLS adalah tanggung
  jawab proxy operator.
- **SDK**: ekspor subpath di `package.json` (root + 35 subpath);
  seluruh 36 ekspor mempunyai deklarasi TypeScript (API dinamis
  permisif `any`; `npm run typecheck` di CI).

### Lapisan B — Guardian & persetujuan

- **Validasi argumen** (`validateToolArguments`): enum network
  `mainnet|testnet`, batas string (512; memo 256; XDR 200.000), batch
  maks. 500 baris, limit claimable maks. 200, txHash 64 hex, boolean harus
  boolean, numerik berhingga dalam batas, `role` hanya
  `sponsor|claimant`.
- **Penolakan secret & parameter reserved**: pemindaian rekursif
  (kedalaman/node terbatas) menolak kunci berbentuk secret dan string seed
  Stellar di kedalaman mana pun; parameter host-only (`now`,
  `clockSkewSeconds`, `allowedOpSources`, `networkPassphrase`,
  `trustedVerifier`, `seenDigests`, `nonceStore`, `consumeReplay`,
  `freshGatecheck`, `unsignedSteps`, `provider`, `providerFactory`,
  `authToken`, `humanApproval`) ditolak dari pemanggil tak tepercaya.
  REST membuang pemilih `provider`-nya sendiri sebelum validasi.
- **Redaksi**: `redactSecrets` mengganti field secret dan string berbentuk
  seed/frasa mnemonic dalam laporan; verdict menggosok nilai secret dari
  input.
- **Siklus persetujuan** (`src/approval.js`): proposal berdigest dengan
  TTL maks. 30 menit → persetujuan manusia (atestasi host
  `host_session`/`host_signature` dengan `attestedBy`/`attestedAt`, atau
  `trustedVerifier` host yang wajib mengembalikan nilai afirmatif) →
  handoff hanya bila umur persetujuan ≤5 menit, gatecheck segar ≤120 dtk
  tidak memburuk dari verdict proposal, XDR persis cocok digest, dan
  belum pernah dikonsumsi (anti-replay) → konfirmasi transaksi yang
  memeriksa operasi cocok dengan langkah, bukan sekadar hash ada.
  `createSignatureApprovalVerifier` memverifikasi tanda tangan
  Ed25519/ECDSA host/wallet atas payload persetujuan kanonik via WebCrypto;
  kunci privat tidak pernah masuk Gatecheck.
- **Anti-replay persisten** (`src/nonce-store.js`): file JSONL mode 0600,
  tulis via temp+rename+fsync, entri kedaluwarsa dipangkas, file korup
  menolak (fail-closed) alih-alih mereset. Satu penulis per file;
  multi-proses/host wajib store host dengan consume atomik.

**Batas identitas host (tidak dapat dihilangkan di modul):** tanpa
`trustedVerifier`, atestasi adalah asersi host, bukan bukti kriptografis.
Host wajib membatasi persetujuan ke sesi/tanda tangan manusia
terautentikasi dan tidak membiarkan agen membuat record atestasi. Server
MCP stdio bawaan sendiri tidak dapat membedakan record fabrikasi agen dari
record yang diterbitkan host.

### Lapisan C — Mesin domain

- Verdict memakai aritmetika stroops persis (BigInt), agregasi batch atas
  kapasitas/saldo/fee bersama, dan penandaan duplikat.
- Repair dibangun dari verdict segar (`buildRepairPlanFresh` menolak
  verdict basi); XDR langkah di-round-trip-validasi (sumber, tipe operasi,
  tujuan/jumlah/aset/memo pembayaran) sebelum disajikan; simulasi repair
  lokal dilabeli bukan bukti on-chain.
- Claimable: evaluasi predicate eksak; label terkuat hanya bila terbukti
  untuk semua anchor; malformed → `UNKNOWN`.
- CSV: parser RFC4180 tunggal dengan cap 10.000.000 karakter/100.000 baris
  default dan error bernomor baris; output CSV aman terhadap formula
  injection.
- Intelijen kegagalan/aset memisahkan identitas dari sinyal risiko dan
  statistik teramati dari prediksi (prediksi tidak dimodelkan).

### Lapisan D — Provider ledger

- Satu-satunya modul yang berbicara ke Horizon/RPC adalah
  `src/provider.js`; mesin verdict mengonsumsi record ternormalisasi.
- Horizon: timeout 10 dtk default mencakup pembacaan body, retry maks. 2
  (dapat diatur 0–5) dengan backoff eksponensial + jitter penuh +
  `Retry-After` (dibatasi 30 dtk), circuit breaker 5 kegagalan final →
  30 dtk fail-fast dengan probe half-open, cache TTL 15 dtk terbatas LRU
  (2.048 entri), dedupe in-flight, parameter query di-encode, limit
  claimable di-clamp, pagination mengikuti `_links.next` dengan penjaga
  prefiks path.
- RPC: via SDK yang diinjeksikan agar modul tetap tanpa dependensi;
  timeout diterapkan; not-found hanya untuk bentuk error SDK yang persis
  (error transien tidak dibaca sebagai tidak ada); liabilities dibaca dari
  `ext.v1`; celah kapabilitas bertipe (lihat `docs/provider-matrix.md`).
- Data provider diperlakukan tidak tepercaya: sequence/reserve/fee/waktu
  tutup divalidasi bentuknya; nilai malformed menjadi
  unavailable/malformed, tidak dikoersi ke default.

### Lapisan E — Data & bukti

- Data tercatat di `data/*.json` dengan provenance/tanggal run; metrik
  dihitung ulang hanya dari data tercatat, nilai tak tercatat tetap `null`
  (mis. jumlah request per-baris benchmark).
- Kunci seeding validasi testnet dibuat di memori dan tidak ditulis ke
  disk; skrip validasi adalah alat bukti, bukan jalur produk.
- Sampel kegagalan mainnet disanitasi sebelum disimpan (klasifikasi saja).

### Lapisan F — Operasional & rantai pasok

- Versi tunggal di `src/version.js` (2.1.7), dibaca REST `/health`, MCP
  `serverInfo`, CLI `--version`, dan dijaga tes konsistensi terhadap
  `package.json`/lockfile.
- Satu dependensi runtime `@stellar/stellar-sdk ^17.5.0`; override axios
  1.22.0 menggantikan pin transitif SDK 1.20.0 yang berada dalam rentang
  16 advisory (7 High) menurut cek manual v0.9.3. `npm audit` belum dapat
  dijalankan dari lingkungan build (403 policy) — status CVE **belum
  terverifikasi**, bukan "bersih".
- Node `>=22.12.0`. `.gitignore` mencakup `.env*`, `*.pem`, `*.key`, dan
  file nonce store.
- CI ter-track dan berjalan hijau di GitHub Actions
  (`.github/workflows/ci.yml`: typecheck + tes + verify:benchmarks).
  Belum ada: Dependabot/Renovate, publikasi npm dengan provenance,
  audit eksternal.

## 4. Tanggung jawab operator/host

1. Batasi persetujuan agen ke manusia terautentikasi; jangan biarkan agen
   membuat atestasi. Pertimbangkan `trustedVerifier` bertanda tangan.
2. Aktifkan nonce store persisten untuk MCP yang melayani handoff
   (`GATECHECK_NONCE_STORE_PATH`), satu proses per file, dan cadangkan
   file-nya seperti data keamanan.
3. Jangan ekspos REST di luar loopback tanpa token + TLS + pembatasan
   terdistribusi di proxy; jangan gunakan
   `allowUnauthenticatedNonLoopback` di jaringan tak tepercaya.
4. Periksa ulang tepat sebelum menandatangani; perlakukan `RISKY`/`ERROR`
   sebagai berhenti, bukan lanjut; bangun ulang XDR setelah sequence
   sumber bergerak.
5. Pin commit/tag bila menyematkan SDK (hanya rilis/commit terbaru di
   branch default yang didukung menurut `SECURITY.md`), jalankan
   `npm test` setelah memperbarui, dan jalankan `npm audit` dari jaringan
   tak terbatas sebelum mengklaim apa pun tentang dependensi.
6. Jangan pernah memberikan secret key ke permukaan mana pun; instal hanya
   dari clone repo sampai nama npm ber-scope diterbitkan dan diumumkan.

## 5. Pelaporan kerentanan

Ikuti `SECURITY.md`: laporkan secara privat terlebih dahulu (GitHub
security advisory bila tersedia, atau issue tanpa detail eksploitasi
meminta kanal privat), sertakan permukaan, versi/commit, network, dan
reproduksi minimal testnet/read-only. Tidak ada program bug bounty dan
tidak ada reward yang dijanjikan.

## rc.3: webhook, policy gate, anomaly/fee/signer

Webhook keluar opt-in host-only: tidak ada pemicu MCP/REST, agen tidak
pernah memasok URL/secret/kebijakan retry; https + alamat publik saja,
DNS-pinning, tanpa redirect, HMAC+timestamp, retry terbatas, secret tak
dilog, tanpa outbox persisten (antrean durabel = host). Policy gate MCP
server-side (`GATECHECK_POLICY_PATH`) menegakkan policy host sebelum
ledger read: `DENY` menolak, `REQUIRE_APPROVAL` menolak repair XDR
langsung, akumulasi batch harian, file/state rusak fail-closed, knob
policy di argumen tool ditolak. Anomaly scan adalah heuristik berlabel
asumsi (bukan probabilitas), fee advisory tidak bidding (wallet pemilik
fee akhir), signer readiness fail-closed `unknown` dan tidak
membuktikan kepemilikan kunci. Detail: `docs/webhooks.md`,
`docs/mcp.md`, `SECURITY.md`.
