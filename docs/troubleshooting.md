# Pemecahan Masalah — Stellar Gatecheck

> Berlaku untuk repo versi **2.1.7** (npm v2.1.7 terbit 17 Des 2026). Aturan pertama: verdict `ERROR`
> berarti pemeriksaan tidak selesai — **jangan mengirim pembayaran
> berdasarkan hasil itu**. `RISKY` berarti berhenti dan tinjau, bukan
> lanjut diam-diam. Kode finding dan kode error dirinci di
> `docs/error-codes.md`.

## 1. Instalasi dan menjalankan

| Gejala | Penyebab yang mungkin | Tindakan |
|---|---|---|
| `npm install stellar-gatecheck` menghasilkan paket yang tidak dikenal | Versi lama ter-cache, atau registry mirror belum sinkron. Paket resmi: `stellar-gatecheck@2.1.7`, maintainer mzul7734, terbit 17 Des 2026 (terverifikasi registry). | Verifikasi `npm view stellar-gatecheck version maintainer`, bersihkan cache, instal ulang. Alternatif dari clone: `git clone https://github.com/mohamad824/stellar-gatecheck && cd stellar-gatecheck && npm install`. |
| Error Node/engine saat instal atau jalan | Node di bawah syarat `engines >=22.12.0` (selaras kebutuhan SDK). | Pakai Node 22.12+; verifikasi `node --version`, lalu `npm install` ulang dan `npm test` (613 tes). |
| `npm run demo` keluar dengan kode 1 | Secara desain: demo memuat baris look-alike `WILL_FAIL`. | Bukan kegagalan instalasi. Periksa output verdict-nya; exit 1 adalah perilaku CI-gate yang benar. |
| `node cli.mjs` tanpa perintah mencetak bantuan, perintah salah keluar 2 | Kesalahan penggunaan (usage). | Ikuti format di bantuan/`README.md`. Exit 2 = argumen salah; exit 1 = ada `WILL_FAIL`/`ERROR` atau pemeriksaan gagal. |
| Web: verdict jalan tetapi tombol XDR gagal | SDK browser dimuat dari CDN jsDelivr; CDN terblokir/gagal. | Gunakan link SEP-7, atau bangun XDR lewat CLI (`--repair --xdr`). Periksa konsol browser untuk error muat modul. |
| Web: pill freshness menunjukkan basi / badge berubah STALE | Verdict berumur >60 detik; badge GO/RISKY menua menjadi STALE di tempat (WILL FAIL tidak pernah melunak). | Jalankan ulang pemeriksaan tepat sebelum menandatangani; keadaan ledger dapat berubah. |
| Web: batch ditolak cap 500 baris / file 1 MB | Batas web per run (selaras cap REST/MCP 500); baris tidak dibuang diam-diam. | Pecah file menjadi beberapa run ≤500 baris. Untuk batch lebih besar gunakan CLI. |

## 2. Verdict yang tidak diharapkan

