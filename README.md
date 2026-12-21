# GezyPiket

Aplikasi kehadiran harian murid SMPN 1 Punggur.

**Pembagian wilayah dengan GezyTeach** (keputusan Pak Gun 12 Des 2026):
jadwal pelajaran + absensi per jam pelajaran adalah wilayah
**GezyTeach** — masing-masing guru mengabsensi kelasnya sesuai jam
pelajaran, menjadi data per guru. **GezyPiket** menjawab kehadiran
harian sekolah, urusan guru piket: scan kartu pagi hari, daftar
Belum Absen, koreksi Sakit/Izin/Alpa, status akhir, laporan harian.
Pertanyaan "hadir di pelajaran jam ke-3?" dijawab GezyTeach, bukan
GezyPiket. Karena itu GezyPiket **tidak punya jadwal pelajaran**
(sejak 1.4.0; menu/impor Jadwal Pelajaran dari 1.3.0 dicabut).

Dua mode absensi harian dalam satu data:
1. Guru scan kartu QR murid pakai HP — tanpa memilih jadwal/kelas.
   Kartu dikenali, sesi harian kelas murid itu dibuka otomatis,
   statusnya Hadir/Terlambat menurut jam masuk sekolah.
2. Absensi manual halaman kelas di Absensi Siswa oleh guru piket
   bertugas (sejak 1.5.0, ala GezyTeach): pilih kelas + tanggal,
   tandai **H** Hadir / **S** Sakit / **I** Izin / **A** Alpa per
   murid, Simpan sekali untuk sekelas. Murid yang masih Belum Absen
   tampil terpilih **H** sebagai bawaan tampilan — guru piket
   tinggal mengubah yang Sakit/Izin/Alpa. Guru lain hanya melihat.

Sesi absensi = satu kelas pada satu tanggal. Murid yang belum
terpindai/terkoreksi tetap **Belum absen**, tidak pernah otomatis
Alpa. Rekap GezyPiket adalah rekap kehadiran harian per murid/kelas;
portal murid/ortu menampilkan riwayat harian (tanpa mapel).

Peran: admin, guru, murid, ortu. Login username + password lokal, atau SSO GezyLogin (1.1.0).
Responsif laptop, HP, tablet. Mode gelap/terang.
Laporan harian wali kelas sekali klik ke grup WA dan Telegram (Fase 2).

Stack: Bun + Elysia + MariaDB. Deploy native VPS (systemd + Nginx, tanpa Docker).

Rancangan lengkap: `docs/Rancangan-muse-piket-v1.7.pdf` (24 halaman).
Catatan: rancangan itu mendahului keputusan absensi harian 1.4.0.

## Status

Fase 1 — MVP: login 4 peran, portal lihat-saja murid/ortu, master murid/kelas +
impor CSV, kartu QR, sesi, scan daring + antrean luring, halaman manual guru piket,
status awal Belum absen (bukan Alpa), daftar Belum Absen pagi, rekap + cetak.

Fase 2 (belum dibangun): rekap bulanan + ekspor Excel, laporan
harian kirim WA/Telegram, kunci sesi, backup/restore JSON.
Fase 3: SSO GezyLogin SELESAI di 1.1.0 (lihat bagian SSO di bawah);
sinkronisasi data master SELESAI di 1.2.0 (lihat bagian Sinkronisasi);
sub-menu Admin + impor CSV jadwal piket SELESAI di 1.3.0;
**absensi harian per kelas SELESAI di 1.4.0** (jadwal pelajaran
dicabut dari GezyPiket, milik GezyTeach; lihat bagian Absensi harian);
**absensi manual halaman kelas H/S/I/A default H SELESAI di 1.5.0**;
**izin meninggalkan sekolah SELESAI di 1.6.0** (lihat bagian
Izin Meninggalkan Sekolah);
**kirim WA per murid "Perlu Dihubungi" SELESAI di 1.7.0** (lihat
bagian Perlu Dihubungi);
**sapaan Beranda + status piket SELESAI di 1.8.0** (lihat bagian
Sapaan Beranda);
**pengalih aplikasi di header SELESAI di 1.9.0** (lihat bagian
Pengalih aplikasi);
**nama sekolah pusat GezyLogin SELESAI di 1.10.0** dan
**teks footer pusat SELESAI di 1.11.0** (lihat bagian
Nama sekolah + teks footer pusat);
**tombol mata lihat/sembunyikan kata sandi di semua field kata sandi
(login, ganti sandi, tambah pengguna) SELESAI di 1.11.1** — tombol
`type="button"` 44×44 px ber-`aria-label` "Tampilkan kata sandi" /
"Sembunyikan kata sandi", hanya mengganti `type` password↔text tanpa
mengubah nilai dan tanpa ikut submit; field kata sandi awal tambah
pengguna yang sebelumnya teks polos kini `type="password"`;
**sinkronisasi otomatis data master GezyLogin SELESAI di 1.12.0**
(lihat bagian Sinkronisasi otomatis).

