// E2E Perlu Dihubungi / kirim WA per murid (1.7.0): phone dari
// Directory pusat tersinkron (termasuk dikosongkan), daftar sasaran
// Belum Absen lewat jam batas / Alpa / Terlambat, tombol wa.me
// nomor+teks benar lewat endpoint catat-lalu-redirect, catatan
// sudah-dihubungi anti-dobel, nomor kosong/invalid jelas, wewenang
// piket/wali/guru/murid/ortu, tombol WA izin pulang.
// Jalankan: DB_NAME=muse_piket_wa_test bun run scripts/verify-wa.ts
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

// ---------- Siapkan DB uji ----------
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
for (const f of berkasMigrasi) await conn.query(readFileSync(`${migDir}/${f}`, 'utf8'));
for (const f of berkasMigrasi) await conn.query(readFileSync(`${migDir}/${f}`, 'utf8'));
check('migrasi 001-008 jalan dua kali (idempotent)', true);
const [kolomPhone]: any = await conn.query(
  "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'users' AND COLUMN_NAME = 'phone'",
  [DB_NAME],
);
const [tabelLog]: any = await conn.query(
  "SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'wa_hubungi_log'",
  [DB_NAME],
);
check('migrasi 008: users.phone + wa_hubungi_log ada',
  kolomPhone.length === 1 && tabelLog.length === 1);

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
const piketId = await buatUser('piket-uji', 'Guru Piket Uji', 'GURU');
const guruBiasaId = await buatUser('guru-biasa', 'Guru Biasa Uji', 'GURU');
await conn.query('INSERT INTO jadwal_piket (hari, guru_id) VALUES (?, ?)', [
  hariDariTanggal(tgl), piketId,
]);

// ---------- Directory tiruan dengan phone (kontrak 1.7.0) ----------
const profiles: Record<string, any> = {
  '101': { sub: '101', name: 'Wali Uji', username: '19850101', roles: ['guru'], status: 'aktif', phone: '081200010101', identities: [{ type: 'NIP', value: '19850101' }], parents: [] },
  '201': { sub: '201', name: 'Murid Belum', username: '2026001', roles: ['murid'], status: 'aktif', phone: '081200020201', jenis_kelamin: 'L', identities: [{ type: 'NIS', value: '2026001' }], parents: [
    { sub: '301', name: 'Ibu Belum', username: 'ibu.belum@example.com', relation: 'Ibu', phone: '+62 812-0003-0301' },
    { sub: '302', name: 'Ayah Belum', username: 'ayah.belum@example.com', relation: 'Ayah', phone: null },
  ] },
  '202': { sub: '202', name: 'Murid Alpa', username: '2026002', roles: ['murid'], status: 'aktif', phone: null, jenis_kelamin: 'P', identities: [{ type: 'NIS', value: '2026002' }], parents: [
    { sub: '303', name: 'Ibu Alpa', username: 'ibu.alpa@example.com', relation: 'Ibu', phone: '0215551234' },
  ] },
  '203': { sub: '203', name: 'Murid Terlambat', username: '2026003', roles: ['murid'], status: 'aktif', phone: '6281200020203', jenis_kelamin: 'L', identities: [{ type: 'NIS', value: '2026003' }], parents: [] },
  '204': { sub: '204', name: 'Murid Hadir', username: '2026004', roles: ['murid'], status: 'aktif', phone: null, jenis_kelamin: 'P', identities: [{ type: 'NIS', value: '2026004' }], parents: [
    { sub: '304', name: 'Ibu Hadir', username: 'ibu.hadir@example.com', relation: 'Ibu', phone: '081200030304' },
  ] },
  '301': { sub: '301', name: 'Ibu Belum', username: 'ibu.belum@example.com', roles: ['ortu'], status: 'aktif', phone: '+62 812-0003-0301', identities: [], parents: [] },
  '302': { sub: '302', name: 'Ayah Belum', username: 'ayah.belum@example.com', roles: ['ortu'], status: 'aktif', phone: null, identities: [], parents: [] },
  '303': { sub: '303', name: 'Ibu Alpa', username: 'ibu.alpa@example.com', roles: ['ortu'], status: 'aktif', phone: '0215551234', identities: [], parents: [] },
  '304': { sub: '304', name: 'Ibu Hadir', username: 'ibu.hadir@example.com', roles: ['ortu'], status: 'aktif', phone: '081200030304', identities: [], parents: [] },
};
const mockFetch = async (url: string, init?: any): Promise<Response> => {
  const u = new URL(url);
  const json = (data: any, status = 200) =>
    new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
  if (u.pathname === '/oauth/token') {
    const body = JSON.parse(init.body);
    if (body.client_secret !== 'secret-uji') return json({ error: 'invalid_client' }, 401);
    return json({ access_token: 'token-directory-uji' });
  }
  if (init?.headers?.Authorization !== 'Bearer token-directory-uji') return json({ error: 'unauthorized' }, 401);
  if (u.pathname === '/api/directory/periods/active') {
    return json({ period: { id: 1, academic_year: '2026/2027', semester: 'Genap', starts_on: '2027-01-01', ends_on: '2027-06-30' } });
  }
  if (u.pathname === '/api/directory/classes') {
    return json({ classes: [
      { id: 11, period_id: 1, code: '7.1', name: '7.1', status: 'ACTIVE', wali: { sub: '101', name: 'Wali Uji', username: '19850101', phone: profiles['101'].phone } },
    ] });
  }
  if (u.pathname === '/api/directory/teachers') {
    return json({ teachers: [{ sub: '101', name: 'Wali Uji', username: '19850101', nip: '19850101', phone: profiles['101'].phone, subject: { id: 1, code: 'MTK', name: 'Matematika' }, class: { id: 11, code: '7.1' } }] });
  }
  if (u.pathname === '/api/directory/mentor-assignments') return json({ mentors: [] });
  if (u.pathname === '/api/directory/student-enrollments') {
    return json({ enrollments: [201, 202, 203, 204].map((sid, i) => ({
      id: i + 1, period_id: 1, student_user_id: sid, class_id: 11, class_code: '7.1',
      student_nama: profiles[String(sid)].name, left_at: null,
    })) });
  }
  if (u.pathname === '/api/directory/classes/11/students') {
    return json({ students: [201, 202, 203, 204].map((sid) => ({
      sub: String(sid), name: profiles[String(sid)].name,
      username: profiles[String(sid)].username, nis: profiles[String(sid)].username,
      phone: profiles[String(sid)].phone,
    })) });
  }
  const m = u.pathname.match(/^\/api\/directory\/users\/(\d+)$/);
  if (m && profiles[m[1]]) return json({ user: profiles[m[1]] });
  return json({ error: `tidak dikenal: ${u.pathname}` }, 404);
};