| Gejala | Penjelasan | Tindakan |
|---|---|---|
| `RISKY` dengan `stale_ledger_data` / `ledger_unavailable` / `base_reserve_unavailable` / `fee_estimate_unavailable` | Data yang dibutuhkan `GO` tidak terbaca atau ledger basi (>60 dtk). Sistem fail-closed: tidak ada default reserve/fee yang diasumsikan. | Tunggu lalu periksa ulang; periksa status Horizon/RPC; jangan perlakukan sebagai `GO`. Bila persisten, provider mungkin lagging — coba provider/network lain yang Anda percayai. |
| `RISKY` `issuer_flags_unavailable` / `memo_required_unavailable` | Flag issuer atau flag memo-required tidak terbaca. | Periksa ulang. `GO` tidak diberikan tanpa pemeriksaan flag. |
| `RISKY` `lookalike_issuer` padahal aset terasa benar | Issuer tidak cocok dengan registry 19 kode issuer terverifikasi untuk kode itu (atau varian kasus/`XLM` ber-issuer). Pembayaran akan berhasil dengan aset yang salah. | Verifikasi issuer dari sumber resmi penerbit sebelum lanjut. Bila memang issuer sah di luar registry, keputusan risiko ada pada Anda; registry tidak lengkap. |
| `WILL_FAIL` `memo_required_missing` | Akun tujuan pooled mensyaratkan memo (SEP-29) dan tidak ada memo/muxed id. | Minta memo yang benar dari penerima; gunakan repair dengan `--corrected-memo`. Mesin tidak pernah mengarang memo, dan isi memo tidak dapat dibuktikan on-chain. |
| `WILL_FAIL` `op_line_full` / `aggregate_op_line_full` | Jumlah melebihi sisa kapasitas trustline (limit − saldo − buying liabilities), sendiri atau gabungan batch. | Penerima menaikkan limit (repair), atau pecah tranche — tranche tidak menciptakan kapasitas; tranche lanjutan kondisional pada penurunan saldo. |
| `WILL_FAIL` sender (`op_underfunded`, `sender_fee_underfunded`, `op_src_no_trust`) | Pemeriksaan pengirim aktif karena `source`/`--from` diberikan dan pengirim tidak dapat mendanai jumlah+fee di atas reserve. | Danai pengirim, kurangi jumlah, atau gunakan jalur fee-bump sponsor bila sesuai. Tanpa `source`, pengirim tidak diperiksa — `GO` penerima saja dapat tetap gagal di pengirim. |
| Baris duplikat ditandai `duplicate_payment`/`duplicate_conflict` | Baris identik berulang, atau tujuan+aset sama dengan syarat bertentangan. | Tinjau file sumber; duplikat persis dalam benchmark ditandai `RISKY` secara desain. |
| `ERROR` `horizon_error` / baris `cancelled` | Pembacaan provider gagal untuk baris itu, atau batch dibatalkan via `AbortSignal` sebelum baris dimulai. | Periksa ulang baris tersebut; jangan kirim berdasarkan `ERROR`. Untuk 429/timeout lihat §5. |
| Verdict berubah antar-pemeriksaan | Keadaan ledger berubah (saldo, trustline, limit, otorisasi, fee) atau provider menyajikan replika berbeda (regresi/span chunk ditandai `RISKY`). | Gunakan verdict terbaru tepat sebelum menandatangani; provenance menunjukkan ledger mana yang diperiksa. |

## 3. CSV dan batch

| Gejala | Tindakan |
|---|---|
| `ERROR: no payment rows parsed from CSV` (exit 2) | Periksa header kolom: `destination,asset_code,asset_issuer,amount,memo,source` (`source` opsional). File kosong/header saja tidak menghasilkan baris. |
| Error parse dengan nomor baris | Parser RFC4180 menolak CSV malformed (kutip tak tertutup dsb.) dan menyebut barisnya. Perbaiki file sumber; jangan paksa parse longgar — file disbursement harus berarti satu hal di mana-mana. |
| `RangeError` ukuran/baris CSV | Batas default 10.000.000 karakter / 100.000 baris terlampaui. Pecah file. Untuk MCP/REST, batch maks. 500 baris per panggilan. |
| Jumlah ditolak `invalid_amount` | Jumlah harus desimal polos positif, maks. 7 digit pecahan, dalam int64 stroops. Bentuk eksponen/heksadesimal/pemisah ribuan ditolak secara desain. |
| Batch besar lambat | Horizon publik membatasi laju dan throughput bervariasi (satu run terukur 500 baris/27,31 dtk di bawah cap pacing sendiri, `docs/perf-live.md`; 500 tujuan unik tetap bisa memakan menit). Dedupe membantu tujuan berulang. Pecah batch, hindari pengulangan pemeriksaan yang tidak perlu dalam TTL cache 15 detik, dan jangan naikkan concurrency melewati clamp 32 — kuota upstream tetap batasnya. |
| Manifest/ekspor terlihat aneh di spreadsheet | Output CSV dibuat aman-formula; bila Anda mengimpor ulang dengan alat lain, pertahankan sanitasi itu. JSON adalah format yang tidak ambigu untuk otomasi. |

## 4. Repair, XDR, dan claimable

