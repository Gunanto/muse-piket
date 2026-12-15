-- GezyPiket 010 — Sinkronisasi otomatis data master GezyLogin (1.12.0).
--
-- Satu baris keadaan (id = 1) untuk sinkronisasi otomatis sisi klien:
-- saklar mode otomatis/manual halaman Sinkronisasi, gerbang awal
-- (otomatis hanya sesudah sinkronisasi manual terapkan berhasil
-- pernah terjadi — diaudit dari riwayat sync_runs bila baris ini
-- belum menandainya), versi data master pusat terakhir yang berhasil
-- diterapkan (GET /api/directory/version), cek/sinkron terakhir,
-- status terakhir (menunggu/berhasil/sebagian/gagal), jumlah baris
-- gagal, pesan terakhir, dan waktu laporan status terakhir ke pusat
-- (anti-spam laporan 'menunggu').
--
-- Versi TIDAK maju bila ada baris gagal (status sebagian) supaya
-- putaran berikutnya mencoba lagi. Riwayat tiap jalan tetap di
-- sync_runs seperti sinkronisasi manual; tabel ini hanya keadaan
-- ringkasnya, bukan pengganti riwayat.
--
-- Idempotent: migrasi dijalankan ulang setiap `bun run migrate`.
CREATE TABLE IF NOT EXISTS sync_otomatis_state (
  id TINYINT NOT NULL PRIMARY KEY,
  mode ENUM('otomatis','manual') NOT NULL DEFAULT 'otomatis',
  gerbang_lolos TINYINT(1) NOT NULL DEFAULT 0,
  versi_terakhir BIGINT NULL,
  cek_terakhir_at DATETIME NULL,
  sinkron_terakhir_at DATETIME NULL,
  status ENUM('menunggu','berhasil','sebagian','gagal') NOT NULL DEFAULT 'menunggu',
  jumlah_gagal INT NOT NULL DEFAULT 0,
  pesan TEXT NULL,
  laporan_terakhir_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT IGNORE INTO sync_otomatis_state (id) VALUES (1);
