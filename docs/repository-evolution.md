# Repository evolution — penilaian terhadap RC

> Dinilai terhadap v1.0.0-rc.1, dikerjakan sebagian di v1.0.0-rc.2;
> item yang ditunda di rc.2 (webhooks, anomaly, fee guidance, signer
> readiness) dikerjakan di v1.0.0-rc.4 dalam bentuk opt-in/advisory
> berlabel jujur di bawah.
> Prinsip: hanya celah berdampak tinggi yang aman yang diimplementasikan
> di RC; sisanya roadmap dengan alasan, bukan janji. Produk ini adalah
> library/prototipe yang dijalankan sendiri (bukan layanan hosted), jadi
> fitur yang mengandaikan hosting dinilai terhadap batas itu.

## Ringkasan per item

| Item | Sudah ada di rc.1 | Celah nyata | Keputusan rc.2 | Risiko regresi |
|---|---|---|---|---|
| Fuzz / differential testing | Fuzz claimable predicate vs brute-force (3.000 kasus); benchmark vs baseline SDK | Verdict core belum di-fuzz; tidak ada differential StrKey/amount vs SDK | **Dikerjakan**: harness seeded di `test/rc2-fixes.test.mjs` (600 input malformed: tidak throw, tidak pernah GO tanpa konteks ledger, secret tidak bocor; differential `validateAddress` vs `StrKey` 400 kasus + `toStroops` vs XDR SDK) | Rendah: tes saja, deterministik (seed tetap) |
| Webhooks | Disebut di docs SDP sebagai pemicu rekonsiliasi async; observability sink host | Tidak ada pengirim webhook produk | **Roadmap, tidak dikerjakan**: webhook keluar = permukaan SSRF, penandatanganan payload, retry/outbox, dan mengandaikan proses hosted yang hidup terus. Host sudah bisa memakai sink observability/audit sendiri. Kerjakan hanya bila ada deployment hosted nyata + desain signing (HMAC + timestamp + anti-replay) | Tinggi bila dikerjakan tergesa (SSRF/secret); nol dengan menunda | **rc.3: dikerjakan opt-in host-only** (`src/webhooks.js`, anti-SSRF https/publik-saja/DNS-pinning/tanpa redirect, HMAC+timestamp, retry cap 5, secret tak dilog, tanpa pemicu MCP/REST, tanpa outbox persisten). |
| Provider failover | Retry+backoff+jitter, circuit breaker, cache LRU, dedupe in-flight per provider | Satu provider = satu sumber kebenaran; provider mati = verdict ERROR | **Dikerjakan (opt-in)**: `FailoverProvider` di `src/provider.js` — provider berurutan satu network, sticky selama cooldown agar snapshot satu verdict tidak tercampur dua provider, `CAPABILITY_UNAVAILABLE` jatuh ke provider berikutnya per panggilan, null/404 bukan pemicu failover. Tidak diaktifkan default di permukaan mana pun | Sedang bila diaktifkan host (provider kedua = keputusan trust/latensi; data basi tetap dijaga freshness gate); rendah sebagai opt-in teruji offline |
| Anomaly detection | Batch intelligence (duplikat, agregat kapasitas), failure intelligence historis terklasifikasi, asset look-alike | Tidak ada deteksi anomali streaming/perilaku | **Roadmap**: tanpa data trafik nyata, ambang anomali akan jadi tebakan dengan false positive yang menggerus kepercayaan verdict. Fondasi yang benar: kumpulkan distribusi verdict/failure dari pilot dulu, baru model sederhana terukur | Sedang–tinggi (false positive); nol dengan menunda | **rc.3: dikerjakan sebagai heuristik berlabel asumsi** (`src/anomaly.js`, tanpa probabilitas terkalibrasi/fraud verdict). |
| Fee optimization | Fee estimate mode/p90 dari provider, fee floor, total fee di batch optimizer, cek fee pengirim | Tidak ada strategi bidding fee dinamis (surge pricing) | **Roadmap terbatas**: wallet/signer yang memutuskan fee akhir; Pre-Flight memberi estimasi jujur. Bidding otomatis berisiko overpay atau tx macet dan butuh data kongesti live untuk divalidasi. Langkah aman berikutnya: tampilkan rentang fee + konsekuensi keterlambatan, bukan memilihkan | Sedang (uang pengguna); rendah dengan menunda | **rc.3: dikerjakan sebagai advisory** (`src/fee-advice.js`, mode/p90+surge berlabel asumsi; wallet pemilik fee akhir, tanpa bidding). |
| Signer policies | Agent risk policy (limit/penerima/aset), approval digest-bound + atestasi host, guardian allowlist op, repair grouping per signer | Readiness signer/threshold multisig belum dimodelkan (akun threshold, bobot signer, signer hilang) | **Roadmap prioritas menengah**: berdampak nyata untuk akun multisig, tetapi butuh model data signer dari provider (Horizon account signers/thresholds) + verdict baru yang harus di-ground-truth di testnet sebelum diklaim. Jangan setengah jadi di RC | Sedang (verdict salah tentang siapa bisa menandatangani); rendah dengan menunda | **rc.3: dikerjakan** (`src/signer-readiness.js` fail-closed + ground truth testnet 2-of-2 3/3; policy gate MCP server-side `PREFLIGHT_POLICY_PATH`). |
| Load testing | Perf batch mock deterministik, stress mainnet 50 baris, benchmark latensi per-tier | Tidak ada uji beban REST/MCP, soak, atau SLO | **Dikerjakan sebagian**: `scripts/load-rest.mjs` (`npm run load:rest`) — smoke beban REST offline dengan provider mock (throughput/latensi/status, termasuk cap konkurensi rc.2). Bukan klaim latensi hosted/provider. Soak + SLO tetap roadmap sampai ada target deployment tertulis | Rendah: script offline, tanpa jaringan |

## Apakah ini membuat produk lebih baik untuk submit/fondasi?

Ya untuk tiga yang dikerjakan, dengan alasan berbeda:

- **Fuzz/differential** memperkuat klaim inti (tidak pernah GO palsu,
  tidak bocor secret) dengan bukti yang bisa dijalankan juri/pengguna
  dalam `npm test`, tanpa mengubah perilaku produk.
- **Provider failover opt-in** menutup celah reliabilitas yang paling
  sering ditanya ("Horizon mati bagaimana?") tanpa mengubah default
  atau mencampur snapshot; fondasi untuk deployment operator sendiri.
- **Load smoke offline** memberi angka REST yang jujur dan terlabel,
  menggantikan ketiadaan bukti beban dengan bukti terbatas yang jelas
  batasnya.

Di rc.2 keempatnya ditunda karena masing-masing menambah permukaan
keamanan atau klaim tanpa data pendukung. Di rc.3 keempatnya dikerjakan
hanya dalam bentuk yang batasnya dinyatakan: webhook host-only
anti-SSRF tanpa outbox, anomaly heuristik berlabel asumsi tanpa
probabilitas, fee advisory tanpa bidding, signer readiness fail-closed
dengan ground truth. Kejujuran batas itu tetap syaratnya, bukan
fitur setengah jadi yang diklaim penuh.

## Urutan prioritas berikutnya

1. Soak test + target latensi tertulis bila deployment hosted diputuskan.
2. Outbox webhook persisten hanya bersama deployment hosted nyata.
3. Kalibrasi anomaly hanya sesudah data pilot/outcome berlabel terkumpul.
4. Simulasi SEP-41 on-chain dan baseline `rpc.preflightPayment` bila SDK
   mengekspornya.
