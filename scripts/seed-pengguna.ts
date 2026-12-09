import { existsSync, readFileSync } from 'node:fs';
import { pool, q, q1 } from '../src/db';
import { hashPassword } from '../src/auth';

// Seeder pengguna dari berkas CSV — kata sandi TIDAK PERNAH ditulis
// di repo ini, baik polos maupun hash, supaya daftar akun awal tidak
// bocor lewat riwayat git. Berkas CSV-nya dibuat di server dari sumber
// yang dipegang admin (mis. Excel), dijalankan seedernya, lalu dihapus.
//
//   bun run seed:pengguna [berkas.csv]      # default: data/pengguna.csv
//
// Format CSV (satu pengguna per baris, baris pertama boleh header):
//   username,nama,password,peran
//   199208172025211253,AGUS MAHARDIKA,********,GURU
// - username unik (mis. NIP untuk guru). Peran: ADMIN/GURU/MURID/ORTU
//   (kosong = GURU). Kata sandi minimal 6 karakter, tanpa koma.
// - Akun yang sudah ada DILEWATI SELURUHNYA (sandi tidak ditimpa),
//   supaya menjalankan ulang seeder tidak mereset sandi pengguna
//   yang sudah menggantinya. Akun baru dibuat dengan
//   harus_ganti_sandi = 1, jadi wajib ganti sandi saat login pertama.
// - Setelah selesai: hapus berkas CSV dari server.

const PERAN = ['ADMIN', 'GURU', 'MURID', 'ORTU'] as const;

const file = process.argv[2] || 'data/pengguna.csv';
if (!existsSync(file)) {
  console.error(`berkas tidak ditemukan: ${file}`);
  console.error('pakai: bun run seed:pengguna [berkas.csv]');
  console.error('format: username,nama,password,peran  (lihat data/pengguna.csv.example)');
  process.exit(1);
}

const lines = readFileSync(file, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/);
let dibuat = 0;
let dilewati = 0;
const galat: string[] = [];
const diFile = new Set<string>();

for (let i = 0; i < lines.length; i++) {
  const line = lines[i].trim();
  if (!line) continue;
  const [username, nama, password, peranRaw] = line.split(',').map((s) => (s || '').trim());
  if (username.toLowerCase() === 'username') continue; // header
  const peran = (peranRaw || 'GURU').toUpperCase();
  if (!username || !nama || !password) {
    galat.push(`Baris ${i + 1}: username, nama, dan password wajib diisi`);
    continue;
  }
  if (password.length < 6) {
    galat.push(`Baris ${i + 1} (${username}): kata sandi minimal 6 karakter`);
    continue;
  }
  if (!PERAN.includes(peran as (typeof PERAN)[number])) {
    galat.push(`Baris ${i + 1} (${username}): peran harus ADMIN/GURU/MURID/ORTU`);
    continue;
  }
  if (diFile.has(username)) {
    galat.push(`Baris ${i + 1} (${username}): username ganda di berkas ini`);
    continue;
  }
  diFile.add(username);

  const ada = await q1<{ id: number }>('SELECT id FROM users WHERE username = ?', [username]);
  if (ada) {
    dilewati++;
    console.log(`lewati: ${username} (${nama}) sudah ada, sandi tidak diubah`);
    continue;
  }
  const hash = await hashPassword(password);
  await q(
    'INSERT INTO users (username, password_hash, nama, peran, harus_ganti_sandi) VALUES (?, ?, ?, ?, 1)',
    [username, hash, nama, peran],
  );
  dibuat++;
  console.log(`dibuat: ${username} (${nama}, ${peran})`);
}

console.log(`\nseed pengguna selesai: ${dibuat} dibuat, ${dilewati} dilewati, ${galat.length} galat.`);
if (galat.length > 0) {
  for (const g of galat) console.error('GALAT: ' + g);
  console.error('HAPUS berkas CSV dari server bila sudah tidak diperlukan.');
  await pool.end();
  process.exit(1);
}
console.log('HAPUS berkas CSV dari server bila sudah tidak diperlukan.');
await pool.end();