| Gejala | Tindakan |
|---|---|
| `XDR unavailable: ...` pada CLI `--xdr` | SDK tidak dapat membangun langkah (mis. akun sumber/sequence tidak terbaca). Baca pesan penyebabnya, periksa ulang verdict segar, lalu bangun ulang. Langkah `top_up_sender` memang tidak menghasilkan XDR di CLI. |
| Transaksi repair ditolak `tx_bad_seq` | XDR basi: sequence sumber bergerak sejak XDR dibangun. Bangun ulang repair dari keadaan terbaru sebelum menandatangani. Ini perilaku yang terbukti di ground truth, bukan bug. |
| Status repair `BLOCKED_ON_RECIPIENT`/`BLOCKED_ON_ISSUER` | Langkah penentu ada di pihak lain (trustline/limit penerima, otorisasi issuer). Itu bukan `GO`; selesaikan langkah pihak tersebut, konfirmasi on-chain, lalu gatecheck ulang. |
| Claimable fallback mengunci XLM | Secara desain: reserve terkunci sampai diklaim/direklaim; jendela predicate adalah trade-off eksplisit. Baca peringatan langkah sebelum menandatangani. |
| Audit claimable mengembalikan banyak `UNKNOWN` | Outcome bergantung pada data yang tidak lagi diekspos Horizon atau predicate malformed/tak dikenal. `UNKNOWN` tidak pernah berarti terdampar dan tidak masuk rencana reclaim. Gunakan Horizon (RPC tidak dapat me-list claimable per sponsor/claimant). |
| `audit-claimable` keluar 1 | Ada baris `PROVABLY_DEAD`. Itu temuan audit, bukan kegagalan alat. Periksa ringkasan kelas dan reserve terkunci. |

## 5. Provider, REST, dan MCP

| Gejala | Tindakan |
|---|---|
| 429 dari Horizon / verdict `ERROR` beruntun | Anda menabrak batas laju upstream. Provider sudah melakukan backoff+jitter+`Retry-After` dan circuit breaker (5 kegagalan → 30 dtk fail-fast). Kurangi laju/ukuran batch; tunggu breaker pulih; pertimbangkan provider Horizon/RPC sendiri. |
| REST 401 `unauthorized` | Token diatur tetapi header `Authorization: Bearer <token>` hilang/salah. Semua route kecuali `GET /health` memerlukannya. |
| REST menolak start: non-loopback tanpa token | Secara desain fail-closed. Atur `GATECHECK_AUTH_TOKEN` (dan TLS di proxy), atau bind loopback. Jangan gunakan opt-out tanpa autentikasi di jaringan tak tepercaya. |
| REST 413 `body_too_large` | Body melewati cap (default 1 MB, dihitung dalam byte — karakter multibyte tidak bisa menyelundup). Pecah batch (maks. 500 baris) atau naikkan cap secara sadar di opsi server. |
| REST 503 `too_many_concurrent_requests` | Cap konkurensi request kerja jenuh. `GET /health` tetap menjawab (di luar cap) — bila health juga gagal, prosesnya yang mati. | Hormati `Retry-After: 1`; kurangi konkurensi klien atau naikkan `maxConcurrentRequests` secara sadar. |
| REST 504 `deadline_exceeded` | Deadline per-request (default 30 dtk) tercapai; kerja batch kooperatif diabort. | Pecah batch, periksa kesehatan upstream, atau naikkan `deadlineMs` secara sadar. `correlationId` di body adalah kunci join ke log server. |
| REST 400 `request_failed` tanpa detail | Disengaja: pesan upstream/URL provider ber-kredensial tidak dipantulkan ke klien. | Bercabang pada `code`; cari detail di log server via `correlationId`. |
| REST 429 `rate_limited` / `upstream_budget_exceeded` | Limit 120 request/menit/IP atau budget 2.000 baris/menit/IP terlampaui. Hormati `Retry-After`/`retryAfterMs`; pecah batch; limit bersifat per-proses/per-IP. |
| REST 501 `capability_unavailable` | Provider terpilih (biasanya RPC) tidak mendukung route itu, mis. statistik aset. Gunakan `provider: "horizon"` untuk route tersebut. Tidak ada data parsial yang dikembalikan. |
| REST 400 `provider_network_mismatch` | Provider yang diinjeksikan terikat network lain dari yang diminta body. Samakan network; server menolak menjawab untuk network yang salah. |
| REST 400 `invalid_arguments` dengan `problems[]` | Validasi Guardian menolak argumen (termasuk parameter reserved host-only dan argumen berbentuk secret). Perbaiki argumen sesuai `problems[]`; jangan kirim secret key ke tool mana pun. |
| MCP: tool tidak dikenal / error JSON-RPC `-32601`, `-32700`, `-32000` | Periksa nama tool (19 tool, `docs/mcp.md`), JSON per baris di stdio, dan pesan error tool. Handoff yang diblokir adalah hasil tool normal `ok: false`, bukan error transport. |
| MCP lambat saat batch besar | Antrean tool terbatas (default 4) dan budget upstream per-baris berlaku; handoff diserialkan. Naikkan `GATECHECK_MCP_CONCURRENCY` hanya bila upstream sanggup. |
| RPC verdict tidak pernah `GO` untuk aset non-native (versi lama) | Bug liabilities RPC diperbaiki di v0.9.2 (`ext.v1`). Perbarui ke 0.9.3 dan jalankan `npm test`. |

