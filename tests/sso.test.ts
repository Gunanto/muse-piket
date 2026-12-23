import { describe, test, expect } from 'bun:test';
import {
  ssoConfig, authorizeUrl, pkceChallenge, newCodeVerifier, newSsoState,
  stateCocok, parseUserinfo, peranLokalDariRoles, peranCocok, decideSsoLink, peranSelarasTertaut,
  hanyaLihatDariRoles,
  type PenggunaLokalSso,
} from '../src/sso';

// Tes unit logika murni SSO GezyLogin (1.1.0) — tanpa database, tanpa
// jaringan. Alur HTTP penuh diuji terpisah dengan GezyLogin tiruan.

const lokal = (sebagian: Partial<PenggunaLokalSso>): PenggunaLokalSso => ({
  id: 1, username: 'guru-uji', peran: 'GURU', aktif: 1, gezylogin_sub: null,
  ...sebagian,
});

describe('pemetaan peran GezyLogin -> muse-piket', () => {
  test('admin dan superadmin menjadi ADMIN', () => {
    expect(peranLokalDariRoles(['admin'])).toEqual(['ADMIN']);
    expect(peranLokalDariRoles(['superadmin', 'guru'])).toEqual(['ADMIN', 'GURU']);
  });
  test('guru/murid/ortu apa adanya, peran asing diabaikan', () => {
    expect(peranLokalDariRoles(['guru'])).toEqual(['GURU']);
    expect(peranLokalDariRoles(['murid'])).toEqual(['MURID']);
    expect(peranLokalDariRoles(['ortu'])).toEqual(['ORTU']);
    expect(peranLokalDariRoles(['app_admin'])).toEqual([]);
    expect(peranLokalDariRoles([])).toEqual([]);
  });
  test('pengawas/kepala sekolah murni menjadi GURU hanya-lihat (1.17.5)', () => {
    expect(peranLokalDariRoles(['pengawas'])).toEqual(['GURU']);
    expect(peranLokalDariRoles(['kepala_sekolah'])).toEqual(['GURU']);
    expect(peranLokalDariRoles(['pengawas', 'kepala_sekolah'])).toEqual(['GURU']);
    expect(hanyaLihatDariRoles(['pengawas'])).toBe(true);
    expect(hanyaLihatDariRoles(['kepala_sekolah'])).toBe(true);
    expect(hanyaLihatDariRoles(['pengawas', 'kepala_sekolah'])).toBe(true);
    // Merangkap guru/admin/app_admin = penuh, bukan hanya-lihat.
    expect(hanyaLihatDariRoles(['pengawas', 'guru'])).toBe(false);
    expect(hanyaLihatDariRoles(['kepala_sekolah', 'guru'])).toBe(false);
    expect(hanyaLihatDariRoles(['pengawas', 'admin'])).toBe(false);
    expect(hanyaLihatDariRoles(['pengawas', 'app_admin'])).toBe(false);
    expect(hanyaLihatDariRoles(['guru'])).toBe(false);
    expect(hanyaLihatDariRoles([])).toBe(false);
  });
  test('peranCocok memeriksa peran lokal ada di hasil pemetaan', () => {
    expect(peranCocok('ADMIN', ['superadmin'])).toBe(true);
    expect(peranCocok('GURU', ['guru', 'murid'])).toBe(true);
    expect(peranCocok('ADMIN', ['guru'])).toBe(false);
    expect(peranCocok('MURID', [])).toBe(false);
  });
});

describe('keputusan tautan akun (tanpa JIT)', () => {
  test('sub sudah tertaut -> masuk-tertaut, walau username berbeda', () => {
    const u = lokal({ gezylogin_sub: '42' });
    const k = decideSsoLink({ sub: '42', roles: ['guru'], linkedUser: u, usernameUser: null });
    expect(k.jenis).toBe('masuk-tertaut');
  });
  test('sub tertaut tapi pengguna lokal nonaktif -> nonaktif', () => {
    const u = lokal({ gezylogin_sub: '42', aktif: 0 });
    expect(decideSsoLink({ sub: '42', roles: ['guru'], linkedUser: u, usernameUser: null }).jenis)
      .toBe('nonaktif');
  });
  test('username sama + peran cocok -> tautkan', () => {
    const k = decideSsoLink({ sub: '7', roles: ['guru'], linkedUser: null, usernameUser: lokal({}) });
    expect(k.jenis).toBe('tautkan');
  });
  test('username sama, peran GezyLogin superadmin vs lokal ADMIN -> tautkan', () => {
    const k = decideSsoLink({
      sub: '7', roles: ['superadmin'], linkedUser: null,
      usernameUser: lokal({ username: 'admin', peran: 'ADMIN' }),
    });
    expect(k.jenis).toBe('tautkan');
  });
  test('username sama tapi peran tidak cocok -> konflik', () => {
    const k = decideSsoLink({ sub: '7', roles: ['murid'], linkedUser: null, usernameUser: lokal({}) });
    expect(k.jenis).toBe('konflik');
  });
  test('username sama tapi sudah tertaut ke sub lain -> konflik', () => {
    const k = decideSsoLink({
      sub: '7', roles: ['guru'], linkedUser: null,
      usernameUser: lokal({ gezylogin_sub: '99' }),
    });
    expect(k.jenis).toBe('konflik');
  });
  test('username sama tapi nonaktif -> nonaktif, tidak ditautkan', () => {
    const k = decideSsoLink({
      sub: '7', roles: ['guru'], linkedUser: null, usernameUser: lokal({ aktif: 0 }),
    });
    expect(k.jenis).toBe('nonaktif');
  });
  test('tidak dikenal -> pending (tidak membuat akun)', () => {
    const k = decideSsoLink({ sub: '7', roles: ['ortu'], linkedUser: null, usernameUser: null });
    expect(k.jenis).toBe('pending');
  });
});

