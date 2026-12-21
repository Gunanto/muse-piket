// E2E sinkronisasi data master (1.2.0) — Directory tiruan + DB uji.
// Jalankan: DB_NAME=muse_piket_sync_test bun run scripts/verify-sync.ts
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
for (const f of readdirSync(migDir).filter((x) => x.endsWith('.sql')).sort()) {
  await conn.query(readFileSync(`${migDir}/${f}`, 'utf8'));
}
// Migrasi kedua kali: idempotent.
for (const f of readdirSync(migDir).filter((x) => x.endsWith('.sql')).sort()) {
  await conn.query(readFileSync(`${migDir}/${f}`, 'utf8'));
}
check('migrasi 001-009 jalan dua kali (idempotent)', true);

const { hashPassword, sha256 } = await import('../src/auth');
const hash = await hashPassword('sandi-uji-123');
async function buatUser(username: string, nama: string, peran: string, sub: string | null = null) {
  const [r]: any = await conn.query(
    'INSERT INTO users (username, password_hash, nama, peran, aktif, gezylogin_sub) VALUES (?, ?, ?, ?, 1, ?)',
    [username, hash, nama, peran, sub],
  );
  return Number(r.insertId);
}
const adminId = await buatUser('admin', 'Administrator Lokal', 'ADMIN');
const guruId = await buatUser('19850101', 'Guru Nama Lama', 'GURU');
const muridUserId = await buatUser('137920731', 'Murid Nama Lama', 'MURID');
const hilangUserId = await buatUser('777', 'Murid Hilang', 'MURID', '999');
const [kelasR]: any = await conn.query(
  "INSERT INTO kelas (nama, tahun_ajaran, semester) VALUES ('7-1', '2026/2027', 'Genap 2026/2027')",
);
const kelasId = Number(kelasR.insertId);
await conn.query(
  'INSERT INTO murid (nis, nama, kelas_id, jenis_kelamin, aktif, user_id) VALUES (?, ?, ?, ?, 1, ?)',
  ['137920731', 'Murid Nama Lama', kelasId, 'L', muridUserId],
);
const [hilangR]: any = await conn.query(
  'INSERT INTO murid (nis, nama, kelas_id, aktif, user_id, central_id) VALUES (?, ?, ?, 1, ?, 999)',
  ['777', 'Murid Hilang', kelasId, hilangUserId],
);
await conn.query(
  "INSERT INTO kartu_qr (murid_id, token_hash, status) VALUES (?, ?, 'AKTIF')",
  [Number(hilangR.insertId), sha256('token-kartu-hilang')],
);
async function buatSesi(userId: number, token: string) {
  await conn.query(
    'INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, DATE_ADD(NOW(), INTERVAL 7 DAY))',
    [sha256(token), userId],
  );
}
await buatSesi(adminId, 'token-admin-uji');
await buatSesi(guruId, 'token-guru-uji');
await buatSesi(hilangUserId, 'token-hilang-uji');

