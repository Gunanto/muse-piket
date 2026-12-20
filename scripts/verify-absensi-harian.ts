// E2E absensi harian per kelas (1.4.0): sesi per kelas per tanggal,
// scan tanpa jadwal, terlambat dari jam masuk sekolah, koreksi
// piket, rekap harian, portal tanpa mapel, sesi legacy terbaca.
// Jalankan: DB_NAME=muse_piket_harian_test bun run scripts/verify-absensi-harian.ts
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
const kemarin = fmt(new Date(Date.now() - 24 * 3600 * 1000));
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
// Migrasi kedua: idempoten, termasuk 006 (deploy 1.2.1 -> 1.4.0 aman).
for (const f of berkasMigrasi) {
  await conn.query(readFileSync(`${migDir}/${f}`, 'utf8'));
}
check('migrasi 001-006 jalan dua kali (idempoten)', true);

const { hashPassword, sha256 } = await import('../src/auth');
const { newQrToken, tokenHash } = await import('../src/qr');
const hash = await hashPassword('sandi-uji-123');
async function buatUser(username: string, nama: string, peran: string) {
  const [r]: any = await conn.query(
    'INSERT INTO users (username, password_hash, nama, peran, aktif) VALUES (?, ?, ?, ?, 1)',
    [username, hash, nama, peran],
  );
  return Number(r.insertId);
}
const adminId = await buatUser('admin', 'Administrator', 'ADMIN');
const guruId = await buatUser('guru-uji', 'Guru Uji', 'GURU');
const piketId = await buatUser('piket-uji', 'Guru Piket Uji', 'GURU');
const [kr]: any = await conn.query(
  "INSERT INTO kelas (nama, wali_kelas_id) VALUES ('7-1', ?)", [guruId],
);
const kelas1 = Number(kr.insertId);
const [kr2]: any = await conn.query("INSERT INTO kelas (nama) VALUES ('7-2')");
const kelas2 = Number(kr2.insertId);

async function buatMurid(nis: string, nama: string, kelas: number) {
  const userId = await buatUser(nis, nama, 'MURID');
  const [mr]: any = await conn.query(
    'INSERT INTO murid (nis, nama, kelas_id, user_id, aktif) VALUES (?, ?, ?, ?, 1)',
    [nis, nama, kelas, userId],
  );
  const token = newQrToken();
  await conn.query(
    "INSERT INTO kartu_qr (murid_id, token_hash, status, diterbitkan_oleh) VALUES (?, ?, 'AKTIF', ?)",
    [Number(mr.insertId), tokenHash(token), adminId],
  );
  return { muridId: Number(mr.insertId), userId, token };
}
const murid1 = await buatMurid('9000001', 'Murid Satu', kelas1);
const murid2 = await buatMurid('9000002', 'Murid Dua', kelas1);
const murid3 = await buatMurid('9000003', 'Murid Tiga', kelas1);
const muridLain = await buatMurid('9000101', 'Murid Kelas Lain', kelas2);
// Murid kelas 7-2 untuk absensi manual halaman kelas (1.5.0):
// satu hasil scan Terlambat + empat Belum Absen (H/S/I/A).
const muridTelat = await buatMurid('9000102', 'Murid Scan Telat', kelas2);
const muridManualH = await buatMurid('9000103', 'Murid Manual Hadir', kelas2);
const muridManualS = await buatMurid('9000104', 'Murid Manual Sakit', kelas2);
const muridManualI = await buatMurid('9000105', 'Murid Manual Izin', kelas2);
const muridManualA = await buatMurid('9000106', 'Murid Manual Alpa', kelas2);
const ortuId = await buatUser('ortu-uji', 'Ortu Uji', 'ORTU');
await conn.query(
  "INSERT INTO ortu_murid (ortu_user_id, murid_id, hubungan) VALUES (?, ?, 'Ibu')",
  [ortuId, murid1.muridId],
);
await conn.query('INSERT INTO jadwal_piket (hari, guru_id) VALUES (?, ?)', [
  hariDariTanggal(tgl), piketId,
]);
await conn.query(
  "INSERT INTO pengaturan (kunci, nilai) VALUES ('jam_masuk_sekolah', '07:00'), ('batas_terlambat_menit', '10') ON DUPLICATE KEY UPDATE nilai = VALUES(nilai)",
);

