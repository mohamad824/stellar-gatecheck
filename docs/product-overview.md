# Ringkasan Produk — Stellar Gatecheck

> Status dokumen: disinkronkan terhadap repo pada versi **2.1.7**
> (`package.json`, `src/version.js`). Dokumen ini hanya menyatakan hal yang
> dapat ditelusur ke kode, tes, atau data di repo. Stellar Gatecheck
> v2.1.7 adalah fitur operator (ranked repair, batch
> intelligence+, explain EN/ID) di atas v2.1.6 reset
> duplikat/eksponen/held-out #6, v2.1.5 muxed W/SEP-8/allowance,
> dan pengerasan teknis v2.1.4/v2.1.3/v2.1.2/v2.1.0 rename; npm masih
> melayani `stellar-gatecheck@2.1.0` terbit 16 Des 2026 (maintainer
> mzul7734), v2.1.7 belum publish,
> belum mempunyai pilot
> yang terdokumentasi, dan tidak diklaim siap produksi sebagai layanan
> hosted.

## 1. Apa produk ini

Stellar Gatecheck adalah lapisan pemeriksaan **sebelum pembayaran Stellar
ditandatangani**. Pengguna memasukkan satu pembayaran atau batch CSV, lalu
menerima verdict per baris:

| Verdict | Arti |
|---|---|
| `GO` | Tidak ditemukan temuan gagal/risiko pada data ledger yang terbaca dan segar. **Bukan jaminan** pembayaran akan berhasil; periksa ulang tepat sebelum menandatangani. |
| `RISKY` | Pembayaran mungkin berhasil tetapi ada bahaya (mis. issuer look-alike, clawback), atau data tidak cukup/basi untuk membuktikan `GO`. |
| `WILL_FAIL` | Temuan ber-severity `fail` memprediksi operasi gagal, atau dana tiba tanpa kredit (memo-required tanpa memo/muxed id). |
| `ERROR` | Pemeriksaan itu sendiri tidak selesai (mis. provider gagal, batch dibatalkan). Tidak boleh diperlakukan sebagai `GO`. |

Untuk baris non-`GO`, Repair Plan Engine menyusun langkah perbaikan
berurutan dan berlabel signer (pengirim, penerima, issuer, sponsor), dengan
status kondisional `GO_AFTER_REPAIR`, `BLOCKED_ON_RECIPIENT`,
`BLOCKED_ON_ISSUER`, atau `WILL_FAIL_NO_REPAIR`, serta XDR **unsigned** per
langkah bila diminta. Produk ini tidak memegang kunci, tidak menandatangani,
tidak menyimpan dana (no custody), dan tidak mengirim transaksi.

Selain verdict pembayaran, repo memuat audit claimable balance yang
terdampar (*stranded*), intelijen batch/aset/kegagalan historis, optimizer
batch, simulasi penghematan berbasis asumsi, contoh adapter SDP, dan alur
persetujuan manusia untuk agen MCP.

## 2. Masalah yang ditangani

Pemeriksaan kesiapan penerima/pengirim yang diimplementasikan di
`src/core.js` dan `src/provider.js` meliputi, antara lain:

- validasi lokal alamat G/M, jumlah desimal polos (maks. 7 digit pecahan,
  dalam batas int64 stroops), kode aset 1–12 alfanumerik, issuer, dan memo
  maks. 28 byte;
- akun tujuan tidak ada (`op_no_destination`), trustline tidak ada
  (`op_no_trust`), trustline belum diotorisasi (`op_not_authorized`), dan
  jumlah melebihi sisa kapasitas trustline (`op_line_full`, dihitung persis
  dalam stroops termasuk buying liabilities);
- memo-required SEP-29 tanpa memo/muxed id (dana tiba tanpa kredit);
- issuer look-alike terhadap registry issuer dikenal (19 kode terverifikasi: USDC, EURC,
  PYUSD, AQUA, yXLM, BENJI, USDT0, yUSDC, yETH, yBTC, SHX, MOBI, ARST,
  NGNC, FRED, LSP, CETES, USTRY, USDGLO), termasuk varian huruf kecil dan aset
  berkode `XLM` dengan issuer;
- flag issuer clawback/freeze/auth-required, issuer tidak ditemukan, dan
  flag yang tidak terbaca (tidak pernah menjadi `GO` diam-diam);
