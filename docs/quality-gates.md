# Gerbang Kualitas — Stellar Gatecheck

> Penilaian berbasis bukti repo pada versi **2.1.7** (audit dokumentasi
> V4, disegarkan untuk v2.1.7 ranked repair/batch intelligence+/
> explain EN/ID di atas v2.1.6 reset duplikat/eksponen/held-out #6
> di atas v2.1.5 muxed W/SEP-8/allowance di atas
> v2.1.4 pengerasan teknis, v2.1.3 Scorecard, dan v2.1.2
> perbaikan celah held-out #4; npm melayani v2.1.7 terbit
> 17 Des 2026, maintainer mzul7734). Status memakai kosakata tetap: **ready** (bukti cukup untuk klaim
> gerbang ini), **conditional** (dapat dipakai dalam batas yang dinyatakan;
> ada celah yang diketahui), **not ready** (celah menghalangi klaim
> gerbang ini), **not verified** (repo tidak memuat bukti untuk menilai).
> Gerbang yang gagal dinyatakan gagal; tidak ada pembulatan ke atas.

## Ringkasan

| Gerbang | Status | Satu kalimat alasan |
|---|---|---|
| A. Functionality | **conditional** | 613 tes + ground truth 54/54 + signer 3/3 terpisah + benchmark per-tier + held-out 93 baris (akurasi 90,3%, miss diterbitkan), registry 19 kode, kontrak Receipt Anchor testnet ter-deploy + SEP-41/SAC minimal terverifikasi live (native+USDC mainnet), tetapi RPC parsial, transfer/admin SEP-41 teruji testnet 23/23, held-out kedua 198 baris akurasi 89,9% miss diterbitkan, held-out #3 208 baris akurasi 95,2%, precision 96,4%, recall 94,7%, F1 95,5%, exact 93,8% (13 miss diterbitkan), held-out #4 blind 192 baris exact 73,4% (51 miss, celah signer/batch-chain/provider-format), held-out #5 sesudah perbaikan umum 202 baris exact 96,0%, precision 94,9%, recall 99,2%, F1 97,0% (8 miss diterbitkan), held-out #6 216 baris exact 93,5%, precision 97,6%, recall 94,5%, F1 96,0% (14 miss diterbitkan), path-quote advisory + throughput Horizon live terukur satu run, dan miss benchmark diterbitkan. |
| B. Security | **conditional** (sub-item supply chain: **not verified**) | Self-audit dan hardening kuat (termasuk webhook anti-SSRF host-only + policy gate MCP server-side di rc.3), tetapi tanpa audit manusia eksternal (`npm audit` resmi 0 kerentanan via Actions 16 Des 2026, CodeQL produk 0 alert tersisa, Scorecard 6,9/10 (run 17 Des 2026 di v2.1.7) — paket lengkap `INDEPENDENT-VALIDATION.md`), CI berjalan di GitHub Actions, tetapi batas identitas host tidak terpecahkan di modul. |
| C. Reliability | **conditional** | Ketahanan provider teruji unit (rc.3: truncasi pagination eksplisit, provenance cache-404, paritas error Horizon/RPC), tetapi tanpa beban hosted, SLO, atau soak test; Horizon adalah ketergantungan utama. |
| D. Performance | **conditional** | Perf batch mock, latensi per-tier, wild mainnet 500 baris (12,2 baris/dtk) dan throughput Horizon live satu run (500 baris 27,31 dtk, cap pacing sendiri) tercatat; tetapi latensi live didominasi Horizon publik dan tidak ada uji beban hosted/SLA. |
| E. Experience | **conditional** | Quickstart 5 menit + dokumen lengkap; instalasi dari npm (`stellar-gatecheck@2.1.7`, terbit 17 Des 2026) atau clone, deklarasi TypeScript 36/36 ekspor (sebagian permisif `any`), tanpa uji pengguna. |
| F. Adoption | **not ready** | Pilot nol; npm `stellar-gatecheck@2.1.7` terbit 17 Des 2026 dan CI berjalan hijau di GitHub Actions, tetapi tidak ada bukti pengguna/integrasi eksternal di repo. |

