-- GezyPiket 011 — snapshot kelas pada izin pulang (1.17.0).
--
-- Perbaikan "sebelum Genap" nomor 7 audit ganti periode
-- 20 Des 2026: izin_pulang selama ini tidak menyimpan kelas murid
-- saat izin terjadi, jadi sesudah murid pindah kelas periode Genap
-- riwayat izin Ganjil tampil berlabel kelas baru dan terhitung di
-- rekap kelas baru. Kolom kelas_id adalah potret kelas saat izin
-- dicatat; edit izin lama tidak mengubahnya.
--
-- Baris lama diisi dari kelas murid saat migrasi ini pertama jalan
-- (perkiraan terbaik yang masih ada — sesudah migrasi, snapshot
-- tidak pernah ditimpa kelas terkini). FK ON DELETE SET NULL:
-- penghapusan kelas tetap dijaga penghalangHapusKelas di aplikasi,
-- dan bacaan memakai COALESCE(kelas_id, murid.kelas_id) sebagai
-- cadangan untuk baris yang kelasnya benar-benar hilang.
--
-- Idempotent: migrasi dijalankan ulang setiap `bun run migrate`;
-- UPDATE hanya menyentuh baris yang kelas_id-nya masih NULL.
ALTER TABLE izin_pulang
  ADD COLUMN IF NOT EXISTS kelas_id BIGINT NULL AFTER murid_id;

UPDATE izin_pulang ip
  JOIN murid m ON m.id = ip.murid_id
  SET ip.kelas_id = m.kelas_id
  WHERE ip.kelas_id IS NULL;

ALTER TABLE izin_pulang
  ADD INDEX IF NOT EXISTS idx_izin_kelas_tanggal (kelas_id, tanggal);

ALTER TABLE izin_pulang
  ADD FOREIGN KEY IF NOT EXISTS fk_izin_kelas (kelas_id)
    REFERENCES kelas(id) ON DELETE SET NULL;
