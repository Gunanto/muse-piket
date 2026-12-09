-- muse-piket 003 — jadwal piket berbasis HARI, bukan TANGGAL.
-- Perintah Pak Gun 9 Des 2026 13.04 WIB: "pengaturan jadwal piket
-- jangan pakai tanggal, tapi pakai HARI" dan "1 guru 1 hari piket".
-- KOREKSI Pak Gun 13.06 WIB: 1 hari BOLEH diisi banyak guru piket
-- (biasanya 6–8 orang, tergantung jumlah guru dan kebijakan sekolah).
-- KOREKSI Pak Gun 13.48 WIB: angka 6–8 itu CONTOH, bukan batas kunci —
-- batasnya minimal 1, maksimal 20 guru per hari. Yang tetap berlaku:
-- 1 guru = 1 hari piket per minggu.
-- Kunci unik yang benar: UNIQUE(hari, guru_id) + UNIQUE(guru_id);
-- TIDAK ada UNIQUE(hari).
-- Hari: 1=Senin s.d. 6=Sabtu (Minggu tidak ada piket), sama dengan
-- kolom `hari` di tabel jadwal.
-- Konversi baris lama: semua guru dari tanggal lama pindah ke
-- hari-dalam-minggu tanggal itu; bila guru yang sama muncul di dua
-- hari berbeda sesudah konversi, pertahankan yang tanggal
-- terbarunya (karena UNIQUE guru_id). Baris tanggal Minggu dibuang.
-- Idempotent: migrasi dijalankan ulang setiap `bun run migrate`.
-- Karena itu pernyataan yang merujuk kolom `tanggal` dibungkus
-- PREPARE/EXECUTE berpenjaga — hanya disiapkan bila kolom itu masih
-- ada. (CREATE PROCEDURE tidak dipakai: server membelah string
-- multi-pernyataan di `;` pertama di dalam badan prosedur, sehingga
-- migrasi gagal; diverifikasi 9 Des 2026.)
ALTER TABLE jadwal_piket ADD COLUMN IF NOT EXISTS hari TINYINT NULL;

SET @ada_tanggal = (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'jadwal_piket' AND COLUMN_NAME = 'tanggal');

SET @sql = IF(@ada_tanggal > 0,
  'UPDATE jadwal_piket SET hari = CASE WHEN DAYOFWEEK(tanggal) = 1 THEN 7 ELSE DAYOFWEEK(tanggal) - 1 END WHERE hari IS NULL',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF(@ada_tanggal > 0,
  'DELETE FROM jadwal_piket WHERE hari = 7',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF(@ada_tanggal > 0,
  'DELETE j1 FROM jadwal_piket j1 JOIN jadwal_piket j2 ON j1.guru_id = j2.guru_id AND j1.tanggal < j2.tanggal',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

ALTER TABLE jadwal_piket DROP COLUMN IF EXISTS tanggal;
ALTER TABLE jadwal_piket MODIFY hari TINYINT NOT NULL;
ALTER TABLE jadwal_piket ADD UNIQUE KEY IF NOT EXISTS uq_piket_hari_guru (hari, guru_id);
ALTER TABLE jadwal_piket ADD UNIQUE KEY IF NOT EXISTS uq_piket_guru (guru_id);
