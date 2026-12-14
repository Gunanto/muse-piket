// E2E sapaan Beranda + status piket (1.8.0) — DB uji.
// Jalankan: DB_NAME=muse_piket_sapaan_test bun run scripts/verify-sapaan.ts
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
for (const f of readdirSync(migDir).filter((x) => x.endsWith('.sql')).sort()) {
  await conn.query(readFileSync(`${migDir}/${f}`, 'utf8'));
}
for (const f of readdirSync(migDir).filter((x) => x.endsWith('.sql')).sort()) {
  await conn.query(readFileSync(`${migDir}/${f}`, 'utf8'));
}
const [kolom]: any = await conn.query(
  "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'users' AND COLUMN_NAME = 'jenis_kelamin'",
  [DB_NAME],
);
check('migrasi 001-009 jalan dua kali (idempotent), users.jenis_kelamin ada', kolom.length === 1);

const { hashPassword, sha256 } = await import('../src/auth');
const { wibDariDate } = await import('../src/absensi');
const { hariDariTanggal, namaHari } = await import('../src/db');
const hash = await hashPassword('sandi-uji-123');
async function buatUser(username: string, nama: string, peran: string, jk: string | null) {
  const [r]: any = await conn.query(
    'INSERT INTO users (username, password_hash, nama, peran, aktif, jenis_kelamin) VALUES (?, ?, ?, ?, 1, ?)',
    [username, hash, nama, peran, jk],
  );
  const id = Number(r.insertId);
  await conn.query(
    'INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, DATE_ADD(NOW(), INTERVAL 7 DAY))',
    [sha256(`token-${username}`), id],
  );
  return id;
}

// Hari ini zona Asia/Jakarta (bukan zona proses).
const wib = wibDariDate(new Date());
const hariIni = hariDariTanggal(wib.tanggal); // 1=Senin..7=Minggu
const hariPiketHariIni = Math.min(hariIni, 6);
const hariLain = hariIni === 1 ? 2 : 1;

const guruPiketId = await buatUser('guru-piket', 'AGUS MAHARDIKA', 'GURU', 'L');
const guruTidakId = await buatUser('guru-tidak', 'Siti Guru', 'GURU', 'P');
const guruBelumId = await buatUser('guru-belum', 'Guru Belum', 'GURU', null);
const adminId = await buatUser('admin-uji', 'Administrator', 'ADMIN', null);
await buatUser('murid-uji', 'Murid Uji', 'MURID', 'P');
await conn.query('INSERT INTO jadwal_piket (hari, guru_id) VALUES (?, ?)', [hariPiketHariIni, guruPiketId]);
await conn.query('INSERT INTO jadwal_piket (hari, guru_id) VALUES (?, ?)', [hariLain, guruTidakId]);

const { app } = await import('../src/index');
async function beranda(username: string): Promise<string> {
  const r = await app.handle(new Request('http://localhost/', {
    headers: { Cookie: `sesi=token-${username}` },
  }));
  if (r.status !== 200) throw new Error(`Beranda ${username} status ${r.status}`);
  return r.text();
}

const salam = wib.menit < 660 ? 'Selamat pagi'
  : wib.menit < 900 ? 'Selamat siang'
  : wib.menit < 1080 ? 'Selamat sore' : 'Selamat malam';

const bPiket = await beranda('guru-piket');
check('guru L disapa Bpk. + nama apa adanya',
  bPiket.includes(`${salam}, Bpk. AGUS MAHARDIKA`));
if (hariIni <= 6) {
  check(`guru piket hari ini (${namaHari(hariIni)}) tampil status piket`,
    bPiket.includes(`Anda piket hari ini (${namaHari(hariIni)}).`));
} else {
  check('Minggu: guru jadwal Sabtu jujur tidak piket hari ini',
    bPiket.includes('Anda tidak piket hari ini. Jadwal piket Anda: Sabtu.'));
}
check('footer bawaan pusat + Versi 1.11.1',
  bPiket.includes('<div>© 2026 GezyTech App · Dikembangkan oleh PakGun</div><div>Versi 1.11.1</div>'));

const bTidak = await beranda('guru-tidak');
check('guru P disapa Ibu', bTidak.includes(`${salam}, Ibu Siti Guru`));
check('guru tidak piket: kalimat tidak piket + hari jadwalnya',
  bTidak.includes(`Anda tidak piket hari ini. Jadwal piket Anda: ${namaHari(hariLain)}.`));

const bBelum = await beranda('guru-belum');
check('jenis kelamin kosong: sapaan tanpa sebutan',
  bBelum.includes(`${salam}, Guru Belum`) && !bBelum.includes('Bpk. Guru Belum') && !bBelum.includes('Ibu Guru Belum'));
check('belum terjadwal: kalimat hubungi admin',
  bBelum.includes('Anda belum terjadwal piket — hubungi admin bila ini keliru.'));

const bAdmin = await beranda('admin-uji');
check('admin tanpa jadwal: sapaan biasa, tanpa kalimat status piket di kartu sapaan',
  bAdmin.includes(`${salam}, Administrator`) &&
  !bAdmin.includes('Anda tidak piket hari ini') &&
  !bAdmin.includes('belum terjadwal piket'));

const bMurid = await beranda('murid-uji');
check('murid tetap Halo tanpa status piket',
  bMurid.includes('Halo, Murid Uji') && !bMurid.includes('piket hari ini'));

await conn.end();
const { pool } = await import('../src/db');
await pool.end();
console.log(`\nverify-sapaan: ${lolos} lolos, ${gagal} gagal`);
process.exit(gagal ? 1 : 0);