process.env.GEZYLOGIN_CLIENT_SECRET = 'secret-uji';
const { runSync } = await import('../src/sync');
const { app } = await import('../src/index');
const triggeredBy = { id: adminId, nama: 'Administrator' };
async function satu(sql: string, params: any[] = []): Promise<any> {
  const [rows]: any = await conn.query(sql, params);
  return rows[0] ?? null;
}
async function hitung(sql: string, params: any[] = []): Promise<number> {
  const [rows]: any = await conn.query(sql, params);
  return Number(rows[0].n);
}

// ---------- 1) Sync phone guru/murid/ortu ----------
const ter = await runSync({ mode: 'terapkan', triggeredBy, fetchFn: mockFetch as any });
check('sync terapkan selesai tanpa baris gagal', ter.status === 'selesai' && ter.errors.length === 0,
  JSON.stringify(ter.errors));
const wali = await satu("SELECT * FROM users WHERE gezylogin_sub = '101'");
const muridBelum = await satu('SELECT * FROM murid WHERE central_id = 201');
const muridAlpa = await satu('SELECT * FROM murid WHERE central_id = 202');
const muridTerlambat = await satu('SELECT * FROM murid WHERE central_id = 203');
const muridHadir = await satu('SELECT * FROM murid WHERE central_id = 204');
const ibuBelum = await satu("SELECT * FROM users WHERE gezylogin_sub = '301'");
const ayahBelum = await satu("SELECT * FROM users WHERE gezylogin_sub = '302'");
const ibuAlpa = await satu("SELECT * FROM users WHERE gezylogin_sub = '303'");
check('phone tersimpan apa adanya dari pusat (guru/murid/ortu, null tetap null)',
  wali.phone === '081200010101' &&
  (await satu('SELECT phone FROM users WHERE id = ?', [muridBelum.user_id])).phone === '081200020201' &&
  ibuBelum.phone === '+62 812-0003-0301' && ayahBelum.phone === null &&
  (await satu('SELECT phone FROM users WHERE id = ?', [muridAlpa.user_id])).phone === null);