## SSO GezyLogin (1.1.0)

Tombol **Masuk dengan GezyLogin** di halaman login dan kartu GezyPiket di
portal GezyLogin memulai alur OAuth2 authorization code + PKCE S256 +
state sekali pakai (`GET /auth/sso/start` → GezyLogin `/oauth/authorize`
→ `GET /auth/callback`). Selama `GEZYLOGIN_CLIENT_SECRET` kosong,
GezyPiket klien publik tanpa secret; sesudah klien dijadikan
confidential untuk sinkronisasi (1.2.0), callback mengirim secret itu
juga saat tukar code — GezyLogin mewajibkannya untuk klien
confidential. Token GezyLogin dibuang sesudah userinfo diambil; sesi yang dibuat sesi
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

**Lepas tautan SSO (1.17.2)**: pengguna tertaut pusat tampil beserta
akun pusatnya (`akun pusat #<sub>`) di **Admin → Pengguna**, daftar
**Sudah tertaut** di **Admin → Tautan SSO**, dan halaman
Ubah/Darurat pengguna. Tombol **Lepas tautan** (konfirmasi dua
langkah, khusus admin, tetap boleh saat saklar master baca-saja)
mengosongkan `users.gezylogin_sub`, mencabut sesi pengguna itu, dan
tercatat di log aktivitas (`lepas_tautan_sso`) — tanpa migrasi.
Ini membetulkan Baris Gagal sinkronisasi "sudah tertaut ke akun
GezyLogin lain": pesan Baris Gagal kini menyebut baris lokal persisnya
(username + nama lokal + akun pusat pemegang tautan + jalur cocok
username/tautan murid, NIP pusat bila berbeda dari username) dan
menunjuk tombol itu; sesudah dilepas, sinkronkan lagi supaya baris
itu tertaut ke akun pusat yang benar.

Urutan deploy SSO: GezyPiket dulu (pull, `bun install`,
`bun run migrate` untuk migrasi 004, isi `.env` bila menyimpang dari
bawaan, restart), baru GezyLogin (pull, restart, `bun seed.ts` supaya
klien GezyPiket masuk database, lalu tandai SSO siap di Panel Admin →
Klien Aplikasi).

## Sinkronisasi data master (1.2.0)

Menu **Sinkronisasi** (khusus admin) menarik data master dari
GezyLogin lewat Directory API, satu arah pusat → GezyPiket, pola yang
sama dengan GezyTeach: token `client_credentials` scope
`directory:read`, lalu upsert lokal. Yang disinkronkan: periode
aktif, kelas (kode kanonis `7.1` dicocokkan ke nama lokal `7-1`/
`VII-1` dsb; nama tampil lokal tidak diganti) + wali kelas, guru/staf
(penugasan + wali kelas + guru wali), murid enrolmen aktif + akun
MURID-nya, ortu + relasi ortu-murid, termasuk **nomor HP (`phone`)**
guru/murid/ortu untuk WA Perlu Dihubungi (1.7.0) dan
**jenis kelamin (`jenis_kelamin` L/P)** untuk sapaan Beranda
Bpk./Ibu (1.8.0). Pusat menang untuk
data master itu: nama, peran, kelas, nomor HP + jenis kelamin (termasuk yang
dikosongkan), dan status aktif mengikuti pusat; pengguna
yang dinonaktifkan pusat dinonaktifkan lokal dan sesinya dicabut.