Kesimpulan gerbang: **conditionally ready sebagai library/prototipe yang
dijalankan sendiri; not ready sebagai layanan hosted atau klaim
adopsi/produksi.** v2.1.7 menambah saran repair berperingkat
(`rankedOptions` + `recommendation`, alternatif eksklusif),
batch intelligence+ (failure groups, value at risk per aset,
salvageability, execution plan berfase, CSV ringkasan), dan
explain plain-language EN/ID untuk approver manusia — tanpa
perubahan semantik verdict, tanpa tanda tangan/eksekusi.
v2.1.6 mempersempit reset duplikat ke siklus mint/burn issuer
dan parser eksponen BigInt eksak (held-out #6 exact 93,5%).
v2.1.5 menambah validasi muxed contract W
(CAP-84), deteksi aset teregulasi SEP-8 (RISKY
`sep8_approval_required`, tanpa kontak approval server), dan cek
allowance SEP-41 read-only, di atas v2.1.4 pengerasan teknis,
v2.1.3 pengerasan Scorecard, dan v2.1.2 perbaikan celah held-out
#4 (npm v2.1.7 terbit 17 Des 2026); gerbang F tetap gagal
dan dinyatakan gagal. Rincian dan kriteria keluar ada di bawah;
kerangka RC ada di `docs/release-candidate.md`.

## Gerbang A — Functionality: conditional

**Kriteria lulus penuh:** verdict/repair/claimable benar pada bukti
independen yang representatif, semua permukaan setara, kapabilitas
provider lengkap atau celahnya tidak menghalangi kasus pakai yang diklaim.

**Bukti:**

- 613 tes declared lulus (`npm test` pada master v2.1.7; total runner 642 termasuk 29 subtest; termasuk 18 tes regresi keamanan RC.9 + 2 tes npm unscoped + 4 regresi akurasi v2.1.1 + 15 regresi celah v2.1.2 + 49 tes pengerasan v2.1.4 + 15 tes muxed W/SEP-8/allowance v2.1.5 + 18 tes perbaikan v2.1.6 + 12 tes ranked repair/batch intelligence+ v2.1.7), mencakup verdict, repair,
  claimable, provider, Guardian/approval, REST/MCP, CSV, SDP, optimizer,
  regresi hardening v0.8–v0.9.3, webhook/policy-gate, anomaly/fee/signer,
  dan provider/registry rc.3.
- Invarian properti v2.1.4 (`test/property-invariants.test.mjs`,
  seed tetap): 5.276 evaluasi tergenerasi, lima invarian (spendable/
  kapasitas tak cukup tak pernah GO, monotonisitas verdict, roundtrip
  amount int64, determinisme receipt, repair mempertahankan amount +
  destinasi), 0 pelanggaran — bukti kasus tergenerasi, bukan bukti
  formal. Ketahanan Horizon (`test/horizon-resilience.test.mjs`):
  timeout/abort, 429 + Retry-After ter-cap, 500 transien/permanen per
  peran, JSON rusak, 404 per peran, data parsial, circuit breaker,
  failover — semua fail-closed RISKY/ERROR, tak pernah GO, retry
  terbatas. Tiga bug ditemukan tes baru dan diperbaiki: fee read yang
  throw tak lagi meloloskan verdict recipient-only ke GO; record
  Horizon envelope-penuh terpotong (`account_id` ada, field penentu
  verdict hilang) kini `provider_data_malformed` RISKY (record tanpa
  `account_id` tetap toleransi legacy/mock terdokumentasi);
  alternatif split-payment ditahan bila cap 100 tranche akan
  underpay. Matriks cakupan SEP jujur di `docs/sep-coverage.md`
  (SEP-29 didukung sisi pembaca; SEP-1/2/7/41 sebagian; SEP-10/24/
  31/45 tidak, by design) + parser SEP-7 fail-closed
  (`stellar-gatecheck/sep7`, `web+stellar:tx` ditolak eksplisit).
- Ground truth testnet seeded 54/54 (25 penerima + 5 pengirim + 12 repair
  + 12 claimable, 15 Des 2026), verdict dihitung sebelum percobaan.
- Benchmark per-tier: mock 128 baris akurasi 92,19%, recall 100,00%, FPR
  16,67% (10 FP, 0 FN; run ulang 17 Des 2026 pada kode v2.1.6 — turun
  dari 96,09%/98,53%/6,67% run 16 Des karena tier mock belum diukur
  ulang sejak sebelum pengerasan fail-closed v2.1.2; baris eksponen
  F04 kini lulus, keketatan subentry/kode aset menandai 7 baris yang
  dulu GO); testnet 26 baris akurasi
  96,15%, recall 94,44%, FPR 0/8 (run 15 Des 2026, dipertahankan
  verbatim, tidak di-run ulang). Miss diterbitkan di
  `docs/benchmark.md`. Held-out terkunci hash: #1 93 baris akurasi
  90,32% (9 miss), #2 198 baris akurasi 89,9%/exact 89,39% (21 miss),
  #3 208 baris akurasi 95,2%, precision 96,4%, recall 94,7%, F1 95,5%, exact 93,8% (13 miss diterbitkan) (dataset hash-lock eaa8ea7a… 2026-12-16T11:37:26Z sebelum
  perbaikan v2.1.1; #1/#2 kini regresi in-sample untuk mekanisme yang
  diperbaiki), #4 blind 192 baris exact 73,4%, precision 91,0%, recall
  71,1%, F1 79,8% (51 miss), #5 202 baris exact 96,0%, precision
  94,9%, recall 99,2%, F1 97,0% (8 miss; dataset hash-lock 2bfddbe5…
  2026-12-16T12:21:20Z sebelum perbaikan v2.1.2; run pertama 94,1%
  exact, tiga bug implementasi diperbaiki transparan), #6 216 baris
  exact 93,5%, precision 97,6%, recall 94,5%, F1 96,0% (14 miss;
  dataset hash-lock 101806cf… 2026-12-17T00:28:12Z sebelum perbaikan
  umum v2.1.6; run pertama exact 92,1%, satu bug runner
  ms-vs-detik diperbaiki transparan);
  `npm run verify:benchmarks` menghitung ulang semua angka tersimpan
  dari baris mentah (144 checks, 0 gagal).
