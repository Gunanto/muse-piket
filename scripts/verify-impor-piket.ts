// E2E impor CSV jadwal piket + sub-menu Admin 6 kartu (1.4.0),
// unggah berkas CSV semua impor (1.7.1: piket, murid, API murid),
// ubah/hapus jadwal piket per baris (1.7.2).
// Jadwal pelajaran sudah dicabut dari GezyPiket (wilayah GezyTeach).
// Jalankan: DB_NAME=muse_piket_impor_test bun run scripts/verify-impor-piket.ts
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
check('migrasi 001-006 jalan', berkasMigrasi.includes('006_absensi_harian.sql'));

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
const guru1 = await buatUser('196805121994121001', 'Gunanto', 'GURU');
const guru2 = await buatUser('197203152005011002', 'Budi Santoso', 'GURU');
await buatUser('198001012006041003', 'Sari Dewi', 'GURU');
await buatUser('198505052010012004', 'Sari Dewi', 'GURU');
const guruTambahan: string[] = [];
for (let i = 5; i <= 30; i++) {
  const nip = `19900101${String(i).padStart(4, '0')}`;
  guruTambahan.push(nip);
  await buatUser(nip, `Guru Tambahan ${i}`, 'GURU');
}
async function buatKelas(nama: string, centralId: number, waliId: number | null = null) {
  const [r]: any = await conn.query(
    "INSERT INTO kelas (nama, tahun_ajaran, semester, central_id, wali_kelas_id) VALUES (?, '2026/2027', 'Genap 2026/2027', ?, ?)",
    [nama, centralId, waliId],
  );
  return Number(r.insertId);
}
const kelas71 = await buatKelas('7-1', 11, guru1);
await buatKelas('7.2', 12);
async function buatSesi(userId: number, token: string) {
  await conn.query(
    'INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, DATE_ADD(NOW(), INTERVAL 7 DAY))',
    [sha256(token), userId],
  );
}
await buatSesi(adminId, 'token-admin-uji');
await buatSesi(guru1, 'token-guru-uji');

