-- GezyPiket 005 — Sinkronisasi data master GezyLogin (1.2.0).
-- kelas.central_id / murid.central_id: id baris pusat di GezyLogin
-- (classes.id / users.id murid) yang tertaut ke baris lokal ini; unik,
-- boleh NULL (belum pernah tersinkron / data lokal murni). Kunci
-- stabil pencocokan sync; kunci alami (kode kelas, NIS) hanya cadangan
-- untuk tautan pertama. Pengguna memakai users.gezylogin_sub (004).
-- sync_runs: riwayat tiap jalan sinkronisasi (simulasi maupun
-- terapkan) — hitungan per kelompok + daftar galasan + catatan,
-- supaya kegagalan tidak pernah diam-diam.
-- Idempotent: migrasi dijalankan ulang setiap `bun run migrate`.
ALTER TABLE kelas ADD COLUMN IF NOT EXISTS central_id BIGINT NULL;
ALTER TABLE kelas ADD UNIQUE KEY IF NOT EXISTS uq_kelas_central_id (central_id);
ALTER TABLE murid ADD COLUMN IF NOT EXISTS central_id BIGINT NULL;
ALTER TABLE murid ADD UNIQUE KEY IF NOT EXISTS uq_murid_central_id (central_id);

CREATE TABLE IF NOT EXISTS sync_runs (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  mode ENUM('simulasi','terapkan') NOT NULL,
  status ENUM('berjalan','selesai','gagal') NOT NULL DEFAULT 'berjalan',
  counts JSON NULL,
  errors JSON NULL,
  catatan JSON NULL,
  started_by BIGINT NULL,
  started_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  finished_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (started_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
