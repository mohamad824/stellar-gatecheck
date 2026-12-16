# Studi kasus mainnet nyata (read-only) + umpan balik eksternal

> Ditulis 16 Desember 2026 (UTC). Semua pembacaan bersifat read-only lewat
> Horizon publik: tidak ada signing, tidak ada transaksi yang dikirim, dan
> tidak ada akun pribadi yang dipakai. Akun-akun di bawah adalah akun publik
> pihak ketiga yang ditemukan dari data ledger terbuka; identitas/pemiliknya
> tidak diketahui dan tidak ditebak di dokumen ini.

## Ringkasan satu kalimat

Pada 16 Desember 2026 pukul 03:13:11 UTC, sebuah pembayaran nyata sebesar
**2.674,81 USDC** di mainnet Stellar gagal dengan kode
`paymentUnderfunded` karena dikirim **satu ledger (±5 detik) sebelum** dana
yang akan membiayainya tiba di akun pengirim; fee tetap terpotong, dana tidak
bergerak — persis kelas kegagalan "cek saldo pengirim sebelum kirim" yang
diperiksa Stellar Pre-Flight.

## 1. Kejadian nyata di ledger

| Fakta | Nilai |
|---|---|
| Hash transaksi gagal | `e20471837476d48d6171f26fea6a1b70311922800717b07df7e0897b50217b7c` |
| Waktu / ledger | 2026-12-16T03:13:11Z / ledger 66019897 |
| Operasi | 1× `payment` |
| Dari | `GDFDYGIZUFPMQS5RPXECTTRBCSYH5E33FVLDEK3Q7BZQEILXQTHXEG56` |
| Ke | `GAUA7XL5K54CC2DDGP77FJ2YBHRJLT36CPZDXWPM6MP7MANOGG77PNJU` |
| Aset | USDC, issuer `GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN` (Circle) |
| Jumlah | 2.674,8100000 USDC |
| Hasil | `successful: false`; result XDR terdekode: fee-bump `txFeeBumpInnerFailed` → inner `txFailed` → operasi `paymentUnderfunded` |
| Fee terpotong | 200 stroops (0,00002 XLM), dibayar akun fee `GAUA7XL5…PNJU` (fee-bump; sumber fee-bump `GDHMIABW2TSFTUXEKEPUMDJDPQQ7QFXZCFZYSPREAOK4UPMXX7E6ZWC3`) |
| Memo | tidak ada |

Bukti Horizon (dapat dibuka siapa pun, tanpa kunci):

- Transaksi gagal: <https://horizon.stellar.org/transactions/e20471837476d48d6171f26fea6a1b70311922800717b07df7e0897b50217b7c>
- Riwayat pembayaran akun pengirim (termasuk yang gagal):
  <https://horizon.stellar.org/accounts/GDFDYGIZUFPMQS5RPXECTTRBCSYH5E33FVLDEK3Q7BZQEILXQTHXEG56/payments?order=desc&limit=3&include_failed=true>
- Akun pengirim: <https://horizon.stellar.org/accounts/GDFDYGIZUFPMQS5RPXECTTRBCSYH5E33FVLDEK3Q7BZQEILXQTHXEG56>
- Akun tujuan: <https://horizon.stellar.org/accounts/GAUA7XL5K54CC2DDGP77FJ2YBHRJLT36CPZDXWPM6MP7MANOGG77PNJU>

### Urutan kejadiannya (dari effects/pembayaran Horizon)

1. **9 Des 2026 03:12:27Z** — pengirim menerima 2.394,18 USDC, lalu
   **03:12:47Z** mengirim keluar jumlah yang persis sama. Saldo USDC pengirim
   kembali **0**. Pola terima-lalu-kirim jumlah identik ini berulang mingguan
   pada akun tersebut (2 Des: 707,09; 25 Nov: 1.426,57; dst. — terlihat di
   endpoint effects akun pengirim).
2. **16 Des 2026 03:13:11Z (ledger 66019897)** — pembayaran keluar
   2.674,81 USDC ke `GAUA7XL5…PNJU` diajukan, tetapi saldo USDC pengirim
   saat itu masih **0** (kredit mingguan belum tiba). Hasil:
   `paymentUnderfunded`, fee 200 stroops tetap terpotong dari akun fee,
   tidak ada dana yang bergerak.
