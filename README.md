# muse-piket

Aplikasi absensi murid SMPN 1 Punggur.

Dua mode absensi dalam satu data:
1. Guru scan kartu QR murid pakai HP — hasil langsung terkirim ke server.
2. Input manual di halaman Absensi Siswa oleh guru piket — untuk koreksi Sakit/Izin/Alpa.

Peran: admin, guru, murid, ortu. Login username + password.
Responsif laptop, HP, tablet. Mode gelap/terang.
Laporan harian wali kelas sekali klik ke grup WA dan Telegram (Fase 2).

Stack: Bun + Elysia + MariaDB. Deploy native VPS (systemd + Nginx, tanpa Docker).

Rancangan lengkap: `docs/Rancangan-muse-piket-v1.7.pdf` (24 halaman).

## Status

Fase 1 — MVP: login 4 peran, portal lihat-saja murid/ortu, master murid/kelas/jadwal +
impor CSV, kartu QR, sesi, scan daring + antrean luring, halaman manual guru piket,
status awal Belum absen (bukan Alpa), daftar Belum Absen pagi, rekap per sesi + cetak.

Fase 2 (belum dibangun): izin pulang awal, rekap bulanan + ekspor Excel, laporan
harian kirim WA/Telegram, kunci sesi, backup/restore JSON.
Fase 3 (belum dibangun): SSO GezyLogin, sinkronisasi data sekolah.

## Menjalankan lokal

```sh
cp .env.example .env   # isi DB_USER, DB_PASSWORD, DB_NAME
bun install
bun run migrate        # membuat database + tabel bila belum ada
bun run seed           # admin/admin123 (wajib ganti sandi saat login pertama)
bun run src/index.ts   # jalan di http://127.0.0.1:3106
```

Data uji (fiktif): `bun run seed:test` — kelas VII-6 berisi 5 murid uji, jadwal
Matematika Rabu 09.30–10.50, akun guru-uji/guru123, piket-uji/piket123,
murid 9000001/9000001, ortu-uji/ortu123.

Seeder kelas Genap 2026/2027 (24 kelas 7-1 s.d. 9-8):
`bun run migrate` lalu `bun run seed:kelas`.

Seeder pengguna (guru/staf) — kata sandi tidak pernah masuk repo:
siapkan `data/pengguna.csv` dari sumber admin (format
`username,nama,password,peran`, contoh di `data/pengguna.csv.example`),
lalu `bun run seed:pengguna [berkas.csv]`. Akun yang sudah ada dilewati
(sandi tidak ditimpa); akun baru wajib ganti sandi saat login pertama.
Hapus berkas CSV dari server sesudah selesai.

## Deploy (VPS, di tangan Pak Gun)

```sh
git pull
bun install
bun run migrate
sudo systemctl restart muse-piket
```

## Aturan keras

- Tidak ada scan bukan Alpa: status awal selalu BELUM_ABSEN.
- Koreksi manual Sakit/Izin/Alpa hanya oleh guru piket bertugas tanggal itu (admin cadangan).
- Token QR mentah tidak pernah disimpan di database maupun backup — hanya hash SHA-256.
