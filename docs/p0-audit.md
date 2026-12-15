# Audit P0 — Stellar Pre-Flight (16 Desember 2026)

Laporan audit keamanan/kebenaran P0 dan perbaikannya. Baseline sebelum
P0: **74/74 tes lulus**. Setiap temuan di bawah: severity, file,
reproduksi (perilaku sebelum), perbaikan, dan tes regresi yang
membuktikannya (`test/provider.test.mjs`, `test/p0-regression.test.mjs`).

Prinsip perbaikan: **GO hanya dari data yang benar-benar terbaca dan
segar.** Data tak terbaca tidak pernah diganti nilai asumsi; status
publik tetap `GO/RISKY/WILL_FAIL/ERROR`, ketidakpastian internal
dinyatakan sebagai `FRESH/STALE/INSUFFICIENT_DATA/PROVIDER_UNAVAILABLE`
di `provenance.freshness`, `provenance.uncertainty`, dan field
`uncertainty` pada finding terkait.

## Temuan

### P0-1 — Tidak ada abstraksi provider; Horizon bocor ke mana-mana
- **Severity:** Tinggi (arsitektur/keberlanjutan; Horizon mendekati EOL).
- **File:** `src/core.js`, `src/claimable.js`, `src/tracking.js`,
  `src/xdr.js`, `src/approval.js`, `src/asset.js`.
- **Reproduksi:** path Horizon (`/accounts/…`, `/transactions/…/operations`,
  `/claimable_balances?…`, `/assets?…`) dibangun di enam modul; migrasi
  RPC berarti mengubah semuanya; klaim README "terisolasi di satu modul"
  tidak akurat.
- **Perbaikan:** `src/provider.js` — antarmuka `LedgerProvider` dengan
  `HorizonProvider` (satu-satunya tempat path Horizon) dan `RpcProvider`
  (Stellar RPC via SDK terinjeksi, tetap dependency-free). Semua modul
  lain mengonsumsi record ternormalisasi. `asProvider()` mengadaptasi
  klien legacy/mock lama; `HorizonClient` tetap diekspor sebagai alias
  kompatibilitas. Kapabilitas yang tidak setara dinyatakan eksplisit di
  `PROVIDER_CAPABILITIES` dan melempar `ProviderError`
  `CAPABILITY_UNAVAILABLE`, bukan data parsial diam-diam:
  RPC tidak bisa listing claimable per sponsor/claimant, tidak punya
  statistik holder aset, tidak bisa enumerasi issuer per kode, dan
  konfirmasi operasi transaksi tidak tersedia; `getAccount` RPC hanya
  memuat native + trustline aset yang diminta (RPC tidak punya
  list-all-balances), base reserve RPC hanya dari `headerXdr`
  `getLatestLedger` bila tersedia (selain itu `null` = data tak cukup;
  terverifikasi live testnet/mainnet RPC: 5.000.000 stroops terbaca).
- **Tes:** provider RPC dengan SDK palsu (akun/trustline/ledger/fee/tx
  ternormalisasi), gap kapabilitas melempar error bertipe, adapter legacy.

### P0-2 — KRITIS: informasi tak tersedia bisa menghasilkan GO
- **Severity:** Kritis.
- **File:** `src/core.js` (`baseReserve()` gagal → `0.5`,
  `feeEstimate()` gagal → `null` lalu fallback fee `100` stroops,
  `latestLedger()` gagal → `null` tanpa finding).
- **Reproduksi:** mock Horizon yang gagal di `/ledgers` dan `/fee_stats`
  tetap memberi GO untuk pembayaran native dengan `source`, dihitung
  dengan reserve dan fee karangan.
- **Perbaikan:** tidak ada nilai asumsi di jalur verdict. Reserve tak
  terbaca → finding risk `base_reserve_unavailable`
  (`INSUFFICIENT_DATA`) bila relevan (native/source); fee tak terbaca
  dengan `source` → `fee_estimate_unavailable`; ledger tak terbaca →
  `ledger_unavailable`; ledger basi (>60 dtk, dapat diatur) →
  `stale_ledger_data` (`STALE`). Cek yang membutuhkan nilai hilang
  dilewati (bukan dihitung dengan tebakan), kecuali kegagalan yang
  tetap terbukti tanpa nilai itu (mis. saldo < jumlah sebelum
  reserve/fee tetap `op_underfunded`). `HorizonProvider.baseReserve()`
  kini mengembalikan `null`, bukan `0.5`.