// Pusat mengosongkan nomor: simulasi tidak menulis, terapkan menang.
profiles['301'].phone = null;
profiles['201'].parents[0].phone = null;
const simKosong = await runSync({ mode: 'simulasi', triggeredBy, fetchFn: mockFetch as any });
check('simulasi pengosongan phone tidak menulis',
  simKosong.status === 'selesai' &&
  (await satu('SELECT phone FROM users WHERE id = ?', [ibuBelum.id])).phone === '+62 812-0003-0301');
await runSync({ mode: 'terapkan', triggeredBy, fetchFn: mockFetch as any });
check('phone dikosongkan di pusat ikut kosong lokal (pusat menang)',
  (await satu('SELECT phone FROM users WHERE id = ?', [ibuBelum.id])).phone === null);
profiles['301'].phone = '+62 812-0003-0301';
profiles['201'].parents[0].phone = '+62 812-0003-0301';
await runSync({ mode: 'terapkan', triggeredBy, fetchFn: mockFetch as any });
check('phone diisi lagi di pusat tersinkron kembali',
  (await satu('SELECT phone FROM users WHERE id = ?', [ibuBelum.id])).phone === '+62 812-0003-0301');

// ---------- 2) Kehadiran hari ini + sesi login ----------
const kelas = await satu('SELECT * FROM kelas WHERE central_id = 11');
const [sr]: any = await conn.query(
  `INSERT INTO sesi_absensi (kelas_id, jadwal_id, tanggal, dibuka_oleh, jam_masuk_sekolah)
   VALUES (?, NULL, ?, ?, '07:00')`,
  [kelas.id, tgl, piketId],
);
await conn.query(
  `INSERT INTO kehadiran (sesi_id, murid_id, status, jam_hadir, sumber) VALUES
   (?, ?, 'BELUM_ABSEN', NULL, 'MANUAL'),
   (?, ?, 'ALPA', NULL, 'MANUAL'),
   (?, ?, 'TERLAMBAT', '07:25:00', 'SCAN'),
   (?, ?, 'HADIR', '06:55:00', 'SCAN')`,
  [sr.insertId, muridBelum.id, sr.insertId, muridAlpa.id,
   sr.insertId, muridTerlambat.id, sr.insertId, muridHadir.id],
);
async function buatSesiLogin(userId: number, token: string) {
  await conn.query(
    'INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, DATE_ADD(NOW(), INTERVAL 7 DAY))',
    [sha256(token), userId],
  );
}
await buatSesiLogin(adminId, 'token-admin');
await buatSesiLogin(piketId, 'token-piket');
await buatSesiLogin(wali.id, 'token-wali');
await buatSesiLogin(guruBiasaId, 'token-guru-biasa');
await buatSesiLogin(muridBelum.user_id, 'token-murid');
await buatSesiLogin(ibuBelum.id, 'token-ortu');

async function ambil(path: string, token: string) {
  const r = await app.handle(new Request(`http://localhost${path}`, {
    headers: { Cookie: `sesi=${token}` },
  }));
  return { status: r.status, text: await r.text(), location: r.headers.get('location') || '' };
}
async function aturJamBatas(jam: string) {
  await conn.query(
    "INSERT INTO pengaturan (kunci, nilai) VALUES ('jam_batas_belum_absen', ?) ON DUPLICATE KEY UPDATE nilai = VALUES(nilai)",
    [jam],
  );
}

// ---------- 3) Daftar sasaran + jam batas ----------
await aturJamBatas('23:59');
const sebelumBatas = await ambil('/perlu-dihubungi', 'token-piket');
check('sebelum jam batas: Belum Absen belum tampil, Alpa+Terlambat tampil, Hadir tidak',
  sebelumBatas.status === 200 && !sebelumBatas.text.includes('Murid Belum') &&
  sebelumBatas.text.includes('Murid Alpa') && sebelumBatas.text.includes('Murid Terlambat') &&
  !sebelumBatas.text.includes('Murid Hadir') && sebelumBatas.text.includes('Belum jam batas 23:59'));
