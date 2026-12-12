-- GezyPiket 006 — absensi harian per kelas (1.4.0).
--
-- Keputusan Pak Gun 12 Des 2026: jadwal pelajaran + absensi per jam
-- pelajaran adalah wilayah GezyTeach; GezyPiket menjawab kehadiran
-- harian sekolah (guru piket). Sesi absensi berubah dari per jadwal
-- pelajaran menjadi per kelas per tanggal.
--
-- Yang diubah:
-- - sesi_absensi.kelas_id: kelas pemilik sesi harian.
-- - sesi_absensi.jadwal_id menjadi NULLABLE. Sesi harian jadwal_id-nya
--   NULL; sesi lama berbasis jadwal (bila ada) tetap utuh dan terbaca
--   di riwayat/rekap. Tabel jadwal lama dipertahankan sebagai legacy,
--   datanya tidak dihapus.
-- - sesi_absensi.jam_masuk_sekolah: potret pengaturan jam masuk saat
--   sesi dibuka, untuk menentukan Terlambat (ditambah
--   batas_terlambat_menit yang sudah ada).
-- - Unik sesi harian (kelas, tanggal) ditegakkan lewat kolom
--   terhitung kelas_harian_id yang hanya terisi pada sesi harian
--   (jadwal_id NULL), supaya beberapa sesi legacy per kelas per
--   tanggal yang sama tidak melanggar kunci unik itu.
-- - Pengaturan jam_masuk_sekolah bawaan 07:00.
--
-- Idempotent: migrasi dijalankan ulang setiap `bun run migrate`.
-- Aman dari 1.2.1 langsung ke 1.4.0 (migrasi berurutan 001..006).
ALTER TABLE sesi_absensi
  ADD COLUMN IF NOT EXISTS kelas_id BIGINT NULL AFTER id,
  ADD COLUMN IF NOT EXISTS jam_masuk_sekolah TIME NULL;

ALTER TABLE sesi_absensi MODIFY jadwal_id BIGINT NULL;

-- Sesi lama: kelasnya diambil dari jadwal legacy-nya.
UPDATE sesi_absensi s
  JOIN jadwal j ON j.id = s.jadwal_id
  SET s.kelas_id = j.kelas_id
  WHERE s.kelas_id IS NULL;

ALTER TABLE sesi_absensi
  ADD COLUMN IF NOT EXISTS kelas_harian_id BIGINT
    GENERATED ALWAYS AS (CASE WHEN jadwal_id IS NULL THEN kelas_id ELSE NULL END) STORED;

-- Indeks biasa untuk FK jadwal_id dulu, supaya kunci unik lama
-- uq_sesi (jadwal_id, tanggal) boleh dilepas.
ALTER TABLE sesi_absensi ADD INDEX IF NOT EXISTS idx_sesi_jadwal (jadwal_id);
ALTER TABLE sesi_absensi DROP INDEX IF EXISTS uq_sesi;
ALTER TABLE sesi_absensi ADD UNIQUE KEY IF NOT EXISTS uq_sesi_harian (kelas_harian_id, tanggal);
ALTER TABLE sesi_absensi ADD UNIQUE KEY IF NOT EXISTS uq_sesi_jadwal_legacy (jadwal_id, tanggal);
ALTER TABLE sesi_absensi
  ADD FOREIGN KEY IF NOT EXISTS fk_sesi_kelas (kelas_id) REFERENCES kelas(id);

INSERT IGNORE INTO pengaturan (kunci, nilai) VALUES
  ('jam_masuk_sekolah', '07:00');
