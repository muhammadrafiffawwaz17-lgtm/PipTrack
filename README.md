# PipTrack (v1.2.0)

Aplikasi web manajemen produksi dan stok multi-model dengan antarmuka modern, dukungan Firebase (`piptrack`), dan Mode Uji Coba Lokal.

## Isi Paket
- `index.html`
- `styles.css`
- `app.js`
- `README.md`


## PipTrack v3.7.1 — pembaruan antarmuka dan alur produksi

- Grafik target dan aktual ditampilkan terpisah untuk setiap model aktif.
- Stok sebelumnya mengikuti transaksi terakhir model pada tanggal sebelum tanggal laporan.
- Riwayat transaksi memakai kartu responsif dan urutan tanggal terbaru.
- Pengelolaan MO dibuka sebagai jendela khusus dari tombol input MO; MO selesai dipisahkan dalam arsip per model.
- Penghapusan model menjadi arsip nonaktif agar riwayat, MO, dan BOM lama tidak terhapus. Model baru dengan ID berbeda tidak mewarisi MO model lama hanya karena nama sama.
- Material MO tanpa pasangan BOM aktif pada model yang sama tidak ditampilkan sebagai material BOM yang valid. Data historis Firestore tidak dihapus.
- Saran material BOM memakai master material lintas model untuk mengisi kode, nama, dan spesifikasi.
- Formulir input laporan tidak dirender ulang setiap ketikan, sehingga fokus input tetap stabil.
- Unduhan laporan memiliki fallback unduhan browser nyata jika berbagi file tidak tersedia.
- Sidebar dan kontrol diberi penyesuaian responsif untuk layar kecil dan besar.

Pembaruan ini mempertahankan koleksi dan struktur dokumen Firestore yang telah digunakan. Tidak ada migrasi workspace atau perubahan Firestore Rules.
