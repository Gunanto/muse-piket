// E2E Izin Meninggalkan Sekolah / izin pulang awal (1.6.0): dicatat
// guru piket, diketahui wali kelas, murid tetap Hadir hari itu.
// Kasus Pak Gun: sakit perut ke RS sesudah belajar; dijemput ortu
// kepentingan keluarga mendadak.
// Jalankan: DB_NAME=muse_piket_izin_test bun run scripts/verify-izin-pulang.ts
// TIDAK PERNAH database produksi: nama DB wajib mengandung "_test".
import { readFileSync, readdirSync } from 'node:fs';
import mysql from 'mysql2/promise';

const DB_NAME = process.env.DB_NAME || '';
if (!DB_NAME.includes('_test')) {
  console.error(`DB_NAME harus database uji (mengandung _test), dapat: ${DB_NAME || '(kosong)'}`);
  process.exit(1);
}

let lolos = 0;
let gagal = 0;
function check(nama: string, ok: boolean, detail = '') {
  if (ok) { lolos++; console.log(`  ok ${nama}`); }
  else { gagal++; console.log(`  GAGAL ${nama} ${detail}`); }
}

const fmt = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const tgl = fmt(new Date());
const hariDariTanggal = (s: string) => {
  const [y, m, d] = s.split('-').map(Number);
  return ((new Date(y, m - 1, d).getDay() + 6) % 7) + 1;
};