- kesiapan pengirim bila `source` diberikan: akun ada, trustline pengirim,
  otorisasi, saldo spendable setelah selling liabilities, reserve, dan fee;
- agregasi batch: baris ke tujuan yang sama berbagi kapasitas trustline,
  baris dari pengirim yang sama berbagi saldo dan fee kumulatif, duplikat
  ditandai;
- provenance pada setiap verdict (nomor ledger, waktu tutup ledger, waktu
  pemeriksaan, sumber data, freshness/uncertainty, masa berlaku) dan receipt
  digest SHA-256 atas JSON kanonik. Receipt adalah bukti anti-rusak
  (*tamper-evident*) tentang apa yang diperiksa, bukan tanda tangan dan
  bukan bukti pembayaran akan berhasil.

Batas penting: isi memo tidak dapat dibuktikan benar dari ledger; registry
19 kode tidak lengkap (MGUSD/USDe/DAI/WBTC/XAUT/EURT sengaja tak terdaftar) (kode tak terdaftar tidak mendapat verdict look-alike
ke arah mana pun); tanpa `source`, pengirim tidak diperiksa.

## 3. Permukaan produk

| Permukaan | Implementasi | Catatan jujur |
|---|---|---|
| Web statis | `index.html`, `app.js`, `styles.css`, modul `src/` | Browser memanggil Horizon langsung (keyless, CORS). XDR dibangun dengan SDK yang dimuat dari CDN jsDelivr versi 17.5.0 di `app.js`; tidak ada proxy/API key. Repo menyatakan demo di GitHub Pages; audit ini tidak memverifikasi ketersediaan live-nya. |
| CLI | `cli.mjs` | Perintah: `check`, `path-quote`, `batch`, `audit-claimable`, `demo`, `simulate-savings`, `sdp-gate`, `asset`, `intelligence`, `optimize`, `failures`, `rest`, plus `--version`/`--help`. Exit code 1 bila ada `WILL_FAIL`/`ERROR` pada batch; `demo` keluar 1 secara desain. |
| SDK/library | `package.json` `exports` (root + 35 subpath) | Diimpor dari npm (`stellar-gatecheck@2.1.0`, terbit 16 Des 2026, maintainer mzul7734; v2.1.7 belum publish) atau clone repo. |
| MCP | `mcp.mjs` (stdio JSON-RPC 2.0, protokol `2024-11-05`) | 19 tool; policy gate server-side opt-in (`GATECHECK_POLICY_PATH`); read-only kecuali pembuatan proposal dan signing handoff yang mensyaratkan record persetujuan manusia. Host wajib membatasi persetujuan ke manusia terautentikasi. |
| REST | `src/rest.js`, skema `stellar-gatecheck/rest@1` | 10 route (`GET /health`, `GET /v1/schema`, 8 route `POST /v1/...`). Bind default loopback; bind non-loopback tanpa token ditolak. Ini server yang dijalankan operator sendiri, bukan layanan hosted yang disediakan proyek. |
| Contoh integrasi | `examples/` | Gateway, wallet handoff, SDP gate, CI/CD contoh, klien MCP, TypeScript. Contoh SDP **bukan plugin resmi SDF** dan tidak mempunyai akses ke instans SDP produksi. |

## 4. Kemampuan per modul

Rincian lapisan dan modul ada di `docs/architecture.md`. Ringkasnya:

- **Verdict & repair** — `src/core.js`, `src/repair.js`,
  `src/repair-simulation.js`, `src/xdr.js`, `src/tracking.js`.
- **Claimable audit** — `src/claimable.js`: klasifikasi konservatif
  `PROVABLY_DEAD` hanya bila setiap predicate claimant terbukti tidak akan
  pernah terpenuhi pada semua anchor waktu pembuatan yang konsisten dan
  clawback nonaktif; selain itu label lebih lemah atau `UNKNOWN`.
  `PROVABLY_DEAD`/`UNKNOWN` tidak pernah masuk rencana reclaim.
- **Intelijen** — `src/intelligence.js`, `src/batch-optimizer.js`,
  `src/asset.js`, `src/failure-intelligence.js`, `src/savings.js`,
  `src/metrics.js`, `src/benchmark-v2.js`. Prediksi kegagalan secara
  eksplisit tidak dimodelkan (`prediction.status: "not_modeled"`); simulasi
  penghematan adalah model asumsi, bukan penghematan terbukti.