- **Tes:** tiga regresi P0-2 (reserve/ledger, fee, stale) + ctx langsung
  tanpa data fee/reserve tidak bisa GO dengan source.

### P0-3 — Cache tanpa TTL; snapshot antar-panggilan tak konsisten
- **Severity:** Tinggi.
- **File:** `src/core.js` `HorizonClient.cache`.
- **Reproduksi:** proses panjang (REST/MCP) menyajikan verdict dari
  state akun berumur tak terbatas; akun/issuer/source/ledger dibaca
  pada ledger berbeda tanpa dicatat.
- **Perbaikan:** cache provider ber-TTL (default 15 dtk,
  `cacheTtlMs` dapat diatur, `0` menonaktifkan; `fresh:true` bypass;
  `clearCache()`). `preflightOne` membaca ledger sebelum+sesudah
  (fresh) dan mencatat `provenance.snapshot`
  `{ledgerBefore, ledgerAfter, spanLedgers, consistent}`; span >2
  ledger → risk `snapshot_inconsistent`. Batch memakai satu jendela
  snapshot bersama untuk semua baris.
- **Tes:** TTL expiry/refetch/fresh/clear dengan jam terinjeksi; span
  lebar menurunkan GO, span normal tetap GO + `consistent:true`.

### P0-4 — Repair plan tanpa revalidasi kesegaran
- **Severity:** Tinggi.
- **File:** `src/repair.js`, permukaan CLI/MCP.
- **Reproduksi:** verdict lama (masalah mungkin sudah hilang/berubah)
  tetap menghasilkan rencana repair + XDR.
- **Perbaikan:** `buildRepairPlan` menolak verdict yang menyatakan
  dirinya basi/tak cukup atau berumur >300 dtk (dapat diatur,
  `allowStaleVerdict` untuk perencanaan offline eksplisit) dengan
  blocker yang jelas; verdict `ERROR` tidak menghasilkan rencana.
  `buildRepairPlanFresh(resultOrInput, provider, opts)` menjalankan
  ulang pre-flight tepat sebelum merencanakan dan mencatat
  `plan.revalidation` (status lama vs segar, ledger, freshness).
  CLI `check --repair` dan MCP `preflight_repair` memakainya.
- **Tes:** verdict basi ditolak; revalidasi yang kini GO menghasilkan
  rencana GO tanpa langkah.

### P0-5 — XDR tanpa validasi round-trip; passphrase custom diam-diam PUBLIC; split membuang memo
- **Severity:** Kritis (XDR jaringan salah) / Tinggi.
- **File:** `src/xdr.js`, `src/claimable.js` (`buildReclaimXdr`),
  `src/repair.js` (params split tanpa memo).
- **Reproduksi:** URL Horizon custom → passphrase PUBLIC diam-diam;
  tranche split tidak membawa memo pembayaran; XDR hasil build tidak
  pernah didecode ulang sebelum ditampilkan. Bonus temuan: nilai memo
  SDK 17 terdecode sebagai bytes, sehingga ringkasan memo lama bisa
  menampilkan deretan byte.
- **Perbaikan:** `resolveNetworkPassphrase()` melempar error untuk
  jaringan custom tanpa `networkPassphrase` eksplisit. Setiap XDR
  (repair, reclaim, fee-bump) divalidasi round-trip
  (`validateBuiltXdr`): decode dengan passphrase sama, verifikasi
  source, tipe operasi, dan untuk pembayaran
  destination/amount/asset/memo; mismatch → throw, tidak ditampilkan.
  Params split kini membawa `memo`, tranche XDR menyertakannya.
- **Tes:** split memo terbaca kembali persis; URL custom ditolak di
  build/decode/wrap.

### P0-6 — Claimable: float presisi; readiness 100 alamat terpotong diam-diam
- **Severity:** Tinggi.
- **File:** `src/claimable.js`.
- **Reproduksi:** headroom readiness dihitung float
  (`limit - balance - buying < amount`); alamat claimant ke-101+
  tidak pernah dicek dan tampil `unknown` tanpa label.
- **Perbaikan:** aritmetika stroop eksak (BigInt) untuk readiness,
  reserve terkunci (`reserveLockedStroops`), dan ringkasan audit;
  reserve tak terbaca → `null`, bukan 0,5 karangan. Readiness mengecek
  **semua** alamat claimant unik (konkurensi maks 8) dan melaporkan
  `readinessChecked/readinessUnavailable/readinessComplete`.
