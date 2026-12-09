import { pool, q, q1 } from '../src/db';
import { hashPassword } from '../src/auth';

// Seed awal: hanya admin + pengaturan default. Data murid lewat impor CSV.
const existing = await q1('SELECT id FROM users WHERE username = ?', ['admin']);
if (!existing) {
  const hash = await hashPassword('admin123');
  await q(
    "INSERT INTO users (username, password_hash, nama, peran, harus_ganti_sandi) VALUES ('admin', ?, 'Administrator', 'ADMIN', 1)",
    [hash],
  );
  console.log('admin dibuat: admin / admin123 (wajib ganti sandi saat login pertama)');
} else {
  console.log('admin sudah ada, dilewati');
}
await pool.end();