await aturJamBatas('00:00');
const daftar = await ambil('/perlu-dihubungi', 'token-piket');
check('sesudah jam batas: Belum Absen tampil juga',
  daftar.status === 200 && daftar.text.includes('Murid Belum') &&
  daftar.text.includes('Belum Absen') && daftar.text.includes('2026001'));
check('beberapa ortu tampil pilihan; nomor tersamar, nomor penuh tidak bocor di halaman',
  daftar.text.includes('WA Ibu Ibu Belum (0812••••301)') &&
  daftar.text.includes('WA Ayah Ayah Belum: nomor belum ada di pusat') &&
  !daftar.text.includes('812-0003-0301') && !daftar.text.includes('081200020201'));
check('WA murid tampil bila nomor ada; ortu belum terhubung + nomor invalid jelas',
  daftar.text.includes('WA Murid (0812••••201)') &&
  daftar.text.includes('Orang tua belum terhubung di pusat') &&
  daftar.text.includes('tidak bisa di-WA') &&
  daftar.text.includes('WA Murid: nomor murid belum ada di pusat'));
check('menu Perlu Dihubungi tampil di sidebar/bottombar',
  daftar.text.includes('href="/perlu-dihubungi"') && daftar.text.includes('Perlu Dihubungi'));
const filterAlpa = await ambil('/perlu-dihubungi?status=ALPA', 'token-piket');
check('filter status Alpa hanya menampilkan Alpa',
  filterAlpa.text.includes('Murid Alpa') && !filterAlpa.text.includes('Murid Terlambat'));
const filterKelasKosong = await ambil('/perlu-dihubungi?kelasId=99999', 'token-piket');
check('filter kelas lain kosong tanpa error',
  filterKelasKosong.status === 200 && filterKelasKosong.text.includes('Tidak ada murid'));

// ---------- 4) Wewenang halaman ----------
const halamanWali = await ambil('/perlu-dihubungi', 'token-wali');
check('wali kelas melihat murid kelasnya', halamanWali.status === 200 && halamanWali.text.includes('Murid Belum'));
const halamanAdmin = await ambil('/perlu-dihubungi', 'token-admin');
check('admin melihat daftar', halamanAdmin.status === 200 && halamanAdmin.text.includes('Murid Alpa'));
for (const [nama, token] of [['guru lain', 'token-guru-biasa'], ['murid', 'token-murid'], ['ortu', 'token-ortu']] as const) {
  const r = await ambil('/perlu-dihubungi', token);
  check(`${nama} ditolak 403 di Perlu Dihubungi`, r.status === 403);
}

// ---------- 5) Klik WA: catat lalu redirect wa.me ----------
const klikIbu = await ambil(
  `/wa/hubungi?muridId=${muridBelum.id}&jenis=BELUM_ABSEN&tujuan=ORTU&ortuId=${ibuBelum.id}`,
  'token-piket',
);
const teksIbu = decodeURIComponent(klikIbu.location.split('?text=')[1] || '');
check('klik WA ortu mengalihkan ke wa.me nomor benar',
  klikIbu.status === 302 && klikIbu.location.startsWith('https://wa.me/6281200030301?text='),
  klikIbu.location);
check('teks WA menyebut murid, kelas, tanggal, status, sekolah, guru piket',
  teksIbu.includes('ananda Murid Belum (kelas 7.1)') &&
  teksIbu.includes('belum tercatat hadir') &&
  teksIbu.includes('guru piket SMPN 1 Punggur') &&
  teksIbu.includes('Guru Piket Uji') && teksIbu.includes('Bapak/Ibu Ibu Belum'),
  teksIbu);
const logIbu = await satu('SELECT * FROM wa_hubungi_log WHERE murid_id = ?', [muridBelum.id]);
check('klik tercatat di wa_hubungi_log (murid, tanggal, jenis, tujuan, oleh)',
  !!logIbu && (logIbu.tanggal instanceof Date ? fmt(logIbu.tanggal) : String(logIbu.tanggal).slice(0, 10)) === tgl &&
  logIbu.jenis === 'BELUM_ABSEN' && logIbu.tujuan === 'ORTU' &&
  Number(logIbu.tujuan_user_id) === Number(ibuBelum.id) &&
  logIbu.tujuan_nama === 'Ibu Belum' && Number(logIbu.oleh_user_id) === piketId);