- **Guardian & approval** — `src/guardian.js`, `src/approval.js`,
  `src/nonce-store.js`, `src/concurrency.js`.
- **Provider ledger** — `src/provider.js`: `HorizonProvider` (kapabilitas
  penuh) dan `RpcProvider` (Stellar RPC via SDK yang diinjeksikan, celah
  kapabilitas dinyatakan sebagai error bertipe, tidak pernah data parsial).
  `HorizonClient` adalah alias kompatibilitas dari `HorizonProvider`.

## 5. Bukti yang ada di repo

Angka berikut hanya dari repo; benchmark **per-tier**, tidak digabung
lintas provenance/tanggal.

| Bukti | Hasil tercatat |
|---|---|
| Tes otomatis | **613 tes**, lulus pada master v2.1.7 (`npm test`, `node --test`). |
| Signer readiness | Ground truth testnet 2-of-2 **3/3** (`data/signer-validation.json`), terpisah dari 54/54. |
| Benchmark sebelum/sesudah rc.4 | Tier mock di-run ulang 16 Des 2026 pada kode rc.4: FPR 11,67%→6,67% (perbaikan akar sah), recall tetap 98,53%; testnet preserved verbatim, tidak di-run ulang. Verifikasi offline: `npm run verify:benchmarks` 144 checks, 0 gagal. |
| Ground truth testnet | **54/54**: 25 skenario penerima + 5 pengirim + 12 repair + 12 claimable (`data/validation.json`, `data/sender-validation.json`, `data/repair-validation.json`, `data/claimable-validation.json`, dijalankan 15 Des 2026). Skenario seeded, bukan akurasi akun liar. |
| Benchmark mock | 128 baris fixture terdesain (run ulang 17 Des 2026 pada kode v2.1.6): akurasi 92,19%, detection/recall 100,00%, FPR 16,67% (10 FP, 0 FN); median latensi 0,469 ms, p95 0,752 ms (komputasi lokal atas fixture). Turun dari run 16 Des (96,09%/98,53%/6,67%) karena tier mock belum diukur ulang sejak sebelum pengerasan fail-closed v2.1.2: baris eksponen F04 kini lulus, keketatan subentry/kode aset menandai 7 baris yang dulu GO. |
| Held-out terkunci hash | #1 93 baris akurasi 90,32%, precision 85,71%, recall 95,45% (9 miss diterbitkan); #2 198 baris akurasi 89,9%, precision 88,12%, recall 91,75%, exact 89,39% (21 miss diterbitkan); #3 208 baris exact 93,8%, akurasi biner 95,2%, precision 96,4%, recall 94,7%, F1 95,5% (13 miss diterbitkan; hash-lock eaa8ea7a… 2026-12-16T11:37:26Z sebelum perbaikan v2.1.1); #4 blind 192 baris exact 73,4%, F1 79,8% (51 miss diterbitkan; mekanisme segar membuka celah nyata); #5 202 baris exact 96,0%, precision 94,9%, recall 99,2%, F1 97,0% (8 miss diterbitkan; hash-lock sebelum perbaikan celah v2.1.2); #6 216 baris exact 93,5%, akurasi biner 95,4%, precision 97,6%, recall 94,5%, F1 96,0% (14 miss diterbitkan; hash-lock 101806cf… 2026-12-17T00:28:12Z sebelum perbaikan umum v2.1.6; run pertama exact 92,1%, satu bug runner ms-vs-detik diperbaiki transparan). #1–#5 kini regresi in-sample untuk mekanisme yang diperbaiki. |
| Wild mainnet (bukan akurasi) | 500 pembayaran nyata terbaru di-re-check read-only: GO 295 / RISKY 37 / WILL_FAIL 168 / ERROR 0, 40,94 dtk (12,2 baris/dtk). Campuran verdict pada state saat ini, bukan ground truth. |
| Throughput Horizon live | Satu run bentuk disbursement, cap pacing sendiri 20 req/dtk (bukan SLA): 50 baris 4,83 dtk, 100 baris 5,27 dtk, 500 baris 27,31 dtk (18,3 baris/dtk, nol error HTTP). |
| SEP-41 transfer/admin | Ground truth testnet **23/23** langkah (SAC PF41; simulasi memprediksi dua kegagalan), terpisah dari 54/54; token Wasm generik hanya mock-tested. |
| Benchmark testnet | 26 baris percobaan nyata (run 15 Des 2026, dipertahankan verbatim): akurasi 96,15%, recall 94,44%, FPR 0/8 (n kecil, interval kepercayaan lebar); median 664,684 ms, p95 2.784,72 ms termasuk pembacaan Horizon. |
| Baseline SDK | `sdkBuild` (konstruksi lokal saja) detection 19,12% mock / 16,67% testnet; `sdkMemoGuard` 22,22% pada baris testnet saja. `rpc.preflightPayment` terdokumentasi di SDK resmi tetapi tidak diekspor SDK 17.5.0, jadi belum menjadi baseline. |
| Scan claimable mainnet | 5.000 entri tertua: 2.780 (55,6%) `PROVABLY_DEAD`, mengunci 1.889,5 XLM reserve sponsor; didominasi token airdrop lama bernilai kecil. 1.000 entri terbaru: 837 claimable now, 96 recoverable by sponsor, 0 provably dead (`data/claimable-scan.json`). |
| Sampel kegagalan mainnet | 1.292 kegagalan operasi terklasifikasi dari 3.000 transaksi terpindai (702 gagal); 39,6% berkode yang dapat dideteksi gatecheck menurut klasifikasi repo. Observasional sesudah kejadian, bukan benchmark deteksi dan bukan bukti pencegahan. |
| Perf batch (mock) | Provider mock deterministik: 500 baris unik 145,6 ms / 513 upstream request (rc.5: 199,1 ms); 1.000 baris 287,1 ms / 1.023 request (rc.5: 385,1 ms); 500 baris duplikat atas 50 tujuan 101,1 ms / 63 request (rc.5: 193,9 ms) (`data/perf-batch.json`). Waktu absolut bervariasi antar-sesi; bukan jaminan latensi. |

