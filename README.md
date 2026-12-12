# muse-piket

Aplikasi absensi murid SMPN 1 Punggur.

Dua mode absensi dalam satu data:
1. Guru scan kartu QR murid pakai HP — hasil langsung terkirim ke server.
2. Input manual di halaman Absensi Siswa oleh guru piket — untuk koreksi Sakit/Izin/Alpa.

Peran: admin, guru, murid, ortu. Login username + password lokal, atau SSO GezyLogin (1.1.0).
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
Fase 3: SSO GezyLogin SELESAI di 1.1.0 (lihat bagian SSO di bawah);
sinkronisasi data sekolah belum dibangun.

## SSO GezyLogin (1.1.0)

Tombol **Masuk dengan GezyLogin** di halaman login dan kartu muse-piket di
portal GezyLogin memulai alur OAuth2 authorization code + PKCE S256 +
state sekali pakai (`GET /auth/sso/start` → GezyLogin `/oauth/authorize`
→ `GET /auth/callback`). muse-piket klien publik, tanpa client secret.
Token GezyLogin dibuang sesudah userinfo diambil; sesi yang dibuat sesi
lokal biasa. Login lokal tetap jalan. Pengguna SSO tidak dipaksa ganti
sandi lokal.

Env (semua punya bawaan, lihat `.env.example`): `GEZYLOGIN_BASE_URL`
(bawaan `https://sso.pakgun.web.id`), `GEZYLOGIN_CLIENT_ID` (bawaan
`muse-piket`), `GEZYLOGIN_REDIRECT_URI` (bawaan
`https://piket.pakgun.web.id/auth/callback`, harus sama persis dengan
redirect_uri klien di GezyLogin).

Pemetaan akun, tanpa pembuatan akun otomatis (tanpa JIT):

1. `sub` GezyLogin sudah tertaut (`users.gezylogin_sub`, migrasi 004) →
   langsung masuk sebagai pengguna lokal itu.
2. Username GezyLogin sama persis dengan username lokal dan peran cocok
   (admin/superadmin→ADMIN, guru→GURU, murid→MURID, ortu→ORTU) →
   tertaut otomatis, lalu masuk.
3. Username cocok tapi peran tidak cocok → halaman galat konflik, tanpa
   sesi dan tanpa tautan; admin membetulkan peran di salah satu sisi.
4. Tidak dikenal → masuk antrean `sso_tautan_pending`; admin menautkan
   manual ke pengguna lokal yang sudah ada di **Admin → Tautan SSO**
   (dropdown nama + username + peran, validasi peran cocok), atau
   menolaknya. Sesudah ditautkan, login SSO berikutnya langsung masuk.

Urutan deploy SSO: muse-piket dulu (pull, `bun install`,
`bun run migrate` untuk migrasi 004, isi `.env` bila menyimpang dari
bawaan, restart), baru GezyLogin (pull, restart, `bun seed.ts` supaya
klien muse-piket masuk database, lalu tandai SSO siap di Panel Admin →
Klien Aplikasi).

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