Yang aman, tidak disentuh sync: jadwal piket, kartu QR, sesi
absensi harian, kehadiran, laporan, pengaturan, dan kata sandi lokal.
Murid yang hilang dari pusat dinonaktifkan, tidak dihapus — riwayat
kehadiran dan kartu QR tetap utuh. Admin lokal murni (tidak ada di
pusat) tidak dinonaktifkan. Akun baru dari sync kata sandi lokalnya
acak tak terpakai; masuknya lewat SSO. Setiap jalan tercatat di
`sync_runs` dengan hitungan per kelompok + daftar baris gagal beserta alasannya;
tidak ada kegagalan diam-diam.

Konfigurasi, urutannya penting:

1. Deploy GezyPiket 1.2.0 dulu (`git pull`, `bun install`,
   `bun run migrate` untuk migrasi 005, restart). Jangan dibalik:
   klien confidential wajib `client_secret` juga saat login SSO, dan
   1.2.0 yang mengirimkannya.
2. Panel Admin GezyLogin → Klien Aplikasi → **GezyPiket**: jadikan
   klien **confidential**, buat **client_secret**.
3. Isi secret itu ke `.env` GezyPiket sebagai
   `GEZYLOGIN_CLIENT_SECRET=…`, lalu restart layanan `muse-piket`.
4. Buka menu **Sinkronisasi**, jalankan **Simulasi** dulu (tidak
   menulis data master) dan periksa laporannya.
5. Baru **Sinkronkan Sekarang**. Berjalan di latar belakang;
   halaman memuat ulang sendiri sampai selesai.
6. Uji login SSO satu guru dan satu murid.

Tanpa `GEZYLOGIN_CLIENT_SECRET`, halaman Sinkronisasi menampilkan
status belum dikonfigurasi beserta petunjuk di atas. Seed GezyLogin
tidak menimpa `client_type`/`client_secret` klien, jadi konfigurasi
confidential aman dari `bun seed.ts` berikutnya.

## Sinkronisasi otomatis (1.12.0)

Sesudah sinkronisasi manual berhasil pernah terjadi, data master
ditarik sendiri dari GezyLogin tanpa menunggu admin menekan
**Sinkronkan Sekarang**: ketukan webhook pusat ke
`POST /api/directory-sync/knock` (hanya sinyal — isinya tidak
dipakai, GezyPiket mengecek `GET /api/directory/version` lalu
menarik data dengan kredensial sendiri lewat jalur terapkan yang
sama, termasuk nomor HP untuk WA), cek berkala tiap 15 menit pada
menit :03/:18/:33/:48 (geseran deterministik khas klien
`muse-piket`), cek saat aplikasi mulai, dan paksa harian 01.00 WIB.
Versi pusat yang tidak lebih baru dilewati; Baris Gagal membuat
status **Sebagian**, versi tidak maju, dan putaran berikutnya
mencoba lagi. Hasil tiap putaran dilaporkan ke pusat
(`POST /api/directory/sync-status`) dan tampil di kartu
**Sinkronisasi Otomatis** halaman Sinkronisasi: mode, versi
terakhir, cek/sinkron terakhir, status + jumlah gagal, perkiraan
cek berikutnya. Keadaan tersimpan di `sync_otomatis_state`
(migrasi 010); riwayat tiap jalan tetap di `sync_runs`.