describe('PKCE, state, dan URL authorize', () => {
  test('challenge S256 mengikuti vektor RFC 7636', () => {
    expect(pkceChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'))
      .toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  });
  test('verifier dan state acak, cukup panjang, base64url', () => {
    const a = newCodeVerifier();
    const b = newCodeVerifier();
    expect(a).not.toBe(b);
    expect(a.length).toBeGreaterThanOrEqual(43);
    expect(a).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(newSsoState()).toMatch(/^[A-Za-z0-9_-]+$/);
  });
  test('stateCocok hanya benar untuk state yang sama persis', () => {
    expect(stateCocok('abc', 'abc')).toBe(true);
    expect(stateCocok('abc', 'abd')).toBe(false);
    expect(stateCocok('abc', 'abcd')).toBe(false);
    expect(stateCocok(undefined, 'abc')).toBe(false);
    expect(stateCocok('abc', '')).toBe(false);
  });
  test('authorizeUrl memuat semua parameter wajib tanpa secret', () => {
    const url = new URL(authorizeUrl(ssoConfig({}), 'state-uji', 'challenge-uji'));
    expect(url.origin + url.pathname).toBe('https://sso.pakgun.web.id/oauth/authorize');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('client_id')).toBe('muse-piket');
    expect(url.searchParams.get('redirect_uri')).toBe('https://piket.pakgun.web.id/auth/callback');
    expect(url.searchParams.get('scope')).toBe('openid');
    expect(url.searchParams.get('state')).toBe('state-uji');
    expect(url.searchParams.get('code_challenge')).toBe('challenge-uji');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.has('client_secret')).toBe(false);
  });
  test('ssoConfig menghormati env dan memangkas garis miring akhir', () => {
    const cfg = ssoConfig({
      GEZYLOGIN_BASE_URL: 'http://127.0.0.1:3205/',
      GEZYLOGIN_CLIENT_ID: 'uji',
      GEZYLOGIN_REDIRECT_URI: 'http://127.0.0.1:3106/auth/callback',
    });
    expect(cfg).toEqual({
      baseUrl: 'http://127.0.0.1:3205',
      clientId: 'uji',
      redirectUri: 'http://127.0.0.1:3106/auth/callback',
    });
  });
});

describe('parseUserinfo', () => {
  test('bentuk GezyLogin diterima, sub angka menjadi string', () => {
    expect(parseUserinfo({ sub: 12, name: 'Guru Uji', username: '1985', roles: ['guru'], school: 'SMPN 1 Punggur' }))
      .toEqual({ sub: '12', username: '1985', name: 'Guru Uji', roles: ['guru'], foto: null });
  });
  test('tanpa sub atau username ditolak', () => {
    expect(parseUserinfo({ username: 'x' })).toBeNull();
    expect(parseUserinfo({ sub: '1' })).toBeNull();
    expect(parseUserinfo(null)).toBeNull();
    expect(parseUserinfo('bukan objek')).toBeNull();
  });
  test('roles bukan array menjadi kosong, nama kosong memakai username', () => {
    expect(parseUserinfo({ sub: '1', username: 'x', roles: 'guru' }))
      .toEqual({ sub: '1', username: 'x', name: 'x', roles: [], foto: null });
  });
});

// Penyelarasan peran pengguna tertaut (1.14.0): app_admin berlingkup
// GezyPiket tiba dari pusat sebagai admin efektif.
describe('peranSelarasTertaut', () => {
  test('guru tertaut + admin efektif pusat -> naik ADMIN', () => {
    expect(peranSelarasTertaut('GURU', ['guru', 'app_admin', 'admin'])).toBe('ADMIN');
    expect(peranSelarasTertaut('GURU', ['superadmin'])).toBe('ADMIN');
  });
  test('admin tertaut, lingkup dicabut (tinggal guru) -> turun GURU', () => {
    expect(peranSelarasTertaut('ADMIN', ['guru', 'app_admin'])).toBe('GURU');
    expect(peranSelarasTertaut('ADMIN', ['guru'])).toBe('GURU');
  });
  test('tetap bila peran sudah selaras atau di luar transisi staf', () => {
    expect(peranSelarasTertaut('ADMIN', ['guru', 'admin'])).toBeNull();
    expect(peranSelarasTertaut('GURU', ['guru'])).toBeNull();
    expect(peranSelarasTertaut('ADMIN', ['app_admin'])).toBeNull(); // tanpa guru: bukan turun diam-diam
    // Admin yang lingkupnya dicabut dan tersisa pengawas murni
    // turun jadi GURU hanya-lihat (1.17.5).
    expect(peranSelarasTertaut('ADMIN', ['pengawas'])).toBe('GURU');
    expect(peranSelarasTertaut('ADMIN', ['kepala_sekolah'])).toBe('GURU');
    expect(peranSelarasTertaut('MURID', ['admin'])).toBeNull();
    expect(peranSelarasTertaut('ORTU', ['guru'])).toBeNull();
  });
});
