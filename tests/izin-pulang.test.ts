import { describe, expect, test } from 'bun:test';
import {
  validasiFormIzin, efekAbsensiIzin, catatanIzinPulang, tanggalIndonesia,
} from '../src/izin-pulang';

const dasar = {
  muridId: '7',
  tanggal: '2026-12-12',
  jam_keluar: '10:00',
  kategori: 'SAKIT',
  alasan: 'sakit perut, harus diperiksa di RS',
  tujuan: 'RS',
  penjemput_nama: 'Bu Ani',
  penjemput_hubungan: 'Ibu',
};

describe('validasiFormIzin', () => {
  test('form lengkap kasus sakit ke RS lolos, jam dinormalisasi', () => {
    const r = validasiFormIzin({ ...dasar, jam_keluar: '10.05' });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.form.jamKeluar).toBe('10:05');
      expect(r.form.kategori).toBe('SAKIT');
      expect(r.form.waliDiketahui).toBe(false);
    }
  });
  test('penjemput kosong boleh (berangkat sendiri), hubungan tanpa nama ditolak', () => {
    const sendiri = validasiFormIzin({ ...dasar, penjemput_nama: '', penjemput_hubungan: '' });
    expect(sendiri.ok).toBe(true);
    if (sendiri.ok) expect(sendiri.form.penjemputNama).toBeNull();
    const aneh = validasiFormIzin({ ...dasar, penjemput_nama: '' });
    expect(aneh.ok).toBe(false);
  });
  test('murid/tanggal/jam/kategori/alasan tidak valid ditolak beralasan', () => {
    expect(validasiFormIzin({ ...dasar, muridId: '' }).ok).toBe(false);
    expect(validasiFormIzin({ ...dasar, tanggal: '2026-02-30' }).ok).toBe(false);
    expect(validasiFormIzin({ ...dasar, jam_keluar: '25:00' }).ok).toBe(false);
    expect(validasiFormIzin({ ...dasar, kategori: 'BOLOS' }).ok).toBe(false);
    expect(validasiFormIzin({ ...dasar, alasan: '  ' }).ok).toBe(false);
  });
  test('centang wali sudah diberi tahu terbaca', () => {
    const r = validasiFormIzin({ ...dasar, wali_diketahui: '1' });
    expect(r.ok && r.form.waliDiketahui).toBe(true);
  });
});

describe('efekAbsensiIzin', () => {
  test('Hadir/Terlambat tetap — murid sudah belajar', () => {
    expect(efekAbsensiIzin('HADIR')).toBe('tetap');
    expect(efekAbsensiIzin('TERLAMBAT')).toBe('tetap');
  });
  test('Belum Absen / belum ada baris jadi Hadir berperingatan', () => {
    expect(efekAbsensiIzin('BELUM_ABSEN')).toBe('jadi_hadir');
    expect(efekAbsensiIzin(null)).toBe('jadi_hadir');
    expect(efekAbsensiIzin(undefined)).toBe('jadi_hadir');
  });
  test('Sakit/Izin/Alpa bentrok, tidak ditimpa diam-diam', () => {
    expect(efekAbsensiIzin('SAKIT')).toBe('bentrok');
    expect(efekAbsensiIzin('IZIN')).toBe('bentrok');
    expect(efekAbsensiIzin('ALPA')).toBe('bentrok');
  });
});

describe('catatan + tanggal', () => {
  test('catatan ringkas izin pulang', () => {
    expect(catatanIzinPulang('10:00:00', 'SAKIT')).toBe('izin pulang jam 10:00 (Sakit)');
    expect(catatanIzinPulang('11.30', 'KEPENTINGAN_KELUARGA'))
      .toBe('izin pulang jam 11:30 (Kepentingan keluarga)');
  });
  test('tanggal Indonesia panjang', () => {
    expect(tanggalIndonesia('2026-12-12')).toContain('12 Desember 2026');
  });
});