// Sesi legacy berbasis jadwal kemarin lusa: harus tetap terbaca.
const duaHariLalu = fmt(new Date(Date.now() - 2 * 24 * 3600 * 1000));
const [jr]: any = await conn.query(
  "INSERT INTO jadwal (kelas_id, guru_id, mapel, hari, jam_mulai, jam_selesai) VALUES (?, ?, 'Matematika', ?, '07:00', '08:20')",
  [kelas1, guruId, hariDariTanggal(duaHariLalu)],
);
const [sr]: any = await conn.query(
  'INSERT INTO sesi_absensi (jadwal_id, tanggal, dibuka_oleh) VALUES (?, ?, ?)',
  [Number(jr.insertId), duaHariLalu, guruId],
);
await conn.query(
  "INSERT INTO kehadiran (sesi_id, murid_id, status, jam_hadir, sumber) VALUES (?, ?, 'HADIR', '06:58:00', 'SCAN')",
  [Number(sr.insertId), murid1.muridId],
);
// Migrasi ulang sesudah data legacy ada: kelas_id sesi legacy terisi.
await conn.query(readFileSync(`${migDir}/006_absensi_harian.sql`, 'utf8'));
const [legacyRows]: any = await conn.query(
  'SELECT kelas_id, jadwal_id FROM sesi_absensi WHERE id = ?', [Number(sr.insertId)],
);
check('sesi legacy: kelas_id terisi dari jadwal, jadwal_id dipertahankan',
  Number(legacyRows[0].kelas_id) === kelas1 && Number(legacyRows[0].jadwal_id) === Number(jr.insertId));

async function buatSesiLogin(userId: number, token: string) {
  await conn.query(
    'INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, DATE_ADD(NOW(), INTERVAL 7 DAY))',
    [sha256(token), userId],
  );
}
await buatSesiLogin(adminId, 'token-admin');
await buatSesiLogin(guruId, 'token-guru');
await buatSesiLogin(piketId, 'token-piket');
await buatSesiLogin(murid1.userId, 'token-murid');
await buatSesiLogin(ortuId, 'token-ortu');

