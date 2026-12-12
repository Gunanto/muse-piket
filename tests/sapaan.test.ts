import { describe, expect, test } from 'bun:test';
import { salamWaktu, sapaanBeranda, sebutanDariJenisKelamin } from '../src/sapaan';
import { jenisKelaminDariPusat, type DirectoryProfile } from '../src/sync';

describe('sebutanDariJenisKelamin', () => {
  test('L = Bpk., P = Ibu, kosong tidak ditebak', () => {
    expect(sebutanDariJenisKelamin('L')).toBe('Bpk.');
    expect(sebutanDariJenisKelamin('P')).toBe('Ibu');
    expect(sebutanDariJenisKelamin(null)).toBeNull();
    expect(sebutanDariJenisKelamin(undefined)).toBeNull();
    expect(sebutanDariJenisKelamin('')).toBeNull();
  });
});

describe('salamWaktu (jam WIB)', () => {
  test('batas pagi <11, siang 11-15, sore 15-18, malam >=18', () => {
    expect(salamWaktu(0)).toBe('Selamat pagi');
    expect(salamWaktu(10 * 60 + 59)).toBe('Selamat pagi');
    expect(salamWaktu(11 * 60)).toBe('Selamat siang');
    expect(salamWaktu(14 * 60 + 59)).toBe('Selamat siang');
    expect(salamWaktu(15 * 60)).toBe('Selamat sore');
    expect(salamWaktu(17 * 60 + 59)).toBe('Selamat sore');
    expect(salamWaktu(18 * 60)).toBe('Selamat malam');
    expect(salamWaktu(23 * 60 + 59)).toBe('Selamat malam');
  });
});

describe('sapaanBeranda guru', () => {
  const dasar = { nama: 'AGUS MAHARDIKA', peran: 'GURU', menitWib: 7 * 60 };

  test('piket hari ini (Sabtu), L = Bpk.', () => {
    const s = sapaanBeranda({ ...dasar, jenisKelamin: 'L', hariPiket: 6, hariIni: 6 });
    expect(s.judul).toBe('Selamat pagi, Bpk. AGUS MAHARDIKA');
    expect(s.statusPiket).toBe('Anda piket hari ini (Sabtu).');
    expect(s.piketHariIni).toBe(true);
  });

  test('tidak piket hari ini, jadwal hari lain disebut, P = Ibu', () => {
    const s = sapaanBeranda({
      nama: 'Siti Guru', peran: 'GURU', jenisKelamin: 'P',
      hariPiket: 1, hariIni: 6, menitWib: 12 * 60,
    });
    expect(s.judul).toBe('Selamat siang, Ibu Siti Guru');
    expect(s.statusPiket).toBe('Anda tidak piket hari ini. Jadwal piket Anda: Senin.');
    expect(s.piketHariIni).toBe(false);
  });

  test('belum terjadwal sama sekali, jenis kelamin kosong tanpa sebutan', () => {
    const s = sapaanBeranda({ ...dasar, jenisKelamin: null, hariPiket: null, hariIni: 3 });
    expect(s.judul).toBe('Selamat pagi, AGUS MAHARDIKA');
    expect(s.statusPiket).toBe(
      'Anda tidak piket hari ini. Anda belum terjadwal piket — hubungi admin bila ini keliru.',
    );
  });

  test('Minggu: jujur tidak piket, jadwal tetap disebut', () => {
    const s = sapaanBeranda({ ...dasar, jenisKelamin: 'L', hariPiket: 6, hariIni: 7 });
    expect(s.statusPiket).toBe('Anda tidak piket hari ini. Jadwal piket Anda: Sabtu.');
    expect(s.piketHariIni).toBe(false);
  });

  test('sore dan malam', () => {
    expect(sapaanBeranda({ ...dasar, jenisKelamin: 'P', hariPiket: 2, hariIni: 2, menitWib: 16 * 60 }).judul)
      .toBe('Selamat sore, Ibu AGUS MAHARDIKA');
    expect(sapaanBeranda({ ...dasar, jenisKelamin: 'L', hariPiket: 2, hariIni: 2, menitWib: 19 * 60 }).judul)
      .toBe('Selamat malam, Bpk. AGUS MAHARDIKA');
  });
});

describe('sapaanBeranda admin dan peran lain', () => {
  test('admin terjadwal piket: status tampil', () => {
    const s = sapaanBeranda({
      nama: 'Admin Satu', peran: 'ADMIN', jenisKelamin: 'L',
      hariPiket: 4, hariIni: 4, menitWib: 8 * 60,
    });
    expect(s.judul).toBe('Selamat pagi, Bpk. Admin Satu');
    expect(s.statusPiket).toBe('Anda piket hari ini (Kamis).');
  });

  test('admin tanpa jadwal: sapaan biasa tanpa kalimat piket', () => {
    const s = sapaanBeranda({
      nama: 'Administrator', peran: 'ADMIN', jenisKelamin: null,
      hariPiket: null, hariIni: 4, menitWib: 8 * 60,
    });
    expect(s.judul).toBe('Selamat pagi, Administrator');
    expect(s.statusPiket).toBeNull();
  });

  test('murid/ortu tetap Halo tanpa status piket', () => {
    for (const peran of ['MURID', 'ORTU']) {
      const s = sapaanBeranda({
        nama: 'Nama Uji', peran, jenisKelamin: 'P',
        hariPiket: null, hariIni: 4, menitWib: 8 * 60,
      });
      expect(s.judul).toBe('Halo, Nama Uji');
      expect(s.statusPiket).toBeNull();
    }
  });
});

describe('jenisKelaminDariPusat', () => {
  const profil = (extra: Partial<DirectoryProfile>): DirectoryProfile => ({
    sub: '1', name: 'Uji', username: 'uji', roles: ['guru'], ...extra,
  });

  test('nilai pusat menang, termasuk dikosongkan', () => {
    expect(jenisKelaminDariPusat(profil({ jenis_kelamin: 'P' }), 'L')).toBe('P');
    expect(jenisKelaminDariPusat(profil({ jenis_kelamin: 'l' }), null)).toBe('L');
    expect(jenisKelaminDariPusat(profil({ jenis_kelamin: null }), 'L')).toBeNull();
    expect(jenisKelaminDariPusat(profil({ jenis_kelamin: '' }), 'P')).toBeNull();
  });

  test('field tidak ada sama sekali: lokal dipertahankan', () => {
    expect(jenisKelaminDariPusat(profil({}), 'L')).toBe('L');
    expect(jenisKelaminDariPusat(profil({}), null)).toBeNull();
  });
});