- Permukaan: web, CLI 12 perintah (termasuk `path-quote`), MCP 19 tool
  (policy gate server-side opt-in), REST 10 route `rest@1`, SDK root +
  35 subpath ekspor (termasuk `./webhooks`, `./anomaly`, `./fee-advice`,
  `./signer-readiness`, `./sep41`, `./sep7`, `./anchor`, `./path-quote`), contoh
  integrasi.
- Signer/multisig readiness: ground truth testnet 2-of-2 3/3
  (`data/signer-validation.json`), dihitung terpisah dari 54/54.
- Scan claimable mainnet dan sampel kegagalan historis tercatat dengan
  provenance (`data/claimable-scan.json`, `data/failure-intelligence.json`).

**Yang gagal/kurang (menghalangi ready):**

- Fixture benchmark dan expected ditulis penulis yang sama dengan
  detektor (risiko sirkularitas, dicatat `docs/security-v091.md`);
  testnet n=26 kecil; bukan sampel akun liar.
- RPC parsial: claimable listing, statistik aset, konfirmasi level
  operasi tidak tersedia (501 bertipe). Horizon tetap jalur penuh.
- Registry look-alike 19 kode terverifikasi (bukti Horizon per entri;
  MGUSD/USDe/DAI/WBTC/XAUT/EURT sengaja tak terdaftar); kode tak
  terdaftar tetap tanpa verdict look-alike.
- SEP-41/SAC: derivasi contract-id via SDK injeksi + verifikasi
  interface minimal live (native+USDC mainnet) + ground truth
  transfer/admin testnet 23/23 (SAC PF41); token Wasm SEP-41 generik
  hanya mock-tested dan modul tidak terhubung ke verdict inti.
  Federation SEP-2 read-only (hasil = klaim server domain, bukan bukti
  on-chain). Path payment hanya quote advisory (slippage bound + TTL,
  fail-closed UNKNOWN), bukan pemeriksaan/eksekusi path payment.
- Anomaly scan heuristik berlabel asumsi tanpa probabilitas
  terkalibrasi; fee advisory bukan bidding (wallet pemilik fee akhir);
  signer readiness tidak membuktikan kepemilikan kunci dan RPC tanpa
  signers/thresholds menghasilkan `unknown`.
- Baseline `rpc.preflightPayment` belum terukur (tidak diekspor SDK
  17.5.0); perbandingan kelengkapan terhadap SDK resmi belum tuntas.
- Simulasi penghematan dan intelijen kegagalan adalah model/observasi,
  bukan fungsi pencegahan yang terbukti.

**Kriteria keluar ke ready:** benchmark dengan fixture/expected yang
ditinjau independen dan tier testnet/mainnet yang lebih besar, baseline
RPC terukur atau dinyatakan tidak berlaku dengan bukti, dan keputusan
eksplisit atas cakupan RPC/registry/SAC-federation untuk klaim 1.0.