const { app } = await import('../src/index');
async function get(path: string, token = 'token-guru') {
  const r = await app.handle(new Request(`http://localhost${path}`, {
    headers: { Cookie: `sesi=${token}` },
  }));
  return { status: r.status, text: await r.text(), headers: r.headers };
}
async function postJson(path: string, data: unknown, token = 'token-guru') {
  const r = await app.handle(new Request(`http://localhost${path}`, {
    method: 'POST',
    headers: { Cookie: `sesi=${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  }));
  const text = await r.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* bukan JSON */ }
  return { status: r.status, text, json, headers: r.headers };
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

// ---------- 1) Beranda + Scan tanpa jadwal ----------
const beranda = await get('/');
check('beranda guru: belum absen + ringkasan + kelas wali',
  beranda.status === 200 && beranda.text.includes('Belum absen hari ini') &&
  beranda.text.includes('Kehadiran hari ini — semua kelas') &&
  beranda.text.includes('Kelas yang Anda walikan'));
const scanPage = await get('/scan');
check('halaman Scan tanpa pilihan jadwal, menyebut jam masuk sekolah',
  scanPage.status === 200 && !scanPage.text.includes('id="jadwal"') &&
  !scanPage.text.includes('Pilih jadwal') &&
  scanPage.text.includes('Jam masuk sekolah'));

// ---------- 2) Scan harian: hadir, terlambat, kelas lain ----------
const scanHadir = await postJson('/api/scan', {
  token: murid1.token, clientScanId: 'h-1', scannedAt: `${kemarin}T06:55:00+07:00`,
});
check('scan tanpa jadwal sebelum jam masuk = HADIR, sesi kelasnya sendiri',
  scanHadir.json?.hasil === 'HADIR' && scanHadir.json?.kelas === '7-1' &&
  scanHadir.json?.tanggal === kemarin);
const scanTelat = await postJson('/api/scan', {
  token: murid2.token, clientScanId: 'h-2', scannedAt: `${kemarin}T07:11:00+07:00`,
});
check('scan lewat jam masuk + batas = TERLAMBAT', scanTelat.json?.hasil === 'TERLAMBAT');
const scanLain = await postJson('/api/scan', {
  token: muridLain.token, clientScanId: 'h-3', scannedAt: `${kemarin}T06:50:00+07:00`,
});
check('scan murid kelas lain masuk sesi kelasnya',
  scanLain.json?.hasil === 'HADIR' && scanLain.json?.kelas === '7-2' && scanLain.json?.total === 6);
check('sesi harian unik per kelas per tanggal',
  (await hitung(
    'SELECT COUNT(*) n FROM sesi_absensi WHERE jadwal_id IS NULL AND tanggal = ?', [kemarin],
  )) === 2);

// ---------- 3) Absensi Siswa: pilih kelas + tanggal, filter belum ----------
const absensi = await get(`/absensi?kelasId=${kelas1}&tanggal=${tgl}`);
// Layar kelas 1.13.0 mengambil alih halaman: ringkasan sekolah
// tidak ikut dirender saat kelas terbuka; judul berlabel tahun
// ajaran sejak 1.17.0.
check('absensi siswa pilih kelas+tanggal menampilkan murid + judul kelas berlabel',
  absensi.status === 200 && absensi.text.includes('Murid Satu') &&
  absensi.text.includes('Kelas 7-1 · 2026/2027'));
check('guru biasa lihat saja (tombol status nonaktif + penjelasan piket)',
  absensi.text.includes(' disabled>') && absensi.text.includes('bukan guru piket bertugas'));
const absensiBelum = await get(`/absensi?kelasId=${kelas1}&tanggal=${kemarin}&filter=belum`);
check('filter belum absen hanya menampilkan yang belum',
  absensiBelum.text.includes('Murid Tiga') && !absensiBelum.text.includes('>Murid Satu<'));
const absensiPiket = await get(`/absensi?kelasId=${kelas1}&tanggal=${tgl}`, 'token-piket');
check('guru piket bertugas boleh koreksi (form aktif)',
  absensiPiket.text.includes('Anda guru piket bertugas') &&
  absensiPiket.text.includes('>Simpan</button>') &&
  !absensiPiket.text.includes(' disabled>'));

// Koreksi manual lewat form piket: Murid Tiga Sakit hari ini.
const [sesiRows]: any = await conn.query(
  'SELECT id FROM sesi_absensi WHERE kelas_harian_id = ? AND tanggal = ?', [kelas1, tgl],
);
const sesiHariIni = Number(sesiRows[0].id);
const simpan = await postForm('/absensi/simpan', {
  sesiId: String(sesiHariIni),
  [`st_${murid1.muridId}`]: 'BELUM_ABSEN',
  [`st_${murid2.muridId}`]: 'BELUM_ABSEN',
  [`st_${murid3.muridId}`]: 'SAKIT',
});
check('koreksi manual piket tersimpan, kembali ke kelas+tanggal',
  simpan.status === 302 &&
  (simpan.headers.get('location') || '').includes(`kelasId=${kelas1}`) &&
  (await hitung(
    "SELECT COUNT(*) n FROM kehadiran WHERE sesi_id = ? AND murid_id = ? AND status = 'SAKIT'",
    [sesiHariIni, murid3.muridId],
  )) === 1);
const simpanGuru = await postForm('/absensi/simpan', {
  sesiId: String(sesiHariIni), [`st_${murid1.muridId}`]: 'ALPA',
}, 'token-guru');
check('koreksi manual guru biasa ditolak 403', simpanGuru.status === 403);

// ---------- 3b) Absensi manual halaman kelas H/S/I/A default H (1.5.0) ----------
// Scan Terlambat hari ini di kelas 7-2; empat murid lain Belum Absen.
const scanTelatHariIni = await postJson('/api/scan', {
  token: muridTelat.token, clientScanId: 'h-5', scannedAt: `${tgl}T07:11:00+07:00`,
});
check('scan hari ini lewat batas = TERLAMBAT (bahan halaman kelas)',
  scanTelatHariIni.json?.hasil === 'TERLAMBAT');
const [sesi2Rows]: any = await conn.query(
  'SELECT id FROM sesi_absensi WHERE kelas_harian_id = ? AND tanggal = ?', [kelas2, tgl],
);
const sesiKelas2 = Number(sesi2Rows[0].id);
const halamanKelas = await get(`/absensi?kelasId=${kelas2}&tanggal=${tgl}`, 'token-piket');
check('halaman kelas: tombol H/S/I/A + label lengkap tampil',
  halamanKelas.status === 200 &&
  halamanKelas.text.includes('<b>H</b><small>Hadir</small>') &&
  halamanKelas.text.includes('<b>S</b><small>Sakit</small>') &&
  halamanKelas.text.includes('<b>I</b><small>Izin</small>') &&
  halamanKelas.text.includes('<b>A</b><small>Alpa</small>'));
check('murid Belum Absen tampil terpilih H + tanda Belum absen (default tampilan)',
  halamanKelas.text.includes(
    `name="st_${muridManualH.muridId}" value="HADIR" checked`) &&
  halamanKelas.text.includes('Belum absen') &&
  halamanKelas.text.includes('belum tersimpan'));
check('murid scan Terlambat tampil T terpilih + jam scan, tidak ditimpa H',
  halamanKelas.text.includes(
    `name="st_${muridTelat.muridId}" value="TERLAMBAT" checked`) &&
  halamanKelas.text.includes('scan 07:11'));
check('membuka halaman kelas TIDAK menulis Hadir (DB tetap BELUM_ABSEN)',
  (await hitung(
    "SELECT COUNT(*) n FROM kehadiran WHERE sesi_id = ? AND status = 'BELUM_ABSEN'",
    [sesiKelas2],
  )) === 5);
check('ringkasan akan disimpan + konfirmasi tampil sebelum Simpan',
  halamanKelas.text.includes('Akan disimpan (6 murid tampil)') &&
  halamanKelas.text.includes('konfirmasiSimpan'));
const halamanKelasGuru = await get(`/absensi?kelasId=${kelas2}&tanggal=${tgl}`);
check('halaman kelas guru biasa lihat saja (radio nonaktif)',
  halamanKelasGuru.text.includes(' disabled>') &&
  !halamanKelasGuru.text.includes('>Simpan</button>'));

const belumSebelumSimpan = JSON.parse(
  (await get(`/api/absensi/ringkasan?tanggal=${tgl}`, 'token-piket')).text,
);
const simpanKelas = await postForm('/absensi/simpan', {
  sesiId: String(sesiKelas2),
  [`st_${muridLain.muridId}`]: 'HADIR',
  [`st_${muridTelat.muridId}`]: 'TERLAMBAT',
  [`st_${muridManualH.muridId}`]: 'HADIR',
  [`st_${muridManualS.muridId}`]: 'SAKIT',
  [`st_${muridManualI.muridId}`]: 'IZIN',
  [`st_${muridManualA.muridId}`]: 'ALPA',
});
check('simpan massal halaman kelas kembali dengan tanda tersimpan',
  simpanKelas.status === 302 &&
  (simpanKelas.headers.get('location') || '').includes('tersimpan=1'));
const [statusKelas2]: any = await conn.query(
  `SELECT m.nis, kh.status, kh.sumber, kh.jam_hadir FROM kehadiran kh
   JOIN murid m ON m.id = kh.murid_id WHERE kh.sesi_id = ? ORDER BY m.nis`,
  [sesiKelas2],
);
const perNis = Object.fromEntries(statusKelas2.map((r: any) => [r.nis, r]));
check('simpan massal H/S/I/A benar, tidak ada Belum Absen tersisa di kelas itu',
  perNis['9000103'].status === 'HADIR' && perNis['9000104'].status === 'SAKIT' &&
  perNis['9000105'].status === 'IZIN' && perNis['9000106'].status === 'ALPA' &&
  statusKelas2.every((r: any) => r.status !== 'BELUM_ABSEN'));
check('scan Terlambat tidak tertimpa: status, sumber SCAN, jam_hadir utuh',
  perNis['9000102'].status === 'TERLAMBAT' && perNis['9000102'].sumber === 'SCAN' &&
  String(perNis['9000102'].jam_hadir).startsWith('07:11'));
check('log absensi_manual_kelas tercatat dengan ringkasan hitungan',
  (await hitung(
    "SELECT COUNT(*) n FROM log_aktivitas WHERE aksi = 'absensi_manual_kelas' AND entitas_id = ?",
    [sesiKelas2],
  )) === 1);
const sesudahSimpan = await get(
  `/absensi?kelasId=${kelas2}&tanggal=${tgl}&filter=semua&tersimpan=1`, 'token-piket',
);
check('sesudah simpan halaman menampilkan hasil + hitungan akhir kelas',
  sesudahSimpan.text.includes('Tersimpan') &&
  sesudahSimpan.text.includes('2 Hadir · 1 Terlambat · 1 Sakit · 1 Izin · 1 Alpa · 0 Belum absen'));
const belumSesudahSimpan = JSON.parse(
  (await get(`/api/absensi/ringkasan?tanggal=${tgl}`, 'token-piket')).text,
);
check('ringkasan sekolah konsisten: Belum Absen turun 5 sesudah simpan kelas',
  belumSebelumSimpan.total.belum - belumSesudahSimpan.total.belum === 5);

// Simpan ulang pilihan yang sama: idempoten, tanpa log koreksi baru.
const logKoreksiSebelum = await hitung(
  "SELECT COUNT(*) n FROM log_aktivitas WHERE aksi = 'koreksi_manual' AND entitas_id = ?",
  [sesiKelas2],
);
await postForm('/absensi/simpan', {
  sesiId: String(sesiKelas2),
  [`st_${muridLain.muridId}`]: 'HADIR',
  [`st_${muridTelat.muridId}`]: 'TERLAMBAT',
  [`st_${muridManualH.muridId}`]: 'HADIR',
  [`st_${muridManualS.muridId}`]: 'SAKIT',
  [`st_${muridManualI.muridId}`]: 'IZIN',
  [`st_${muridManualA.muridId}`]: 'ALPA',
});
check('simpan ulang idempoten: status sama, tanpa log koreksi baru, scan utuh',
  (await hitung(
    "SELECT COUNT(*) n FROM log_aktivitas WHERE aksi = 'koreksi_manual' AND entitas_id = ?",
    [sesiKelas2],
  )) === logKoreksiSebelum &&
  (await hitung(
    "SELECT COUNT(*) n FROM kehadiran WHERE sesi_id = ? AND murid_id = ? AND status = 'TERLAMBAT' AND sumber = 'SCAN'",
    [sesiKelas2, muridTelat.muridId],
  )) === 1);

// Koreksi eksplisit murid scan: Terlambat -> Hadir, jam asal tetap.
await postForm('/absensi/simpan', {
  sesiId: String(sesiKelas2),
  [`st_${muridTelat.muridId}`]: 'HADIR',
});
const [koreksiTelat]: any = await conn.query(
  'SELECT status, sumber, jam_hadir FROM kehadiran WHERE sesi_id = ? AND murid_id = ?',
  [sesiKelas2, muridTelat.muridId],
);
check('koreksi eksplisit Terlambat->Hadir boleh, jam scan asal tetap tercatat',
  koreksiTelat[0].status === 'HADIR' && koreksiTelat[0].sumber === 'MANUAL' &&
  String(koreksiTelat[0].jam_hadir).startsWith('07:11'));

// ---------- 4) Rekap harian + CSV, legacy ikut terhitung ----------
const rekap = await get(`/rekap?kelasId=${kelas1}&dari=${duaHariLalu}&sampai=${tgl}`);
check('rekap halaman: hitungan harian per murid tanpa mapel',
  rekap.status === 200 && rekap.text.includes('Murid Satu') &&
  rekap.text.includes('Jumlah kelas') && !rekap.text.includes('Matematika'));
const rekapCsv = await get(
  `/api/rekap?kelasId=${kelas1}&dari=${duaHariLalu}&sampai=${tgl}&format=csv`, 'token-admin',
);
const barisMurid1 = rekapCsv.text.split('\n').find((l) => l.startsWith('9000001')) || '';
check('rekap CSV: murid 1 hadir 2 (legacy + harian)',
  rekapCsv.status === 200 && barisMurid1.split(',')[2] === '2');

// ---------- 5) Portal murid/ortu tanpa mapel ----------
const saya = await get('/saya', 'token-murid');
check('portal murid riwayat harian tanpa mapel',
  saya.status === 200 && saya.text.includes('Kehadiran harian') &&
  !saya.text.includes('Matematika'));
const anak = await get('/anak', 'token-ortu');
check('portal ortu riwayat harian tanpa mapel',
  anak.status === 200 && anak.text.includes('Murid Satu') &&
  !anak.text.includes('Matematika'));

// ---------- 6) Pengaturan jam masuk mengubah penentuan terlambat ----------
await postForm('/admin/pengaturan', {
  jam_masuk_sekolah: '06:30', batas_terlambat_menit: '0',
}, 'token-admin');
// Sesi kemarin kelas 7-2 sudah terbuka dengan potret lama; pakai
// tanggal dua hari lalu untuk kelas 7-2 (sesi baru, potret baru).
const scanPengaturanBaru = await postJson('/api/scan', {
  token: muridLain.token, clientScanId: 'h-4',
  scannedAt: `${duaHariLalu}T06:45:00+07:00`,
});
check('jam masuk baru 06:30 batas 0: scan 06:45 = TERLAMBAT',
  scanPengaturanBaru.json?.hasil === 'TERLAMBAT');

await conn.end();
const { pool } = await import('../src/db');
await pool.end();
console.log(`\nverify-absensi-harian: ${lolos} lolos, ${gagal} gagal`);
process.exit(gagal ? 1 : 0);