// ---------- Directory tiruan ----------
const profiles: Record<string, any> = {
  '101': { sub: '101', name: 'Guru Satu', username: '19850101', roles: ['guru'], status: 'aktif', phone: '081200010101', jenis_kelamin: 'L', identities: [{ type: 'NIP', value: '19850101' }], parents: [] },
  '201': { sub: '201', name: 'Murid Satu', username: '0137920731', roles: ['murid'], status: 'aktif', phone: '081200020201', jenis_kelamin: 'L', identities: [{ type: 'NIS', value: '0137920731' }, { type: 'NISN', value: '0137920731' }], parents: [{ sub: '301', name: 'Ibu Satu', username: 'ibu@example.com', relation: 'Ibu', phone: '081200030301' }] },
  '202': { sub: '202', name: 'Murid Dua', username: '2026002', roles: ['murid'], status: 'aktif', phone: null, jenis_kelamin: 'P', identities: [{ type: 'NIS', value: '2026002' }], parents: [] },
  '301': { sub: '301', name: 'Ibu Satu', username: 'ibu@example.com', roles: ['ortu'], status: 'aktif', phone: '081200030301', identities: [], parents: [] },
};
let schoolGagal = false;
let guruTambahan: any[] = [];
let enrollmentsTambahan: any[] = [];
let siswa11Tambahan: any[] = [];
let siswa12Tambahan: any[] = [];
let footerSekolah = '© 2026 Footer Pusat Uji';
const mockFetch = async (url: string, init?: any): Promise<Response> => {
  const u = new URL(url);
  const json = (data: any, status = 200) =>
    new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
  if (u.pathname === '/oauth/token') {
    const body = JSON.parse(init.body);
    if (body.grant_type !== 'client_credentials' || body.client_secret !== 'secret-uji') {
      return json({ error: 'invalid_client' }, 401);
    }
    return json({ access_token: 'token-directory-uji', token_type: 'Bearer', expires_in: 900 });
  }
  if (init?.headers?.Authorization !== 'Bearer token-directory-uji') return json({ error: 'unauthorized' }, 401);
  if (u.pathname === '/api/directory/school') {
    return schoolGagal
      ? json({ error: 'pusat mati' }, 500)
      : json({ name: 'SMP Pusat Uji', footer_text: footerSekolah });
  }
  if (u.pathname === '/api/directory/periods/active') {
    return json({ period: { id: 1, academic_year: '2026/2027', semester: 'Genap', starts_on: '2027-01-01', ends_on: '2027-06-30', is_active: 1 } });
  }
  if (u.pathname === '/api/directory/classes') {
    return json({ classes: [
      { id: 11, period_id: 1, code: '7.1', name: '7.1', status: 'ACTIVE', wali: { sub: '101', name: 'Guru Satu', username: '19850101', phone: '081200010101' } },
      { id: 12, period_id: 1, code: '7.2', name: '7.2', status: 'ACTIVE', wali: null },
    ] });
  }
  if (u.pathname === '/api/directory/teachers') {
    return json({ teachers: [...guruTambahan, { sub: '101', name: 'Guru Satu', username: '19850101', nip: '19850101', phone: '081200010101', subject: { id: 1, code: 'MTK', name: 'Matematika' }, class: { id: 11, code: '7.1' } }] });
  }
  if (u.pathname === '/api/directory/mentor-assignments') return json({ mentors: [] });
  if (u.pathname === '/api/directory/student-enrollments') {
    return json({ enrollments: [
      { id: 1, period_id: 1, student_user_id: 201, class_id: 11, class_code: '7.1', student_nama: 'Murid Satu', left_at: null },
      { id: 2, period_id: 1, student_user_id: 202, class_id: 12, class_code: '7.2', student_nama: 'Murid Dua', left_at: null },
      { id: 3, period_id: 1, student_user_id: 999, class_id: 11, class_code: '7.1', student_nama: 'Murid Hilang', left_at: '2027-02-01' },
      ...enrollmentsTambahan,
    ] });
  }
  if (u.pathname === '/api/directory/classes/11/students') {
    return json({ students: [{ sub: '201', name: 'Murid Satu', username: '0137920731', nis: '0137920731', phone: '081200020201' }, ...siswa11Tambahan] });
  }
  if (u.pathname === '/api/directory/classes/12/students') {
    return json({ students: [{ sub: '202', name: 'Murid Dua', username: '2026002', nis: '2026002', phone: null }, ...siswa12Tambahan] });
  }
  const m = u.pathname.match(/^\/api\/directory\/users\/(\d+)$/);
  if (m && profiles[m[1]]) return json({ user: profiles[m[1]] });
  return json({ error: `tidak dikenal: ${u.pathname}` }, 404);
};

const { runSync } = await import('../src/sync');
const { app } = await import('../src/index');
const triggeredBy = { id: adminId, nama: 'Administrator Lokal' };
async function hitung(sql: string): Promise<number> {
  const [rows]: any = await conn.query(sql);
  return Number(rows[0].n);
}
async function satu(sql: string, params: any[] = []): Promise<any> {
  const [rows]: any = await conn.query(sql, params);
  return rows[0] ?? null;
}

