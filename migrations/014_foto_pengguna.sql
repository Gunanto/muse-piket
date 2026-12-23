-- GezyPiket 014 — salinan lokal foto profil pusat GezyLogin (1.19.0).
--
-- Kata Pak Gun 23 Des 2026: foto pengguna yang diatur di GezyLogin
-- tampil di header aplikasi klien. GezyLogin rumah utama foto
-- (1.45.0: WebP persegi maks 480x480, maks 200 KB, privat); klien
-- menyimpan SALINAN lokal supaya header tidak bergantung jaringan
-- pusat tiap halaman dibuka dan mode mandiri tetap jalan.
--
-- - foto_pengguna: satu baris per pengguna lokal yang fotonya
--   pernah diatur di pusat. pusat_pada = photo_updated_at pusat
--   saat salinan diambil (penanda versi; sinkronisasi hanya
--   mengunduh ulang bila penanda pusat berubah).
-- - Tabel terpisah dari users supaya SELECT * users (snapshot
--   sinkronisasi, sesi) tidak ikut menarik blob foto semua orang.
-- - Pengguna yang belum mengatur foto di pusat TIDAK punya baris
--   di sini; header menampilkan inisial seperti sebelumnya.
--   Foto pusat dihapus pengguna -> salinan lokal ikut dihapus
--   sinkronisasi/login SSO berikutnya (src/foto.ts).
--
-- Idempotent: migrasi dijalankan ulang setiap `bun run migrate`.
CREATE TABLE IF NOT EXISTS foto_pengguna (
  user_id BIGINT NOT NULL PRIMARY KEY,
  foto MEDIUMBLOB NOT NULL,
  mime VARCHAR(64) NOT NULL DEFAULT 'image/webp',
  pusat_pada VARCHAR(64) NULL,
  diperbarui_pada DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