check('logAktivitas wa_hubungi tercatat tanpa nomor penuh',
  (await hitung("SELECT COUNT(*) n FROM log_aktivitas WHERE aksi = 'wa_hubungi'")) === 1 &&
  !(await satu("SELECT sesudah FROM log_aktivitas WHERE aksi = 'wa_hubungi'")).sesudah.includes('6281200030301'));
const klikLagi = await ambil(
  `/wa/hubungi?muridId=${muridBelum.id}&jenis=BELUM_ABSEN&tujuan=ORTU&ortuId=${ibuBelum.id}`,
  'token-piket',
);
check('klik ganda 2 menit tetap redirect tapi tidak mencatat dobel',
  klikLagi.status === 302 &&
  (await hitung('SELECT COUNT(*) n FROM wa_hubungi_log WHERE murid_id = ?', [muridBelum.id])) === 1);
const daftarSesudah = await ambil('/perlu-dihubungi', 'token-wali');
check('daftar menampilkan sudah dihubungi oleh siapa jam berapa, murid tidak hilang',
  daftarSesudah.text.includes('Sudah dihubungi') &&
  daftarSesudah.text.includes('oleh Guru Piket Uji jam') &&
  daftarSesudah.text.includes('Murid Belum'));

// Wali boleh WA murid kelasnya; nomor kosong/invalid tidak dicatat.
const klikMuridKosong = await ambil(
  `/wa/hubungi?muridId=${muridAlpa.id}&jenis=ALPA&tujuan=MURID`, 'token-wali',
);
check('WA murid nomor kosong: 422 jelas, tidak dicatat',
  klikMuridKosong.status === 422 && klikMuridKosong.text.includes('nomor belum ada di pusat') &&
  (await hitung('SELECT COUNT(*) n FROM wa_hubungi_log WHERE murid_id = ?', [muridAlpa.id])) === 0);
const klikInvalid = await ambil(
  `/wa/hubungi?muridId=${muridAlpa.id}&jenis=ALPA&tujuan=ORTU&ortuId=${ibuAlpa.id}`, 'token-wali',
);
check('WA ortu nomor invalid: 422 beralasan, tidak dicatat',
  klikInvalid.status === 422 && klikInvalid.text.includes('bukan nomor HP') &&
  (await hitung('SELECT COUNT(*) n FROM wa_hubungi_log WHERE murid_id = ?', [muridAlpa.id])) === 0);
const klikTerlambat = await ambil(
  `/wa/hubungi?muridId=${muridTerlambat.id}&jenis=TERLAMBAT&tujuan=MURID`, 'token-wali',
);
check('wali WA murid Terlambat kelasnya: wa.me + teks jam tiba',
  klikTerlambat.status === 302 &&
  klikTerlambat.location.startsWith('https://wa.me/6281200020203?text=') &&
  decodeURIComponent(klikTerlambat.location).includes('tercatat Terlambat, tiba di sekolah pukul 07:25'));

// Wewenang endpoint + status basi.
for (const [nama, token] of [['guru lain', 'token-guru-biasa'], ['murid', 'token-murid'], ['ortu', 'token-ortu']] as const) {
  const r = await ambil(
    `/wa/hubungi?muridId=${muridBelum.id}&jenis=BELUM_ABSEN&tujuan=ORTU&ortuId=${ibuBelum.id}`, token,
  );
  check(`${nama} ditolak 403 di endpoint WA`, r.status === 403);
}
const klikBasi = await ambil(
  `/wa/hubungi?muridId=${muridBelum.id}&jenis=ALPA&tujuan=ORTU&ortuId=${ibuBelum.id}`, 'token-piket',
);
check('status sudah berubah: 409, pesan basi tidak dikirim',
  klikBasi.status === 409 && klikBasi.text.includes('sudah berubah'));

// ---------- 6) Tombol WA izin pulang ----------
const ibuHadir = await satu("SELECT * FROM users WHERE gezylogin_sub = '304'");
const [izinR]: any = await conn.query(
  `INSERT INTO izin_pulang
     (murid_id, tanggal, jam_keluar, kategori, alasan, tujuan, penjemput_nama,
      penjemput_hubungan, disetujui_oleh, wali_kelas_id, status)
   VALUES (?, ?, '10:00:00', 'SAKIT', 'sakit perut, ke RS', 'RS', 'Ibu Hadir', 'Ibu', ?, ?, 'AKTIF')`,
  [muridHadir.id, tgl, piketId, wali.id],
);
const izinId = Number(izinR.insertId);
const halamanIzin = await ambil(`/izin-pulang?tanggal=${tgl}`, 'token-piket');
check('daftar Izin Pulang menampilkan tombol WA ortu',
  halamanIzin.status === 200 && halamanIzin.text.includes('Kabari orang tua') &&
  halamanIzin.text.includes(`izinId=${izinId}`) &&
  halamanIzin.text.includes('WA Ibu Ibu Hadir (0812••••304)'));
