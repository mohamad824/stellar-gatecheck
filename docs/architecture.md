# Arsitektur — Stellar Gatecheck

> Konsolidasi dokumentasi V4, disinkronkan terhadap repo versi **2.1.2** (npm masih v2.1.0). Lapisan A–F di
> bawah adalah pengelompokan dokumentasi atas modul yang ada, bukan lapisan
> kode baru: tidak ada modul yang dipindah atau diubah oleh dokumen ini.
> Prinsip yang tidak berubah: mesin verdict murni, satu-satunya pembicara
> ledger adalah provider, tidak ada jalur penandatanganan/kustodi.

```text
A Permukaan      web statis · CLI · MCP stdio · REST rest@1 · SDK ekspor · contoh
                   │  argumen tak tepercaya
B Guardian &     validasi argumen · kebijakan tool · persetujuan manusia ·
  persetujuan    anti-replay · antrean/mutex
                   │  panggilan tervalidasi
C Mesin domain   verdict · repair/XDR/tracking · claimable · intelijen ·
                 optimizer · SDP contoh · CSV · simulasi/metrik
                   │  record ternormalisasi
D Provider       HorizonProvider (penuh) · RpcProvider (parsial bertipe) ·
  ledger         freshness/uncertainty · cache/retry/breaker
                   │
                 Horizon / Stellar RPC  (tidak tepercaya, read-only)

E Data & bukti   data/*.json ber-provenance · skrip validasi/benchmark · fixtures
F Operasional    version.js · package.json/lockfile · SECURITY/docs · CI GitHub Actions (live, hijau) · web statis GitHub Pages yang dinyatakan README
```

Arah dependensi: A → B → C → D → ledger. E berjalan offline terhadap C/D
untuk menghasilkan bukti tercatat. F melintasi semua lapisan. Mesin di C
tidak membangun path Horizon/RPC sendiri; permukaan di A tidak melewati
validasi B untuk argumen tak tepercaya.

## Lapisan A — Permukaan

| Komponen | Berkas | Catatan |
|---|---|---|
| Web statis | `index.html`, `app.js`, `styles.css`, `evidence.html`, `src/web-ux.js` | Browser memanggil Horizon langsung; SDK XDR dari CDN jsDelivr 17.5.0 tanpa SRI. `src/web-ux.js` khusus web: tidak diekspor `package.json` dan tidak masuk allowlist `files`. Render dibatasi 100 kartu, pill freshness basi >60 dtk. |
| CLI | `cli.mjs` | `check`, `path-quote`, `batch`, `audit-claimable`, `demo`, `simulate-savings`, `sdp-gate`, `asset`, `intelligence`, `optimize`, `failures`, `rest`, `--version`/`--help`. Exit 1 untuk `WILL_FAIL`/`ERROR`, 2 untuk kesalahan penggunaan. |
| MCP | `mcp.mjs` | Stdio JSON-RPC 2.0, protokol `2024-11-05`, 19 tool. Antrean terbatas, handoff diserialkan, klien provider bersama per network, policy gate server-side opt-in (`GATECHECK_POLICY_PATH`, fail-closed). |
| REST | `src/rest.js` | Skema `stellar-gatecheck/rest@1`, 10 route. Bind loopback default, token Bearer untuk non-loopback, limit per-IP + budget upstream per-baris, 501 untuk kapabilitas provider yang tidak ada. |
| SDK | `package.json` `exports` | Root + 34 subpath. Diimpor dari npm (`stellar-gatecheck@2.1.0`, terbit 16 Des 2026; v2.1.2 belum publish) atau clone. Seluruh 35 ekspor (root + 34 subpath) ber-`.d.ts`; `npm run typecheck` (typescript 5.9.3 ter-pin) memeriksa consumer project di CI. |
| Contoh | `examples/` | Gateway, wallet handoff, SDP gate, CI/CD contoh, klien MCP, TypeScript. Bukan jalur produk dan bukan plugin SDP resmi. |

## Lapisan B — Guardian & persetujuan

- `src/guardian.js` — kebijakan tool (`TOOL_POLICY`: 17 read-only, proposal,
  handoff berpersetujuan), validasi argumen (enum network, batas
  string/batch/XDR, boolean/numerik ketat), pemindaian secret rekursif,
  penolakan parameter reserved host-only, sanitasi string tak tepercaya,
  validator XDR unsigned struktural (allowlist operasi, sumber, memo,
  timebound dengan skew maks. 300 dtk, tolak envelope bertanda tangan),
  verifikasi receipt, redaksi secret, rate limiter, diagnosis guardian.
