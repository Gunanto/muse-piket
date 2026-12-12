-- muse-piket 004 — SSO GezyLogin (1.1.0).
-- users.gezylogin_sub: sub (id pengguna) GezyLogin yang tertaut ke
-- pengguna lokal ini; unik, boleh NULL (belum tertaut). Satu akun
-- GezyLogin hanya boleh tertaut ke satu pengguna lokal, dan sebaliknya.
-- sso_tautan_pending: antrean login SSO yang belum dikenal — admin
-- menautkannya manual ke pengguna lokal yang ada dari halaman
-- Admin > Tautan SSO. Tidak ada pembuatan akun otomatis (tanpa JIT).
-- status DITOLAK dipertahankan supaya login SSO berikutnya dari sub
-- yang sama tidak menghidupkan lagi baris pending yang sudah ditolak
-- admin; admin menghapus baris ditolak bila ingin membuka lagi.
-- Idempotent: migrasi dijalankan ulang setiap `bun run migrate`.
ALTER TABLE users ADD COLUMN IF NOT EXISTS gezylogin_sub VARCHAR(64) NULL;
ALTER TABLE users ADD UNIQUE KEY IF NOT EXISTS uq_users_gezylogin_sub (gezylogin_sub);

CREATE TABLE IF NOT EXISTS sso_tautan_pending (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  gezylogin_sub VARCHAR(64) NOT NULL UNIQUE,
  username VARCHAR(191) NOT NULL,
  nama VARCHAR(191) NOT NULL DEFAULT '',
  roles JSON NOT NULL,
  status ENUM('PENDING','DITOLAK') NOT NULL DEFAULT 'PENDING',
  pertama_terlihat DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  terakhir_terlihat DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