// ---------- 1) Tanpa secret: belum dikonfigurasi ----------
delete process.env.GEZYLOGIN_CLIENT_SECRET;
const tanpaSecret = await runSync({ mode: 'simulasi', triggeredBy, fetchFn: mockFetch as any });
check('tanpa secret sync gagal dengan pesan konfigurasi',
  tanpaSecret.status === 'gagal' && tanpaSecret.errors[0].pesan.includes('GEZYLOGIN_CLIENT_SECRET'));
const pageTanpa = await app.handle(new Request('http://localhost/admin/sinkronisasi', {
  headers: { Cookie: 'sesi=token-admin-uji' },
}));
const pageTanpaText = await pageTanpa.text();
check('halaman admin menampilkan Belum dikonfigurasi + petunjuk Panel Admin',
  pageTanpa.status === 200 && pageTanpaText.includes('Belum dikonfigurasi') && pageTanpaText.includes('confidential'));
const pageGuru = await app.handle(new Request('http://localhost/admin/sinkronisasi', {
  headers: { Cookie: 'sesi=token-guru-uji' },
}));
check('guru ditolak 403 di halaman Sinkronisasi', pageGuru.status === 403);

// ---------- 2) Simulasi tidak menulis data master ----------
process.env.GEZYLOGIN_CLIENT_SECRET = 'secret-uji';
await conn.query(
  "INSERT INTO pengaturan (kunci, nilai) VALUES ('nama_sekolah', 'SEKOLAH LOKAL CETAK'), ('teks_kop_cetak', 'KOP LOKAL CETAK') ON DUPLICATE KEY UPDATE nilai = VALUES(nilai)",
);
const sim = await runSync({ mode: 'simulasi', triggeredBy, fetchFn: mockFetch as any });
check('simulasi selesai', sim.status === 'selesai', JSON.stringify(sim.errors));
check('simulasi hitungan guru diperbarui=1', sim.counts.guru.diperbarui === 1, JSON.stringify(sim.counts));
check('simulasi hitungan kelas dibuat=1 diperbarui=1',
  sim.counts.kelas.dibuat === 1 && sim.counts.kelas.diperbarui === 1);
check('simulasi hitungan murid dibuat=1 diperbarui>=1',
  sim.counts.murid.dibuat === 1 && sim.counts.murid.diperbarui >= 1);
check('simulasi hitungan ortu+relasi dibuat=1',
  sim.counts.ortu.dibuat === 1 && sim.counts.relasi.dibuat === 1);
check('simulasi tidak menulis: kelas tetap 1, murid tetap 2, ortu belum ada, nama guru lama',
  (await hitung('SELECT COUNT(*) n FROM kelas')) === 1 &&
  (await hitung('SELECT COUNT(*) n FROM murid')) === 2 &&
  (await hitung("SELECT COUNT(*) n FROM users WHERE peran = 'ORTU'")) === 0 &&
  (await satu('SELECT nama FROM users WHERE id = ?', [guruId])).nama === 'Guru Nama Lama');

check('simulasi melaporkan nama + footer pusat tanpa menyimpannya',
  sim.catatan.some((c) => c.includes('SMP Pusat Uji') && c.includes('© 2026 Footer Pusat Uji') && c.includes('simulasi')) &&
  !(await satu("SELECT nilai FROM pengaturan WHERE kunci = 'nama_sekolah_pusat'")));

// ---------- 3) Terapkan ----------
const ter = await runSync({ mode: 'terapkan', triggeredBy, fetchFn: mockFetch as any });
check('terapkan selesai tanpa baris gagal', ter.status === 'selesai' && ter.errors.length === 0,
  JSON.stringify(ter.errors));
const cacheSekolah = await satu("SELECT nilai FROM pengaturan WHERE kunci = 'nama_sekolah_pusat'");
check('nama + footer pusat tersimpan sebagai cache tampilan (1.10.0 + 1.11.0)',
  !!cacheSekolah && JSON.parse(cacheSekolah.nilai).name === 'SMP Pusat Uji' &&
  JSON.parse(cacheSekolah.nilai).footer_text === '© 2026 Footer Pusat Uji' &&
  ter.catatan.some((c) => c.includes('Nama sekolah pusat: SMP Pusat Uji') &&
    c.includes('Teks footer pusat: © 2026 Footer Pusat Uji')));
