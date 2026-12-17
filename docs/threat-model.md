# Model Ancaman — Stellar Gatecheck

> Cakupan: repo pada versi **2.1.7** (npm v2.1.7 terbit 17 Des 2026). Dokumen ini memetakan aset, aktor,
> batas kepercayaan, dan ancaman terhadap implementasi yang ada, beserta
> mitigasi yang benar-benar ada di kode dan risiko sisa. Ini bukan audit
> eksternal; audit keamanan sebelumnya adalah self-audit proyek
> (`docs/security-v091.md`, `docs/security-audit.md`). Kontrol yang
> dirancang untuk menjawab ancaman ini dirinci di `docs/security-model.md`.

## 1. Aset yang dilindungi

| Aset | Mengapa penting | Catatan |
|---|---|---|
| Dana pengguna | Verdict yang salah dapat membuat pengguna menandatangani pembayaran yang gagal, salah aset, atau tidak terkredit. | Produk tidak memegang dana/kunci; risiko adalah **keputusan** yang diambil berdasarkan output. |
| Integritas verdict & repair plan | `GO` palsu adalah kegagalan terburuk; rencana repair yang salah dapat mengunci reserve (claimable/sponsor) atau mengarahkan signer ke langkah yang keliru. | Setiap verdict membawa provenance + receipt digest. |
| Materi penandatanganan unsigned (XDR/SEP-7) | XDR yang diubah dapat mengarahkan dana ke tujuan/jumlah lain saat ditandatangani wallet. | XDR selalu unsigned; wallet pengguna adalah titik kontrol dana satu-satunya. |
| Record persetujuan manusia | Persetujuan palsu/replay dapat membuat agen memperoleh handoff untuk pembayaran yang tidak disetujui manusia. | Digest mengikat konsistensi, bukan identitas; host membatasi persetujuan. |
| Ketersediaan permukaan (REST/MCP/batch) | Amplifikasi request ke Horizon/RPC, batch raksasa, atau body besar dapat menghabiskan kuota dan memblokir pengguna sah. | Rate limit per-proses/per-IP; bukan perlindungan terdistribusi. |
| Data pembayaran pengguna | Alamat, jumlah, memo, dan CSV disbursement sensitif secara operasional/privasi. | Tidak ada analitik/telemetri di kode produk; data pergi ke provider ledger yang dipilih (Horizon/RPC) sebagai query read-only, dan ke host yang menjalankan permukaan. |
| Reputasi/kepercayaan pada label | Label `PROVABLY_DEAD`, `RISKY`, atau status registry yang berlebihan dapat menyebabkan tindakan keliru (mis. menganggap dana hilang atau aset aman). | Label dibuat konservatif; registry tidak pernah berlabel "aman". |

Yang **bukan** aset produk: secret key pengguna (tidak pernah diminta,
disimpan, atau ditransmisikan; siapa pun yang memintanya atas nama proyek
ini adalah penipu — `SECURITY.md`), dan dana dalam kustodi (tidak ada).

## 2. Aktor dan kemampuan

| Aktor | Kemampuan yang diasumsikan |
|---|---|
| Penerima/issuer jahat atau ceroboh | Menerbitkan aset look-alike (kode sama, issuer lain), mengaktifkan clawback/freeze, tidak membuat trustline, akun pooled memo-required. |
| Agen AI yang tidak tepercaya / terkompromi | Memanggil tool MCP, menyusun proposal dan record persetujuan yang konsisten secara digest, menyisipkan instruksi dalam memo/kode aset/CSV, mencoba parameter host-only. |
| Pemanggil REST/MCP jahat | Mengirim argumen berbahaya, batch maksimum berulang, body besar, XDR cacat/bertanda tangan, string berbentuk secret. |
| Provider ledger yang basi, lagging, atau bermusuhan | Mengembalikan data lama, tidak konsisten antar-replika, malformed, 429/timeout, atau nilai yang menguntungkan penyerang (mis. reserve negatif, flag hilang). |
| Penyerang jaringan/host | Mengubah XDR/receipt/record persetujuan di antara pemeriksaan dan penandatanganan; memutar ulang persetujuan setelah restart; mengompromikan CDN yang melayani SDK untuk web. |
| Operator yang salah konfigurasi | Bind REST non-loopback tanpa token, membiarkan agen membuat record atestasi, memakai nonce store bersama antar-proses, memperlakukan `ERROR`/`RISKY` sebagai `GO`, menandatangani XDR basi. |
| Rantai pasok | Dependensi transitif rentan (contoh nyata: axios 1.20.0 yang dipin SDK, 16 advisory, dimitigasi override 1.22.0 di v0.9.3), nama paket npm yang mirip milik pihak lain. |