Miss benchmark diterbitkan, bukan disembunyikan: lihat
`docs/benchmark.md` dan `data/benchmark.json`.

## 6. Pengguna sasaran dan bukan sasaran

Sasaran yang didukung bukti repo adalah tim disbursement/payroll, operator
batch, gateway/wallet yang menyematkan pemeriksaan, dan agen yang membayar
dengan persetujuan manusia. Riset pasar di repo (`docs/market-research.md`,
`docs/market-validation-report.md`) menyatakan permintaan terbukti untuk
kapabilitas gatecheck di dalam alur payout, **belum** untuk produk mandiri
berbayar. Jumlah pilot hari ini **nol** (`docs/pilot-validation.md` adalah
desain program, bukan hasil).

Bukan sasaran/bukan klaim:

- bukan wallet, executor, atau penandatangan; tidak pernah memegang kunci;
- bukan jaminan `GO` berhasil, bukan bukti aset `RISKY` adalah penipuan;
- bukan plugin SDP resmi, bukan layanan hosted, bukan paket npm tersedia;
- SEP-41/SAC: derivasi contract-id via SDK injeksi + verifikasi
  interface minimal live + ground truth transfer/admin testnet 23/23,
  tetapi modul tidak terhubung ke verdict inti dan token Wasm generik
  hanya mock-tested; federation SEP-2 read-only (klaim server domain);
  path payment hanya quote advisory, bukan eksekusi;
- registry issuer 19 kode dan tetap tidak lengkap; Horizon adalah provider utama dan RPC
  masih parsial (lihat `docs/provider-matrix.md`).

## 7. Cara menjalankan (dari clone)

Syarat: Node `>=22.12.0` (`engines` di `package.json`; selaras kebutuhan
SDK). Satu-satunya dependensi runtime adalah `@stellar/stellar-sdk`
`^17.5.0`, dengan `overrides` axios 1.22.0.

```bash
git clone https://github.com/mohamad824/stellar-gatecheck
cd stellar-gatecheck
npm install
npm test
node cli.mjs --version   # 2.1.7
npm run demo             # read-only mainnet; keluar 1 secara desain
```

Detail deployment per mode: `docs/deployment.md`. Pemecahan masalah:
`docs/troubleshooting.md`. Gerbang kualitas: `docs/quality-gates.md`.
Kerangka release candidate: `docs/release-candidate.md`.
