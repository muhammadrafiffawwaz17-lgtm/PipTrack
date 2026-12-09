# PipTrack

Aplikasi web manajemen produksi dan stok multi-model berbasis Firebase (Firestore & Auth) dengan dukungan mode uji coba lokal.

## Isi Paket (`PipTrack.zip`)
- `index.html` — Antarmuka utama aplikasi (Login, Input & Siklus, Laporan Grup ID & Mandarin, Riwayat, Akun & Peran).
- `styles.css` — Gaya tampilan responsif untuk HP maupun PC.
- `app.js` — Logika Firebase Auth/Firestore, perhitungan produksi otomatis, reset siklus per model tanpa menghapus riwayat lama, override laporan manual, ekspor CSV/Excel, dan banner rilis sekali tampil.

## Cara Menjalankan
1. Ekstrak folder `piptrack_bundle` dari `PipTrack.zip`.
2. Jalankan server statis lokal (misalnya `python -m http.server 8080`) atau buka lewat hosting statis/Firebase Hosting.
3. Masuk menggunakan akun Email/Password Firebase Auth atau klik **Mode Uji Coba Lokal / Demo**.