## Gerbang B — Security: conditional (supply chain: not verified)

**Kriteria lulus penuh:** tidak ada bypass yang diketahui, rantai pasok
terverifikasi, CI menegakkan tes, dan batas kepercayaan terdokumentasi
serta dapat dioperasikan host.

**Bukti:**

- Invarian fail-closed dan kontrol Guardian/approval/XDR/provider dirinci
  di `docs/security-model.md`; ancaman dan risiko sisa di
  `docs/threat-model.md`.
- Self-audit v0.9.1 (F1–F8) dan addendum v0.9.2 (H1–H5, M1–M6) diperbaiki
  dengan tes regresi; override axios 1.22.0 di v0.9.3 menutup pin
  transitif yang berada dalam rentang 16 advisory menurut cek manual.
- Anti-replay persisten fail-closed, penolakan secret rekursif, parameter
  reserved ditolak, REST non-loopback fail-closed, validator XDR menolak
  envelope bertanda tangan/kedaluwarsa/asing.
- rc.3: webhook keluar opt-in host-only dengan pertahanan SSRF
  (https/publik-saja/DNS-pinning/tanpa redirect, HMAC+timestamp, retry
  terbatas, secret tak dilog; tanpa pemicu MCP/REST) dan policy gate
  MCP server-side fail-closed (`DENY` menolak sebelum ledger read,
  `REQUIRE_APPROVAL` menolak repair XDR langsung, akumulasi batch
  harian).

**Yang gagal/kurang:**

- **Not verified:** `npm audit` tidak dapat dijalankan dari lingkungan
  build (403 policy registry). Cek advisory manual bukan pengganti.
- CI `.github/workflows/ci.yml` ter-track dan berjalan di GitHub
  Actions (`npm ci` + `npm test` + `npm run verify:benchmarks`, Node 22,
  `permissions: contents: read`; hijau run 49726816183 sesudah run
  pertama merah mengungkap timer health-check `unref()` yang membatalkan
  5 tes di Node 22 — diperbaiki). Action dipin tag mutable,
  belum ada Dependabot/Renovate (dicatat audit v0.9.1).
- Tidak ada audit eksternal/penetration test pihak ketiga.
- Batas identitas host: MCP stdio tidak dapat membuktikan manusia
  menyetujui; keamanan alur agen bergantung konfigurasi host.
- SDK web dari CDN jsDelivr tanpa SRI; REST HTTP polos tanpa TLS bawaan;
  limit rate per-proses/per-IP.
- Sisa audit yang terdokumentasi belum diperbaiki (M4, M7–M10 di
  addendum v0.9.2; readiness signer/threshold kini dikerjakan di rc.3
  dengan ground truth 3/3, sisanya tetap terbuka).
- Webhook tanpa outbox persisten (durabilitas antrean = tanggung jawab
  host); policy gate bergantung file/state host yang benar.

**Kriteria keluar ke ready:** `npm audit` bersih/tercatat dari jaringan
tak terbatas, CI ter-track dan hijau dengan pin yang lebih kuat,
keputusan audit eksternal (dilakukan atau risiko diterima tertulis), dan
panduan host yang teruji untuk atestasi manusia.

## Gerbang C — Reliability: conditional

**Kriteria lulus penuh:** perilaku degradasi terbukti di bawah kegagalan
provider dan beban berkelanjutan pada mode deployment yang diklaim.

**Bukti:**

- Provider rc.3: truncasi pagination eksplisit di semua list read
  (halaman malformed = `PROVIDER_UNAVAILABLE`, legacy tanpa laporan =
  `truncated: null`), cache negatif 404 ber-provenance TTL
  min(cache, 5 dtk) dengan label verdict, paritas error Horizon/RPC
  satu taksonomi `ProviderError` (4xx deterministik `retryable: false`,
  tanpa failover).
- Provider: timeout mencakup body, retry backoff/jitter/`Retry-After`,
  circuit breaker 5/30 dtk, cache LRU terbatas TTL 15 dtk, dedupe
  in-flight dan per-chunk, snapshot ledger pembuka/penutup per chunk,
  pembatalan batch via `AbortSignal`, concurrency di-clamp 1–32.
- Tes mencakup outage/timeout/stale/malformed tidak pernah `GO`, body
  REST/CSV berlebih ditolak, nonce store korup fail-closed.
- Stress tercatat: 8 probe mainnet × 5 ronde verdict identik; batch 50
  baris 0 `ERROR` (`data/stress.json`, 15 Des 2026).