- `src/approval.js` — proposal berdigest (TTL maks. 30 menit), verifikasi
  persetujuan (atestasi host atau `trustedVerifier` fail-closed, ikatan
  digest proposal/pembayaran/langkah/XDR persis/network/nonce, umur
  persetujuan maks. 5 menit, gatecheck segar ≤120 dtk tidak memburuk),
  signing handoff (SEP-7 + XDR unsigned), konfirmasi transaksi
  terverifikasi operasi, verifier tanda tangan host Ed25519/ECDSA.
  Batas identitas host dinyatakan eksplisit: modul tidak membuktikan
  manusia menyetujui.
- `src/nonce-store.js` — anti-replay persisten file JSONL mode 0600
  (temp+rename+fsync, korup = fail-closed, satu penulis) dan store memori;
  host dapat menyediakan store atomik sendiri.
- `src/concurrency.js` — antrean tugas terbatas dan mutex yang dipakai MCP.

## Lapisan C — Mesin domain

- `src/core.js` — verdict murni atas record ternormalisasi: validasi lokal,
  kesiapan penerima/pengirim, registry 19 kode issuer terverifikasi, agregasi kapasitas
  batch + fee kumulatif + pengelompokan muxed per akun dasar, penandaan
  duplikat, provenance, receipt SHA-256, SEP-7, parser CSV pembayaran.
  Tanpa dependensi, aman browser, tanpa path jaringan sendiri.
  `HorizonClient` di sini adalah alias `HorizonProvider`.
- `src/repair.js` / `src/repair-simulation.js` — rencana repair berurutan
  per signer, dedupe/pengelompokan, manifest JSON/CSV, revalidasi segar
  (`buildRepairPlanFresh` menolak verdict basi), simulasi lokal efek
  repair yang dilabeli bukan bukti on-chain, validasi XDR rencana.
- `src/xdr.js` — pembangunan XDR unsigned per langkah dengan SDK yang
  diinjeksikan, round-trip validasi, `wrapFeeBump`. Passphrase network
  kustom wajib eksplisit.
- `src/tracking.js` — mesin status eksekusi unsigned → submitted →
  confirmed; konfirmasi hanya dengan operasi yang cocok.
- `src/claimable.js` — audit claimable terdampar terisolasi dari core:
  evaluasi predicate eksak, label konservatif `PROVABLY_DEAD` hanya bila
  terbukti untuk semua anchor dan clawback nonaktif, kesiapan claimant,
  rencana/XDR reclaim batch. `UNKNOWN` tidak pernah dilabeli terdampar.
- `src/intelligence.js` — dependensi batch, rekomendasi urutan, risiko
  triage yang dapat dijelaskan, pihak bertanggung jawab, repairability.
- `src/batch-optimizer.js` — grup duplikat, total agregat vs kapasitas
  (tidak diketahui tetap `null`), total fee/reserve, grup signer, simulasi
  sekuensial pool bersama, aksi per pihak, ekspor JSON/CSV/manifest.
- `src/asset.js` — identitas issuer (registry
  VERIFIED/OBSERVED/UNKNOWN ber-provenance) terpisah dari sinyal risiko
  (clawback, freeze, look-alike, tabrakan kode). Tidak pernah label aman.
- `src/failure-intelligence.js` — taksonomi kode hasil, record historis
  tersanitasi (klasifikasi saja), pola/rate teramati berdenominator
  eksplisit, statistik outcome repair. Prediksi tidak dimodelkan.
- `src/savings.js` — simulasi penghematan berbasis asumsi eksplisit;
  bukan penghematan terbukti.
- `src/sdp.js` — adapter contoh + prototipe workflow SDP
  (batch→analisis→repair→review→revalidasi→keputusan), kebijakan
  strict/balanced/warn_only fail-closed. Bukan plugin resmi SDF.
- `src/csv.js` — parser RFC4180 tunggal (kutip, multiline, BOM, deteksi
  `;`, cap 10.000.000 karakter/100.000 baris, error bernomor baris) dan
  output CSV aman-formula.
- `src/webhooks.js` — webhook keluar opt-in host-only (HMAC+timestamp,
  anti-SSRF https/publik-saja/DNS-pinning/tanpa redirect, retry terbatas;
  tanpa pemicu MCP/REST, tanpa outbox persisten).
- `src/anomaly.js` / `src/fee-advice.js` / `src/signer-readiness.js` —
  scan anomali heuristik berlabel asumsi (tanpa probabilitas
  terkalibrasi), advisory fee mode/p90+surge (wallet pemilik fee akhir),
  readiness signer/multisig fail-closed (`unknown` bila data signer tak
  ada/malformed).
- `src/metrics.js` / `src/benchmark-v2.js` — metrik publikasi dan benchmark
  v2 dihitung ulang hanya dari data tercatat, per-tier, nilai tak tercatat
  tetap `null`.

## Lapisan D — Provider ledger

`src/provider.js` adalah satu-satunya modul yang berbicara ke Horizon/RPC.

