-- GezyPiket 008 — kirim WA per murid "Perlu Dihubungi" (1.7.0).
--
-- Keputusan Pak Gun 12 Des 2026: nomor HP/WA disediakan lewat
-- database GezyLogin pusat; klien (GezyPiket) tinggal sinkronisasi.
-- Kontrak Directory: field `phone` string|null pada semua bentuk
-- pengguna (profil, parents[], guru penugasan/wali, siswa kelas).
--
-- Yang ditambah:
-- - users.phone: nomor HP pusat untuk SEMUA peran (guru, murid,
--   ortu) — akun MURID/ORTU memang di users, jadi satu kolom ini
--   cukup dan konsisten; tabel murid tidak diduplikasi nomornya.
--   Pusat menang termasuk dikosongkan (sync menimpa apa adanya).
-- - wa_hubungi_log: catatan "sudah dihubungi" per murid per hari
--   supaya guru piket tidak dobel menghubungi ortu yang sama.
--   tujuan_nama potret nama tujuan saat diklik; nomor TIDAK
--   disimpan di log (cukup di users, tampil tersamar).
-- - pengaturan jam_batas_belum_absen bawaan 08:00: murid Belum
--   Absen baru masuk daftar Perlu Dihubungi sesudah jam ini.
--
-- Idempotent: migrasi dijalankan ulang setiap `bun run migrate`.
ALTER TABLE users ADD COLUMN IF NOT EXISTS phone VARCHAR(32) NULL;

CREATE TABLE IF NOT EXISTS wa_hubungi_log (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  murid_id BIGINT NOT NULL,
  tanggal DATE NOT NULL,
  jenis ENUM('BELUM_ABSEN','ALPA','TERLAMBAT','IZIN_PULANG') NOT NULL,
  tujuan ENUM('ORTU','MURID') NOT NULL,
  tujuan_user_id BIGINT NULL,
  tujuan_nama VARCHAR(128) NOT NULL,
  oleh_user_id BIGINT NOT NULL,
  izin_pulang_id BIGINT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_wa_murid_tanggal (murid_id, tanggal),
  INDEX idx_wa_tanggal (tanggal),
  INDEX idx_wa_izin (izin_pulang_id),
  FOREIGN KEY (murid_id) REFERENCES murid(id) ON DELETE CASCADE,
  FOREIGN KEY (tujuan_user_id) REFERENCES users(id) ON DELETE SET NULL,
  FOREIGN KEY (oleh_user_id) REFERENCES users(id),
  FOREIGN KEY (izin_pulang_id) REFERENCES izin_pulang(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT IGNORE INTO pengaturan (kunci, nilai) VALUES
  ('jam_batas_belum_absen', '08:00');
