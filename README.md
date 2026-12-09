# muse-piket

Aplikasi absensi murid SMPN 1 Punggur.

Dua mode absensi dalam satu data:
1. Guru scan kartu QR murid pakai HP — hasil langsung terkirim ke server.
2. Input manual di halaman Absensi Siswa — tetap ada, untuk koreksi Sakit/Izin/Alpa.

Peran: admin, guru, murid, ortu. Login username + password.
Responsif laptop, HP, tablet. Mode gelap/terang.
Laporan harian wali kelas sekali klik ke grup WA dan Telegram.

Stack: Bun + Elysia + MariaDB. Deploy native VPS (systemd + Nginx, tanpa Docker).

Status: rancangan v1.1 sudah ada di `docs/Rancangan-muse-piket-v1.1.pdf`. Kode MVP belum dibangun.