check('kop cetak lokal tidak berubah oleh nama pusat',
  (await satu("SELECT nilai FROM pengaturan WHERE kunci = 'nama_sekolah'")).nilai === 'SEKOLAH LOKAL CETAK' &&
  (await satu("SELECT nilai FROM pengaturan WHERE kunci = 'teks_kop_cetak'")).nilai === 'KOP LOKAL CETAK');
const kelas71 = await satu('SELECT * FROM kelas WHERE central_id = 11');
check('kelas 7-1 dipertahankan namanya, tertaut pusat, wali terisi',
  kelas71?.nama === '7-1' && kelas71?.wali_kelas_id === guruId);
check('kelas baru 7.2 dibuat', !!(await satu('SELECT * FROM kelas WHERE central_id = 12')));
const guru = await satu('SELECT * FROM users WHERE id = ?', [guruId]);
check('guru diperbarui nama + tertaut sub', guru.nama === 'Guru Satu' && guru.gezylogin_sub === '101');
const murid1 = await satu('SELECT * FROM murid WHERE central_id = 201');
check('murid nol-depan dicocokkan, NIS dinormalkan, tidak ganda',
  murid1?.nis === '0137920731' && (await hitung('SELECT COUNT(*) n FROM murid')) === 3);
const murid1User = await satu('SELECT * FROM users WHERE id = ?', [murid1.user_id]);
check('akun murid username mengikuti pusat + tertaut',
  murid1User.username === '0137920731' && murid1User.gezylogin_sub === '201');
const murid2 = await satu('SELECT * FROM murid WHERE central_id = 202');
check('murid baru + akun MURID dibuat', !!murid2 && !!murid2.user_id);
const ortu = await satu("SELECT * FROM users WHERE peran = 'ORTU'");
const relasi = await satu('SELECT * FROM ortu_murid WHERE ortu_user_id = ? AND murid_id = ?', [ortu?.id, murid1.id]);
check('ortu + relasi Ibu dibuat', !!ortu && relasi?.hubungan === 'Ibu');
check('jenis_kelamin pusat tersimpan: guru L, murid L/P, ortu tanpa field null',
  guru.jenis_kelamin === 'L' && murid1User.jenis_kelamin === 'L' &&
  (await satu('SELECT jenis_kelamin FROM users WHERE id = ?', [murid2.user_id])).jenis_kelamin === 'P' &&
  ortu.jenis_kelamin === null);
check('phone pusat tersimpan: guru, murid, ortu; murid tanpa nomor null',
  guru.phone === '081200010101' && murid1User.phone === '081200020201' &&
  ortu.phone === '081200030301' &&
  (await satu('SELECT phone FROM users WHERE id = ?', [murid2.user_id])).phone === null);
const hilang = await satu('SELECT * FROM murid WHERE central_id = 999');
const hilangUser = await satu('SELECT * FROM users WHERE id = ?', [hilangUserId]);
check('murid hilang dinonaktifkan, tidak dihapus, kartu QR utuh, sesi dicabut',
  hilang?.aktif === 0 && hilangUser.aktif === 0 &&
  (await hitung('SELECT COUNT(*) n FROM kartu_qr')) === 1 &&
  (await hitung('SELECT COUNT(*) n FROM sessions WHERE user_id = ' + hilangUserId)) === 0);
const adminRow = await satu('SELECT * FROM users WHERE id = ?', [adminId]);
check('admin lokal murni selamat (tetap aktif)', adminRow.aktif === 1);

// ---------- 4) Sync ulang idempoten ----------
const ulang = await runSync({ mode: 'terapkan', triggeredBy, fetchFn: mockFetch as any });
const totalDibuat = Object.values(ulang.counts).reduce((a, c) => a + c.dibuat, 0);
const totalDiperbarui = Object.values(ulang.counts).reduce((a, c) => a + c.diperbarui, 0);
check('sync ulang idempoten: dibuat=0 diperbarui=0',
  ulang.status === 'selesai' && totalDibuat === 0 && totalDiperbarui === 0,
  JSON.stringify(ulang.counts));

