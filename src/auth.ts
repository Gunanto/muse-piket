import { createHash, randomBytes } from 'node:crypto';
import { q, q1, hariDariTanggal, type Row } from './db';

export interface User extends Row {
  id: number;
  username: string;
  password_hash: string;
  nama: string;
  peran: 'ADMIN' | 'GURU' | 'MURID' | 'ORTU';
  aktif: number;
  harus_ganti_sandi: number;
  gezylogin_sub?: string | null;
  jenis_kelamin?: 'L' | 'P' | null;
  // 1 = guru hanya-lihat (pengawas/kepala sekolah murni, 1.17.5).
  hanya_lihat?: number;
  // Salinan foto profil pusat (1.19.0, tabel foto_pengguna):
  // foto_ada = id pengguna bila salinan ada, foto_pusat_pada =
  // penanda versi pusatnya. Diisi userFromToken; baris users
  // biasa tidak membawanya (header tampil inisial).
  foto_ada?: number | null;
  foto_pusat_pada?: string | null;
}

/** Guru hanya-lihat: pengawas/kepala sekolah murni (1.17.5). */
export function isHanyaLihat(user: User | null | undefined): boolean {
  return !!user && user.peran === 'GURU' && Number(user.hanya_lihat ?? 0) === 1;
}

export const PESAN_HANYA_LIHAT =
  'Akun Anda hanya lihat (pengawas/kepala sekolah): Anda boleh melihat semua kelas, ' +
  'tetapi tidak bisa mengubah data. Absensi, koreksi, dan pencatatan dilakukan guru piket bertugas atau admin.';

/**
 * Gerbang mutasi akun hanya-lihat (1.17.5): semua permintaan
 * non-GET ditolak, kecuali keluar dan ganti kata sandi sendiri
 * (masuk/login tidak punya sesi pengguna). Menandai notifikasi
 * lonceng sendiri sudah dibaca juga boleh (1.18.0) — itu data
 * pribadi akunnya, bukan data sekolah. GET /wa/hubungi ikut
 * ditolak karena endpoint itu mencatat "sudah dihubungi" sebelum
 * mengalihkan ke wa.me — itu mutasi walau metodenya GET.
 */
export function mutasiDitolakHanyaLihat(method: string, path: string): boolean {
  if (path === '/wa/hubungi') return true;
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return false;
  if (path.startsWith('/api/notifikasi/')) return false;
  const boleh = ['/api/auth/logout', '/ganti-sandi', '/login', '/api/auth/login'];
  return !boleh.includes(path);
}

export async function hashPassword(pw: string): Promise<string> {
  return Bun.password.hash(pw, { algorithm: 'argon2id' });
}

export async function verifyPassword(pw: string, hash: string): Promise<boolean> {
  return Bun.password.verify(pw, hash);
}

export function newSessionToken(): string {
  return randomBytes(32).toString('hex');
}

export function sha256(s: string): string {
  return createHash('sha256').update(s).digest('hex');
}

export async function createSession(userId: number): Promise<string> {
  const token = newSessionToken();
  const exp = new Date(Date.now() + 7 * 24 * 3600 * 1000);
  await q('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)', [
    sha256(token),
    userId,
    exp,
  ]);
  return token;
}

export async function userFromToken(token: string | undefined | null): Promise<User | null> {
  if (!token) return null;
  const row = await q1<{ user_id: number }>(
    'SELECT user_id FROM sessions WHERE token_hash = ? AND expires_at > NOW()',
    [sha256(token)],
  );
  if (!row) return null;
  const user = await q1<User>(
    `SELECT u.*, f.user_id AS foto_ada, f.pusat_pada AS foto_pusat_pada
     FROM users u LEFT JOIN foto_pengguna f ON f.user_id = u.id
     WHERE u.id = ? AND u.aktif = 1`,
    [row.user_id],
  );
  return user;
}

export async function destroySession(token: string): Promise<void> {
  await q('DELETE FROM sessions WHERE token_hash = ?', [sha256(token)]);
}

export async function logAktivitas(
  userId: number | null,
  aksi: string,
  entitas: string | null,
  entitasId: number | null,
  sebelum: unknown = null,
  sesudah: unknown = null,
): Promise<void> {
  try {
    await q(
      'INSERT INTO log_aktivitas (user_id, aksi, entitas, entitas_id, sebelum, sesudah) VALUES (?, ?, ?, ?, ?, ?)',
      [
        userId,
        aksi,
        entitas,
        entitasId,
        sebelum ? JSON.stringify(sebelum) : null,
        sesudah ? JSON.stringify(sesudah) : null,
      ],
    );
  } catch {
    // Log tidak boleh menggagalkan aksi utama.
  }
}

/**
 * Apakah guru ini piket pada tanggal itu (admin selalu cadangan)?
 * Piket diatur per HARI (Senin–Sabtu); tanggal hanya dipakai untuk
 * menghitung hari-dalam-minggunya. Satu hari boleh diisi banyak guru
 * piket; satu guru hanya satu hari piket per minggu.
 */
export async function isPiketOnDuty(user: User, tanggal: string): Promise<boolean> {
  if (user.peran === 'ADMIN') return true;
  if (user.peran !== 'GURU') return false;
  // Guru hanya-lihat tidak pernah piket bertugas (1.17.5), walau
  // namanya kebetulan ada di jadwal piket: koreksi manual, izin
  // pulang, dan WA ortu bukan wewenangnya. Cakupan LIHAT-nya
  // dilebarkan terpisah di titik-titik tampilannya.
  if (isHanyaLihat(user)) return false;
  const hari = hariDariTanggal(tanggal);
  const row = await q1('SELECT id FROM jadwal_piket WHERE hari = ? AND guru_id = ?', [
    hari,
    user.id,
  ]);
  return !!row;
}
