// SSO GezyLogin (1.1.0) — logika murni, tanpa akses database, supaya
// bisa diuji unit di tests/sso.test.ts.
//
// Alur: OAuth2 authorization code + PKCE S256 + state sekali pakai,
// server-side. muse-piket adalah klien publik (tanpa client_secret);
// identitas dibuktikan redirect_uri terdaftar + code_verifier.
// Token GezyLogin dibuang sesudah userinfo diambil — sesi muse-piket
// tetap sesi lokal biasa (tabel sessions).
//
// Pemetaan akun TIDAK memakai JIT: tidak ada akun lokal yang dibuat
// otomatis dari login SSO. Lihat decideSsoLink().

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { penandaFotoDariBaris, type PenandaFoto } from './foto';

export type PeranLokal = 'ADMIN' | 'GURU' | 'MURID' | 'ORTU';

export interface SsoConfig {
  baseUrl: string;
  clientId: string;
  redirectUri: string;
}

export function ssoConfig(env: Record<string, string | undefined> = process.env): SsoConfig {
  return {
    baseUrl: (env.GEZYLOGIN_BASE_URL || 'https://sso.pakgun.web.id').replace(/\/+$/, ''),
    clientId: env.GEZYLOGIN_CLIENT_ID || 'muse-piket',
    redirectUri: env.GEZYLOGIN_REDIRECT_URI || 'https://piket.pakgun.web.id/auth/callback',
  };
}

/** Identitas dari GET /oauth/userinfo GezyLogin. */
export interface GezyLoginUser {
  sub: string;
  username: string;
  name: string;
  roles: string[];
  /**
   * Penanda foto profil pusat (1.19.0) dari klaim userinfo:
   * 'picture' standar OIDC dan/atau has_photo + photo_updated_at.
   * null = pusat belum mengirim klaim foto; salinan lokal tidak
   * disentuh login ini (sinkronisasi Directory yang menyegarkan).
   */
  foto: PenandaFoto | null;
}

/** Peran lokal yang setara dengan peran-peran GezyLogin seseorang. */
export function peranLokalDariRoles(roles: string[]): PeranLokal[] {
  const hasil = new Set<PeranLokal>();
  for (const r of roles) {
    if (r === 'admin' || r === 'superadmin') hasil.add('ADMIN');
    else if (r === 'guru') hasil.add('GURU');
    // Pengawas/kepala sekolah murni masuk sebagai guru HANYA
    // LIHAT (1.17.5, keputusan Pak Gun 23 Des 2026): sebelumnya
    // tidak memetakan ke peran lokal mana pun, jadi login SSO-nya
    // masuk antrean Tautan SSO yang tidak bisa ditautkan admin
    // (tidak ada kandidat peran yang cocok). Pembatasan
    // hanya-lihatnya di hanyaLihatDariRoles() di bawah.
    else if (r === 'pengawas' || r === 'kepala_sekolah') hasil.add('GURU');
    else if (r === 'murid') hasil.add('MURID');
    else if (r === 'ortu') hasil.add('ORTU');
    // Peran lain tidak memberi peran lokal apa pun. app_admin pun
    // tidak: sejak GezyLogin 1.46.0 pusat mengirim "admin" efektif
    // untuk app_admin yang berlingkup aplikasi ini, jadi admin
    // titipan itu tiba di sini sebagai admin biasa.
  }
  return [...hasil];
}

/**
 * Akun hanya-lihat (1.17.5, keputusan Pak Gun 23 Des 2026):
 * pengawas/kepala sekolah MURNI — punya peran pengawas dan/atau
 * kepala_sekolah, tetapi TIDAK punya guru/admin/superadmin/
 * app_admin — masuk sebagai guru yang hanya boleh melihat semua
 * kelas; mutasi apa pun ditolak server. Guru yang merangkap
 * pengawas/kepala sekolah tetap guru penuh.
 */
export function hanyaLihatDariRoles(roles: string[]): boolean {
  const pengawas = roles.includes('pengawas') || roles.includes('kepala_sekolah');
  const penuh = roles.some((r) =>
    r === 'guru' || r === 'admin' || r === 'superadmin' || r === 'app_admin');
  return pengawas && !penuh;
}

export function peranCocok(peranLokal: string, roles: string[]): boolean {
  return peranLokalDariRoles(roles).includes(peranLokal as PeranLokal);
}

/**
 * Penyelarasan peran pengguna yang SUDAH tertaut (1.14.0): peran
 * lokal mengikuti peran efektif pusat untuk aplikasi ini — guru yang
 * ditempatkan superadmin sebagai app_admin berlingkup GezyPiket
 * naik ADMIN saat login SSO, dan turun lagi ke GURU sesudah
 * lingkupnya dicabut. Mengembalikan peran baru bila harus berubah,
 * null bila tetap. Hanya transisi ADMIN<->GURU; peran lain dan
 * akun belum tertaut tidak disentuh (keputusan tautan di bawah).
 */
