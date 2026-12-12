import { describe, expect, test } from 'bun:test';
import {
  belahBarisCsv,
  parseHari,
  parsePiketCsv,
  matchGuru,
} from '../src/impor-piket';

describe('belahBarisCsv', () => {
  test('koma, titik koma, tab, dan kutip', () => {
    expect(belahBarisCsv('Senin,123')).toEqual(['Senin', '123']);
    expect(belahBarisCsv('Senin;123')).toEqual(['Senin', '123']);
    expect(belahBarisCsv('Senin\t123')).toEqual(['Senin', '123']);
    expect(belahBarisCsv('"Senin","Guru, Satu"')).toEqual(['Senin', 'Guru, Satu']);
  });
});

describe('parseHari', () => {
  test('nama, singkatan, angka', () => {
    expect(parseHari('Senin')).toBe(1);
    expect(parseHari('sabtu')).toBe(6);
    expect(parseHari('Minggu')).toBe(7);
    expect(parseHari('Jum')).toBe(5);
    expect(parseHari('3')).toBe(3);
    expect(parseHari('0')).toBeNull();
    expect(parseHari('8')).toBeNull();
    expect(parseHari('kemarin')).toBeNull();
    expect(parseHari('')).toBeNull();
  });
});

describe('parsePiketCsv', () => {
  test('header, nama hari, angka; Minggu ditolak', () => {
    const hasil = parsePiketCsv(
      'hari,guru\nSenin,123\n2,456\nMinggu,789\nSenin,123\n',
    );
    expect(hasil.rows).toHaveLength(2);
    expect(hasil.rows[1]).toMatchObject({ hari: 2, guru: '456' });
    expect(hasil.errors).toHaveLength(1);
    expect(hasil.errors[0].alasan).toContain('Senin..Sabtu');
    expect(hasil.dilewati).toBe(1); // duplikat persis Senin,123
  });

  test('urutan guru,hari mengikuti header', () => {
    const hasil = parsePiketCsv('guru,hari\n123,Senin');
    expect(hasil.errors).toEqual([]);
    expect(hasil.rows[0]).toMatchObject({ hari: 1, guru: '123' });
  });

  test('tanpa header, titik koma Excel Indonesia', () => {
    const hasil = parsePiketCsv('Rabu;123456');
    expect(hasil.errors).toEqual([]);
    expect(hasil.rows[0]).toMatchObject({ hari: 3, guru: '123456' });
  });

  test('baris rusak dilaporkan beralasan, baris baik tetap jalan', () => {
    const hasil = parsePiketCsv('Senin\nKemarin,123\nSelasa,456\n');
    expect(hasil.rows).toHaveLength(1);
    expect(hasil.errors).toHaveLength(2);
    expect(hasil.errors[0].alasan).toContain('tidak lengkap');
    expect(hasil.errors[1].alasan).toContain('tidak valid');
  });

  test('CSV kosong gagal beralasan', () => {
    const hasil = parsePiketCsv('  \n\n');
    expect(hasil.rows).toEqual([]);
    expect(hasil.errors[0].alasan).toContain('kosong');
  });
});

describe('matchGuru', () => {
  const daftar = [
    { id: 1, username: '196805121994121001', nama: 'Gunanto', peran: 'GURU', aktif: 1 },
    { id: 2, username: '197203152005011002', nama: 'Sari Dewi', peran: 'GURU', aktif: 1 },
    { id: 3, username: '198001012006041003', nama: 'Sari Dewi', peran: 'GURU', aktif: 1 },
    { id: 4, username: 'admin', nama: 'Administrator', peran: 'ADMIN', aktif: 1 },
    { id: 5, username: '199001012015011004', nama: 'Guru Nonaktif', peran: 'GURU', aktif: 0 },
  ];

  test('NIP utama, nama unik cadangan', () => {
    expect(matchGuru(daftar, '196805121994121001').guru?.id).toBe(1);
    expect(matchGuru(daftar, 'gunanto').guru?.id).toBe(1);
  });

  test('nama ambigu dilaporkan, disuruh tulis NIP', () => {
    const hasil = matchGuru(daftar, 'Sari Dewi');
    expect(hasil.guru).toBeNull();
    expect(hasil.alasan).toContain('ambigu');
    expect(hasil.alasan).toContain('NIP');
  });

  test('bukan guru, nonaktif, tidak ditemukan beralasan', () => {
    expect(matchGuru(daftar, 'admin').alasan).toContain('bukan guru');
    expect(matchGuru(daftar, '199001012015011004').alasan).toContain('nonaktif');
    expect(matchGuru(daftar, 'Tidak Ada').alasan).toContain('tidak ditemukan');
  });
});
