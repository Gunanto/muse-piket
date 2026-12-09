import { pool, q1 } from '../src/db';

// Seeder kelas semester Genap 2026/2027.
//   7-1 s.d. 7-8, 8-1 s.d. 8-8, 9-1 s.d. 9-8  (total 24 kelas)
//   Semester: Genap 2026/2027
//   Periode:  2027-01-01 s.d. 2027-06-30
//   Tahun ajaran: 2026/2027
// Idempotent: kelas dengan (nama, semester) yang sama dilewati,
// jadi aman dijalankan ulang. wali_kelas_id dibiarkan NULL —
// wali kelas ditetapkan lewat halaman admin, bukan di seeder ini.
//
// Jalankan:  bun run seed:kelas
// (butuh migrasi 002 dulu: bun run migrate)

const TAHUN_AJARAN = '2026/2027';
const SEMESTER = 'Genap 2026/2027';
const PERIODE_MULAI = '2027-01-01';
const PERIODE_SELESAI = '2027-06-30';

const namaKelas: string[] = [];
for (const tingkat of [7, 8, 9]) {
  for (let i = 1; i <= 8; i++) namaKelas.push(`${tingkat}-${i}`);
}

let dibuat = 0;
let dilewati = 0;

for (const nama of namaKelas) {
  const ada = await q1<{ id: number }>(
    'SELECT id FROM kelas WHERE nama = ? AND semester = ?',
    [nama, SEMESTER],
  );
  if (ada) {
    dilewati++;
    console.log(`lewati: ${nama} (${SEMESTER}) sudah ada`);
    continue;
  }
  await pool.query(
    'INSERT INTO kelas (nama, tahun_ajaran, semester, periode_mulai, periode_selesai) VALUES (?, ?, ?, ?, ?)',
    [nama, TAHUN_AJARAN, SEMESTER, PERIODE_MULAI, PERIODE_SELESAI],
  );
  dibuat++;
  console.log(`dibuat: ${nama} (${SEMESTER}, ${PERIODE_MULAI} s.d. ${PERIODE_SELESAI})`);
}

console.log(`\nseed kelas selesai: ${dibuat} dibuat, ${dilewati} dilewati, total ${namaKelas.length} kelas (${SEMESTER}).`);
await pool.end();