// ---------- 4b) Jenis kelamin mengikuti pusat (1.8.0) ----------
// Pusat mengosongkan guru, mengisi ortu: keduanya harus mengikuti.
profiles['101'].jenis_kelamin = null;
profiles['301'].jenis_kelamin = 'P';
const jkSync = await runSync({ mode: 'terapkan', triggeredBy, fetchFn: mockFetch as any });
check('jenis_kelamin dikosongkan/diisi pusat diikuti lokal',
  jkSync.status === 'selesai' &&
  (await satu('SELECT jenis_kelamin FROM users WHERE id = ?', [guruId])).jenis_kelamin === null &&
  (await satu("SELECT jenis_kelamin FROM users WHERE peran = 'ORTU'")).jenis_kelamin === 'P');
// Field hilang sama sekali (GezyLogin lama): lokal tidak dikosongkan.
await conn.query("UPDATE users SET jenis_kelamin = 'L' WHERE id = ?", [guruId]);
delete profiles['101'].jenis_kelamin;
const jkLama = await runSync({ mode: 'terapkan', triggeredBy, fetchFn: mockFetch as any });
check('field jenis_kelamin tidak ada: nilai lokal dipertahankan',
  jkLama.status === 'selesai' &&
  (await satu('SELECT jenis_kelamin FROM users WHERE id = ?', [guruId])).jenis_kelamin === 'L');

// ---------- 4c) Endpoint school gagal: sync tetap selesai, cache tetap ----------
schoolGagal = true;
const sekolahGagalSync = await runSync({ mode: 'terapkan', triggeredBy, fetchFn: mockFetch as any });
schoolGagal = false;
check('school gagal: sync selesai, cache nama + footer terakhir tetap, dicatat di catatan',
  sekolahGagalSync.status === 'selesai' && sekolahGagalSync.errors.length === 0 &&
  sekolahGagalSync.catatan.some((c) => c.includes('Nama sekolah + teks footer pusat belum bisa diambil')) &&
  JSON.parse((await satu("SELECT nilai FROM pengaturan WHERE kunci = 'nama_sekolah_pusat'")).nilai).name === 'SMP Pusat Uji' &&
  JSON.parse((await satu("SELECT nilai FROM pengaturan WHERE kunci = 'nama_sekolah_pusat'")).nilai).footer_text === '© 2026 Footer Pusat Uji');

// ---------- 4d) footer_text kosong: cache footer terakhir dipertahankan ----------
footerSekolah = '';
const footerKosongSync = await runSync({ mode: 'terapkan', triggeredBy, fetchFn: mockFetch as any });
footerSekolah = '© 2026 Footer Pusat Uji';
check('footer_text kosong: sync selesai, cache footer terakhir tidak ditimpa',
  footerKosongSync.status === 'selesai' && footerKosongSync.errors.length === 0 &&
  !footerKosongSync.catatan.some((c) => c.includes('Teks footer pusat:')) &&
  JSON.parse((await satu("SELECT nilai FROM pengaturan WHERE kunci = 'nama_sekolah_pusat'")).nilai).footer_text === '© 2026 Footer Pusat Uji');