**Yang gagal/kurang:**

- Tidak ada uji beban hosted, soak test, SLO, atau bukti ketersediaan;
  stress di atas kecil dan bertanggal 15 Des 2026.
- Satu provider adalah satu sumber kebenaran; tidak ada kuorum
  multi-provider. Horizon menuju EOL upstream menurut README, migrasi
  RPC belum lengkap.
- Replika REST/MCP memecah cache, breaker, limit, dan (tanpa store host)
  anti-replay; tidak ada panduan HA yang teruji.
- Observabilitas bawaan minimal (log konsol, `statsSnapshot()`); tidak
  ada endpoint metrik/alerting.

**Kriteria keluar ke ready:** uji beban/soak pada mode deployment yang
diklaim dengan target tertulis, perilaku multi-replika yang teruji
(termasuk nonce store bersama), dan observabilitas minimum yang
terdokumentasi.

## Gerbang D — Performance: conditional

**Kriteria lulus penuh:** latensi/throughput terukur pada beban dan
provider yang diklaim, dengan batas yang dinyatakan ke pengguna.

**Bukti (per-tier, tidak digabung):**

- Benchmark mock: median 0,635 ms, p95 1,726 ms per baris (komputasi
  lokal atas fixture, tanpa jaringan; run ulang 16 Des 2026).
- Benchmark testnet: median 664,684 ms, p95 2.784,72 ms per baris
  termasuk pembacaan Horizon (run 15 Des 2026).
- Perf batch mock deterministik (`data/perf-batch.json`): 500 baris unik
  145,6 ms/513 upstream request (rc.5 199,1 ms, 1,37x); 1.000 baris
  287,1 ms/1.023 request (rc.5 385,1 ms, 1,34x); 500 duplikat atas
  50 tujuan 101,1 ms/63 request (rc.5 193,9 ms, 1,92x). Jumlah request
  deterministik; waktu absolut bervariasi antar-sesi.
- Wild mainnet 500 baris: 40,94 dtk (12,2 baris/dtk, bentuk baris
  independen); throughput Horizon live satu run bentuk disbursement:
  50 baris 4,83 dtk, 100 baris 5,27 dtk, 500 baris 27,31 dtk
  (18,3 baris/dtk, cap pacing sendiri 20 req/dtk, nol error HTTP;
  `docs/perf-live.md` — bukan SLA).
- Render web dibatasi 100 kartu; pill freshness basi >60 dtk.

**Yang gagal/kurang:**

- Latensi live didominasi Horizon publik dan bervariasi (satu run
  18,3 baris/dtk di bawah cap pacing sendiri; run wild lebih awal
  melihat ~2,2 req/dtk dari lingkungan yang sama; 500 tujuan unik bisa
  memakan menit). Tidak ada angka throughput hosted/SLA yang dapat
  dijanjikan.
- Jumlah request per-baris benchmark tidak tercatat (`null` di
  `data/metrics.json`); throughput serial-equivalent bukan throughput
  konkuren terukur.
- Tidak ada uji beban REST/MCP, profil memori berkelanjutan, atau batas
  latensi yang ditegakkan CI.

**Kriteria keluar ke ready:** pengukuran beban pada provider nyata dengan
ukuran batch representatif, anggaran request per baris tercatat, dan
batas latensi/throughput yang dinyatakan sebagai hasil ukur bertanggal,
bukan jaminan.

## Gerbang E — Experience: conditional

**Kriteria lulus penuh:** pengguna sasaran dapat memasang, memahami
verdict, dan mengintegrasikan tanpa membaca sumber, dengan dokumen yang
selaras versi.

**Bukti:**

- Permukaan lengkap untuk evaluasi: web statis, CLI dengan exit code,
  MCP 19 tool, REST `rest@1` dengan skema mesin, SDK subpath, contoh
  gateway/wallet/SDP/CI-CD/MCP/TypeScript, onboarding dan panduan
  integrasi (`docs/developer-onboarding.md`, `docs/integration-guide.md`).
- Kode error stabil dan terdokumentasi (`docs/error-codes.md`);
  provenance dan peringatan GO-bukan-jaminan di semua permukaan.
- Dokumen V4 ini menambah ringkasan produk, model ancaman/keamanan,
  deployment, troubleshooting, gerbang kualitas, dan kerangka RC.