export function peranSelarasTertaut(peranLokal: string, roles: string[]): PeranLokal | null {
  const adminPusat = roles.includes('admin') || roles.includes('superadmin');
  if (peranLokal === 'GURU' && adminPusat) return 'ADMIN';
  // Turun ADMIN->GURU juga bila yang tersisa hanya pengawas/kepala
  // sekolah murni (1.17.5): ia lanjut sebagai guru hanya-lihat,
  // bukan mempertahankan ADMIN lokalnya.
  if (peranLokal === 'ADMIN' && !adminPusat &&
    (roles.includes('guru') || roles.includes('pengawas') || roles.includes('kepala_sekolah'))) {
    return 'GURU';
  }
  return null;
}

export interface PenggunaLokalSso {
  id: number;
  username: string;
  peran: string;
  aktif: number;
  gezylogin_sub?: string | null;
  hanya_lihat?: number;
}

export type KeputusanSso =
  | { jenis: 'masuk-tertaut'; user: PenggunaLokalSso }
  | { jenis: 'tautkan'; user: PenggunaLokalSso }
  | { jenis: 'konflik'; user: PenggunaLokalSso; alasan: string }
  | { jenis: 'nonaktif'; user: PenggunaLokalSso }
  | { jenis: 'pending' };

/**
 * Keputusan pemetaan akun saat callback SSO:
 * 1. sub sudah tertaut -> masuk sebagai pengguna lokal itu (cek aktif).
 * 2. username GezyLogin sama persis dengan username lokal DAN peran
 *    cocok -> tautkan sub, lalu masuk.
 * 3. username cocok tapi peran tidak cocok (atau pengguna lokal itu
 *    sudah tertaut ke sub lain) -> konflik, tanpa sesi, tanpa tautan.
 * 4. tidak dikenal -> pending; admin menautkan manual dari halaman
 *    Admin > Tautan SSO. Tidak ada pembuatan akun otomatis.
 */
export function decideSsoLink(input: {
  sub: string;
  roles: string[];
  linkedUser: PenggunaLokalSso | null;
  usernameUser: PenggunaLokalSso | null;
}): KeputusanSso {
  const { sub, roles, linkedUser, usernameUser } = input;
  if (linkedUser) {
    if (!linkedUser.aktif) return { jenis: 'nonaktif', user: linkedUser };
    return { jenis: 'masuk-tertaut', user: linkedUser };
  }
  if (usernameUser) {
    if (!usernameUser.aktif) return { jenis: 'nonaktif', user: usernameUser };
    if (usernameUser.gezylogin_sub && usernameUser.gezylogin_sub !== sub) {
      return {
        jenis: 'konflik',
        user: usernameUser,
        alasan: 'Pengguna lokal dengan username itu sudah tertaut ke akun GezyLogin lain.',
      };
    }
    if (!peranCocok(usernameUser.peran, roles)) {
      return {
        jenis: 'konflik',
        user: usernameUser,
        alasan: `Peran GezyLogin (${roles.join(', ') || 'tidak ada'}) tidak cocok dengan peran GezyPiket (${usernameUser.peran}) untuk username yang sama.`,
      };
    }
    return { jenis: 'tautkan', user: usernameUser };
  }
  return { jenis: 'pending' };
}

// ---------- PKCE & state ----------

function base64url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function newSsoState(): string {
  return base64url(randomBytes(32));
}

export function newCodeVerifier(): string {
  return base64url(randomBytes(32));
}

export function pkceChallenge(verifier: string): string {
  return base64url(createHash('sha256').update(verifier).digest());
}

export function stateCocok(dariCookie: string | undefined | null, dariQuery: string | undefined | null): boolean {
  if (!dariCookie || !dariQuery) return false;
  const a = Buffer.from(dariCookie);
  const b = Buffer.from(dariQuery);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function authorizeUrl(cfg: SsoConfig, state: string, codeChallenge: string): string {
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: cfg.clientId,
    redirect_uri: cfg.redirectUri,
    scope: 'openid',
    state,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
  });
  return `${cfg.baseUrl}/oauth/authorize?${q.toString()}`;
}

/** Validasi bentuk respons userinfo; null bila tidak lengkap. */
export function parseUserinfo(data: unknown): GezyLoginUser | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, unknown>;
  const sub = d.sub === undefined || d.sub === null ? '' : String(d.sub);
  const username = typeof d.username === 'string' ? d.username : '';
  if (!sub || !username) return null;
  return {
    sub,
    username,
    name: typeof d.name === 'string' ? d.name : username,
    roles: Array.isArray(d.roles) ? d.roles.map(String) : [],
    foto: penandaFotoDariBaris(d),
  };
}