// ---------- 4e) Orang pusat nonaktif belum ada lokal (1.17.3) ----------
// Murid/guru/ortu nonaktif baru dilewati + dicatat satu-satu, ortu
// murid yang dilewati tidak yatim; murid lama yang kini nonaktif
// ditandai + sesi dicabut; baris murid lama tanpa akun ditandai
// tanpa dibuatkan akun login.
await conn.query(
  "INSERT INTO murid (nis, nama, kelas_id, aktif, user_id, central_id) VALUES ('2026009', 'Murid Tanpa Akun Keluar', ?, 1, NULL, 204)",
  [kelasId],
);
await buatSesi(murid2.user_id, 'token-murid2-uji');
profiles['102'] = { sub: '102', name: 'Guru Keluar', username: '19750101', roles: ['guru'], status: 'nonaktif', identities: [{ type: 'NIP', value: '19750101' }], parents: [] };
guruTambahan = [{ sub: '102', name: 'Guru Keluar', username: '19750101', nip: '19750101', subject: { id: 1, code: 'MTK', name: 'Matematika' }, class: { id: 11, code: '7.1' } }];
profiles['202'].status = 'nonaktif';
profiles['203'] = {
  sub: '203', name: 'Murid Keluar', username: '2026003', roles: ['murid'], status: 'nonaktif',
  identities: [{ type: 'NIS', value: '2026003' }],
  parents: [{ sub: '302', name: 'Ibu Murid Keluar', username: 'ibu-keluar@example.com', relation: 'Ibu' }],
};
profiles['204'] = {
  sub: '204', name: 'Murid Tanpa Akun Keluar', username: '2026009', roles: ['murid'], status: 'nonaktif',
  identities: [{ type: 'NIS', value: '2026009' }], parents: [],
};
profiles['302'] = { sub: '302', name: 'Ibu Murid Keluar', username: 'ibu-keluar@example.com', roles: ['ortu'], status: 'aktif', identities: [], parents: [] };
profiles['201'].parents = [
  ...profiles['201'].parents,
  { sub: '303', name: 'Ayah Nonaktif', username: 'ayah-nonaktif@example.com', relation: 'Ayah' },
];
profiles['303'] = { sub: '303', name: 'Ayah Nonaktif', username: 'ayah-nonaktif@example.com', roles: ['ortu'], status: 'nonaktif', identities: [], parents: [] };
enrollmentsTambahan = [
  { id: 4, period_id: 1, student_user_id: 203, class_id: 11, class_code: '7.1', student_nama: 'Murid Keluar', left_at: null },
  { id: 5, period_id: 1, student_user_id: 204, class_id: 12, class_code: '7.2', student_nama: 'Murid Tanpa Akun Keluar', left_at: null },
];
siswa11Tambahan = [{ sub: '203', name: 'Murid Keluar', username: '2026003', nis: '2026003' }];
siswa12Tambahan = [{ sub: '204', name: 'Murid Tanpa Akun Keluar', username: '2026009', nis: '2026009' }];
const simNonaktif = await runSync({ mode: 'simulasi', triggeredBy, fetchFn: mockFetch as any });
const catatanSimNonaktif = simNonaktif.catatan.join('\n');
check('nonaktif baru: Simulasi tanpa Baris Gagal + tidak ada yang dibuat',
  simNonaktif.status === 'selesai' && simNonaktif.errors.length === 0 &&
  simNonaktif.counts.murid.dibuat === 0 && simNonaktif.counts.guru.dibuat === 0 &&
  simNonaktif.counts.ortu.dibuat === 0,
  JSON.stringify({ counts: simNonaktif.counts, errors: simNonaktif.errors }));
check('nonaktif baru: catatan Simulasi menyebut yang dilewati satu-satu',
  catatanSimNonaktif.includes('Murid pusat Murid Keluar (2026003) berstatus nonaktif') &&
  catatanSimNonaktif.includes('Guru pusat Guru Keluar (19750101) berstatus nonaktif') &&
  catatanSimNonaktif.includes('Orang tua pusat Ayah Nonaktif (ayah-nonaktif@example.com) berstatus nonaktif') &&
  catatanSimNonaktif.includes('Ibu Murid Keluar (ibu-keluar@example.com) tidak ditambah') &&
  catatanSimNonaktif.includes('tidak dibuat yatim'),
  catatanSimNonaktif);
check('nonaktif baru: Simulasi tidak menulis',
  !(await satu("SELECT id FROM murid WHERE nis = '2026003'")) &&
  (await satu('SELECT aktif FROM murid WHERE central_id = 202')).aktif === 1);
const terNonaktif = await runSync({ mode: 'terapkan', triggeredBy, fetchFn: mockFetch as any });
check('nonaktif baru: Terapkan tanpa Baris Gagal, murid/guru/ortu + ortu yatim tidak ditambah',
  terNonaktif.status === 'selesai' && terNonaktif.errors.length === 0 &&
  !(await satu("SELECT id FROM murid WHERE nis = '2026003'")) &&
  (await hitung("SELECT COUNT(*) n FROM users WHERE username IN ('2026003', '19750101', 'ibu-keluar@example.com', 'ayah-nonaktif@example.com')")) === 0,
  JSON.stringify(terNonaktif.errors));
