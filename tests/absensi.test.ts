import { describe, expect, test } from 'bun:test';
import {
  parseJam, menitDariJam, isTerlambat, wibDariDate, waktuScan, tanggalValid,
  statusTampilManual, hitungStatusManual, labelKelas,
} from '../src/absensi';

describe('parseJam', () => {
  test('titik dua, titik, satu digit jam; tidak valid ditolak', () => {
    expect(parseJam('07:00')).toBe('07:00');
    expect(parseJam('7:05')).toBe('07:05');
    expect(parseJam('08.20')).toBe('08:20');
    expect(parseJam('13:45:00')).toBe('13:45');
    expect(parseJam('24:00')).toBeNull();
    expect(parseJam('07:60')).toBeNull();
    expect(parseJam('pagi')).toBeNull();
    expect(parseJam('7')).toBeNull();
    expect(parseJam('')).toBeNull();
    expect(parseJam(null)).toBeNull();
  });
});

describe('isTerlambat', () => {
  test('lewat jam masuk + batas = terlambat, tepat batas masih hadir', () => {
    // Jam masuk 07:00, batas 10 menit.
    expect(isTerlambat(menitDariJam('06:55'), '07:00', 10)).toBe(false);
    expect(isTerlambat(menitDariJam('07:00'), '07:00', 10)).toBe(false);
    expect(isTerlambat(menitDariJam('07:10'), '07:00', 10)).toBe(false);
    expect(isTerlambat(menitDariJam('07:11'), '07:00', 10)).toBe(true);
    expect(isTerlambat(menitDariJam('07:01'), '07:00', 0)).toBe(true);
    expect(isTerlambat(menitDariJam('06:30'), '06:30', 0)).toBe(false);
  });
});

describe('wibDariDate', () => {
  test('ISO UTC diterjemahkan ke jam dinding Asia/Jakarta', () => {
    // 2026-12-11T23:55:00Z = 2026-12-12 06:55 WIB.
    const w = wibDariDate(new Date('2026-12-11T23:55:00.000Z'));
    expect(w.tanggal).toBe('2026-12-12');
    expect(w.menit).toBe(6 * 60 + 55);
    expect(w.jam).toBe('06:55:00');
  });
});

describe('waktuScan', () => {
  const sekarang = new Date('2026-12-12T07:00:00.000Z'); // 14:00 WIB
  test('scannedAt luring pagi dipakai apa adanya', () => {
    const w = waktuScan('2026-12-11T23:55:00.000Z', sekarang); // 06:55 WIB
    expect(w.tanggal).toBe('2026-12-12');
    expect(w.menit).toBe(6 * 60 + 55);
  });
  test('scannedAt masa depan jauh / terlalu tua / rusak -> waktu server', () => {
    expect(waktuScan('2026-12-13T00:00:00.000Z', sekarang).menit).toBe(14 * 60);
    expect(waktuScan('2026-11-01T00:00:00.000Z', sekarang).menit).toBe(14 * 60);
    expect(waktuScan('bukan-tanggal', sekarang).menit).toBe(14 * 60);
    expect(waktuScan(undefined, sekarang).tanggal).toBe('2026-12-12');
  });
});

describe('tanggalValid', () => {
  test('tanggal kalender sungguhan saja', () => {
    expect(tanggalValid('2026-12-12')).toBe(true);
    expect(tanggalValid('2026-02-29')).toBe(false); // 2026 bukan kabisat
    expect(tanggalValid('2028-02-29')).toBe(true);
    expect(tanggalValid('12-12-2026')).toBe(false);
    expect(tanggalValid('')).toBe(false);
    expect(tanggalValid(null)).toBe(false);
  });
});

describe('absensi manual halaman kelas (1.5.0)', () => {
  test('default H hanya tampilan untuk BELUM_ABSEN', () => {
    expect(statusTampilManual('BELUM_ABSEN')).toBe('HADIR');
  });
  test('status tercatat tampil apa adanya, Terlambat tidak ditimpa H', () => {
    expect(statusTampilManual('HADIR')).toBe('HADIR');
    expect(statusTampilManual('TERLAMBAT')).toBe('TERLAMBAT');
    expect(statusTampilManual('SAKIT')).toBe('SAKIT');
    expect(statusTampilManual('IZIN')).toBe('IZIN');
    expect(statusTampilManual('ALPA')).toBe('ALPA');
  });
  test('hitungStatusManual untuk ringkasan/konfirmasi simpan', () => {
    expect(hitungStatusManual(['HADIR', 'HADIR', 'TERLAMBAT', 'SAKIT', 'IZIN', 'ALPA', 'BELUM_ABSEN']))
      .toEqual({ hadir: 2, terlambat: 1, sakit: 1, izin: 1, alpa: 1, belum: 1, total: 7 });
    expect(hitungStatusManual([]))
      .toEqual({ hadir: 0, terlambat: 0, sakit: 0, izin: 0, alpa: 0, belum: 0, total: 0 });
  });
});

describe('labelKelas ber-tahun/semester (1.17.0)', () => {
  test('semester hasil sinkronisasi sudah memuat tahun: tidak dobel', () => {
    expect(labelKelas({ nama: '7.1', tahun_ajaran: '2026/2027', semester: 'Ganjil 2026/2027' }))
      .toBe('7.1 · Ganjil 2026/2027');
    expect(labelKelas({ nama: '7.1', tahun_ajaran: '2026/2027', semester: 'Genap 2026/2027' }))
      .toBe('7.1 · Genap 2026/2027');
  });
  test('semester manual tanpa tahun digabung tahun ajaran', () => {
    expect(labelKelas({ nama: 'VII-6', tahun_ajaran: '2026/2027', semester: 'Ganjil' }))
      .toBe('VII-6 · Ganjil 2026/2027');
  });
  test('hanya tahun / hanya semester / kosong', () => {
    expect(labelKelas({ nama: 'VII-6', tahun_ajaran: '2026/2027', semester: null }))
      .toBe('VII-6 · 2026/2027');
    expect(labelKelas({ nama: 'VII-6', tahun_ajaran: null, semester: 'Genap' }))
      .toBe('VII-6 · Genap');
    expect(labelKelas({ nama: 'VII-6', tahun_ajaran: ' ', semester: '' })).toBe('VII-6');
    expect(labelKelas({ nama: 'VII-6' })).toBe('VII-6');
  });
  test('kelas kembar terbedakan labelnya', () => {
    const ganjil = labelKelas({ nama: '7.1', tahun_ajaran: '2026/2027', semester: 'Ganjil 2026/2027' });
    const genap = labelKelas({ nama: '7.1', tahun_ajaran: '2026/2027', semester: 'Genap 2026/2027' });
    expect(ganjil).not.toBe(genap);
  });
});