const { app } = await import('../src/index');
async function hitung(sql: string): Promise<number> {
  const [rows]: any = await conn.query(sql);
  return Number(rows[0].n);
}
async function satu(sql: string, params: any[] = []): Promise<any> {
  const [rows]: any = await conn.query(sql, params);
  return rows[0] ?? null;
}
async function get(path: string, token = 'token-admin-uji') {
  const r = await app.handle(new Request(`http://localhost${path}`, {
    headers: { Cookie: `sesi=${token}` },
  }));
  return { status: r.status, text: await r.text(), headers: r.headers };
}
async function post(path: string, data: Record<string, string>, token = 'token-admin-uji') {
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

async function postBerkas(path: string, berkas: File | null, extra: Record<string, string> = {}, token = 'token-admin-uji') {
  const fd = new FormData();
  if (berkas) fd.append('berkas', berkas);
  for (const [k, v] of Object.entries(extra)) fd.append(k, v);
  const r = await app.handle(new Request(`http://localhost${path}`, {
    method: 'POST',
    headers: { Cookie: `sesi=${token}` },
    body: fd,
  }));
  return { status: r.status, text: await r.text(), headers: r.headers };
}

// ---------- 1) Landing 6 kartu + sub-menu, Jadwal Pelajaran dicabut ----------
const landing = await get('/admin');
check('landing Admin 200 menampilkan 6 kartu sub-menu',
  landing.status === 200 &&
  ['Sinkronisasi', 'Tautan SSO', 'Jadwal Piket', 'Pengguna', 'Kelas', 'Pengaturan']
    .every((label) => landing.text.includes(`Buka ${label}`)));
check('landing Admin tanpa Jadwal Pelajaran dan tanpa form menumpuk',
  !landing.text.includes('Buka Jadwal Pelajaran') &&
  !landing.text.includes('action="/admin/impor-jadwal"') &&
  !landing.text.includes('action="/admin/import"'));
const subRute = [
  '/admin/sinkronisasi', '/admin/tautan-sso',
  '/admin/jadwal-piket', '/admin/pengguna', '/admin/kelas', '/admin/pengaturan',
];
let semuaSub200 = true;
let semuaSub403 = true;
let semuaSubnav = true;
for (const rute of subRute) {
  const a = await get(rute);
  if (a.status !== 200) semuaSub200 = false;
  if (!a.text.includes('class="subnav"')) semuaSubnav = false;
  if ((await get(rute, 'token-guru-uji')).status !== 403) semuaSub403 = false;
}
check('semua sub-halaman Admin 200 untuk admin', semuaSub200);
check('semua sub-halaman Admin menampilkan sub-nav tanpa Jadwal Pelajaran',
  semuaSubnav && !(await get('/admin/jadwal-piket')).text.includes('/admin/jadwal-pelajaran'));
check('semua sub-halaman Admin 403 untuk guru', semuaSub403);
check('landing Admin 403 untuk guru', (await get('/admin', 'token-guru-uji')).status === 403);
check('rute Jadwal Pelajaran lama 404',
  (await get('/admin/jadwal-pelajaran')).status === 404 &&
  (await get('/admin/jadwal-pelajaran/template.csv')).status === 404 &&
  (await post('/admin/impor-jadwal', { csv: 'Senin,123' })).status === 404 &&
  (await post('/admin/jadwal', { kelas_id: '1' })).status === 404);
check('daftar kelas menampilkan wali kelas',
  (await get('/admin/kelas')).text.includes('Gunanto'));

// ---------- 2) Impor jadwal piket ----------
const csvPiket = [
  'hari,guru',
  'Senin,196805121994121001',
  'Senin,197203152005011002',
  'Selasa,196805121994121001',
  'Rabu,admin',
  'Senin,196805121994121001',
].join('\n');
const piket1 = await post('/admin/impor-piket', { csv: csvPiket });
check('impor piket: laporan + Baris Gagal tampil',
  piket1.status === 200 && piket1.text.includes('Laporan Impor Jadwal Piket') &&
  piket1.text.includes('Baris Gagal (2)'));
check('impor piket: alasan hari lain + bukan guru',
  piket1.text.includes('satu hari piket per minggu') && piket1.text.includes('bukan guru'));
check('impor piket: 2 piket tersimpan', (await hitung('SELECT COUNT(*) n FROM jadwal_piket')) === 2);
const piketUlang = await post('/admin/impor-piket', { csv: csvPiket });
check('impor piket ulang idempoten: piket tetap 2',
  piketUlang.status === 200 && (await hitung('SELECT COUNT(*) n FROM jadwal_piket')) === 2);
check('impor piket 403 untuk guru',
  (await post('/admin/impor-piket', { csv: csvPiket }, 'token-guru-uji')).status === 403);

const csvBatas = ['hari,guru', ...guruTambahan.slice(0, 21).map((nip) => `Selasa,${nip}`)].join('\n');
const piketBatas = await post('/admin/impor-piket', { csv: csvBatas });
check('batas 20 guru piket per hari ditegakkan beralasan',
  piketBatas.text.includes('batas maksimal per hari') &&
  (await hitung('SELECT COUNT(*) n FROM jadwal_piket WHERE hari = 2')) === 20);

// ---------- 3) Mode ganti total piket ----------
const piketGanti = await post('/admin/impor-piket', {
  csv: 'hari,guru\nRabu,196805121994121001',
  ganti_total: '1',
});
check('ganti total piket: lama dihapus, isi baru 1',
  piketGanti.text.includes('Mode ganti total') &&
  (await hitung('SELECT COUNT(*) n FROM jadwal_piket')) === 1 &&
  (await hitung('SELECT COUNT(*) n FROM jadwal_piket WHERE hari = 3')) === 1);

// ---------- 4) Template piket ----------
const tplPiket = await get('/admin/jadwal-piket/template.csv');
check('template piket CSV terunduh admin, 403 guru',
  tplPiket.status === 200 && tplPiket.text.startsWith('hari,guru') &&
  (await get('/admin/jadwal-piket/template.csv', 'token-guru-uji')).status === 403);

// ---------- 5) Form admin tetap bekerja ----------
const formPiket = await post('/admin/piket', { hari: '4', guru_id: String(guru2) });
check('form piket manual -> kembali ke Jadwal Piket',
  formPiket.status === 302 &&
  (formPiket.headers.get('location') || '').startsWith('/admin/jadwal-piket?pesan='));
const formPiketBentrok = await post('/admin/piket', { hari: '5', guru_id: String(guru2) });
check('form piket bentrok hari lain -> kembali dengan galat',
  formPiketBentrok.status === 302 &&
  decodeURIComponent(formPiketBentrok.headers.get('location') || '').includes('satu hari piket'));
const formKelas = await post('/admin/kelas', { nama: 'VII-9', tahun_ajaran: '2026/2027' });
check('form tambah kelas -> kembali ke Kelas',
  formKelas.status === 302 &&
  (formKelas.headers.get('location') || '').startsWith('/admin/kelas'));
const formPengguna = await post('/admin/pengguna', {
  username: 'guru-baru', nama: 'Guru Baru', peran: 'GURU', password: 'sandi-awal-123',
});
check('form tambah pengguna -> kembali ke Pengguna',
  formPengguna.status === 302 &&
  (formPengguna.headers.get('location') || '').startsWith('/admin/pengguna'));
const formPengaturan = await post('/admin/pengaturan', {
  jam_masuk_sekolah: '06:45', batas_terlambat_menit: '15',
});
check('form pengaturan jam masuk -> tersimpan + kembali ke Pengaturan',
  formPengaturan.status === 302 &&
  (formPengaturan.headers.get('location') || '').startsWith('/admin/pengaturan') &&
  (await satu("SELECT nilai FROM pengaturan WHERE kunci = 'jam_masuk_sekolah'"))?.nilai === '06:45');
const halamanPengaturan = await get('/admin/pengaturan');
check('halaman Pengaturan menampilkan jam masuk sekolah',
  halamanPengaturan.text.includes('Jam masuk sekolah') &&
  halamanPengaturan.text.includes('value="06:45"'));
const formImporMurid = await post('/admin/import', { csv: '9000002,Murid Impor,VII-9,L' });
check('impor murid tempel -> laporan tampil + murid tersimpan',
  formImporMurid.status === 200 &&
  formImporMurid.text.includes('Laporan Impor Murid') &&
  !!(await satu("SELECT id FROM murid WHERE nis = '9000002'")));
void kelas71;

// ---------- 5b) Unggah berkas CSV (1.7.1, semua impor) ----------
const halamanPiket = await get('/admin/jadwal-piket');
const halamanPengguna = await get('/admin/pengguna');
check('form impor piket + murid punya unggah berkas sebagai cara utama',
  halamanPiket.text.includes('enctype="multipart/form-data"') &&
  halamanPiket.text.includes('Unggah berkas CSV piket') &&
  halamanPiket.text.includes('type="file" name="berkas"') &&
  halamanPiket.text.includes('atau tempel CSV piket di sini') &&
  halamanPengguna.text.includes('Unggah berkas CSV murid') &&
  halamanPengguna.text.includes('type="file" name="berkas"') &&
  halamanPengguna.text.includes('atau tempel CSV murid di sini'));

// Unggah berkas piket (dengan BOM Excel) + ganti total lewat unggahan.
const unggahPiket = await postBerkas('/admin/impor-piket',
  new File(['\uFEFFhari,guru\nKamis,197203152005011002\nJumat,196805121994121001\n'], 'jadwal-piket.csv', { type: 'text/csv' }),
  { ganti_total: '1', csv: '' });
check('unggah berkas piket + ganti total: laporan sumber berkas, isi diganti',
  unggahPiket.status === 200 &&
  unggahPiket.text.includes('Diimpor dari berkas &quot;jadwal-piket.csv&quot;') &&
  unggahPiket.text.includes('Mode ganti total') &&
  (await hitung('SELECT COUNT(*) n FROM jadwal_piket')) === 2 &&
  (await hitung('SELECT COUNT(*) n FROM jadwal_piket WHERE hari IN (4,5)')) === 2);
check('unggah berkas piket 403 untuk guru',
  (await postBerkas('/admin/impor-piket',
    new File(['Senin,196805121994121001'], 'piket.csv'), {}, 'token-guru-uji')).status === 403);

// Berkas kosong / biner / terlalu besar ditolak jelas, data tidak berubah.
const unggahKosong = await postBerkas('/admin/impor-piket', new File([], 'kosong.csv'), { csv: '' });
check('unggah berkas kosong ditolak jelas',
  unggahKosong.status === 200 && unggahKosong.text.includes('kosong') &&
  (await hitung('SELECT COUNT(*) n FROM jadwal_piket')) === 2);
const unggahBiner = await postBerkas('/admin/impor-piket',
  new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0, 1, 2])], 'data.xlsx'), { csv: '' });