Di luar cakupan: keamanan wallet/signer pengguna, keamanan protokol
Stellar dan Horizon/RPC itu sendiri, dan kebenaran isi memo di luar ledger.

## 3. Batas kepercayaan

```text
CSV / argumen agen / body REST  ──tidak tepercaya──►  Guardian + validasi
Horizon / RPC (provider)        ──tidak tepercaya──►  Provider + freshness gate
Memo, kode aset, sel CSV        ──data, bukan instruksi──►  verdict engine
Record persetujuan              ──diassert host, bukan dibuktikan modul──►  approval
XDR unsigned                    ──diperiksa struktural──►  wallet manusia (kontrol dana)
Host aplikasi                   ──wajib membatasi persetujuan ke manusia terautentikasi
```

Prinsip yang ditegakkan kode: data yang tidak terbaca/basi/malformed
menurunkan verdict ke `RISKY`/`ERROR`, tidak pernah menjadi `GO` diam-diam;
kapabilitas provider yang tidak ada menghasilkan error bertipe, bukan data
parsial; network kustom tanpa passphrase eksplisit ditolak agar XDR tidak
ditandatangani untuk network yang salah.

## 4. Ancaman, mitigasi di repo, dan risiko sisa

| # | Ancaman | Mitigasi yang ada | Risiko sisa (jujur) |
|---|---|---|---|
| T1 | **`GO` palsu** karena data basi/tidak terbaca/malformed (reserve, fee, ledger, flag issuer, liabilities RPC). | Freshness gate dua arah (ledger basi >60 dtk, waktu masa depan/sampah, regresi sequence, span chunk), validasi skema provider, `evaluatePayment` fail-closed tanpa konteks freshness/issuer/source, fee floor 100 stroops, liabilities RPC dari `ext.v1` (v0.9.2). Regresi di `test/v081-hardening.test.mjs`, `test/v092-hardening.test.mjs`. | Bukti kebenaran adalah 613 tes + ground truth seeded 54/54 + signer 3/3 + SEP-41 23/23 terpisah + benchmark per-tier (mock 0 FN/10 FP run ulang 17 Des 2026, testnet 1 FN preserved) dan held-out #1–#6 dengan miss diterbitkan (#4 blind exact 73,4%, #5 exact 96,0% sesudah perbaikan umum v2.1.2, #6 exact 93,5% sesudah perbaikan umum v2.1.6, hash-lock sebelum perbaikan). Bukan bukti formal; keadaan ledger dapat berubah setelah pemeriksaan. |
| T2 | **Aset look-alike** (kode sama, issuer penipu) lolos sebagai pembayaran sah. | Registry 19 kode issuer terverifikasi (bukti Horizon per entri; MGUSD/USDe/DAI/WBTC/XAUT/EURT sengaja tak terdaftar); ketidakcocokan issuer/kasus/`XLM` ber-issuer → `RISKY`. | Registry tidak lengkap; kode tak terdaftar tidak mendapat verdict look-alike. `RISKY` adalah bukti, bukan bukti penipuan; pengguna dapat tetap mengabaikannya. |
| T3 | **Dana tiba tanpa kredit** (memo-required tanpa memo) atau memo salah isi. | Deteksi SEP-29 `config.memo_required`; repair meminta memo dari pengguna, tidak pernah mengarang memo. | Isi memo tidak dapat dibuktikan benar on-chain. |
| T4 | **Prompt injection** lewat memo, kode aset, sel CSV, atau string tak tepercaya lain agar agen menyetujui/mengirim. | `sanitizeUntrusted` melabeli string sebagai data; `looksLikeInjection` menandai pola; Guardian memvalidasi argumen dan menolak parameter reserved host-only. | Deteksi pola bukan jaminan; host/agen tetap wajib memperlakukan semua string ledger/CSV sebagai data. |
| T5 | **Agen menyetujui proposalnya sendiri** (record persetujuan fabrikasi yang konsisten digest). | Label `approvedBy` saja ditolak; wajib atestasi host (`host_session`/`host_signature`) atau `trustedVerifier` host; verifier non-afirmatif fail-closed (v0.9.1); digest mengikat proposal/pembayaran/langkah/XDR persis/network/nonce. | **Batas identitas host tidak terpecahkan di modul**: server MCP stdio tidak dapat membuktikan manusia menyetujui. Tanpa host yang membatasi atestasi ke manusia terautentikasi, record dapat difabrikasi agen. Ini risiko sisa terbesar untuk alur agen. |
| T6 | **Replay persetujuan**, termasuk setelah restart atau handoff konkuren. | TTL proposal maks. 30 menit, umur persetujuan maks. 5 menit saat handoff, gatecheck segar ≤120 dtk yang tidak memburuk, anti-replay in-process, nonce store persisten opsional (`createFileNonceStore`, fail-closed bila korup), mutex handoff di MCP. | Tanpa `GATECHECK_NONCE_STORE_PATH`/store host, perlindungan replay hanya per-proses. File store berasumsi satu penulis; multi-host wajib store host dengan consume atomik. |
| T7 | **XDR diubah** antara persetujuan dan penandatanganan, atau XDR bertanda tangan/kedaluwarsa/ber-sumber asing disajikan ke signer. | Digest XDR persis terikat persetujuan; `validateUnsignedXdr` menolak envelope bertanda tangan, timebound kedaluwarsa/belum berlaku (skew maks. 300 dtk), operasi di luar allowlist, sumber operasi asing, memo/op berlebih; REST/MCP hanya mengizinkan `expectedSource` dari pemanggil. XDR hasil bangun di-round-trip-validasi. | Envelope tidak mengenkode passphrase; wallet wajib mengonfirmasi network saat menandatangani. XDR unsigned tanpa persetujuan memang dapat dibuat siapa pun dengan SDK (bukan bypass persetujuan; gerbang melindungi semantik handoff). |
| T8 | **Secret bocor** lewat argumen tool, CSV, log, atau record kegagalan. | Pemindaian secret rekursif Guardian (kunci berbentuk secret dan string seed `S...` ditolak di kedalaman mana pun), redaksi secret di verdict/laporan, `sanitizeFailureRecord` membuang memo/alamat/email/materi secret, kunci seeding testnet hanya di memori. | Redaksi berbasis pola; pengguna yang menempel secret ke tempat lain di luar permukaan ini tidak terlindungi. |
| T9 | **Amplifikasi/DoS** ke provider lewat batch 500 baris berulang, body besar, CSV raksasa. | Batch maks. 500 baris/panggilan MCP/REST, body REST maks. 1 MB default, CSV maks. 10.000.000 karakter/100.000 baris default, rate limit 120/menit (MCP per-proses, REST per-IP) plus budget upstream per-baris 2.000/menit default, antrean tool MCP terbatas (default 4), concurrency batch di-clamp 1–32. | Limit per-proses/per-IP; serangan terdistribusi membutuhkan proxy/WAF operator. Kuota Horizon publik tetap batas praktis (throughput bervariasi; satu run 500 baris/27,31 dtk di bawah cap pacing sendiri, batch 500 tujuan unik tetap bisa memakan menit). |
| T10 | **REST terekspos tanpa autentikasi** menjadi proxy amplifikasi terbuka. | Bind default 127.0.0.1; bind non-loopback tanpa `opts.authToken`/`GATECHECK_AUTH_TOKEN` ditolak (termasuk `listen(port, host)` eksplisit); token Bearer wajib untuk semua route kecuali `GET /health`. | Kode memakai HTTP polos (`node:http`), tanpa TLS. Eksposur di luar loopback wajib TLS + autentikasi di proxy operator; opsi `allowUnauthenticatedNonLoopback` adalah opt-out eksplisit yang berbahaya bila disalahgunakan. |
| T11 | **Provider berbohong/lagging** atau replika tidak konsisten menghasilkan verdict untuk keadaan yang tidak ada. | Snapshot window per-chunk dengan ledger pembuka/penutup, pemeriksaan regresi/span/cache-lag, cache TTL 15 dtk terikat ledger, circuit breaker + backoff/jitter/`Retry-After`, dedupe in-flight, statistik request. | Satu provider tetap satu sumber kebenaran; tidak ada kuorum multi-provider. Horizon adalah jalur utama; RPC parsial. rc.3 menambah truncasi pagination eksplisit, provenance cache-404, dan paritas error Horizon/RPC agar data parsial/basi tidak diam-diam lengkap. |
| T12 | **Klasifikasi claimable salah**: menandai dana hidup sebagai `PROVABLY_DEAD`, atau sebaliknya melewatkan dana terdampar. | Evaluasi predicate eksak atas waktu ledger masa depan dan semua anchor `rel_before` yang konsisten; malformed/tidak dikenal → `UNKNOWN`; clawback aktif → `RECOVERABLE_BY_ISSUER`; fuzz 3.000 predicate dan ground truth 12/12 tercatat di repo. | Data yang tidak lagi diekspos Horizon menghasilkan `UNKNOWN` (konservatif, mungkin melewatkan kasus). Nilai aset tidak dihargai dalam scan. |
| T13 | **CSV formula injection** pada manifest/ekspor yang dibuka di spreadsheet, dan CSV malformed yang mengubah arti baris. | Parser RFC4180 tunggal (`src/csv.js`), output CSV aman-formula, error parse dengan nomor baris, cap ukuran/baris. | Konsumen hilir yang mengimpor ulang tanpa sanitasi tetap tanggung jawab operator. |
| T14 | **Rantai pasok**: dependensi rentan, paket npm nama sama milik pihak lain, SDK web dari CDN diubah. | Satu dependensi runtime; lockfile; override axios 1.22.0 (v0.9.3) setelah cek advisory manual; paket resmi `stellar-gatecheck@2.1.7` maintainer mzul7734 (terbit 17 Des 2026, terverifikasi registry); verifikasi maintainer sebelum instal. | `npm audit` **belum terverifikasi** (registry policy 403 di lingkungan build; cek manual bukan pengganti). CI `.github/workflows/ci.yml` ter-track dan berjalan di GitHub Actions (typecheck + tes + verify:benchmarks, permissions contents:read). SDK web dimuat dari jsDelivr tanpa SRI di `app.js`. Paket terbit tanpa provenance rilis npm (publish via token granular, bukan CI OIDC). |
| T15 | **Privasi**: alamat/jumlah/memo bocor ke pihak ketiga atau tersimpan tanpa persetujuan. | Tidak ada analitik/telemetri di kode produk; pembacaan ledger keyless; program pilot berbasis persetujuan (`docs/pilot-validation.md`). | Query ke Horizon/RPC publik mengungkap alamat yang diperiksa ke operator provider dan pengamat jaringan; CSV yang diunggah ke web diproses di browser tetapi lookup-nya keluar. Operator REST/MCP melihat data yang dikirim ke mereka. |
| T16 | **Kesalahan operator** memperlakukan output sebagai jaminan: menandatangani setelah jeda lama, mengabaikan `RISKY`, memakai repair basi. | Peringatan "GO is not a guarantee" di CLI/web/MCP/SDK, provenance + rekomendasi periksa ulang 60 dtk, pill freshness web basi >60 dtk, repair segar via `buildRepairPlanFresh` menolak verdict basi, XDR basi ditolak chain `tx_bad_seq` (terbukti ground truth). | Tidak ada mekanisme yang dapat memaksa pengguna memeriksa ulang; fee estimate adalah mode/p90 ledger terakhir, bukan kuotasi; fee advisory rc.3 berlabel asumsi dan wallet pemilik fee akhir; anomaly scan heuristik bukan probabilitas. |