- **Tes:** batas tepat 1 stroop (ready vs `op_line_full`); 120 alamat
  claimant semuanya dicek.

### P0-7 — Tracking: confirmed hanya dari `tx.successful`; overwrite hash; `allConfirmed` kosong true
- **Severity:** Tinggi.
- **File:** `src/tracking.js`.
- **Reproduksi:** hash tx sukses apa pun mengonfirmasi langkah apa pun;
  `markSubmitted` menimpa hash submitted; rencana kosong
  `allConfirmed:true`.
- **Perbaikan:** overwrite hash berbeda ditolak (hash sama idempoten;
  langkah gagal boleh resubmit, hash lama disimpan di
  `previousTxHashes`). Konfirmasi mensyaratkan `successful` **dan**
  operasi yang cocok dengan jenis langkah (`verification:
  "operation_matched"`); operasi tak cocok → status `mismatch`;
  operasi tak terbaca → tetap `submitted`/`unverified` kecuali caller
  eksplisit `allowSuccessfulOnly`. `allConfirmed` false untuk rencana
  kosong; ringkasan menambah `totalSteps/confirmedSteps`.
- **Tes:** overwrite, mismatch, match, operasi tak terbaca, rencana kosong.

### P0-8 — Tipe publik tak lengkap
- **Severity:** Sedang.
- **File:** `src/core.d.ts`, `package.json` exports.
- **Reproduksi:** subpath `repair/claimable/tracking/xdr` tanpa tipe;
  `Verdict` tanpa context/freshness; opsi provider tidak bertipe.
- **Perbaikan:** `src/provider.d.ts`, `src/repair.d.ts`,
  `src/claimable.d.ts`, `src/tracking.d.ts`, `src/xdr.d.ts`; core.d.ts
  diperluas (provenance freshness/snapshot/uncertainty, konteks
  evaluasi, opsi preflight); `exports` paket memakai kondisi `types`.
  Diverifikasi `tsc` 5.7 `--noEmit` bersih atas contoh pemakaian
  core+subpath (sekali pakai via npx, bukan dependensi baru).

### P0-9 — Klaim SDK salah: `rpc.preflightPayment` ada
- **Severity:** Sedang (kejujuran klaim kompetitif).
- **File:** `docs/benchmark.md`, `scripts/benchmark.mjs`,
  `docs/competitive-gap-analysis.md`, README.
- **Fakta terverifikasi 16 Des 2026:** dokumentasi resmi SDK
  (stellar.github.io/js-stellar-sdk) mendokumentasikan
  `rpc.preflightPayment(server, request)` — cek pembayaran klasik
  terhadap ledger saat ini via `getLedgerEntries` (+ base reserve dari
  `getLatestLedger` untuk XLM), hasil advisory, tanpa fee transaksi.
  Namun `@stellar/stellar-sdk` **17.5.0** yang terpasang/terbaru di npm
  saat audit **belum** mengekspornya (diverifikasi langsung dari modul
  terpasang). Jadi klaim lama "SDK tidak punya preflight pembayaran
  klasik" salah sebagai pernyataan umum dan kini dikoreksi di semua
  dokumen: benchmark yang diterbitkan membandingkan terhadap baseline
  build-only + memo-guard dan **belum** mencakup `preflightPayment`;
  benchmark berikutnya wajib memasukkannya sebagai baseline. Nilai
  tambah Pre-Flight yang tersisa harus dinyatakan sempit: batch +
  agregasi kapasitas/duplikat, verdict RISKY look-alike/clawback,
  repair plan + XDR, claimable audit, provenance/receipt, MCP/REST —
  bukan "satu-satunya preflight".
  `RpcProvider.preflightPayment()` tersedia sebagai cross-check
  advisory bila SDK terinjeksi menyediakannya.

## Yang sengaja tidak diubah
- Status publik dan kode finding lama dipertahankan (termasuk
  `horizon_error`) demi kompatibilitas; ketidakpastian adalah field
  tambahan.
- Fixture mock lama yang tidak menyajikan ledger/fee kini dilengkapi
  data terbaca — itu koreksi fixture, bukan pelonggaran: GO memang
  mensyaratkan data terbaca.
- Angka benchmark/ground-truth lama tidak ditulis ulang; koreksi
  P0-9 dinyatakan sebagai catatan, bukan pengukuran baru.