check('unggah berkas biner ditolak jelas',
  unggahBiner.status === 200 && unggahBiner.text.includes('bukan berkas teks CSV'));
const unggahBesar = await postBerkas('/admin/impor-piket',
  new File([new Uint8Array(2 * 1024 * 1024 + 1)], 'besar.csv'), { csv: '' });
check('unggah berkas terlalu besar ditolak jelas',
  unggahBesar.status === 200 && unggahBesar.text.includes('terlalu besar'));

// Unggah berkas murid: dibuat + baris gagal beralasan, impor ulang dilewati.
const csvMurid = 'nis,nama,kelas,L/P\n9000010,Murid Unggah,VII-9,P\n9000011,,VII-9,L\n9000012,Murid Kedua,VII-9,L\n';
const unggahMurid = await postBerkas('/admin/import',
  new File([csvMurid], 'murid.csv', { type: 'text/csv' }), { csv: '' });
check('unggah berkas murid: laporan + Baris Gagal beralasan',
  unggahMurid.status === 200 &&
  unggahMurid.text.includes('Laporan Impor Murid') &&
  unggahMurid.text.includes('Baris Gagal (1)') &&
  unggahMurid.text.includes('tidak lengkap') &&
  !!(await satu("SELECT id FROM murid WHERE nis = '9000010'")) &&
  !!(await satu("SELECT id FROM murid WHERE nis = '9000012'")));
