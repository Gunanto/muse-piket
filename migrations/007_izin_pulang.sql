-- GezyPiket 007 — Izin Meninggalkan Sekolah / izin pulang awal (1.6.0).
--
-- Tabel izin_pulang sudah ada sejak 001 tapi belum punya UI/API.
-- Kasus dari Pak Gun 12 Des 2026: murid sudah belajar sampai jam 10
-- lalu sakit perut harus ke RS; murid dijemput ortu karena
-- kepentingan keluarga mendadak. Dicatat guru piket, diketahui wali
-- kelas. Murid tetap Hadir hari itu (sudah belajar) — izin pulang
-- bukan status Sakit/Izin pada absensi harian.
--
-- Yang ditambah: kategori, tujuan, hubungan penjemput, wali kelas +
-- konfirmasi "sudah mengetahui" (siapa + kapan), dan pembatalan
-- beralasan. penjemput_nama menjadi boleh kosong (murid berangkat
-- sendiri). Izin yang dibatalkan tidak dihapus, tetap di riwayat.
--
-- Idempotent: migrasi dijalankan ulang setiap `bun run migrate`.
ALTER TABLE izin_pulang
  MODIFY penjemput_nama VARCHAR(128) NULL,
  ADD COLUMN IF NOT EXISTS kategori ENUM('SAKIT','KEPENTINGAN_KELUARGA','LAINNYA')
    NOT NULL DEFAULT 'LAINNYA' AFTER jam_keluar,
  ADD COLUMN IF NOT EXISTS tujuan VARCHAR(128) NULL AFTER alasan,
  ADD COLUMN IF NOT EXISTS penjemput_hubungan VARCHAR(64) NULL AFTER penjemput_nama,
  ADD COLUMN IF NOT EXISTS wali_kelas_id BIGINT NULL AFTER disetujui_oleh,
  ADD COLUMN IF NOT EXISTS wali_diketahui_oleh BIGINT NULL,
  ADD COLUMN IF NOT EXISTS wali_diketahui_at DATETIME NULL,
  ADD COLUMN IF NOT EXISTS dibatalkan_oleh BIGINT NULL,
  ADD COLUMN IF NOT EXISTS dibatalkan_at DATETIME NULL,
  ADD COLUMN IF NOT EXISTS alasan_batal VARCHAR(255) NULL;

ALTER TABLE izin_pulang
  ADD INDEX IF NOT EXISTS idx_izin_tanggal (tanggal),
  ADD INDEX IF NOT EXISTS idx_izin_murid_tanggal (murid_id, tanggal);

ALTER TABLE izin_pulang
  ADD FOREIGN KEY IF NOT EXISTS fk_izin_wali (wali_kelas_id) REFERENCES users(id) ON DELETE SET NULL,
  ADD FOREIGN KEY IF NOT EXISTS fk_izin_wali_diketahui (wali_diketahui_oleh) REFERENCES users(id) ON DELETE SET NULL,
  ADD FOREIGN KEY IF NOT EXISTS fk_izin_dibatalkan (dibatalkan_oleh) REFERENCES users(id) ON DELETE SET NULL;