Gerbang awal: otomatis hanya berjalan sesudah **Sinkronkan
Sekarang** terapkan berhasil bersih (tanpa Baris Gagal) pernah
terjadi. Riwayat lama diaudit dari `sync_runs`, jadi instalasi
yang sudah pernah sinkronisasi manual bersih langsung lolos
sesudah deploy — tidak perlu sinkronisasi manual ulang, tetapi
cek otomatis pertama tetap menyinkronkan sekali untuk menetapkan
versi terakhir. Sebelum lolos statusnya **Menunggu sinkronisasi
awal manual** dan tidak ada yang diterapkan. Saklar
**Otomatis/Manual** ada di halaman Sinkronisasi (bawaan Otomatis);
`GEZYLOGIN_AUTO_SYNC=0` di `.env` mematikan otomatis sepenuhnya.
`GEZYLOGIN_WEBHOOK_SECRET` boleh kosong (ketukan diterima sebagai
sinyal); bila diisi, header `X-Gezy-Signature` wajib
HMAC-SHA256 hex body mentah (boleh berawalan `sha256=`), yang
salah ditolak 401. Deploy: pull, `bun run migrate` (migrasi 010),
restart; env di atas opsional.

## Pengalih aplikasi di header (1.9.0)

Tombol ikon grid **Aplikasi** di header semua halaman login membuka
panel daftar aplikasi Gezy yang boleh dibuka pengguna ini (ikon +
nama, urut `sort_order`); GezyPiket ditandai **Di sini** dan tidak
diklik, aplikasi lain mengarah ke `href`-nya (jalur SSO aplikasi
itu). Daftar diambil **server-side** dari GezyLogin
`GET /api/directory/users/:sub/apps` dengan token
`client_credentials` scope `directory:read` — pola dan secret yang
sama dengan sinkronisasi (`GEZYLOGIN_CLIENT_SECRET`), cache 5 menit
per pengguna. Peramban hanya menerima nama+ikon+href dari endpoint
lokal `GET /api/aplikasi`; secret/token tidak pernah keluar.

Bila daftar gagal diambil (pusat mati, endpoint belum terpasang,
secret kosong) atau pengguna lokal tidak punya `gezylogin_sub`,
panel hanya menampilkan tautan **Portal GezyLogin**
(`https://sso.pakgun.web.id/portal`) — halaman tidak rusak dan
tidak menunggu pusat (panel dimuat malas saat pertama dibuka,
timeout 5 detik). Tidak ada migrasi; deploy cukup pull + restart.

## Nama sekolah + teks footer pusat (1.10.0 + 1.11.0)

Nama sekolah yang **tampil** di GezyPiket — sidebar/header, halaman
login, dan teks WA Perlu Dihubungi — dan **baris pertama footer**
semua halaman berasal dari GezyLogin pusat:
`GET /api/directory/school` ->
`{"name":"SMPN 1 Punggur","footer_text":"© 2026 GezyTech App · Dikembangkan oleh PakGun"}`
dengan token `client_credentials` scope `directory:read` (secret
yang sama dengan sinkronisasi). Nilai terakhir yang berhasil
diambil disimpan sebagai satu cache persisten di tabel
`pengaturan` kunci `nama_sekolah_pusat` (JSON
`{name, footer_text, fetched_at}`, **tanpa migrasi**; cache lama
1.10.0 tanpa `footer_text` tetap terbaca), disegarkan saat
**Sinkronkan Sekarang**, dari respons pengalih aplikasi
(`school:{name, footer_text}`), dan di latar belakang saat
startup/login/berkala 6 jam (ter-throttle). Pusat mati/gagal atau
field kosong: nilai terakhir tersimpan tetap tampil (field kosong
tidak menimpa cache field lain); belum pernah berhasil: bawaan
`SMPN 1 Punggur` dan `© 2026 GezyTech App · Dikembangkan oleh PakGun`.
Nama dan teks footer tampil tidak pernah kosong, baris
`Versi x.y.z` footer tetap versi aplikasi GezyPiket, dan kegagalan
pusat tidak menggagalkan login, halaman, maupun sinkronisasi data
master (dicatat di catatan laporan sinkronisasi). Halaman
**Admin → Sinkronisasi** menampilkan nama + teks footer yang
sedang tampil beserta sumbernya.

Dokumen cetak resmi **tidak** mengikuti nama pusat: kop surat izin
pulang tetap pengaturan lokal `teks_kop_cetak` + `nama_sekolah`, dan
nama di kartu QR tetap `nama_sekolah` lokal. Deploy cukup pull +
restart, lalu Sinkronkan Sekarang sekali supaya cache terisi.