- `HorizonProvider` — kapabilitas penuh. Timeout 10 dtk default mencakup
  body, retry maks. 2 default (0–5) dengan backoff+jitter+`Retry-After`
  terbatas 30 dtk, circuit breaker 5 kegagalan/30 dtk, cache TTL 15 dtk
  LRU terbatas 2.048, dedupe in-flight, statistik `statsSnapshot()`,
  parameter query di-encode.
- `RpcProvider` — Stellar RPC via SDK yang diinjeksikan agar modul tanpa
  dependensi. Akun via `getAccountEntry` (saldo native + trustline yang
  diminta), liabilities dari `ext.v1`, not-found hanya bentuk persis,
  timeout diterapkan. Celah bertipe `CAPABILITY_UNAVAILABLE`: listing
  claimable per sponsor/claimant, statistik aset/issuer per kode, operasi
  transaksi. Matriks lengkap: `docs/provider-matrix.md`.
- Freshness/uncertainty: ledger basi >60 dtk, waktu malformed/masa depan,
  regresi sequence, span chunk, atau data wajib tidak terbaca menurunkan
  verdict ke `RISKY`/`ERROR`. Tidak ada reserve/fee default yang
  diasumsikan; fee malformed di bawah floor 100 stroops ditolak.
- rc.3: truncasi pagination eksplisit di semua list read, cache negatif
  404 ber-provenance (TTL min(cache, 5 dtk)), paritas error Horizon/RPC
  satu taksonomi `ProviderError`, derivasi SAC hanya via SDK injeksi
  (SEP-41/SAC minimal terverifikasi live rc.7, src/sep41.js; ground
  truth transfer/admin testnet 23/23 rc.8, token Wasm generik hanya
  mock-tested), resolusi federation SEP-2
  read-only (hasil = klaim server domain). Matriks: `docs/provider-matrix.md`.
- Batch memakai snapshot per-chunk (default 100 baris) dengan ledger
  pembuka/penutup, dedupe lookup per-chunk, concurrency clamp 1–32
  (default 16), dan pembatalan kooperatif `AbortSignal` (baris belum
  mulai menjadi `ERROR`/`cancelled`).

## Lapisan E — Data & bukti

- `data/*.json` — validasi testnet (25+5+12+12, plus signer 3/3 dan
  SEP-41 23/23 terpisah), benchmark mock/testnet per-tier, held-out
  #1/#2/#3 terkunci hash (#3 208 baris exact 93,8%), wild mainnet 500 baris, throughput live,
  benchmark v2, metrik, perf batch, stress, scan claimable, sampel
  kegagalan. `npm run verify:benchmarks` (125 checks) menghitung ulang
  angka benchmark/held-out dari baris mentah secara offline. Setiap berkas membawa tanggal/provenance run-nya;
  angka gabungan lintas tanggal tidak menjadi headline.
- `scripts/` — seeding/validasi testnet, stress mainnet read-only,
  benchmark, metrik, perf, scan claimable, pengumpulan kegagalan. Kunci
  seeding hanya di memori. Skrip adalah alat bukti, bukan jalur produk.
- `fixtures/`, `sample-payments.csv` — masukan contoh/uji.

## Lapisan F — Operasional

- `src/version.js` — sumber versi tunggal 2.1.2 untuk package, REST
  `/health`, MCP `serverInfo`, CLI `--version`; dijaga tes konsistensi.
- `package.json`/`package-lock.json` — Node `>=22.12.0`, satu dependensi
  runtime `@stellar/stellar-sdk ^17.5.0`, override axios 1.22.0, allowlist
  `files` untuk tarball npm (v2.1.0 terbit 16 Des 2026; v2.1.2 belum publish).
- `SECURITY.md`, `CHANGELOG.md`, `docs/` — kebijakan, riwayat, dan
  dokumentasi termasuk model ancaman/keamanan, deployment,
  troubleshooting, gerbang kualitas, dan kerangka RC.
- `.github/workflows/ci.yml` ter-track dan berjalan di GitHub Actions
  (npm ci + npm run typecheck + npm test + npm run verify:benchmarks,
  permissions contents:read; badge di README). Tidak ada Dockerfile/manifest
  hosted. Deployment yang ada adalah mode operator-sendiri di
  `docs/deployment.md`.

## Batas kepercayaan

Provider ledger tidak tepercaya (freshness gate, error kapabilitas bertipe,
tidak ada reserve/fee yang diasumsikan, validasi bentuk data). String
pihak lawan (memo, kode aset, sel CSV) adalah data, bukan instruksi.
Record persetujuan diassert host, bukan dibuktikan modul. Signer manusia
adalah satu-satunya titik kontrol dana. Rincian: `docs/threat-model.md`
dan `docs/security-model.md`.
