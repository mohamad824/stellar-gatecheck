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

Judul dan isi tiap SEP di bawah diverifikasi 17 Desember 2026
terhadap halaman resmi
[developers.stellar.org](https://developers.stellar.org/docs/learn/fundamentals/stellar-ecosystem-proposals)
dan berkas SEP di repo
[stellar/stellar-protocol](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0008.md)
(tautan per SEP di bagian Sumber). Catatan sumber itu sendiri:
tabel "Complete list of active proposals" di halaman resmi
tersebut **tidak mencantumkan** SEP-30, SEP-38, SEP-40, SEP-41,
SEP-43, dan SEP-45 (diverifikasi ulang 17 Desember 2026; SEP-30
tetap dibahas di bagian "Notable SEPs" halaman yang sama, dan
keenamnya ada di repo stellar-protocol — SEP-30/38/40/41/43/45
berstatus Draft di sana). Ketiadaan di tabel resmi itu bukan
bukti SEP-nya tidak ada, dan keberadaan SEP-41/45 di matriks ini
berdasar repo protokol, bukan tabel tersebut. Status dukungan di
bawah adalah keadaan kode di v2.1.5 (matriks diperluas pada
v2.1.4; deteksi SEP-8, validasi W SEP-23, dan cek allowance
SEP-41 landed di v2.1.5), kecuali dinyatakan lain.

| SEP | Status | Bukti (file / tes) | Batas |
|---|---|---|---|
| SEP-1 (stellar.toml) | sebagian | `src/issuer-verification.js` (`parseStellarTomlCurrencies`, `verifyIssuerIdentity`), `src/asset.js`; penemuan `FEDERATION_SERVER` di `src/provider.js`; `test/issuer-verification.test.mjs` (10 tes) | Sisi konsumen saja: membaca `[[CURRENCIES]]` dari stellar.toml domain issuer untuk binding identitas dua arah (home_domain ↔ listing), fail-closed, cap 100 KiB, anti-SSRF. Parser adalah subset ketat, bukan parser TOML/SEP-1 penuh (bagian DOCUMENTATION/PRINCIPALS/dll. tidak dibaca). Repo ini tidak menerbitkan stellar.toml sendiri. IDENTITY_VERIFIED bukan label aman/legit. |
| SEP-2 (federation) | sebagian | `src/provider.js` (`parseFederationAddress`, `resolveFederationAddress`, validasi pasangan memo), finding `federation_destination_unresolved` di `src/core.js`; `test/provider-registry-c.test.mjs` (C4), `test/security-groups-rc3.test.mjs` | Klien read-only saja: resolusi `name*domain` lewat stellar.toml domain, https, domain privat/IP ditolak. Bukan server federation. Hasil adalah klaim server domain, bukan bukti on-chain; server federation dapat berbohong. |
| SEP-7 (URI scheme) | sebagian | Generate: `sep7PayLink` di `src/core.js` (`test/core.test.mjs` "SEP-7 pay link", `test/rc3-audit-fixes.test.mjs`, `test/integration.test.mjs`). Parse/validasi: `src/sep7.js` (`parseSep7PayUri`, `validateSep7Payment`), `test/sep-coverage.test.mjs` | Hanya operasi `pay`: generate + parse/validasi fail-closed (checksum G/M, amount desimal positif ≤7 digit fraksi dalam int64, pasangan asset_code/asset_issuer, memo per tipe, parameter tak dikenal ditandai). `web+stellar:tx` ditolak eksplisit sebagai di luar cakupan — envelope transaksi tidak pernah diinterpretasikan sebagian. `callback`/`origin_domain` dilaporkan, tidak dieksekusi dan tidak diverifikasi; tanda tangan SEP-7 tidak diperiksa (butuh SIGNING_KEY stellar.toml). URI yang valid secara struktur bukan pembayaran yang aman: verdict gatecheck tetap wajib sebelum tanda tangan. |
| SEP-8 (Regulated Assets) | sebagian — deteksi landed (v2.1.5); approval flow tidak dijalankan | Parser SEP-1 membaca `regulated`/`approval_server`/`approval_criteria` dari `[[CURRENCIES]]` (`src/issuer-verification.js`: `sep8RegulatedAssetInfo`, tipe ketat — `regulated` bukan boolean = dokumen malformed, alias huruf besar diterima); verdict aset teregulasi = RISKY finding `sep8_approval_required` dengan approval server + criteria (`src/core.js`, opt-in lewat `dynamicIssuerVerification` di `gatecheckOne`; aset terbukti non-regulated tak berubah, status tak terbukti = RISKY fail-closed); flag issuer `auth_required`/`auth_revocable` + trustline belum terotorisasi = WILL_FAIL `op_not_authorized` seperti sebelumnya; `test/muxed-w-sep8-allowance.test.mjs` | Deteksi saja: Gatecheck **tidak menghubungi approval server mana pun** (tidak ada POST `/tx-approve`), tidak menyusun transaksi authorize→transact→deauthorize, dan tidak menangani respons `success`/`revised`/`pending`/`action_required`/`rejected` — itu alur wallet/host yang memegang tanda tangan. `approval_criteria` adalah teks manusia dari stellar.toml issuer, dilaporkan apa adanya, bukan diverifikasi. RISKY `sep8_approval_required` berarti persetujuan issuer per transaksi masih dibutuhkan sebelum submit; bukan jaminan approval akan diberikan. Tanpa opt-in verifikasi issuer dinamis, status regulated tidak dibaca dan verdict tidak mengklaim apa pun soal SEP-8. |
| SEP-10 (web auth) | tidak | Tidak ada kode; satu-satunya penyebutan adalah `docs/market-research.md` tentang Anchor Platform pihak lain | SEP-10 adalah autentikasi challenge-response yang menuntut tanda tangan dengan kunci akun. Gatecheck tidak memegang kunci dan tidak menandatangani apa pun, jadi tidak ada sisi SEP-10 yang bisa didukung tanpa melanggar desain itu. |
| SEP-11 (Txrep) | tidak | Tidak ada parser/renderer txrep di src/test; yang ada XDR base64 + `decodeXdrSummary` (`src/xdr.js`, ringkasan JSON buatan sendiri, dites `test/p0-regression.test.mjs` dan `test/security-groups-rc3.test.mjs`) | Txrep adalah representasi teks manusiawi setingkat assembly untuk `TransactionEnvelope` XDR (baris `field: value`, dapat dikompilasi ulang ke byte XDR yang persis sama). Ringkasan JSON Gatecheck bukan txrep dan tidak dapat diumpankan ke alat txrep, dan sebaliknya Gatecheck tidak menerima masukan txrep. Di luar kebutuhan verdict kesiapan pembayaran saat ini; menambah parser format transaksi kedua adalah permukaan serangan baru yang belum dibenarkan kebutuhan. |
| SEP-14 (Dynamic Asset Metadata) | tidak | Tidak ada kode; verifikasi issuer hanya membaca `[[CURRENCIES]]` stellar.toml (`src/issuer-verification.js`), tanpa penemuan/kueri `ASSET_METADATA_SERVER` | SEP-14 memperluas SEP-1: issuer dengan aset terlalu banyak untuk stellar.toml (batas ±100 KB) mengiklankan `ASSET_METADATA_SERVER` dan klien mengambil metadata aset dari endpoint REST itu bila tidak ditemukan di `[[CURRENCIES]]`. Gatecheck tidak melakukan fallback itu, jadi aset sah dari issuer semacam itu dapat berakhir UNKNOWN pada verifikasi identitas — dinyatakan sebagai batas, bukan dianggap mismatch. Metadata dinamis tidak dibutuhkan untuk verdict kesiapan; binding identitas dua arah yang ada tetap fail-closed. |
| SEP-18 (Data Entry Namespaces) | sebagian (satu kunci terdaftar saja) | Pembacaan kunci `config.memo_required` di `src/core.js` dan `src/provider.js` (termasuk jalur RPC `dataName: "config.memo_required"`); tes memo-required di `test/core.test.mjs` dan `test/v08-freshness.test.mjs` | SEP-18 menetapkan sintaks namespace kunci data entry (istilah dipisah titik, regex `[_a-z][_a-z0-9]*(\.[_a-z][_a-z0-9]*)*`) dan registri namespace, termasuk `config` untuk konfigurasi ekosistem — `config.memo_required` adalah kunci SEP-29 di namespace itu. Gatecheck hanya **mengonsumsi** satu kunci terdaftar tersebut; tidak ada parser/validator namespace umum, tidak ada penanganan kunci `app.{domain}.*`, dan Gatecheck tidak menulis data entry apa pun (itu tindakan bertanda tangan pemilik akun). |
| SEP-23 (Strkeys) | sebagian | Validasi base32 + CRC16-XModem tanpa SDK: G (0x30) dan M muxed (0x60) + `muxedBaseAccount` di `src/core.js`; C kontrak (0x10), G, M, dan W muxed contract (0xb0, CAP-84; decode/encode dependency-free `isMuxedContractAddress`/`decodeMuxedContractAddress` di `src/provider.js`, terverifikasi melawan `@stellar/stellar-sdk` 17.5.0) — destinasi W pada pembayaran klasik = WILL_FAIL `muxed_contract_destination_not_classic_payment` dengan muxed id dipertahankan di verdict+receipt, jalur SEP-41 menerima W sebagai balance/from/to/spender; kunci signer G/T (preauth, 0x98)/X (hash-x, 0xb8)/P (signed payload, 0x78) di `src/signer-readiness.js`; tes `test/core.test.mjs`, diferensial SDK `test/rc2-fixes.test.mjs`, mutasi satu karakter `test/p3-metrics-property.test.mjs`, W di `test/muxed-w-sep8-allowance.test.mjs` | Bukan implementasi Strkey umum: tidak ada API encode/decode untuk semua tipe, dan tipe S (seed — sengaja tidak pernah diterima sebagai masukan), L (liquidity pool), serta B (claimable balance) tidak divalidasi sebagai alamat. Validasi P memeriksa prefix/version/checksum dan batas panjang kasar, bukan struktur payload persisnya. Judul di tabel resmi developers.stellar.org masih "Muxed Account Strkeys"; berkas SEP-nya sendiri berjudul "Strkeys" dan mencakup semua tipe di atas. |
| SEP-24 (hosted deposit/withdrawal) | tidak | Tidak ada kode; penyebutan hanya di `docs/competitor-comparison.md` dan `docs/market-research.md` (Anchor Platform pihak lain) | SEP-24 adalah alur interaktif anchor (deposit/withdrawal terhosting, KYC, sesi terautentikasi). Repo ini bukan anchor dan tidak menjalankan alur itu. Perhatian nama: `src/anchor.js` adalah *receipt anchor* (kontrak Soroban pengikat digest verdict), **bukan** anchor SEP-24/31 — kemiripan nama saja. |
| SEP-29 (memo required) | didukung (sisi pembaca) | Deteksi `config.memo_required` di `evaluatePayment` (`src/core.js`), parsing ketat nilai `"1"`/`"0"` di `src/provider.js`, blocker repair di `src/repair.js`; `test/core.test.mjs`, `test/v08-freshness.test.mjs`, `test/repair.test.mjs` | Sisi pembaca/pengirim penuh: destinasi pooled yang mensyaratkan memo tanpa memo/muxed id = WILL_FAIL `memo_required_missing`; nilai data sampah = malformed, bukan "tidak wajib". Batas: isi memo yang benar tidak dapat dibuktikan on-chain, dan repo ini tidak memasang `config.memo_required` di akun mana pun (itu tindakan bertanda tangan pemilik akun). |
| SEP-31 (cross-border payments) | tidak | Tidak ada kode; penyebutan hanya di `docs/competitor-comparison.md` dan `docs/market-research.md` | SEP-31 adalah protokol pembayaran lintas negara antar-anchor (sending/receiving anchor, SEP-10 + SEP-12 KYC). Bukan ruang lingkup pemeriksa kesiapan pembayaran; tidak ada peran anchor yang dijalankan. |
| SEP-41 (token interface) | sebagian | `src/sep41.js` (`verifySep41Sac`, `simulateSep41TransferAdmin`, `checkSep41Allowance` read-only v2.1.5: amount + kecukupan allowance, kedaluwarsa hanya dinilai dari ledger yang diberikan pemanggil karena SEP-41 tidak mengekspos getter expiration; W diterima sebagai from/to/spender), derivasi SAC di `src/provider.js`/`src/asset.js`; `test/sep41.test.mjs` (14 tes), `test/sep41-transfer.test.mjs` (8 tes), allowance mock-RPC di `test/muxed-w-sep8-allowance.test.mjs`, `docs/sep41-sac-verification.md` | Verifikasi antarmuka minimal via simulasi RPC unsigned: keberadaan instance kontrak, tipe executable, `decimals`/`name`/`symbol`/`balance`, simulasi transfer/admin. Bukan implementasi token, tidak menandatangani/mengirim, dan metadata yang cocok bukan bukti cadangan jujur atau label aman — kontrak Wasm generik dapat mengembalikan metadata sebarang dan dapat di-upgrade. |
| SEP-43 (Standard Web Wallet API Interface) | sebagian (gaya handoff saja) | Unsigned XDR + `networkPassphrase` diserahkan ke wallet lewat `signingHandoff` (`src/approval.js`), dinyatakan "SEP-43-style" di `docs/integration-guide.md` dan `examples/wallet-handoff.mjs` | SEP-43 (status Draft v1.2.1 di repo protokol) menstandarkan API wallet web: `getAddress`, `signTransaction(xdr, {networkPassphrase, address, submit, submitUrl})`, `signAuthEntry`, `signMessage`, `getNetwork`, beserta bentuk error berkode -1 s.d. -4. Gatecheck **bukan** wallet dan tidak mengimplementasikan antarmuka itu; ia juga tidak menyediakan adapter klien yang memanggil metode-metode tersebut — yang ada hanya bentuk serah-terima unsigned XDR yang cocok dipanggilkan ke `signTransaction` wallet oleh host. Tidak ada tes interoperabilitas melawan wallet SEP-43 mana pun, jadi ini kompatibilitas bentuk, bukan dukungan SEP-43 terverifikasi. |
| SEP-45 (web auth kontrak) | tidak | Tidak ada kode dan tidak ada penyebutan di src/test/docs | SEP-45 adalah padanan SEP-10 untuk akun kontrak Soroban: autentikasi dengan menandatangani auth entry. Sama seperti SEP-10, menuntut tanda tangan — di luar desain tanpa-kunci produk ini. |
| SEP-46 (Contract Meta) | tidak | Tidak ada kode yang membaca/menulis section Wasm `contractmetav0` / entri `SCMetaEntry` di src/test | SEP-46 menstandarkan metadata kontrak (sumber, info build, klaim kompatibilitas SEP) di custom section Wasm `contractmetav0`. Verifikasi SEP-41 Gatecheck mensimulasikan metode yang sudah diketahui, bukan membaca metadata kontrak, dan klaim di contract meta sendiri tidak membawa jaminan kebenaran menurut SEP-nya. Section apa pun yang mungkin tertanam hasil SDK pada kontrak receipt-anchor repo ini tidak diklaim sebagai dukungan dan tidak diverifikasi di sini. |
| SEP-48 (Contract Interface Specification) | tidak | Tidak ada kode yang membaca/menulis section Wasm `contractspecv0` / entri `SCSpecEntry` di src/test | SEP-48 menstandarkan deskripsi diri antarmuka kontrak (fungsi, event, tipe) di custom section `contractspecv0` agar tooling dapat menemukan antarmuka tanpa pengetahuan awal. Gatecheck tidak menemukan antarmuka kontrak dari spec; `src/sep41.js` mensimulasikan metode SEP-41 yang namanya sudah ditetapkan di kode. Sama seperti SEP-46, section hasil SDK pada kontrak receipt-anchor tidak diklaim dan tidak diverifikasi sebagai dukungan. |
| SEP-53 (Sign and Verify Messages) | tidak | Tidak ada kode dengan prefix `Stellar Signed Message:\n`; yang mirip bukan SEP-53: `createSignatureApprovalVerifier` (`src/approval.js`) memverifikasi tanda tangan host atas payload persetujuan kanonis dengan kunci SPKI Ed25519/ECDSA, dan `verifyWebhookSignature` (`src/webhooks.js`) adalah HMAC webhook | SEP-53 (Final) menstandarkan tanda tangan pesan arbitrer di luar transaksi: payload `prefix + message`, di-hash SHA-256, ditandatangani Ed25519, dan diverifikasi dengan kunci publik yang sama. Sisi menandatangani di luar desain tanpa-kunci Gatecheck; sisi verifikasi pun belum diimplementasikan, jadi tanda tangan pesan SEP-53 dari wallet tidak dapat diperiksa produk ini. Verifier persetujuan host yang ada tidak boleh dikutip sebagai dukungan SEP-53 — format payload dan konteksnya berbeda. |

## Cara membaca matriks ini

- "Sebagian" selalu menyebut sisi mana yang ada dan mana yang
  tidak; jangan kutip statusnya tanpa batasnya.
- SEP lain di luar daftar ini (mis. SEP-6, SEP-12) tidak diklaim
  sama sekali; ketiadaannya di tabel berarti tidak didukung.
- Matriks ini dijaga tes sebagian: `test/sep-coverage.test.mjs`
  memeriksa file ini ada, menyebut sembilan SEP awal
  (1/2/7/10/24/29/31/41/45), dan menjaga SEP-10/24/31/45 tetap
  berlabel tidak. Baris perluasan 17 Desember 2026
  (8/11/14/18/23/43/46/48/53) belum dipin tes itu — celah
  penjagaan tersebut dinyatakan di sini, bukan disembunyikan.
  Perilaku SEP-8/W/allowance v2.1.5 sendiri dipin tes perilaku
  `test/muxed-w-sep8-allowance.test.mjs` (15 tes).

## Sumber

Diverifikasi 17 Desember 2026:

- Halaman resmi daftar SEP:
  <https://developers.stellar.org/docs/learn/fundamentals/stellar-ecosystem-proposals>
  (tabel "Complete list of active proposals" di halaman ini
  tidak mencantumkan SEP-30/38/40/41/43/45; SEP-30 dibahas di
  bagian "Notable SEPs" halaman yang sama).
- Berkas SEP di repo stellar/stellar-protocol:
  [SEP-8](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0008.md),
  [SEP-11](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0011.md),
  [SEP-14](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0014.md),
  [SEP-18](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0018.md),
  [SEP-23](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0023.md),
  [SEP-43](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0043.md)
  (Draft),
  [SEP-46](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0046.md),
  [SEP-48](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0048.md),
  [SEP-53](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0053.md)
  (Final).