const unggahMuridUlang = await postBerkas('/admin/import',
  new File([csvMurid], 'murid.csv', { type: 'text/csv' }), { csv: '' });
check('unggah murid ulang idempoten: tidak menggandakan',
  unggahMuridUlang.status === 200 &&
  (await hitung("SELECT COUNT(*) n FROM murid WHERE nis IN ('9000010','9000012')")) === 2);
check('unggah berkas murid 403 untuk guru',
  (await postBerkas('/admin/import',
    new File(['9000013,X,VII-9,L'], 'murid.csv'), {}, 'token-guru-uji')).status === 403);

// API murid: multipart unggah berkas + JSON lama tetap jalan.
const apiUnggah = await postBerkas('/api/murid/import',
  new File(['9000020,Murid API,VII-9,L'], 'api-murid.csv', { type: 'text/csv' }));
check('API impor murid unggah berkas multipart berhasil',
  apiUnggah.status === 200 && apiUnggah.text.includes('"ok":true') &&
  !!(await satu("SELECT id FROM murid WHERE nis = '9000020'")));
const apiJson = await app.handle(new Request('http://localhost/api/murid/import', {
  method: 'POST',
  headers: { Cookie: 'sesi=token-admin-uji', 'Content-Type': 'application/json' },
  body: JSON.stringify({ csv: '9000021,Murid JSON,VII-9,P' }),
}));
check('API impor murid JSON lama tetap jalan',
  apiJson.status === 200 && !!(await satu("SELECT id FROM murid WHERE nis = '9000021'")));

// ---------- 5c) Ubah/hapus jadwal piket per baris (1.7.2) ----------
// Keadaan: Budi Kamis (4), Gunanto Jumat (5) dari unggah ganti total.
const halamanAksi = await get('/admin/jadwal-piket');
check('tabel jadwal piket punya aksi ubah hari + hapus per baris',
  halamanAksi.text.includes('/ubah"') &&
  halamanAksi.text.includes('/hapus"') &&
  halamanAksi.text.includes('>Simpan</button>') &&
  halamanAksi.text.includes('>Hapus</button>') &&
  halamanAksi.text.includes('Hapus jadwal piket'));
const idJadwal = async (guruId: number) =>
  Number((await satu('SELECT id FROM jadwal_piket WHERE guru_id = ?', [guruId]))?.id);
const hariGuru = async (guruId: number) =>
  Number((await satu('SELECT hari FROM jadwal_piket WHERE guru_id = ?', [guruId]))?.hari);
const idGunanto = await idJadwal(guru1);
const idBudi = await idJadwal(guru2);
const ubahGunanto = await post(`/admin/jadwal-piket/${idGunanto}/ubah`, { hari: '1' });
check('ubah hari piket berhasil: Jumat -> Senin, tetap satu baris',
  ubahGunanto.status === 302 &&
  decodeURIComponent(ubahGunanto.headers.get('location') || '')
    .includes('diubah dari Jumat menjadi Senin') &&
  (await hariGuru(guru1)) === 1 &&
  (await hitung('SELECT COUNT(*) n FROM jadwal_piket')) === 2);