const halamanIzinGuruBiasa = await ambil(`/izin-pulang?tanggal=${tgl}`, 'token-guru-biasa');
check('guru lain tidak melihat tombol WA izin pulang',
  halamanIzinGuruBiasa.status === 200 && !halamanIzinGuruBiasa.text.includes(`izinId=${izinId}`));
const klikIzin = await ambil(
  `/wa/hubungi?muridId=${muridHadir.id}&jenis=IZIN_PULANG&tujuan=ORTU&ortuId=${ibuHadir.id}&izinId=${izinId}`,
  'token-piket',
);
const teksIzin = decodeURIComponent(klikIzin.location.split('?text=')[1] || '');
check('klik WA izin pulang: wa.me + kategori/jam keluar/penjemput di teks',
  klikIzin.status === 302 && klikIzin.location.startsWith('https://wa.me/6281200030304?text=') &&
  teksIzin.includes('izin meninggalkan sekolah pukul 10:00 karena Sakit') &&
  teksIzin.includes('Dijemput oleh Ibu Hadir (Ibu)'), teksIzin);
const logIzin = await satu('SELECT * FROM wa_hubungi_log WHERE izin_pulang_id = ?', [izinId]);
check('log WA izin pulang tercatat terikat izinnya',
  !!logIzin && logIzin.jenis === 'IZIN_PULANG' && Number(logIzin.murid_id) === Number(muridHadir.id));
const halamanIzinSesudah = await ambil(`/izin-pulang?tanggal=${tgl}`, 'token-wali');
check('izin pulang menampilkan sudah dihubungi untuk wali',
  halamanIzinSesudah.text.includes('Sudah dihubungi') &&
  halamanIzinSesudah.text.includes('Izin Pulang ke ortu Ibu Hadir'));
const cetakIzin = await ambil(`/izin-pulang/${izinId}/cetak`, 'token-piket');
check('detail/cetak izin pulang juga ada tombol WA (noprint)',
  cetakIzin.status === 200 && cetakIzin.text.includes('Kabari orang tua lewat WA'));

// ---------- 7) Beranda, Absensi, Pengaturan ----------
const beranda = await ambil('/', 'token-piket');
check('Beranda piket menampilkan ringkasan Perlu Dihubungi',
  beranda.text.includes('Perlu Dihubungi hari ini') && beranda.text.includes('belum dihubungi'));
const absensi = await ambil('/absensi', 'token-piket');
check('Absensi Siswa menautkan Perlu Dihubungi',
  absensi.text.includes('href="/perlu-dihubungi"'));
const simpanPengaturan = await app.handle(new Request('http://localhost/admin/pengaturan', {
  method: 'POST',
  headers: { Cookie: 'sesi=token-admin', 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({
    jam_masuk_sekolah: '07:00', batas_terlambat_menit: '10', jam_batas_belum_absen: '07:30',
  }).toString(),
}));
check('admin menyimpan jam batas Belum Absen di Pengaturan',
  simpanPengaturan.status === 302 &&
  (await satu("SELECT nilai FROM pengaturan WHERE kunci = 'jam_batas_belum_absen'")).nilai === '07:30');
const halamanPengaturan = await ambil('/admin/pengaturan', 'token-admin');
check('halaman Pengaturan menampilkan jam batas tersimpan',
  halamanPengaturan.text.includes('Jam batas Belum Absen') &&
  halamanPengaturan.text.includes('value="07:30"'));
const pengaturanGuru = await ambil('/admin/pengaturan', 'token-piket');
check('guru ditolak 403 di Pengaturan', pengaturanGuru.status === 403);

await conn.end();
const { pool } = await import('../src/db');
await pool.end();
console.log(`\nverify-wa: ${lolos} lolos, ${gagal} gagal`);
process.exit(gagal ? 1 : 0);
