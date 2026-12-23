-- GezyPiket 013 — notifikasi lonceng header per pengguna (1.18.0).
--
-- Perintah Pak Gun 23 Des 2026: ikon lonceng di header yang selama
-- ini placeholder ("Belum ada notifikasi") menjadi sungguhan —
-- angka belum dibaca, panel daftar, klik menuju halaman terkait,
-- tandai sudah dibaca per notifikasi + semua. Notifikasi lahir
-- dari peristiwa aplikasi dan tersimpan di database aplikasi ini
-- sendiri, jadi mode mandiri (tanpa GezyLogin) tetap jalan penuh.
--
-- - notifikasi: satu baris per penerima per peristiwa.
--   kunci_dedup + UNIQUE(user_id, kunci_dedup) adalah penjaga anti
--   spam: peristiwa yang sama (mis. kelas X Belum Absen lewat jam
--   batas pada tanggal Y, atau Baris Gagal run sinkronisasi Z)
--   hanya pernah melahirkan satu notifikasi per penerima, berapa
--   kali pun pemeriksaannya berjalan. Penulisan memakai
--   INSERT IGNORE (src/notifikasi.ts).
-- - dibaca_pada NULL = belum dibaca; angka lonceng menghitungnya.
-- - tautan: halaman terkait di aplikasi ini (mis.
--   /absensi?kelasId=..&filter=belum, /admin/sinkronisasi).
--
-- Idempotent: migrasi dijalankan ulang setiap `bun run migrate`.
CREATE TABLE IF NOT EXISTS notifikasi (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT NOT NULL,
  jenis VARCHAR(64) NOT NULL,
  judul VARCHAR(191) NOT NULL,
  isi VARCHAR(512) NOT NULL DEFAULT '',
  tautan VARCHAR(255) NULL,
  kunci_dedup VARCHAR(191) NOT NULL,
  dibaca_pada DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_notifikasi_dedup (user_id, kunci_dedup),
  KEY idx_notifikasi_pengguna (user_id, dibaca_pada, created_at),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
