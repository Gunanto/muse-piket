// Impor CSV murid dari baris perintah: bun run scripts/import-murid.ts berkas.csv
// Format: nis,nama,kelas[,jenis_kelamin] — satu murid per baris, baris pertama boleh header.
// Logika + laporan sama dengan impor web Admin -> Pengguna (src/impor-murid.ts).
import { readFileSync } from 'node:fs';
import { pool } from '../src/db';
import { imporMurid } from '../src/impor-murid';

const file = process.argv[2];
if (!file) {
  console.error('pakai: bun run scripts/import-murid.ts berkas.csv');
  process.exit(1);
}
const csv = readFileSync(file, 'utf8');
const laporan = await imporMurid(csv);
console.log(
  `impor selesai: ${laporan.dibuat} dibuat, ${laporan.diperbarui} diperbarui, ` +
  `${laporan.dilewati} dilewati, ${laporan.gagal} gagal`,
);
for (const e of laporan.errors) {
  console.log(`  Baris Gagal ${e.baris}: ${e.isi} — ${e.alasan}`);
}
for (const c of laporan.catatan) console.log(`  Catatan: ${c}`);
await pool.end();
process.exit(laporan.gagal ? 1 : 0);