const admin = await mysql.createConnection({
  host: '127.0.0.1', port: 3306, user: 'root', password: '', multipleStatements: true,
});
await admin.query(`DROP DATABASE IF EXISTS \`${DB_NAME}\``);
await admin.query(`CREATE DATABASE \`${DB_NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
await admin.end();

const conn = await mysql.createConnection({
  host: '127.0.0.1', port: 3306, user: 'root', password: '',
  database: DB_NAME, multipleStatements: true,
});
const migDir = new URL('../migrations', import.meta.url).pathname;
const berkasMigrasi = readdirSync(migDir).filter((x) => x.endsWith('.sql')).sort();
for (const f of berkasMigrasi) {
  await conn.query(readFileSync(`${migDir}/${f}`, 'utf8'));
}
// Data izin lama (bentuk 001) lalu migrasi ulang: idempoten + data aman.
const { hashPassword, sha256 } = await import('../src/auth');
const hash = await hashPassword('sandi-uji-123');
async function buatUser(username: string, nama: string, peran: string) {
  const [r]: any = await conn.query(
    'INSERT INTO users (username, password_hash, nama, peran, aktif) VALUES (?, ?, ?, ?, 1)',
    [username, hash, nama, peran],
  );
  return Number(r.insertId);
}
const adminId = await buatUser('admin', 'Administrator', 'ADMIN');
const waliId = await buatUser('wali-uji', 'Wali Uji', 'GURU');
const piketId = await buatUser('piket-uji', 'Guru Piket Uji', 'GURU');
const guruId = await buatUser('guru-uji', 'Guru Biasa Uji', 'GURU');
const [kr]: any = await conn.query(
  "INSERT INTO kelas (nama, wali_kelas_id) VALUES ('7-1', ?)", [waliId],
);
const kelas1 = Number(kr.insertId);

async function buatMurid(nis: string, nama: string) {
  const userId = await buatUser(nis, nama, 'MURID');
  const [mr]: any = await conn.query(
    'INSERT INTO murid (nis, nama, kelas_id, user_id, aktif) VALUES (?, ?, ?, ?, 1)',
    [nis, nama, kelas1, userId],
  );
  return { muridId: Number(mr.insertId), userId };
}
const muridSakit = await buatMurid('9000001', 'Murid Sakit Perut');
const muridJemput = await buatMurid('9000002', 'Murid Dijemput Ortu');
const muridBelum = await buatMurid('9000003', 'Murid Belum Absen');
const muridBentrok = await buatMurid('9000004', 'Murid Status Sakit');
const ortuId = await buatUser('ortu-uji', 'Ortu Uji', 'ORTU');
await conn.query(
  "INSERT INTO ortu_murid (ortu_user_id, murid_id, hubungan) VALUES (?, ?, 'Ibu')",
  [ortuId, muridSakit.muridId],
);
await conn.query('INSERT INTO jadwal_piket (hari, guru_id) VALUES (?, ?)', [
  hariDariTanggal(tgl), piketId,
]);

// Sesi harian hari ini: SakitPerut Hadir scan, Dijemput Terlambat,
// BelumAbsen belum, Bentrok Sakit manual.
const [sr]: any = await conn.query(
  `INSERT INTO sesi_absensi (kelas_id, jadwal_id, tanggal, dibuka_oleh, jam_masuk_sekolah)
   VALUES (?, NULL, ?, ?, '07:00')`,
  [kelas1, tgl, piketId],
);
const sesiId = Number(sr.insertId);
await conn.query(
  `INSERT INTO kehadiran (sesi_id, murid_id, status, jam_hadir, sumber) VALUES
   (?, ?, 'HADIR', '06:55:00', 'SCAN'),
   (?, ?, 'TERLAMBAT', '07:25:00', 'SCAN'),
   (?, ?, 'BELUM_ABSEN', NULL, 'MANUAL'),
   (?, ?, 'SAKIT', NULL, 'MANUAL')`,
  [sesiId, muridSakit.muridId, sesiId, muridJemput.muridId,
   sesiId, muridBelum.muridId, sesiId, muridBentrok.muridId],
);

for (const f of berkasMigrasi) {
  await conn.query(readFileSync(`${migDir}/${f}`, 'utf8'));
}
check('migrasi 001-007 jalan dua kali (idempoten)', true);

async function buatSesiLogin(userId: number, token: string) {
  await conn.query(
    'INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, DATE_ADD(NOW(), INTERVAL 7 DAY))',
    [sha256(token), userId],
  );
}
await buatSesiLogin(adminId, 'token-admin');
await buatSesiLogin(waliId, 'token-wali');
await buatSesiLogin(piketId, 'token-piket');
await buatSesiLogin(guruId, 'token-guru');
await buatSesiLogin(muridSakit.userId, 'token-murid');
await buatSesiLogin(ortuId, 'token-ortu');

const { app } = await import('../src/index');
async function get(path: string, token = 'token-piket') {
  const r = await app.handle(new Request(`http://localhost${path}`, {
    headers: { Cookie: `sesi=${token}` },
  }));
  return { status: r.status, text: await r.text(), headers: r.headers };
}
async function postForm(path: string, data: Record<string, string>, token = 'token-piket') {
  const r = await app.handle(new Request(`http://localhost${path}`, {
    method: 'POST',
    headers: {
      Cookie: `sesi=${token}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams(data).toString(),
  }));
  return { status: r.status, text: await r.text(), headers: r.headers };
}
async function hitung(sql: string, params: any[] = []): Promise<number> {
  const [rows]: any = await conn.query(sql, params);
  return Number(rows[0].n);
}
async function statusMurid(muridId: number): Promise<string> {
  const [rows]: any = await conn.query(
    'SELECT status FROM kehadiran WHERE sesi_id = ? AND murid_id = ?', [sesiId, muridId],
  );
  return rows[0]?.status;
}

// ---------- 1) Menu + halaman + form ----------
const halaman = await get(`/izin-pulang?kelasForm=${kelas1}`);
check('halaman Izin Pulang: form kelas, murid + NIS + status, wali otomatis',
  halaman.status === 200 && halaman.text.includes('Buat izin pulang') &&
  halaman.text.includes('Murid Sakit Perut') && halaman.text.includes('NIS 9000001') &&
  halaman.text.includes('Wali kelas 7-1') && halaman.text.includes('Wali Uji'));
check('menu Izin Pulang tampil di sidebar guru',
  halaman.text.includes('href="/izin-pulang"'));
const halamanMurid = await get('/izin-pulang', 'token-murid');
check('murid tidak bisa membuka menu Izin Pulang', halamanMurid.status === 403);

// ---------- 2) Kasus sakit ke RS (sudah Hadir) ----------
const buatSakit = await postForm('/izin-pulang', {
  muridId: String(muridSakit.muridId), tanggal: tgl, jam_keluar: '10:00',
  kategori: 'SAKIT', alasan: 'sakit perut, harus diperiksa di RS',
  tujuan: 'RS', penjemput_nama: 'Bu Ani', penjemput_hubungan: 'Ibu',
});
check('izin sakit ke RS tercatat oleh piket, kembali ke daftar',
  buatSakit.status === 302 &&
  decodeURIComponent(buatSakit.headers.get('location') || '').includes('tercatat'));
check('status absensi tetap Hadir (sudah belajar)',
  (await statusMurid(muridSakit.muridId)) === 'HADIR');
const [izinSakitRows]: any = await conn.query(
  'SELECT * FROM izin_pulang WHERE murid_id = ?', [muridSakit.muridId],
);
const izinSakit = izinSakitRows[0];
check('wali kelas terisi otomatis, belum diketahui, pencatat piket',
  Number(izinSakit.wali_kelas_id) === waliId && !izinSakit.wali_diketahui_at &&
  Number(izinSakit.disetujui_oleh) === piketId);

// ---------- 3) Kasus dijemput ortu (Terlambat, wali sudah diberi tahu) ----------
const buatJemput = await postForm('/izin-pulang', {
  muridId: String(muridJemput.muridId), tanggal: tgl, jam_keluar: '11:30',
  kategori: 'KEPENTINGAN_KELUARGA', alasan: 'kepentingan keluarga mendadak',
  tujuan: 'rumah', penjemput_nama: 'Pak Budi', penjemput_hubungan: 'Ayah',
  wali_diketahui: '1',
});
check('izin dijemput ortu tercatat', buatJemput.status === 302);
check('status Terlambat tidak berubah jadi Izin',
  (await statusMurid(muridJemput.muridId)) === 'TERLAMBAT');
check('centang wali sudah diberi tahu tercatat siapa+kapan',
  (await hitung(
    'SELECT COUNT(*) n FROM izin_pulang WHERE murid_id = ? AND wali_diketahui_oleh = ? AND wali_diketahui_at IS NOT NULL',
    [muridJemput.muridId, waliId],
  )) === 1);

// ---------- 4) Belum Absen -> Hadir berperingatan; penjemput kosong ----------
const buatBelum = await postForm('/izin-pulang', {
  muridId: String(muridBelum.muridId), tanggal: tgl, jam_keluar: '10:15',
  kategori: 'LAINNYA', alasan: 'mengambil berkas di rumah', tujuan: 'rumah',
  penjemput_nama: '', penjemput_hubungan: '',
});
const pesanBelum = decodeURIComponent(buatBelum.headers.get('location') || '');
check('izin murid Belum Absen: peringatan + dicatat Hadir manual',
  buatBelum.status === 302 && pesanBelum.includes('masih Belum Absen') &&
  pesanBelum.includes('penjemput kosong') &&
  (await statusMurid(muridBelum.muridId)) === 'HADIR');

// ---------- 5) Bentrok Sakit: tidak tertimpa, minta periksa ----------
const buatBentrok = await postForm('/izin-pulang', {
  muridId: String(muridBentrok.muridId), tanggal: tgl, jam_keluar: '10:30',
  kategori: 'SAKIT', alasan: 'dibawa ke puskesmas', tujuan: 'puskesmas',
  penjemput_nama: 'Bu Citra', penjemput_hubungan: 'Ibu',
});
check('bentrok status Sakit: halaman periksa dulu, belum ada izin tertulis',
  buatBentrok.status === 422 && buatBentrok.text.includes('Periksa dulu') &&
  (await hitung('SELECT COUNT(*) n FROM izin_pulang WHERE murid_id = ?', [muridBentrok.muridId])) === 0);
const buatBentrokOk = await postForm('/izin-pulang', {
  muridId: String(muridBentrok.muridId), tanggal: tgl, jam_keluar: '10:30',
  kategori: 'SAKIT', alasan: 'dibawa ke puskesmas', tujuan: 'puskesmas',
  penjemput_nama: 'Bu Citra', penjemput_hubungan: 'Ibu', konfirmasi_bentrok: '1',
});
check('sesudah konfirmasi periksa izin tercatat, status Sakit tidak ditimpa',
  buatBentrokOk.status === 302 &&
  (await statusMurid(muridBentrok.muridId)) === 'SAKIT' &&
  (await hitung('SELECT COUNT(*) n FROM izin_pulang WHERE murid_id = ?', [muridBentrok.muridId])) === 1);

// ---------- 6) Wewenang ----------
const buatGuru = await postForm('/izin-pulang', {
  muridId: String(muridSakit.muridId), tanggal: tgl, jam_keluar: '12:00',
  kategori: 'LAINNYA', alasan: 'coba', tujuan: '', penjemput_nama: '', penjemput_hubungan: '',
}, 'token-guru');
check('guru bukan piket ditolak mencatat izin (403)', buatGuru.status === 403);
const ganda = await postForm('/izin-pulang', {
  muridId: String(muridSakit.muridId), tanggal: tgl, jam_keluar: '12:00',
  kategori: 'LAINNYA', alasan: 'izin kedua', tujuan: '', penjemput_nama: '', penjemput_hubungan: '',
});
check('izin aktif ganda murid+tanggal ditolak beralasan',
  ganda.status === 422 && ganda.text.includes('sudah punya izin pulang aktif'));

// ---------- 7) Diketahui wali kelas ----------
const berandaWali = await get('/', 'token-wali');
check('beranda wali: izin belum diketahui tampil + tombol Sudah mengetahui',
  berandaWali.text.includes('belum Anda ketahui') &&
  berandaWali.text.includes('Murid Sakit Perut') &&
  berandaWali.text.includes('Sudah mengetahui'));
const diketahuiGuru = await postForm(`/izin-pulang/${izinSakit.id}/diketahui`, {}, 'token-guru');
check('guru bukan wali tidak boleh menandai diketahui (403)', diketahuiGuru.status === 403);
const diketahui = await postForm(
  `/izin-pulang/${izinSakit.id}/diketahui`, { kembali: '/' }, 'token-wali',
);
check('wali menekan Sudah mengetahui tercatat siapa+kapan',
  diketahui.status === 302 &&
  (await hitung(
    'SELECT COUNT(*) n FROM izin_pulang WHERE id = ? AND wali_diketahui_oleh = ? AND wali_diketahui_at IS NOT NULL',
    [izinSakit.id, waliId],
  )) === 1);

// ---------- 8) Surat cetak ----------
const cetak = await get(`/izin-pulang/${izinSakit.id}/cetak`);
check('surat cetak berkop + data murid/izin/penjemput/piket/wali',
  cetak.status === 200 && cetak.text.includes('Surat Izin Meninggalkan Sekolah') &&
  cetak.text.includes('Murid Sakit Perut') && cetak.text.includes('9000001') &&
  cetak.text.includes('sakit perut, harus diperiksa di RS') &&
  cetak.text.includes('Bu Ani (Ibu)') && cetak.text.includes('Guru Piket Uji') &&
  cetak.text.includes('Wali Uji') && cetak.text.includes('tetap tercatat'));

// ---------- 9) Edit + batal beralasan ----------
const edit = await postForm(`/izin-pulang/${izinSakit.id}/edit`, {
  muridId: String(muridSakit.muridId), tanggal: tgl, jam_keluar: '10:05',
  kategori: 'SAKIT', alasan: 'sakit perut, dirujuk ke RS', tujuan: 'RSUD',
  penjemput_nama: 'Bu Ani', penjemput_hubungan: 'Ibu',
});
check('edit izin oleh piket tersimpan, diketahui wali tidak hilang',
  edit.status === 302 &&
  (await hitung(
    "SELECT COUNT(*) n FROM izin_pulang WHERE id = ? AND tujuan = 'RSUD' AND wali_diketahui_at IS NOT NULL",
    [izinSakit.id],
  )) === 1);
const [izinBelumRows]: any = await conn.query(
  'SELECT id FROM izin_pulang WHERE murid_id = ?', [muridBelum.muridId],
);
const batalTanpaAlasan = await postForm(`/izin-pulang/${izinBelumRows[0].id}/batal`, { alasan_batal: '' });
check('batal tanpa alasan ditolak', batalTanpaAlasan.status === 422);
const batal = await postForm(
  `/izin-pulang/${izinBelumRows[0].id}/batal`, { alasan_batal: 'murid tidak jadi pulang' },
);
check('batal beralasan: status Dibatalkan, baris tetap ada, absensi tidak diubah',
  batal.status === 302 &&
  (await hitung(
    "SELECT COUNT(*) n FROM izin_pulang WHERE id = ? AND status = 'DIBATALKAN' AND alasan_batal = 'murid tidak jadi pulang'",
    [izinBelumRows[0].id],
  )) === 1 && (await statusMurid(muridBelum.muridId)) === 'HADIR');
const daftar = await get(`/izin-pulang?tanggal=${tgl}`);
check('daftar riwayat menampilkan izin aktif + dibatalkan berstatus',
  daftar.text.includes('Murid Sakit Perut') && daftar.text.includes('Dibatalkan') &&
  daftar.text.includes('murid tidak jadi pulang'));

// ---------- 10) Permukaan saudara: Absensi, Rekap, Beranda piket, portal ----------
const absensi = await get(`/absensi?kelasId=${kelas1}&tanggal=${tgl}`);
check('Absensi Siswa menampilkan catatan izin pulang per murid',
  absensi.text.includes('izin pulang jam 10:05 (Sakit)'));
const rekap = await get(`/rekap?kelasId=${kelas1}&dari=${tgl}&sampai=${tgl}`);
check('rekap menampilkan kolom + hitungan izin pulang',
  rekap.text.includes('Izin pulang') && rekap.text.includes('izin pulang.'));
const berandaPiket = await get('/');
check('beranda piket: ringkasan izin pulang hari ini',
  berandaPiket.text.includes('Izin pulang hari ini'));
const portalMurid = await get('/saya', 'token-murid');
check('portal murid menampilkan catatan izin pulang hari itu',
  portalMurid.text.includes('izin pulang jam 10:05 (Sakit)'));
const portalOrtu = await get('/anak', 'token-ortu');
check('portal ortu menampilkan catatan izin pulang anaknya',
  portalOrtu.text.includes('izin pulang jam 10:05 (Sakit)'));
check('log aktivitas mutasi izin tercatat',
  (await hitung(
    "SELECT COUNT(*) n FROM log_aktivitas WHERE entitas = 'izin_pulang'",
  )) >= 6);

await conn.end();
console.log(`\nverify-izin-pulang: ${lolos} lolos, ${gagal} gagal`);
process.exit(gagal ? 1 : 0);