## Sapaan Beranda + status piket (1.8.0)

Beranda guru menyapa menurut jam WIB — **Selamat pagi** (< 11.00),
**siang** (11.00–14.59), **sore** (15.00–17.59), **malam**
(>= 18.00) — dengan sebutan **Bpk.**/**Ibu** otomatis dari
`users.jenis_kelamin` (migrasi 009), mis. "Selamat pagi, Bpk. AGUS
MAHARDIKA". Di bawahnya status piket hari ini (zona Asia/Jakarta):
"Anda piket hari ini (Sabtu).", atau "Anda tidak piket hari ini.
Jadwal piket Anda: Senin.", atau bila belum terjadwal sama sekali
"Anda belum terjadwal piket — hubungi admin bila ini keliru."
Admin hanya melihat kalimat status piket bila ia memang punya
jadwal piket; murid/ortu tetap disapa "Halo, <nama>".

Jenis kelamin berasal dari GezyLogin pusat lewat **Sinkronisasi**
(pusat menang termasuk dikosongkan) — sesudah deploy 1.8.0 jalankan
Sinkronisasi sekali supaya L/P guru terisi; sebelum itu sapaan
tampil tanpa sebutan (tidak ditebak dari nama). Pengguna lokal bisa
diisi lewat impor CSV `seed:pengguna` kolom kelima `jenis_kelamin`
L/P.

## Absensi harian per kelas (1.4.0)

Sesi absensi adalah **satu kelas pada satu tanggal**
(`sesi_absensi.kelas_id` + `tanggal`, unik untuk sesi harian;
migrasi 006). Tabel `jadwal` lama dan sesi berbasis jadwal
(`jadwal_id` terisi) dipertahankan sebagai legacy dan tetap terbaca
di riwayat/rekap; data tidak dihapus.

Cara kerja:

- **Scan** (menu Scan, semua guru + admin boleh memindai): arahkan
  kamera ke kartu murid. Tidak memilih jadwal/kelas — kartu dikenali,
  kelas murid diketahui, sesi harian hari itu dibuka otomatis, dan
  baris Belum Absen dibuat untuk murid aktif kelas itu. Murid yang
  baru masuk kelas sesudah sesi dibuka ikut muncul. Tanpa sinyal,
  scan masuk antrean luring (IndexedDB) dan terkirim otomatis;
  waktu scan aslinya (`scannedAt`) yang dipakai, jadi scan pagi yang
  baru terkirim siang tidak berubah jadi Terlambat. Antrean lama
  yang membawa `sesiId`/`jadwalId` diterima dan diabaikan server.
- **Terlambat**: scan lewat **jam masuk sekolah** (Admin →
  Pengaturan, bawaan 07:00) + **batas terlambat** menit (bawaan 10)
  tercatat Terlambat; tepat pada batas masih Hadir. Pengaturan
  dipotret saat sesi dibuka, jadi perubahan pengaturan berlaku untuk
  sesi yang dibuka sesudahnya.
- **Absensi Siswa — halaman kelas** (1.5.0): pilih kelas + tanggal
  (+ filter Semua / Belum absen saja / Sudah tercatat). Di atasnya
  ringkasan Belum Absen semua kelas hari itu. Daftar murid kelas
  dengan tombol **H** Hadir / **S** Sakit / **I** Izin / **A** Alpa
  per murid (target sentuh besar untuk HP), nama + NIS tampil.
  Murid yang masih **Belum Absen tampil terpilih H** — itu bawaan
  **tampilan saja**: database tetap Belum Absen sampai guru piket
  menekan **Simpan Absensi Kelas** dan mengonfirmasi ringkasan
  hitungannya (H sekian, S sekian, I sekian, A sekian, termasuk
  berapa murid Belum Absen yang dinyatakan Hadir). Jadi tidak ada
  auto-Hadir diam-diam, sama seperti tidak ada auto-Alpa. Murid
  hasil scan tampil apa adanya dengan tanda QR + jam scan;
  **Terlambat tetap Terlambat** dan tidak ditimpa bawaan H —
  mengubahnya harus eksplisit, dan jam scan asalnya tetap tercatat.
  Simpan massal satu transaksi, tercatat di log aktivitas dengan
  ringkasan hitungan; sesudah simpan halaman menampilkan hitungan
  akhir kelas itu. Hanya **guru piket bertugas tanggal itu**
  (admin cadangan) yang boleh menyimpan — termasuk koreksi tanggal
  lampau oleh guru yang piket pada hari-dalam-minggu tanggal
  tersebut; guru lain lihat saja, wali kelas melihat kelasnya.
- **Beranda**: Belum absen hari ini dihitung dari semua murid aktif
  yang belum berstatus akhir (termasuk kelas yang sesinya belum
  dibuka), ringkasan Hadir/Terlambat/Sakit/Izin/Alpa sekolah, status
  piket Anda, dan ringkasan kelas yang Anda walikan.
- **Rekap**: per kelas + rentang tanggal, hitungan
  Hadir/Terlambat/Sakit/Izin/Alpa/Belum per murid, unduh CSV, cetak.
  Portal murid/ortu: riwayat kehadiran harian bulan berjalan.

## Izin Meninggalkan Sekolah (1.6.0)

Tugas guru piket: murid yang sudah belajar lalu harus meninggalkan
sekolah sebelum jam pulang — misalnya sakit perut dan harus ke RS,
atau dijemput orang tua karena kepentingan keluarga mendadak —
dicatat di menu **Izin Pulang** oleh guru piket bertugas, diketahui
wali kelas (migrasi 007 memperluas tabel `izin_pulang` lama).

Cara kerja:

- **Form buat izin**: pilih kelas lalu murid, atau cari nama/NIS
  (label pilihan memuat NIS + kelas + status absensi hari itu supaya
  tidak salah orang); tanggal + jam keluar (bawaan sekarang WIB);
  kategori **Sakit / Kepentingan keluarga / Lainnya**; alasan rinci;
  tujuan (RS/rumah, teks bebas); dijemput oleh nama + hubungan
  (boleh kosong bila berangkat sendiri, dengan peringatan saat
  disimpan); wali kelas tampil otomatis dari kelas murid. Centang
  **wali kelas sudah diberi tahu** bila memang sudah.
- **Diketahui wali kelas**: izin tetap sah tercatat walau wali belum
  mengonfirmasi — kasus darurat tidak menunggu. Wali melihat izin
  murid kelasnya yang belum ia ketahui di Beranda dan halaman Izin
  Pulang, lalu menekan **Sudah mengetahui** (tercatat siapa + kapan).
- **Hubungan dengan absensi harian**: murid yang izin pulang **tetap
  Hadir/Terlambat** hari itu — ia sudah belajar; izin pulang bukan
  status Sakit/Izin. Bila statusnya masih Belum Absen, form
  memperingatkan dan mencatatnya **Hadir** (manual piket) karena
  terbukti ada di sekolah. Bila statusnya Sakit/Izin/Alpa, itu
  bentrok: piket diminta memeriksa dulu dan status absensinya tidak
  ditimpa diam-diam. Catatan "izin pulang jam HH:MM (kategori)"
  tampil di Absensi Siswa, Rekap (kolom Izin pulang), Beranda, dan
  portal murid/ortu.
- **Surat izin cetak** per izin (tombol Cetak surat): berkop sekolah
  (`teks_kop_cetak`/`nama_sekolah`), nama/NIS/kelas murid,
  tanggal+jam keluar, kategori+alasan, tujuan, penjemput, guru
  piket pencatat, wali kelas (diketahui/belum), ruang tanda tangan
  piket + wali — surat jalan untuk gerbang/penjemput.
- **Edit** izin aktif dan **batalkan dengan alasan** oleh guru piket
  bertugas tanggal itu atau admin; izin batal tetap tampil di
  riwayat berstatus Dibatalkan, tidak dihapus, status absensi tidak
  diubah. Satu murid satu izin aktif per tanggal. Semua mutasi
  tercatat di log aktivitas.
- **Wewenang**: buat/edit/batal hanya guru piket bertugas tanggal
  izin + admin; konfirmasi diketahui hanya wali kelas murid itu
  atau admin; guru lain melihat daftar; murid/ortu hanya melihat
  izin dirinya/anaknya di portal.

## Perlu Dihubungi — kirim WA per murid (1.7.0)

Menu **Perlu Dihubungi** untuk guru piket: daftar murid hari ini yang
perlu dikabari orang tuanya — **Belum Absen sesudah jam batas**
(Admin → Pengaturan, bawaan 08:00), **Alpa**, dan **Terlambat** —
dengan filter kelas/status. Tiap murid ada tombol **WA** ke orang
tua (beberapa ortu = beberapa tombol pilihan) dan ke murid bila
nomornya ada. Tombol membuka WhatsApp (`wa.me`) dengan teks sopan
siap kirim per status, menyebut nama murid, kelas, tanggal, status,
nama sekolah, dan guru piket; teks masih bisa disunting di WhatsApp
sebelum dikirim. Ini kirim **per murid oleh guru piket** — bukan
kirim massal otomatis, bukan gateway tidak resmi. Tombol WA yang
sama ada di daftar/detail **Izin Pulang** untuk mengabari ortu
(kategori + jam keluar + penjemput).

**Prasyarat nomor — baca ini dulu.** Nomor HP berasal dari database
**GezyLogin pusat** (keputusan Pak Gun 12 Des 2026): isi nomor HP
guru/murid/ortu di GezyLogin, deploy GezyLogin yang mengekspos
`phone` di Directory API, lalu di GezyPiket jalankan **Admin →
Sinkronisasi** supaya nomor tersimpan lokal (`users.phone`, migrasi
008; pusat menang termasuk nomor yang dikosongkan). Selama data ortu
di pusat masih kosong, daftar tetap tampil dan tiap murid tertulis
jelas **"nomor belum ada di pusat"** / "Orang tua belum terhubung di
pusat" — bukan error. Nomor yang tidak valid (mis. telepon rumah)
tertulis "tidak bisa di-WA" beserta alasannya; betulkan di pusat,
lalu Sinkronisasi lagi. Nomor tampil tersamar sebagian
(`0812••••789`); tombolnya menuju nomor yang benar.

**Catatan sudah dihubungi.** Menekan tombol WA melewati endpoint
GezyPiket yang mencatat dulu (murid, tanggal, jenis/status, tujuan
ortu/murid + namanya, oleh guru siapa, jam berapa) lalu mengalihkan
ke `wa.me` di tab baru. Daftar menampilkan **"Sudah dihubungi oleh
X jam HH:MM"** sesudah halaman dimuat ulang, supaya guru piket lain
tidak dobel menghubungi; muridnya tidak hilang, hanya ditandai, dan
tetap boleh dihubungi lagi bila perlu. Klik ganda orang yang sama
dalam 2 menit tidak mencatat dobel. Status diperiksa ulang server
saat klik: bila murid ternyata sudah hadir, pesan basi tidak
dikirim. Semua klik juga tercatat di log aktivitas (nomor tersamar).

**Wewenang**: guru piket bertugas hari ini + admin melihat dan
menghubungi semua kelas; **wali kelas melihat dan boleh menghubungi
murid kelasnya sendiri**; guru lain tidak; murid/ortu 403. Beranda
menampilkan ringkasan Perlu Dihubungi (total + belum dihubungi)
untuk piket/admin/wali, dan Absensi Siswa menautkan ke daftar ini.

## Menu Admin + impor jadwal piket

Tugas admin dipecah jadi sub-menu. `/admin` adalah landing berisi
6 kartu tautan; sub-nav tampil di semua halaman admin:

1. **Sinkronisasi** (`/admin/sinkronisasi`) — data master GezyLogin.
2. **Tautan SSO** (`/admin/tautan-sso`) — antrean tautan login +
   daftar Sudah tertaut berakun pusat dengan tombol Lepas tautan.
3. **Jadwal Piket** (`/admin/jadwal-piket`) — form piket, impor CSV,
   tabel piket.
4. **Pengguna** (`/admin/pengguna`) — tambah pengguna, daftar
   pengguna, impor murid CSV.
5. **Kelas** (`/admin/kelas`) — tambah kelas, daftar kelas + wali.
6. **Pengaturan** (`/admin/pengaturan`) — jam masuk sekolah,
   batas terlambat, jam batas Belum Absen untuk Perlu Dihubungi.

Jadwal piket adalah data operasional lokal — tidak ada di GezyLogin
pusat, jadi tidak ikut sinkronisasi. Diisi lewat impor CSV di
sub-menu Jadwal Piket.

Guru ganti hari piket: di tabel Jadwal Piket tiap baris ada pilihan
hari + tombol **Simpan** untuk memindahkan hari guru itu (tetap satu
baris, maksimal 20 guru per hari tujuan; tukar hari dua guru bisa
berurutan), dan tombol **Hapus** berkonfirmasi untuk menghapus
jadwalnya saja — penggunanya tidak dihapus dan bisa ditambah lagi
hari apa pun. Ubah dan hapus khusus admin dan tercatat di log
aktivitas.

**Semua impor CSV di GezyPiket mendukung unggah berkas CSV**
(aturan Pak Gun, 12 Des 2026) sebagai cara utama, dengan tempel
teks di textarea sebagai pilihan kedua: impor jadwal piket
(Admin → Jadwal Piket), impor murid (Admin → Pengguna, format
`nis,nama,kelas[,L/P]`), dan API `POST /api/murid/import`
(multipart field `berkas`, atau JSON `{ csv }` lama). Berkas
kosong/bukan teks/lebih dari 2 MB ditolak dengan pesan jelas;
BOM UTF-8 dari Excel ditangani. Impor dari baris perintah juga
berkas: `bun run scripts/import-murid.ts berkas.csv` dan
`bun run seed:pengguna [berkas.csv]`.

Laporan impor (piket maupun murid) menampilkan hitungan
dibuat/diperbarui/dilewati/gagal + tabel **Baris Gagal** beserta
alasannya; baris yang gagal tidak menggagalkan baris lain.

Format jadwal piket, satu baris per guru piket:

```csv
hari,guru
Senin,196805121994121001
Senin,197203152005011002
Selasa,198001012006041003
```

Aturan format: baris header opsional (urutan kolom mengikuti header
bila ada); pemisah koma, titik koma (CSV Excel Indonesia), atau tab
(tempel dari Excel); guru ditulis NIP (nama persis hanya bila unik,
hanya peran guru aktif); hari nama Senin..Sabtu atau angka 1..6.

Aturan isi:

- Guru harus sudah ada (dari Sinkronisasi). Yang tidak ditemukan
  atau ambigu menjadi baris gagal beralasan.
- Satu guru satu hari piket per minggu, maksimal 20 guru per hari.
- Yang sudah ada persis dilewati; impor ulang berkas yang sama aman.
- Checkbox **Hapus jadwal piket lama dulu** (ganti total, mis.
  pergantian semester), dengan konfirmasi. Tanpa checkbox, impor
  hanya menambah.

## Menjalankan lokal

```sh
cp .env.example .env   # isi DB_USER, DB_PASSWORD, DB_NAME
bun install
bun run migrate        # membuat database + tabel bila belum ada
bun run seed           # admin/admin123 (wajib ganti sandi saat login pertama)
bun run src/index.ts   # jalan di http://127.0.0.1:3106
```

Data uji (fiktif): `bun run seed:test` — kelas VII-6 berisi 5 murid uji
(guru-uji wali kelasnya, piket-uji piket hari ini), akun
guru-uji/guru123, piket-uji/piket123, murid 9000001/9000001,
ortu-uji/ortu123. Kartu QR murid uji diterbitkan seeder (token mentah
tidak dicetak); untuk mencoba scan, terbitkan ulang kartu dari menu
Kartu QR lalu cetak.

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