// Tukar hari dua guru berurutan: Budi Kamis -> Senin, Gunanto Senin -> Kamis.
const tukar1 = await post(`/admin/jadwal-piket/${idBudi}/ubah`, { hari: '1' });
const tukar2 = await post(`/admin/jadwal-piket/${idGunanto}/ubah`, { hari: '4' });
check('tukar hari dua guru berurutan tanpa bentrok',
  tukar1.status === 302 && tukar2.status === 302 &&
  (await hariGuru(guru2)) === 1 && (await hariGuru(guru1)) === 4 &&
  (await hitung('SELECT COUNT(*) n FROM jadwal_piket')) === 2);
const ubahSama = await post(`/admin/jadwal-piket/${idBudi}/ubah`, { hari: '1' });
check('ubah ke hari yang sama: pesan tidak ada perubahan',
  decodeURIComponent(ubahSama.headers.get('location') || '')
    .includes('tidak ada perubahan') && (await hariGuru(guru2)) === 1);
// Batas 20/hari tujuan: isi Selasa 20 guru, pindah ke Selasa ditolak.
for (const nip of guruTambahan.slice(0, 20)) {
  await conn.query(
    'INSERT INTO jadwal_piket (hari, guru_id) SELECT 2, id FROM users WHERE username = ?',
    [nip],
  );
}
const ubahPenuh = await post(`/admin/jadwal-piket/${idBudi}/ubah`, { hari: '2' });
check('ubah ke hari penuh (20) ditolak beralasan, jadwal tidak berubah',
  decodeURIComponent(ubahPenuh.headers.get('location') || '')
    .includes('batas maksimal per hari') && (await hariGuru(guru2)) === 1);
await conn.query('DELETE FROM jadwal_piket WHERE hari = 2');
const ubahHariInvalid = await post(`/admin/jadwal-piket/${idBudi}/ubah`, { hari: '7' });
check('ubah hari Minggu ditolak (Senin-Sabtu)',
  decodeURIComponent(ubahHariInvalid.headers.get('location') || '')
    .includes('Senin–Sabtu') && (await hariGuru(guru2)) === 1);
// Hapus: jadwal hilang, pengguna tetap, bisa ditambah lagi hari lain.
const hapusBudi = await post(`/admin/jadwal-piket/${idBudi}/hapus`, {});
check('hapus jadwal piket berhasil, pengguna tetap ada',
  hapusBudi.status === 302 &&
  decodeURIComponent(hapusBudi.headers.get('location') || '').includes('dihapus') &&
  (await hitung(`SELECT COUNT(*) n FROM jadwal_piket WHERE guru_id = ${guru2}`)) === 0 &&
  (await hitung(`SELECT COUNT(*) n FROM users WHERE id = ${guru2}`)) === 1);
const tambahLagi = await post('/admin/piket', { hari: '3', guru_id: String(guru2) });
check('guru yang jadwalnya dihapus bisa ditambah lagi hari lain',
  tambahLagi.status === 302 &&
  (formPiket.headers.get('location') || '').startsWith('/admin/jadwal-piket') &&
  decodeURIComponent(tambahLagi.headers.get('location') || '').includes('terjadwal piket hari Rabu') &&
  (await hariGuru(guru2)) === 3);
check('ubah + hapus jadwal piket 403 untuk guru non-admin',
  (await post(`/admin/jadwal-piket/${idGunanto}/ubah`, { hari: '6' }, 'token-guru-uji')).status === 403 &&
  (await post(`/admin/jadwal-piket/${idGunanto}/hapus`, {}, 'token-guru-uji')).status === 403 &&
  (await hariGuru(guru1)) === 4);
check('log ubah + hapus jadwal piket tercatat sebelum/sesudah',
  (await hitung("SELECT COUNT(*) n FROM log_aktivitas WHERE aksi = 'ubah_jadwal_piket'")) >= 3 &&
  (await hitung("SELECT COUNT(*) n FROM log_aktivitas WHERE aksi = 'hapus_jadwal_piket'")) === 1);

// ---------- 6) Log aktivitas ----------
check('log aktivitas impor piket tercatat',
  (await hitung("SELECT COUNT(*) n FROM log_aktivitas WHERE aksi = 'impor_piket'")) >= 3);

await conn.end();
const { pool } = await import('../src/db');
await pool.end();
console.log(`\nverify-impor-piket: ${lolos} lolos, ${gagal} gagal`);
process.exit(gagal ? 1 : 0);