| T17 | **SSRF / secret bocor lewat webhook keluar** (URL jahat, DNS rebinding, redirect ke ruang privat, secret di log). | Webhook opt-in host-only tanpa pemicu MCP/REST; https + publik-saja untuk IP dan semua jawaban DNS, DNS-pinning dengan verifikasi TLS hostname, redirect tak pernah diikuti, HMAC+timestamp, retry terbatas, secret tak muncul di hasil/error/log, payload berisi secret/seed ditolak. | Tanpa outbox persisten: host yang tidak mengantre durabel dapat kehilangan event; custom transport host wajib menghormati URL/IP tervalidasi dan tidak mengikuti redirect. |
| T18 | **Agen melonggarkan policy-nya sendiri / memecah pembayaran** untuk lolos limit harian. | Policy gate MCP server-side opt-in (`GATECHECK_POLICY_PATH`): policy host ditegakkan sebelum ledger read, `DENY` menolak, `REQUIRE_APPROVAL` menolak repair XDR langsung, baris batch mengakumulasi spend intra-batch, knob policy di argumen tool ditolak, file/state rusak fail-closed. | Tanpa env var tidak ada policy yang ditegakkan; kebenaran state spend harian dan file policy adalah tanggung jawab host. |
| T19 | **Readiness signer salah** (multisig ditandatangani signer kurang, `op_bad_auth`) atau klaim SEP-41/federation berlebihan. | `signer-readiness` fail-closed `unknown` bila signers/thresholds hilang/malformed (termasuk akun RPC), ground truth testnet 2-of-2 3/3; SAC derivasi via SDK injeksi + verifikasi SEP-41/SAC minimal fail-closed rc.7; federation SEP-2 read-only berlabel klaim server domain; destinasi `C...`/`name*domain` finding eksplisit. | Kepemilikan kunci signer tidak dapat dibuktikan dari data ledger; transfer/admin SEP-41 teruji ground truth testnet 23/23 (SAC PF41) tetapi token Wasm generik hanya mock-tested dan modul tidak terhubung ke verdict inti; server federation dapat berbohong. |

## 5. Asumsi keamanan

1. Wallet/signer pengguna memeriksa tujuan, jumlah, aset, dan network
   sebelum menandatangani; Gatecheck tidak menggantikan pemeriksaan itu.
2. Host MCP/agen membatasi pembuatan atestasi persetujuan ke manusia
   terautentikasi dan tidak membiarkan agen membuat record atestasi.
3. Operator REST yang mengekspos layanan di luar loopback menyediakan TLS,
   autentikasi, dan pembatasan terdistribusi di depannya.
4. Jam sistem host cukup akurat untuk pemeriksaan TTL/freshness (toleransi
   skew persetujuan dan timebound dinyatakan di kode).
5. Provider ledger yang dipilih operator adalah sumber yang diterima
   operator; verdict hanya sebaik data provider pada ledger yang tercatat.

## 6. Yang secara eksplisit tidak diklaim

- Tidak ada audit eksternal/penetration test pihak ketiga.
- Tidak ada klaim aman absolut atau siap produksi hosted.
- Receipt digest bukan tanda tangan; atestasi host tanpa `trustedVerifier`
  bukan bukti kriptografis identitas manusia.
- Simulasi penghematan dan sampel kegagalan historis bukan bukti
  pencegahan atau penghematan nyata.