## 6. Persetujuan agen (proposal → handoff)

Penolakan handoff mengembalikan `status: "BLOCKED_NO_VALID_APPROVAL"`
dengan `errors[]` yang dapat dibaca manusia; bercabanglah pada
`ok`/`status`, bukan teks pesan. Penyebab umum:

| Penyebab | Perbaikan |
|---|---|
| Hanya `approvedBy` tanpa atestasi | Host harus menerbitkan atestasi `host_session`/`host_signature` dari manusia terautentikasi, atau sediakan `trustedVerifier`. Label saja selalu ditolak. |
| Digest proposal/pembayaran/langkah/XDR tidak cocok | Persetujuan harus atas proposal persis yang ditampilkan ke manusia. Buat proposal baru bila pembayaran/langkah/XDR berubah. |
| Proposal kedaluwarsa (TTL maks. 30 menit) atau persetujuan berumur >5 menit saat handoff | Minta persetujuan segar atas proposal yang masih berlaku. |
| Replay terdeteksi | Persetujuan sudah dikonsumsi. Jangan gunakan ulang; buat proposal/persetujuan baru. |
| Nonce store korup/tidak terbaca | Handoff ditolak fail-closed secara desain. Perbaiki/pulihkan file store dari cadangan; jangan hapus store untuk "memperbaiki" — itu menghapus perlindungan replay. Tool read-only tetap bekerja. |
| Gatecheck segar memburuk dari verdict proposal | Keadaan ledger berubah. Tinjau verdict baru bersama manusia; buat proposal baru. |
| `trustedVerifier` mengembalikan nilai non-afirmatif | Verifier host wajib mengembalikan nilai benar secara eksplisit; `undefined` ditolak (perbaikan v0.9.1). |

Ingat batas identitas host: modul tidak dapat membuktikan manusia
menyetujui. Bila agen dapat membuat record atestasi sendiri, konfigurasi
host-nya yang salah, bukan verdict-nya.

## 7. SDP gate

| Gejala | Tindakan |
|---|---|
| `HOLD_DO_NOT_APPROVE_YET` | Baca `summary`/`rows` dan langkah repair tergrup signer. `NEEDS_REGISTRATION` berarti baris tanpa `walletAddress` (SDP mengundang penerima dulu). |
| `--policy` tanpa nilai / policy tak dikenal → exit 2 | Secara desain fail-closed agar tidak diam-diam turun ke `balanced`. Berikan `strict`, `balanced`, atau `warn_only` secara eksplisit. |
| CSV SDP kosong → exit 2 | `HOLD_EMPTY_BATCH`: batch kosong ditolak, bukan disetujui. |
| paymentID duplikat/hilang | Baris ditahan (`HOLD`). Perbaiki file disbursement sumber. |

Adapter ini contoh, bukan plugin resmi SDF; keputusan approve/start di SDP
produksi tetap langkah integrasi operator.

## 8. Kapan berhenti dan melaporkan

Berhenti dan jangan menandatangani bila: verdict `ERROR`, provenance
menunjukkan ledger basi/tidak terbaca, issuer tidak dapat diverifikasi,
atau XDR tidak cocok dengan pembayaran yang disetujui manusia. Laporkan
bug/kerentanan mengikuti `SECURITY.md` (privat dulu untuk keamanan),
sertakan versi (`node cli.mjs --version`), permukaan, network, dan
reproduksi testnet/read-only — tanpa secret key dan tanpa data pribadi
orang lain.