const murid2Sesudah = await satu('SELECT * FROM murid WHERE central_id = 202');
check('nonaktif lama: murid + akun ditandai nonaktif, sesi dicabut',
  murid2Sesudah.aktif === 0 &&
  (await satu('SELECT aktif FROM users WHERE id = ?', [murid2.user_id])).aktif === 0 &&
  (await hitung('SELECT COUNT(*) n FROM sessions WHERE user_id = ' + murid2.user_id)) === 0);
const tanpaAkun = await satu('SELECT * FROM murid WHERE central_id = 204');
check('nonaktif lama tanpa akun: baris ditandai, akun login tidak dibuatkan',
  tanpaAkun.aktif === 0 && tanpaAkun.user_id === null &&
  !(await satu("SELECT id FROM users WHERE username = '2026009'")));

// ---------- 5) Halaman + riwayat ----------
const page = await app.handle(new Request('http://localhost/admin/sinkronisasi', {
  headers: { Cookie: 'sesi=token-admin-uji' },
}));
const pageText = await page.text();
check('halaman Sinkronisasi terkonfigurasi + laporan + riwayat tampil',
  page.status === 200 && pageText.includes('Terkonfigurasi') &&
  pageText.includes('Run terakhir') && pageText.includes('Riwayat'));
check('nama sekolah pusat tampil di sidebar + halaman Sinkronisasi, kop lokal disebut tetap lokal',
  pageText.includes('class="side-sekolah">SMP Pusat Uji</div>') &&
  pageText.includes('Nama sekolah tampil saat ini: <b>SMP Pusat Uji</b>') &&
  pageText.includes('Kop cetak resmi'));
check('teks footer pusat tampil baris pertama footer + halaman Sinkronisasi, Versi tetap 1.17.3',
  pageText.includes('Teks footer tampil saat ini: <b>© 2026 Footer Pusat Uji</b>') &&
  pageText.includes('<footer class="footer"><div>© 2026 Footer Pusat Uji</div><div>Versi 1.17.3</div></footer>'));

// ---------- 6) Callback SSO mengirim secret hanya bila env terisi ----------
async function ujiCallbackSecret(adaSecret: boolean): Promise<string> {
  if (adaSecret) process.env.GEZYLOGIN_CLIENT_SECRET = 'secret-uji';
  else delete process.env.GEZYLOGIN_CLIENT_SECRET;
  let bodyToken = '';
  const fetchAsli = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: any) => {
    if (String(url).endsWith('/oauth/token')) {
      bodyToken = String(init.body);
      return new Response(JSON.stringify({ access_token: 'token-sso-uji' }), { status: 200 });
    }
    return new Response(JSON.stringify({
      sub: '101', username: '19850101', name: 'Guru Satu', roles: ['guru'],
    }), { status: 200 });
  }) as any;
  try {
    const r = await app.handle(new Request(
      'http://localhost/auth/callback?code=kode-uji&state=state-uji',
      { headers: { Cookie: 'mp_sso_state=state-uji; mp_sso_verifier=verifier-uji' } },
    ));
    check(`callback SSO ${adaSecret ? 'dengan' : 'tanpa'} secret berhasil masuk (302)`, r.status === 302);
  } finally {
    globalThis.fetch = fetchAsli;
  }
  return bodyToken;
}
check('callback mengirim client_secret bila env terisi',
  (await ujiCallbackSecret(true)).includes('client_secret=secret-uji'));
check('callback tanpa secret tidak mengirim client_secret (PKCE saja)',
  !(await ujiCallbackSecret(false)).includes('client_secret'));

await conn.end();
const { pool } = await import('../src/db');
await pool.end();
console.log(`\nverify-sync: ${lolos} lolos, ${gagal} gagal`);
process.exit(gagal ? 1 : 0);
