-- muse-piket 002 — semester + periode untuk tabel kelas.
-- Alasan: tabel kelas di 001 hanya punya tahun_ajaran; semester
-- "Genap 2026/2027" dan periode 2027-01-01 s.d. 2027-06-30 tidak
-- punya tempat. Kolom baru boleh NULL supaya baris lama (mis. kelas
-- uji VII-6) tetap valid; seeder kelas mengisi ketiganya.
-- Idempotent: migrasi dijalankan ulang setiap `bun run migrate`,
-- jadi semua perubahan memakai IF NOT EXISTS.
ALTER TABLE kelas
  ADD COLUMN IF NOT EXISTS semester VARCHAR(32) NULL AFTER tahun_ajaran,
  ADD COLUMN IF NOT EXISTS periode_mulai DATE NULL AFTER semester,
  ADD COLUMN IF NOT EXISTS periode_selesai DATE NULL AFTER periode_mulai;
