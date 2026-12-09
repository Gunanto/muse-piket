// Impor CSV murid dari baris perintah: bun run scripts/import-murid.ts berkas.csv
// Format: nis,nama,kelas[,jenis_kelamin] — satu murid per baris, baris pertama boleh header.
import { readFileSync } from 'node:fs';
import { pool, q, q1 } from '../src/db';

const file = process.argv[2];
if (!file) {
  console.error('pakai: bun run scripts/import-murid.ts berkas.csv');
  process.exit(1);
}
const lines = readFileSync(file, 'utf8').split(/\r?\n/).filter((l) => l.trim());
let ok = 0;
let skip = 0;
for (const line of lines) {
  const [nis, nama, kelasNama, jk] = line.split(',').map((s) => s.trim());
  if (!nis || !nama || !kelasNama || nis.toLowerCase() === 'nis') {
    skip++;
    continue;
  }
  let k: any = await q1('SELECT id FROM kelas WHERE nama = ?', [kelasNama]);
  if (!k) {
    const r: any = await q('INSERT INTO kelas (nama) VALUES (?)', [kelasNama]);
    k = { id: Number(r.insertId) };
  }
  await q(
    'INSERT INTO murid (nis, nama, kelas_id, jenis_kelamin) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE nama = VALUES(nama), kelas_id = VALUES(kelas_id)',
    [nis, nama, k.id, jk === 'P' ? 'P' : 'L'],
  );
  ok++;
}
console.log(`impor selesai: ${ok} murid, ${skip} baris dilewati`);
await pool.end();
