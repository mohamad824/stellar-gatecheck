# Kerangka Release Candidate v1.0.0-rc — Stellar Gatecheck

> Dokumen ini adalah **kerangka** menuju calon rilis `v1.0.0-rc`, bukan
> pengumuman bahwa RC itu ada. Versi repo saat ini **2.1.7** (ranked repair/batch intelligence+/explain EN/ID di atas v2.1.6 reset duplikat/eksponen/held-out #6 dan v2.1.5 muxed W/SEP-8/allowance; npm masih v2.1.0 terbit 16 Des 2026, v2.1.7 belum publish; kerangka RC di bawah adalah catatan historis rc.1–rc.8); tag `v1.0.0-rc.8` terpisah dari
> `v1.0.0-rc.4`/`v1.0.0-rc.3`/`v1.0.0-rc.2`/`v1.0.0-rc.1`/`v0.9.3` (semua preserved); tidak ada
> publikasi npm, pilot, atau klaim siap produksi yang dibuat oleh
> dokumen ini. Penilaian gerbang ada di
> `docs/quality-gates.md`.

## 1. Penilaian kesiapan produksi (jujur, pada 2.1.7)

| Bentuk pemakaian | Penilaian | Dasar bukti repo |
|---|---|---|
| Library/prototipe yang dijalankan sendiri dari clone (CLI, SDK, MCP lokal, REST loopback) | **Conditionally ready** | 613 tes lulus di master v2.1.7, ground truth seeded 54/54 + signer 3/3 + SEP-41 23/23 terpisah, benchmark per-tier (mock 92,19% run ulang 17 Des 2026/testnet 96,15% preserved) + held-out #1–#6 dengan miss diterbitkan (#4 blind 192 baris exact 73,4% (51 miss), #5 sesudah perbaikan umum 202 baris exact 96,0%, precision 94,9%, recall 99,2%, F1 97,0% (8 miss diterbitkan), #6 216 baris exact 93,5%, precision 97,6%, recall 94,5%, F1 96,0% (14 miss diterbitkan)), verify:benchmarks 144 checks, hardening fail-closed terdokumentasi. Syarat: operator memahami batas di `docs/threat-model.md` dan tanggung jawab host di `docs/security-model.md`. |
| Layanan hosted multi-pengguna | **Not ready** | Tidak ada deployment hosted, manifest, TLS bawaan, multi-tenancy, SLO, uji beban/soak, observabilitas, atau CI yang berjalan dari repo. REST adalah server operator-sendiri dengan limit per-proses/per-IP. |
| Distribusi npm | **Ready** | `stellar-gatecheck@2.1.0` terbit 16 Des 2026, maintainer mzul7734, terverifikasi registry (dist-tag latest 2.1.0; v2.1.7 belum publish, menunggu go-ahead maintainer). Unduhan/pengguna belum terbukti. |
| Integrasi SDP produksi | **Not ready / not verified** | Adapter contoh, bukan plugin resmi SDF; tidak ada akses instans SDP produksi dan tidak ada pilot operator. |
| Agen yang membayar otonom tanpa manusia | **Not ready** | Alur dirancang berhenti pada persetujuan manusia; modul tidak dapat membuktikan identitas manusia (batas host). Handoff tanpa host yang membatasi atestasi tidak aman untuk diklaim otonom. |
| Audit claimable sebagai alat analisis | **Conditionally ready** | Klasifikasi konservatif, fuzz dan ground truth 12/12 tercatat, scan mainnet ber-provenance. `UNKNOWN` tetap mungkin; nilai aset tidak dihargai. |

Singkatnya: **conditionally ready sebagai library/prototipe,
not ready sebagai hosted/produksi.** RC 1.0 hanya masuk akal bila klaim
rilisnya dibatasi pada bentuk pertama, atau celah bentuk lain ditutup
dengan bukti sebelum RC dinyatakan.

## 2. Definisi RC yang diusulkan

`v1.0.0-rc` sebaiknya berarti: permukaan publik yang dibekukan untuk
pengujian akhir sebelum 1.0, dengan klaim yang eksplisit. Kerangka ini
mengusulkan pembekuan berikut untuk diputuskan maintainer:

- **Skema**: verdict/finding codes aditif, REST `stellar-gatecheck/rest@1`,
  MCP 19 tool protokol `2024-11-05`, format proposal v2, payload
  persetujuan v1, skema benchmark `@2`.
- **Permukaan**: ekspor `package.json` (root + 35 subpath), perintah CLI,
  route REST, dan tool MCP sebagaimana pada pin RC; perubahan breaking
  setelah RC menaikkan versi dan dicatat di `CHANGELOG.md` +
  `docs/migration-guide.md`.
- **Klaim**: hanya yang didukung gerbang A–F pada pin RC. Klaim adopsi,
  penghematan, dan kesiapan hosted dilarang kecuali buktinya masuk repo.
- **Dukungan**: kebijakan versi yang didukung tertulis di
  `SECURITY.md` (rilis/commit terbaru di branch default).

## 3. Kriteria masuk RC (checklist)

Semua item harus terbukti di repo pada pin RC, bukan sekadar direncanakan.
Status saat ini terhadap 2.1.7 dinyatakan apa adanya.

### Wajib untuk RC library/prototipe

- [x] Tes penuh lulus pada pin dan hasilnya tercatat (613/613 pada
  master v2.1.7; ulangi pada pin berikutnya).
- [x] CI ter-track dan hijau dari repo, termasuk `npm ci` + `npm test`
  + `npm run verify:benchmarks` di GitHub Actions (workflow
  `.github/workflows/ci.yml`; run segar dicatat di
  `INDEPENDENT-VALIDATION.md`).
- [x] `npm audit` dijalankan di GitHub Actions terhadap registry resmi
  dan hasilnya tercatat di `INDEPENDENT-VALIDATION.md` (run lokal dari
  VM build terblokir 403 policy, dinyatakan apa adanya).
- [x] Dokumen tertinggal diselaraskan ke v2.1.3 (versi/angka
  benchmark/held-out/wild/tools/tes disapu 16 Des 2026, disapu ulang
  ke v2.1.4, v2.1.5, v2.1.6, lalu v2.1.7 pada 17 Des 2026; dokumen
  historis bertanggal mempertahankan angka zamannya). Sisa yang
  diketahui: penyajian gabungan 154 di `docs/metrics.md` berlabel
  jangan-headline.
- [ ] Keputusan distribusi tertulis: menerbitkan nama npm ber-scope
  (dengan kepemilikan scope terverifikasi, `publishConfig`, 2FA,
  provenance) **atau** menyatakan clone-only sebagai keputusan 1.0 dan
  menyesuaikan semua petunjuk instalasi.
- [x] Cakupan tipe TypeScript: `.d.ts` untuk 36/36 ekspor, diperiksa
  `npm run typecheck` (typescript 5.9.3 ter-pin) di CI; API dinamis
  permisif `any` dinyatakan apa adanya.
- [x] Benchmark tier mock dijalankan ulang 16 Des 2026 pada kode rc.4
  per-tier (FPR 11,67%→6,67%; testnet preserved) + held-out #1/#2/#3
  terkunci hash dengan miss diterbitkan (#3 hash-lock sebelum
  perbaikan v2.1.1; #1/#2 kini regresi in-sample). Baseline
  `rpc.preflightPayment` tetap belum terukur karena SDK 17.5.0 tidak
  mengekspornya — waiver berbasis bukti SDK itu, bukan klaim baseline.
- [ ] Sisa audit terdokumentasi (M4, M7–M10 addendum v0.9.2) diperbaiki
  atau diterima tertulis sebagai risiko RC.
- [ ] `CHANGELOG.md`, `SECURITY.md`, dan dokumen V4 (ringkasan produk,
  ancaman, keamanan, deployment, troubleshooting, gerbang, RC,
  arsitektur) selaras dengan pin RC; tidak ada klaim npm/pilot/produksi
  yang tidak terbukti.

### Wajib tambahan bila RC mengklaim hosted/produksi

- [ ] Referensi deployment yang dapat diulang (manifest/container/proxy)
  dengan TLS, autentikasi, dan rate limiting terdistribusi teruji.
- [ ] Uji beban/soak dan target latensi/ketersediaan tertulis dengan
  hasil ukur bertanggal pada provider nyata.
- [ ] Observabilitas minimum (log terstruktur, metrik, alerting) dan
  runbook insiden.
- [ ] Perilaku multi-replika teruji, termasuk nonce store bersama atomik.
- [ ] Audit keamanan eksternal atau penerimaan risiko tertulis oleh
  pemilik layanan.

### Wajib tambahan bila RC mengklaim adopsi

- [ ] Minimal satu pilot/integrasi eksternal terdokumentasi dengan
  persetujuan, termasuk hasil negatif dan batasnya
  (`docs/pilot-validation.md`). Saat ini pilot nol.

## 4. Rencana pengujian RC

1. **Otomatis**: `npm test` penuh di CI pada Node `engines`; tes
   konsistensi versi; tidak ada tes yang dilewati tanpa catatan.
2. **Ground truth**: jalankan ulang validasi testnet yang relevan
   (`npm run seed`, `validate-sender`, `validate-repair`,
   `validate-claimable`) atau nyatakan secara eksplisit data 15 Des 2026
   yang dipertahankan dan alasannya.
3. **Benchmark**: per-tier mock/testnet terpisah; miss diterbitkan;
   angka gabungan tidak menjadi headline.
4. **Smoke permukaan**: CLI `--version`/check/batch, MCP `tools/list` +
   satu `gatecheck_check`, REST `/health` + `/v1/schema` + penolakan
   401/501 yang diharapkan, web statis termuat (lihat
   `docs/deployment.md` §8).
5. **Keamanan**: `npm audit` tercatat; pemindaian secret pada tree;
   verifikasi tidak ada kunci/klaim kode di artefak rilis.
6. **Paket (bila npm)**: `npm pack --dry-run` diperiksa terhadap allowlist
   `files`; instalasi dari tarball di lingkungan bersih diuji sebelum
   publikasi apa pun.

## 5. Risiko sisa (register)

| Risiko | Dampak | Mitigasi/keputusan yang dibutuhkan |
|---|---|---|
| `GO` palsu pada keadaan yang belum terwakili fixture/ground truth | Pembayaran gagal/salah aset meski diperiksa | Benchmark independen lebih besar; bahasa GO-bukan-jaminan dipertahankan di semua permukaan. |
| Host agen membiarkan agen membuat atestasi | Persetujuan manusia semu | Panduan host + `trustedVerifier`; jangan klaim otonom. |
| Horizon EOL/kuota, RPC parsial | Degradasi ketersediaan/kapabilitas | Keputusan jalur provider 1.0; celah RPC dinyatakan, bukan disembunyikan. |
| Dependensi transitif rentan berikutnya | Kerentanan rantai pasok | CI + audit terjadwal + kebijakan update; override axios ditinjau saat SDK naik. |
| Salah instal paket npm nama sama | Pengguna menjalankan kode pihak lain | Keputusan distribusi + peringatan dipertahankan sampai publikasi ber-scope nyata. |
| Registry issuer basi/salah | Look-alike lolos atau alarm palsu | Metode verifikasi registry publik dan jadwal tinjauan; registry 19 kode berbukti Horizon per entri (16 Des 2026), jadwal tinjauan tetap dibutuhkan. |
| Dokumen tertinggal versi | Pengguna mengikuti petunjuk salah | Checklist §3; tes konsistensi dokumen diperluas bila memungkinkan. |
| Tidak ada pilot | Nilai operasional belum terbukti | Program pilot etis; klaim nilai dibatasi simulasi/observasi sampai ada data. |
| CDN SDK web tanpa SRI | XDR browser dari kode yang diubah | Pin + SRI/self-host diputuskan sebelum klaim web produksi. |
| Nonce store salah operasi | Replay atau handoff terkunci | Runbook cadangan/pemulihan; store host untuk multi-replika. |

## 6. Proses rilis yang diusulkan (untuk diputuskan maintainer)

1. Bekukan cakupan dan klaim RC (§2); selesaikan checklist §3 yang sesuai
   klaim.
2. Pin commit RC; jalankan rencana pengujian §4; catat hasil bertanggal
   di repo.
3. Perbarui `CHANGELOG.md`, gerbang kualitas, dan penilaian §1 dengan
   bukti pin RC — status hanya naik bila buktinya ada.
4. Tandai RC hanya setelah checklist lulus; jangan bump versi atau
   menerbitkan paket sebagai bagian dari penulisan dokumen.
5. Masa RC: hanya perbaikan yang menghalangi klaim RC; perubahan
   breaking mengembalikan ke pengembangan pra-RC.
6. Rollback: kembali ke pin/tag sebelumnya; komunikasikan lewat
   `CHANGELOG.md`. Tidak ada migrasi data produk selain nonce store dan
   skema aditif yang dinyatakan.

## 7. Yang tidak dilakukan kerangka ini

Dokumen ini tidak membuat RC, tidak menaikkan versi, tidak menerbitkan
npm, tidak menjalankan pilot, dan tidak mengubah penilaian gerbang.
Keputusan untuk memulai RC, memilih nama distribusi, dan menerima risiko
sisa adalah keputusan maintainer yang harus tercatat dengan buktinya.