- rc.2 (disegarkan): snippet docs/contoh memakai impor relatif clone
  (tanpa specifier bare `stellar-gatecheck` yang menunjuk proyek lain),
  contoh memakai `HorizonProvider`, satu perintah REST kanonis
  (`node cli.mjs rest [port]`), halaman evidence punya ringkasan statis
  tanpa JavaScript + label benchmark dijelaskan, UX mobile diperbaiki
  (pill session tidak overflow, dashboard kosong ringkas, interval
  render hanya saat berubah, anchor nav mobile terjangkau), dan
  penilaian evolusi repo terdokumentasi (`docs/repository-evolution.md`).

**Yang gagal/kurang:**

- npm kini sinkron dengan repo: `stellar-gatecheck@2.1.7` terbit
  17 Des 2026 (maintainer mzul7734, terverifikasi registry),
  jadi pengguna npm mendapat pengerasan v2.1.1–v2.1.7 tanpa
  clone. Video demo menampilkan v2.1.7
  (https://youtu.be/Q1wrjvLM3ss, 104 dtk, terupload 21 Des 2026).
- Deklarasi TypeScript mencakup 36/36 ekspor, tetapi API dinamis
  dinyatakan permisif (`any`) — kontrak terdokumentasi tetap di
  `docs/api.md`, bukan di tipe.
- `docs/metrics.md` menampilkan baris gabungan 154 di tabel utama
  (berlabel jangan-headline, tetapi mudah salah kutip melawan aturan
  per-tier). Dokumen versi/angka disapu sinkron ke v2.1.7 pada
  17 Des 2026 (benchmark/held-out/wild/tools/tes/versi); dokumen
  historis bertanggal (release notes lama, audit v0.9.1, master-upgrade)
  sengaja mempertahankan angka zamannya.
- Tidak ada bukti uji pengguna; pengalaman dinilai dari artefak, bukan
  dari pengguna nyata.

**Kriteria keluar ke ready:** npm diterbitkan sinkron dengan versi
repo terbaru (tercapai 17 Des 2026: v2.1.7), cakupan tipe yang
diputuskan dan dilengkapi/dinyatakan, dokumen tertinggal di atas
diselaraskan, dan minimal satu evaluasi pengembang eksternal tercatat.

## Gerbang F — Adoption: not ready

**Kriteria lulus penuh:** bukti pengguna/integrasi nyata yang
terdokumentasi dengan persetujuan, dan jalur distribusi yang dapat
diandalkan pengguna.

**Bukti yang ada:** riset pasar dan perbandingan kompetitor di repo;
desain program pilot etis dengan target 10 wawancara / 5 evaluasi
pengembang / 3 batch pilot / 2 integrasi SDK / 1 pilot terdokumentasi
(`docs/pilot-validation.md`); contoh integrasi yang dapat dijalankan.

**Yang gagal (gerbang ini memang belum lulus):**

- Pilot: **nol**. Target program adalah tujuan, bukan hasil.
- npm: `stellar-gatecheck@2.1.7` terbit 17 Des 2026
  (maintainer mzul7734, terverifikasi registry, dist-tag latest
  2.1.7) — distribusi berfungsi dan sinkron dengan repo, tetapi
  unduhan/pengguna belum terbukti.
- CI: berjalan hijau di GitHub Actions dengan badge README yang dapat
  dirujuk pengguna (run 49726816183).
- Tidak ada integrasi eksternal, testimoni, atau data penggunaan yang
  tercatat di repo. Simulasi penghematan bukan bukti adopsi/nilai.
- Adapter SDP contoh, bukan plugin resmi; tidak ada akses instans SDP
  produksi.

**Kriteria keluar ke conditional/ready:** minimal satu pilot atau
integrasi eksternal terdokumentasi dengan persetujuan (termasuk hasil
negatif), distribusi yang diputuskan dan berfungsi, dan CI yang berjalan.
Sampai itu, klaim adopsi apa pun tidak didukung bukti repo.

## Cara membaca gerbang ini

Status gerbang adalah penilaian pada 2.1.7, bukan janji roadmap.
Adoption (gerbang F) tetap **not ready**: pilot nol — npm terbit,
CI hijau, dan deklarasi TypeScript 36/36 ekspor adalah
bukti rekayasa, bukan bukti adopsi. Menaikkan
status memerlukan bukti baru di repo (tes, data bertanggal, dokumen
selaras), bukan sekadar perubahan kata. Setiap rilis berikutnya sebaiknya
memperbarui tabel ringkasan dan menyebut bukti yang mengubah status.
