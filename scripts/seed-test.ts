import { pool, q, q1, hariIni } from '../src/db';
import { hashPassword } from '../src/auth';
import { newQrToken, tokenHash } from '../src/qr';

// DATA UJI SAJA — nama dan NIS fiktif, bukan data murid asli.
async function user(username: string, nama: string, peran: string, pw: string) {
  const ex = await q1<{ id: number }>('SELECT id FROM users WHERE username = ?', [username]);
  if (ex) return ex.id;
  const r: any = await q(
    'INSERT INTO users (username, password_hash, nama, peran, harus_ganti_sandi) VALUES (?, ?, ?, ?, ?)',
    [username, await hashPassword(pw), nama, peran, peran === 'MURID' ? 1 : 0],
  );
  return Number(r.insertId);
}

const guruId = await user('guru-uji', 'Guru Uji', 'GURU', 'guru123');
const piketId = await user('piket-uji', 'Guru Piket Uji', 'GURU', 'piket123');
const adminId = await user('admin', 'Administrator', 'ADMIN', 'admin123');

let kelas: any = await q1('SELECT id FROM kelas WHERE nama = ?', ['VII-6']);
if (!kelas) {
  const r: any = await q('INSERT INTO kelas (nama, tahun_ajaran, wali_kelas_id) VALUES (?, ?, ?)', [
    'VII-6',
    '2026/2027',
    guruId,
  ]);
  kelas = { id: Number(r.insertId) };
}
const kelasId = kelas.id;

const namaUji = ['Uji Satu', 'Uji Dua', 'Uji Tiga', 'Uji Empat', 'Uji Lima'];
for (let i = 0; i < namaUji.length; i++) {
  const nis = `900000${i + 1}`;
  const muridUser = await user(nis, namaUji[i], 'MURID', nis);
  let m: any = await q1('SELECT id FROM murid WHERE nis = ?', [nis]);
  if (!m) {
    const r: any = await q(
      'INSERT INTO murid (nis, nama, kelas_id, jenis_kelamin, user_id) VALUES (?, ?, ?, ?, ?)',
      [nis, namaUji[i], kelasId, i % 2 === 0 ? 'L' : 'P', muridUser],
    );
    m = { id: Number(r.insertId) };
  }
  const kartu = await q1('SELECT id FROM kartu_qr WHERE murid_id = ? AND status = ?', [m.id, 'AKTIF']);
  if (!kartu) {
    const token = newQrToken();
    await q(
      'INSERT INTO kartu_qr (murid_id, token_hash, status, diterbitkan_oleh) VALUES (?, ?, ?, ?)',
      [m.id, tokenHash(token), 'AKTIF', adminId],
    );
    // Token mentah sengaja TIDAK dicetak: token hanya ada di kartu.
  }
}

const ortuId = await user('ortu-uji', 'Ortu Uji Satu', 'ORTU', 'ortu123');
const m1: any = await q1('SELECT id FROM murid WHERE nis = ?', ['9000001']);
await q('INSERT IGNORE INTO ortu_murid (ortu_user_id, murid_id, hubungan) VALUES (?, ?, ?)', [
  ortuId,
  m1.id,
  'Ayah',
]);

const j = await q1('SELECT id FROM jadwal WHERE kelas_id = ? AND mapel = ?', [kelasId, 'Matematika']);
if (!j) {
  await q(
    'INSERT INTO jadwal (kelas_id, guru_id, mapel, hari, jam_mulai, jam_selesai) VALUES (?, ?, ?, ?, ?, ?)',
    [kelasId, guruId, 'Matematika', 3, '09:30:00', '10:50:00'],
  );
}
// Piket diatur per hari: piket-uji bertugas pada hari-dalam-minggu hari ini.
await q('DELETE FROM jadwal_piket WHERE guru_id = ?', [piketId]);
await q('INSERT INTO jadwal_piket (hari, guru_id) VALUES (?, ?)', [hariIni(), piketId]);

console.log('seed uji selesai. Login: admin/admin123, guru-uji/guru123, piket-uji/piket123, 9000001/9000001, ortu-uji/ortu123');
await pool.end();