3. **16 Des 2026 03:13:16Z (ledger 66019898, satu ledger kemudian)** —
   kredit 2.674,81 USDC dari `GAUA7XL5…PNJU` ke pengirim tiba dan berhasil
   (hash `da46a1a2367a4d06abae9261147fdabf24e58ae3cb332603d92c62b68d7fed3b`,
   <https://horizon.stellar.org/transactions/da46a1a2367a4d06abae9261147fdabf24e58ae3cb332603d92c62b68d7fed3b>).
   Sesudah itu saldo USDC pengirim persis 2.674,8100000.

Jadi kegagalannya adalah **kondisi balapan waktu (race)**: pembayaran keluar
diajukan ±5 detik terlalu dini, sebelum pendanaannya mendarat. Tujuan
sebenarnya siap (trustline USDC ada, terotorisasi, kapasitas tersisa sangat
besar) — yang belum siap adalah saldo pengirim.

## 2. Vonis Pre-Flight atas pembayaran yang sama (read-only, sesudah kejadian)

Perintah yang dijalankan dari repo ini (v1.0.0-rc.6), tanpa kunci/signing:

```bash
node cli.mjs check GAUA7XL5K54CC2DDGP77FJ2YBHRJLT36CPZDXWPM6MP7MANOGG77PNJU \
  2674.81 USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN \
  --from GDFDYGIZUFPMQS5RPXECTTRBCSYH5E33FVLDEK3Q7BZQEILXQTHXEG56 --repair
```

Hasil pada ledger 66019907 (2026-12-16T03:14:06Z, ±55 detik sesudah kredit
tiba): **RISKY** — bukan GO bersih.

- `trustline_ok` (info): trustline tujuan ada dan terotorisasi.
- `known_issuer` (info): issuer cocok dengan issuer USDC Circle yang dikenal.
- `issuer_revocable` (info): issuer dapat membekukan trustline pemegang.
- `sender_funded` (info): saldo USDC pengirim yang dapat dibelanjakan
  2.674,8100000 — kini persis menutupi jumlahnya.
- `fee_headroom_below_p90` (**risk**): XLM pengirim yang dapat dibelanjakan
  hanya 0,0003021, cukup untuk fee minimum 100 stroops tetapi tidak cukup
  untuk estimasi fee p90 (0,0005056 XLM) di atas reserve minimumnya.
  Ini konsisten dengan kejadian nyata: pembayaran aslinya memang memakai
  **fee-bump** (fee dibayar akun lain), bukan fee dari pengirim sendiri.
- Receipt: `sha256:360666d716cf478317bb11770a271f76cf671b8090d8ce3ac76a8b7a592d355d`;
  provenance ledger 66019907; validitas re-check 60 detik.

### Pembuktian kontrafaktualnya

Keadaan ledger sebelum kredit tiba tidak bisa "diputar ulang" lewat Horizon
publik, jadi dokumen ini tidak mengklaim telah menjalankan Pre-Flight pada
detik kegagalan itu. Yang dapat dibuktikan:

1. **Saldo pengirim saat kegagalan = 0 USDC**, dari rantai effects di atas
   (terima 2.394,18 lalu kirim 2.394,18 pada 9 Des; tidak ada effect USDC
   lain sampai kredit 16 Des 03:13:16Z) dan dari kode hasil
   `paymentUnderfunded` itu sendiri.
2. **Pemeriksaan yang sama menolak jumlah di atas saldo.** Menjalankan
   perintah identik dengan jumlah 2.674,82 (satu sen di atas saldo sekarang)
   menghasilkan **WILL_FAIL** dengan temuan
   `op_underfunded: Sender spendable USDC 2674.8100000 … is below amount
   2674.8200000; the payment fails with op_underfunded` (ledger 66019909,
   receipt `sha256:2c3577145fc71bfb9bcd2f92f9fe5d6b72757be9b50263b4c3d891a957a561e7`,
   exit code 1). Dengan saldo 0 seperti pada 03:13:11Z, pemeriksaan yang sama
   atas 2.674,81 akan menghasilkan temuan `op_underfunded` yang sama —
   itulah gunanya menjalankan pre-flight **segera sebelum** signing/kirim,
   bukan mengandalkan jadwal.

### Apa yang terjadi bila dikirim (dan sudah terjadi)

Persis seperti di ledger: transaksi masuk ledger, operasi gagal
`paymentUnderfunded`, **fee 200 stroops hangus**, USDC tidak bergerak, dan
pengirim harus mengajukan ulang sesudah pendanaan tiba. Kerugian uangnya
kecil (0,00002 XLM); biaya nyatanya adalah keterlambatan, pengajuan ulang,
dan — pada disbursement massal — baris pembayaran yang harus ditriase manual.
Dokumen ini tidak mengklaim pengirim dalam kasus ini mengalami kerugian
selain fee dan keterlambatan tersebut; itu tidak terlihat dari ledger.

## 3. Umpan balik tertulis dari luar yang nyata

### Tentang proyek ini sendiri: tidak ada (pilot nol)

Dinyatakan eksplisit: **belum ada umpan balik eksternal atas Stellar
Pre-Flight itu sendiri.** Per 16 Desember 2026 repo publik
<https://github.com/mohamad824/stellar-preflight> memiliki 0 stars, 0 forks,
0 open issues (GitHub API), dan program pilot di `docs/pilot-validation.md`
masih berstatus desain program dengan hitungan jujur **zero pilots**.
Tidak ada testimoni pengguna proyek ini, dan dokumen ini tidak mengarangnya.

### Tentang masalahnya / proyek sejenis: ada, tertulis, publik

Sumber-sumber berikut adalah tulisan nyata pihak luar tentang kelas masalah
yang sama (pembayaran Stellar gagal karena keadaan akun penerima/pengirim,
dan kebutuhan memeriksanya sebelum kirim):

1. **Dokumentasi troubleshooting resmi Stellar Disbursement Platform (SDP)**
   — <https://developers.stellar.org/docs/platforms/stellar-disbursement-platform/admin-guide/troubleshooting>
   (diperbarui 2026-11-11). Tabel referensi cepatnya memuat persis tiga
   kegagalan yang diperiksa Pre-Flight: `op_no_trust` (penerima belum punya
   trustline), `op_underfunded` (akun distribusi kekurangan dana — kelas
   kegagalan kasus mainnet di atas), dan `op_no_destination` (akun penerima
   belum ada), lengkap dengan contoh error Horizon mentah
   `tx_fee_bump_inner_failed … operation codes: [ op_no_trust ]` dan solusi
   retry sesudah trustline ditambahkan. Keberadaan halaman troubleshooting
   resmi ini menunjukkan operator SDP benar-benar menabrak kegagalan ini
   cukup sering sampai perlu didokumentasikan. Halaman yang sama mengarahkan
   operator yang masih buntu ke issue GitHub backend/frontend SDP dan
   Discord `#bulk-disbursements`.

2. **PR publik SDP backend #1002 (SDP-1371), 9 Januari 2026** —
   <https://github.com/stellar/stellar-disbursement-platform-backend/pull/1002>.
   Penulisnya (lijamie98) menulis bahwa sebelumnya pengguna melihat error
   Horizon mentah yang "confusing and not actionable", dengan dua masalah
   tersering: (1) alamat wallet tidak ada di jaringan, (2) trustline aset
   yang dibutuhkan belum ada; PR itu menambahkan validasi keberadaan akun +
   trustline **sebelum** registrasi selesai untuk "avoiding payment failures
   later". Komentar peninjau di PR yang sama mengutip error mentah
   `op_no_trust` yang tampil ke pengguna dan mencatat risiko race condition
   (alamat dikembalikan wallet sebelum akunnya ada di jaringan) — kelas
   balapan waktu yang sama dengan kasus mainnet di bagian 1. Ini bukti
   tertulis bahwa tim SDP sendiri menganggap pemeriksaan pra-kirim
   (akun ada? trustline ada?) sebagai kebutuhan nyata, bukan fitur hiasan.

3. **Panduan resmi "Verify Trustlines" Stellar Developer Docs** —
   <https://developers.stellar.org/docs/build/guides/basics/verify-trustlines>.
   Menyatakan memverifikasi trustline **sebelum** mengirim membantu aplikasi
   menangani penerima yang belum siap dan "preventing failed transactions",
   serta memperingatkan bahwa trustline yang ada pun masih bisa gagal bila
   pembayaran melampaui limit-nya (`op_line_full`) — pemeriksaan kapasitas
   yang juga dilakukan Pre-Flight (`trustline_ok` melaporkan kapasitas
   tersisa).

4. **Halaman kode hasil Payment resmi** —
   <https://developers.stellar.org/docs/data/apis/horizon/api-reference/errors/result-codes/operation-specific/payment>.
   Menyatakan operasi Payment "often fails because the receiving account
   does not trust the issuer of the asset being sent" dan mendefinisikan
   `PAYMENT_UNDERFUNDED`, `PAYMENT_NO_TRUST`, `PAYMENT_LINE_FULL`, dll. —
   kosakata kegagalan yang dipetakan Pre-Flight menjadi vonis pra-kirim.

Catatan kejujuran: keempat sumber di atas adalah dokumentasi/PR resmi
ekosistem Stellar, bukan testimoni pengguna Pre-Flight dan bukan keluhan
operator independen yang dikutip kata-per-kata. Yang mereka buktikan adalah
masalahnya nyata, berulang, dan cukup penting sampai platform disbursement
resmi membangun validasi pra-kirimnya sendiri; yang belum terbukti adalah
bahwa operator akan memakai Pre-Flight untuk itu.

## 4. Jalur meminta umpan balik (draf siap kirim, belum dikirim)

Draf berikut disiapkan untuk dikirim **hanya sesudah persetujuan eksplisit
pemilik proyek**, ke kanal yang memang dirujuk dokumentasi SDP (Discord
Stellar `#bulk-disbursements`) atau issue/discussion repo SDP. Belum ada yang
dikirim.

> Hi all — I built Stellar Pre-Flight, a small open-source pre-send checker
> for Stellar payments (read-only, no keys/signing): given a destination,
> amount, asset, and optional sender, it returns GO / RISKY / WILL_FAIL with
> the specific blocker (missing trustline, underfunded sender, line-full,
> memo/fee headroom) and an ordered repair plan, plus batch CSV and an SDP
> gate mode. It exists because of failures like `op_no_trust` /
> `op_underfunded` surfacing only after submission.
>
> I'm looking for honest feedback, especially negative: (1) Do these
> failures actually cost you time in disbursements, or does SDP already
> cover this well enough? (2) Would a pre-send batch check fit your
> workflow, or is it redundant? (3) What's missing?
>
> Repo + live demo: https://github.com/mohamad824/stellar-preflight
> No pilot data is collected without consent; a 15-minute call or a reply
> here is plenty. Thanks!

Versi singkat untuk operator/komunitas berbahasa Indonesia:

> Halo — saya membuat Stellar Pre-Flight, pemeriksa pra-kirim pembayaran
> Stellar yang open-source dan read-only (tanpa kunci/signing): dari tujuan,
> jumlah, aset, dan pengirim opsional, hasilnya GO / RISKY / WILL_FAIL
> beserta penghambat spesifiknya (trustline belum ada, saldo pengirim
> kurang, limit penuh, memo/fee) dan rencana perbaikannya, termasuk mode
> batch CSV dan gerbang SDP. Saya mencari umpan balik jujur, terutama yang
> negatif: apakah kegagalan seperti `op_no_trust`/`op_underfunded` benar
> menghabiskan waktu Anda, dan apakah cek pra-kirim seperti ini berguna atau
> mubazir? Repo: https://github.com/mohamad824/stellar-preflight — terima
> kasih!

Target pengiriman yang masuk akal (belum dihubungi): kanal Discord
`#bulk-disbursements` yang dirujuk halaman troubleshooting SDP, discussion
repo `stellar/stellar-disbursement-platform-backend`, dan operator
disbursement/payroll Stellar yang dapat dihubungi publik. Setiap balasan yang
masuk hanya boleh dikutip dengan izin penulisnya, sesuai aturan pelaporan di
`docs/pilot-validation.md`.

## 5. Batasan dokumen ini

- Satu kasus mainnet membuktikan kelas kegagalannya terjadi di dunia nyata
  dengan uang nyata; ia tidak membuktikan frekuensi, biaya rata-rata, atau
  bahwa pengirim kasus ini akan memakai alat pra-kirim.
- Vonis Pre-Flight di bagian 2 dijalankan sesudah pendanaan tiba; keadaan
  sebelum kredit direkonstruksi dari effects + kode hasil, bukan dari
  menjalankan ulang alat pada ledger historis.
- Saldo/kapasitas akun tujuan berubah terus; angka kapasitas pada vonis
  adalah angka saat pemeriksaan (ledger 66019907), bukan angka tetap.
