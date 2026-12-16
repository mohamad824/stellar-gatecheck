# Cakupan SEP — matriks jujur

Dokumen ini menyatakan SEP (Stellar Ecosystem Proposal) mana yang
benar-benar didukung kode di repo ini, mana yang sebagian, dan mana
yang **tidak** didukung — beserta bukti file/tes untuk tiap klaim
dan batasnya. Aturannya sama seperti klaim lain di produk ini:
tanpa bukti kode + tes, tidak ada klaim dukungan. Penyebutan nama
SEP di dokumen riset kompetitor bukan dukungan.

Gatecheck adalah pemeriksa kesiapan pembayaran sisi pengirim:
tanpa kunci, tanpa tanda tangan, tanpa kustodi, bukan anchor.
Konsekuensinya, SEP yang intinya autentikasi bertanda tangan
(SEP-10, SEP-45) atau layanan anchor (SEP-24, SEP-31) berada di
luar ruang lingkup secara desain, bukan sekadar belum dikerjakan.

Status: **didukung** = sisi yang relevan untuk produk ini
terimplementasi dan teruji; **sebagian** = sebagian sisi/peran SEP
terimplementasi, sisanya dinyatakan eksplisit; **tidak** = tidak
ada implementasi, dan alasannya dinyatakan.

| SEP | Status | Bukti (file / tes) | Batas |
|---|---|---|---|
| SEP-1 (stellar.toml) | sebagian | `src/issuer-verification.js` (`parseStellarTomlCurrencies`, `verifyIssuerIdentity`), `src/asset.js`; penemuan `FEDERATION_SERVER` di `src/provider.js`; `test/issuer-verification.test.mjs` (10 tes) | Sisi konsumen saja: membaca `[[CURRENCIES]]` dari stellar.toml domain issuer untuk binding identitas dua arah (home_domain ↔ listing), fail-closed, cap 100 KiB, anti-SSRF. Parser adalah subset ketat, bukan parser TOML/SEP-1 penuh (bagian DOCUMENTATION/PRINCIPALS/dll. tidak dibaca). Repo ini tidak menerbitkan stellar.toml sendiri. IDENTITY_VERIFIED bukan label aman/legit. |
| SEP-2 (federation) | sebagian | `src/provider.js` (`parseFederationAddress`, `resolveFederationAddress`, validasi pasangan memo), finding `federation_destination_unresolved` di `src/core.js`; `test/provider-registry-c.test.mjs` (C4), `test/security-groups-rc3.test.mjs` | Klien read-only saja: resolusi `name*domain` lewat stellar.toml domain, https, domain privat/IP ditolak. Bukan server federation. Hasil adalah klaim server domain, bukan bukti on-chain; server federation dapat berbohong. |
| SEP-7 (URI scheme) | sebagian | Generate: `sep7PayLink` di `src/core.js` (`test/core.test.mjs` "SEP-7 pay link", `test/rc3-audit-fixes.test.mjs`, `test/integration.test.mjs`). Parse/validasi: `src/sep7.js` (`parseSep7PayUri`, `validateSep7Payment`), `test/sep-coverage.test.mjs` | Hanya operasi `pay`: generate + parse/validasi fail-closed (checksum G/M, amount desimal positif ≤7 digit fraksi dalam int64, pasangan asset_code/asset_issuer, memo per tipe, parameter tak dikenal ditandai). `web+stellar:tx` ditolak eksplisit sebagai di luar cakupan — envelope transaksi tidak pernah diinterpretasikan sebagian. `callback`/`origin_domain` dilaporkan, tidak dieksekusi dan tidak diverifikasi; tanda tangan SEP-7 tidak diperiksa (butuh SIGNING_KEY stellar.toml). URI yang valid secara struktur bukan pembayaran yang aman: verdict gatecheck tetap wajib sebelum tanda tangan. |
| SEP-10 (web auth) | tidak | Tidak ada kode; satu-satunya penyebutan adalah `docs/market-research.md` tentang Anchor Platform pihak lain | SEP-10 adalah autentikasi challenge-response yang menuntut tanda tangan dengan kunci akun. Gatecheck tidak memegang kunci dan tidak menandatangani apa pun, jadi tidak ada sisi SEP-10 yang bisa didukung tanpa melanggar desain itu. |
| SEP-24 (hosted deposit/withdrawal) | tidak | Tidak ada kode; penyebutan hanya di `docs/competitor-comparison.md` dan `docs/market-research.md` (Anchor Platform pihak lain) | SEP-24 adalah alur interaktif anchor (deposit/withdrawal terhosting, KYC, sesi terautentikasi). Repo ini bukan anchor dan tidak menjalankan alur itu. Perhatian nama: `src/anchor.js` adalah *receipt anchor* (kontrak Soroban pengikat digest verdict), **bukan** anchor SEP-24/31 — kemiripan nama saja. |
| SEP-29 (memo required) | didukung (sisi pembaca) | Deteksi `config.memo_required` di `evaluatePayment` (`src/core.js`), parsing ketat nilai `"1"`/`"0"` di `src/provider.js`, blocker repair di `src/repair.js`; `test/core.test.mjs`, `test/v08-freshness.test.mjs`, `test/repair.test.mjs` | Sisi pembaca/pengirim penuh: destinasi pooled yang mensyaratkan memo tanpa memo/muxed id = WILL_FAIL `memo_required_missing`; nilai data sampah = malformed, bukan "tidak wajib". Batas: isi memo yang benar tidak dapat dibuktikan on-chain, dan repo ini tidak memasang `config.memo_required` di akun mana pun (itu tindakan bertanda tangan pemilik akun). |
| SEP-31 (cross-border payments) | tidak | Tidak ada kode; penyebutan hanya di `docs/competitor-comparison.md` dan `docs/market-research.md` | SEP-31 adalah protokol pembayaran lintas negara antar-anchor (sending/receiving anchor, SEP-10 + SEP-12 KYC). Bukan ruang lingkup pemeriksa kesiapan pembayaran; tidak ada peran anchor yang dijalankan. |
| SEP-41 (token interface) | sebagian | `src/sep41.js` (`verifySep41Sac`, `simulateSep41TransferAdmin`), derivasi SAC di `src/provider.js`/`src/asset.js`; `test/sep41.test.mjs` (14 tes), `test/sep41-transfer.test.mjs` (8 tes), `docs/sep41-sac-verification.md` | Verifikasi antarmuka minimal via simulasi RPC unsigned: keberadaan instance kontrak, tipe executable, `decimals`/`name`/`symbol`/`balance`, simulasi transfer/admin. Bukan implementasi token, tidak menandatangani/mengirim, dan metadata yang cocok bukan bukti cadangan jujur atau label aman — kontrak Wasm generik dapat mengembalikan metadata sebarang dan dapat di-upgrade. |
| SEP-45 (web auth kontrak) | tidak | Tidak ada kode dan tidak ada penyebutan di src/test/docs | SEP-45 adalah padanan SEP-10 untuk akun kontrak Soroban: autentikasi dengan menandatangani auth entry. Sama seperti SEP-10, menuntut tanda tangan — di luar desain tanpa-kunci produk ini. |

## Cara membaca matriks ini

- "Sebagian" selalu menyebut sisi mana yang ada dan mana yang
  tidak; jangan kutip statusnya tanpa batasnya.
- SEP lain di luar daftar ini (mis. SEP-6, SEP-12) tidak diklaim
  sama sekali; ketiadaannya di tabel berarti tidak didukung.
- Matriks ini dijaga tes: `test/sep-coverage.test.mjs` memeriksa
  file ini ada dan menyebut tiap SEP di atas, supaya dokumen dan
  klaim tidak diam-diam berpisah.
