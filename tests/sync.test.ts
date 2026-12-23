import { describe, expect, test } from 'bun:test';
import {
  normalizeClassCode,
  nisMatchKeys,
  matchMuridLocal,
  peranStafDariRoles,
  transisiPeranSinkron,
  directoryConfig,
  syncConfigured,
} from '../src/sync';

describe('normalizeClassCode', () => {
  test('kode kanonis dan varian lokal', () => {
    expect(normalizeClassCode('7.1')).toBe('7.1');
    expect(normalizeClassCode('7-1')).toBe('7.1');
    expect(normalizeClassCode('7/1')).toBe('7.1');
    expect(normalizeClassCode('7.01')).toBe('7.1');
    expect(normalizeClassCode('VII-1')).toBe('7.1');
    expect(normalizeClassCode('VIII.3')).toBe('8.3');
    expect(normalizeClassCode('IX-8')).toBe('9.8');
    expect(normalizeClassCode('Kelas 7.1')).toBe('7.1');
    expect(normalizeClassCode('KELAS VII-6')).toBe('7.6');
  });

  test('nama bebas tidak ditebak', () => {
    expect(normalizeClassCode('Tujuh Satu')).toBeNull();
    expect(normalizeClassCode('7A')).toBeNull();
    expect(normalizeClassCode('')).toBeNull();
    expect(normalizeClassCode(null)).toBeNull();
  });
});

describe('nisMatchKeys', () => {
  test('nol depan hilang dikenali', () => {
    expect(nisMatchKeys('0137920731')).toContain('137920731');
    expect(nisMatchKeys('133843832')).toEqual(['133843832']);
    expect(nisMatchKeys('')).toEqual([]);
    expect(nisMatchKeys(null)).toEqual([]);
  });
});

describe('matchMuridLocal', () => {
  const lokal = [
    { id: 1, nis: '10127', central_id: null, nama: 'Lama' },
    { id: 2, nis: '137920731', central_id: null, nama: 'Nol Hilang' },
    { id: 3, nis: '0125774157/10128', central_id: null, nama: 'Format Lama' },
    { id: 4, nis: '999', central_id: 44, nama: 'Sudah Tertaut' },
  ];

  test('central_id menang', () => {
    const { row } = matchMuridLocal(lokal, { centralId: 44, nis: 'lain', nisn: null });
    expect(row?.id).toBe(4);
  });

  test('NIS persis', () => {
    const { row } = matchMuridLocal(lokal, { centralId: 50, nis: '10127', nisn: null });
    expect(row?.id).toBe(1);
  });

  test('NISN nol depan hilang di lokal', () => {
    const { row } = matchMuridLocal(lokal, { centralId: 51, nis: null, nisn: '0137920731' });
    expect(row?.id).toBe(2);
  });

  test('format lama NISN/NIS-lokal', () => {
    const { row } = matchMuridLocal(lokal, { centralId: 52, nis: null, nisn: '0125774157' });
    expect(row?.id).toBe(3);
  });

  test('tidak dikenal -> null, bukan tebakan', () => {
    const { row, ambiguous } = matchMuridLocal(lokal, { centralId: 53, nis: '555', nisn: null });
    expect(row).toBeNull();
    expect(ambiguous).toEqual([]);
  });

  test('ambigu dilaporkan, tidak dipilih salah satu', () => {
    const ganda = [
      { id: 5, nis: '0123', central_id: null },
      { id: 6, nis: '123', central_id: null },
    ];
    const { row, ambiguous } = matchMuridLocal(ganda, { centralId: 54, nis: '0123', nisn: null });
    // NIS persis '0123' tepat satu, jadi itu yang menang.
    expect(row?.id).toBe(5);
    expect(ambiguous).toEqual([]);

    const ganda2 = [
      { id: 7, nis: '123', central_id: null },
      { id: 8, nis: '0123/9', central_id: null },
    ];
    const hasil = matchMuridLocal(ganda2, { centralId: 55, nis: '0123', nisn: null });
    expect(hasil.row).toBeNull();
    expect(hasil.ambiguous.map((r) => r.id).sort()).toEqual([7, 8]);
  });
});

describe('peranStafDariRoles', () => {
  test('admin/superadmin -> ADMIN, guru -> GURU', () => {
    expect(peranStafDariRoles(['superadmin', 'guru'])).toBe('ADMIN');
    expect(peranStafDariRoles(['admin'])).toBe('ADMIN');
    expect(peranStafDariRoles(['guru'])).toBe('GURU');
    expect(peranStafDariRoles(['murid'])).toBeNull();
    expect(peranStafDariRoles(['app_admin'])).toBeNull();
    expect(peranStafDariRoles([])).toBeNull();
  });
  test('pengawas/kepala sekolah murni -> GURU hanya-lihat (1.17.5)', () => {
    expect(peranStafDariRoles(['pengawas'])).toBe('GURU');
    expect(peranStafDariRoles(['kepala_sekolah'])).toBe('GURU');
    expect(peranStafDariRoles(['pengawas', 'guru'])).toBe('GURU');
    expect(peranStafDariRoles(['tu'])).toBeNull();
    expect(peranStafDariRoles(['staff'])).toBeNull();
  });
});

describe('directoryConfig', () => {
  test('tanpa secret belum terkonfigurasi', () => {
    expect(syncConfigured({})).toBe(false);
    expect(syncConfigured({ GEZYLOGIN_CLIENT_SECRET: '' })).toBe(false);
    expect(syncConfigured({ GEZYLOGIN_CLIENT_SECRET: 'rahasia-uji' })).toBe(true);
  });

  test('bawaan mengikuti SSO, secret tidak punya bawaan', () => {
    const cfg = directoryConfig({});
    expect(cfg.baseUrl).toBe('https://sso.pakgun.web.id');
    expect(cfg.clientId).toBe('muse-piket');
    expect(cfg.clientSecret).toBe('');
  });
});

// Transisi peran sinkronisasi (1.14.0): hanya pengguna tertaut pusat,
// hanya ADMIN<->GURU (penempatan/pencabutan app_admin berlingkup).
describe('transisiPeranSinkron', () => {
  test('tertaut pusat: naik dan turun ADMIN<->GURU boleh', () => {
    expect(transisiPeranSinkron('GURU', 'ADMIN', true)).toBe(true);
    expect(transisiPeranSinkron('ADMIN', 'GURU', true)).toBe(true);
  });
  test('tidak tertaut pusat (admin lokal murni): tidak boleh diambil alih', () => {
    expect(transisiPeranSinkron('GURU', 'ADMIN', false)).toBe(false);
    expect(transisiPeranSinkron('ADMIN', 'GURU', false)).toBe(false);
  });
  test('peran sama atau di luar staf: bukan transisi', () => {
    expect(transisiPeranSinkron('GURU', 'GURU', true)).toBe(false);
    expect(transisiPeranSinkron('MURID', 'GURU', true)).toBe(false);
    expect(transisiPeranSinkron('GURU', 'MURID', true)).toBe(false);
    expect(transisiPeranSinkron('ORTU', 'ADMIN', true)).toBe(false);
  });
  test('peran efektif pusat: app_admin berlingkup tiba sebagai admin', () => {
    expect(peranStafDariRoles(['guru', 'app_admin', 'admin'])).toBe('ADMIN');
    expect(peranStafDariRoles(['app_admin', 'admin'])).toBe('ADMIN');
  });
});
