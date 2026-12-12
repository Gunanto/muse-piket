import { describe, expect, test } from 'bun:test';
import {
  normalisasiNomorWa,
  samarkanNomor,
  perluDihubungi,
  teksPesanWa,
  tautanWaMe,
} from '../src/wa';

describe('normalisasiNomorWa', () => {
  test('08, +62, 62 diterima; spasi/strip/titik/kurung dibuang', () => {
    expect(normalisasiNomorWa('08123456789')).toEqual({ ok: true, nomor: '628123456789' });
    expect(normalisasiNomorWa('+628123456789')).toEqual({ ok: true, nomor: '628123456789' });
    expect(normalisasiNomorWa('628123456789')).toEqual({ ok: true, nomor: '628123456789' });
    expect(normalisasiNomorWa('0812-3456-789')).toEqual({ ok: true, nomor: '628123456789' });
    expect(normalisasiNomorWa('+62 812.3456.789')).toEqual({ ok: true, nomor: '628123456789' });
    expect(normalisasiNomorWa('(0812) 3456 789')).toEqual({ ok: true, nomor: '628123456789' });
  });

  test('kosong = nomor belum ada di pusat', () => {
    for (const v of [null, undefined, '', '   ']) {
      const r = normalisasiNomorWa(v);
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.kosong).toBe(true);
        expect(r.alasan).toBe('nomor belum ada di pusat');
      }
    }
  });

  test('tidak valid ditandai beralasan, tidak ditebak', () => {
    const kasus = [
      '0215551234', // telepon rumah
      '8123456789', // tanpa 0/62
      '08123', // terlalu pendek
      '08123456789012345', // terlalu panjang
      '08abc456789',
      '+15551234567',
    ];
    for (const v of kasus) {
      const r = normalisasiNomorWa(v);
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.kosong).toBe(false);
        expect(r.alasan.length).toBeGreaterThan(0);
      }
    }
  });
});

describe('samarkanNomor', () => {
  test('0812••••789', () => {
    expect(samarkanNomor('08123456789')).toBe('0812••••789');
    expect(samarkanNomor('+62 812-3456-789')).toBe('0812••••789');
    expect(samarkanNomor(null)).toBe('•••');
    expect(samarkanNomor('123')).toBe('•••');
  });
});

describe('perluDihubungi', () => {
  test('Alpa/Terlambat selalu, Belum Absen sesudah jam batas', () => {
    expect(perluDihubungi('ALPA', 6 * 60, '08:00')).toBe(true);
    expect(perluDihubungi('TERLAMBAT', 6 * 60, '08:00')).toBe(true);
    expect(perluDihubungi('BELUM_ABSEN', 7 * 60 + 59, '08:00')).toBe(false);
    expect(perluDihubungi('BELUM_ABSEN', 8 * 60, '08:00')).toBe(true);
    expect(perluDihubungi('BELUM_ABSEN', 9 * 60, '08:00')).toBe(true);
    expect(perluDihubungi('HADIR', 9 * 60, '08:00')).toBe(false);
    expect(perluDihubungi('SAKIT', 9 * 60, '08:00')).toBe(false);
    expect(perluDihubungi('IZIN', 9 * 60, '08:00')).toBe(false);
  });
});

const dasar = {
  tujuan: 'ORTU' as const,
  namaTujuan: 'Sari',
  namaMurid: 'Budi Santoso',
  kelas: '7-1',
  tanggal: '2026-12-12',
  namaSekolah: 'SMPN 1 Punggur',
  namaGuruPiket: 'Gunanto',
};

describe('teksPesanWa', () => {
  test('Belum Absen ke ortu menyebut murid, kelas, tanggal, status, sekolah, piket', () => {
    const teks = teksPesanWa({ ...dasar, jenis: 'BELUM_ABSEN', jamBatas: '08:00' });
    expect(teks).toBe(
      'Assalamualaikum warahmatullahi wabarakatuh, Bapak/Ibu Sari. ' +
      'Saya Gunanto, guru piket SMPN 1 Punggur. ' +
      'Mengabarkan bahwa ananda Budi Santoso (kelas 7-1) sampai pukul 08:00 hari ini, ' +
      'Sabtu, 12 Desember 2026, belum tercatat hadir di sekolah dan belum ada keterangan ' +
      'yang kami terima. Mohon kabar dari Bapak/Ibu mengenai keadaan ananda. Terima kasih.',
    );
  });

  test('Alpa dan Terlambat ke ortu', () => {
    expect(teksPesanWa({ ...dasar, jenis: 'ALPA' })).toContain('tercatat Alpa (tanpa keterangan)');
    const terlambat = teksPesanWa({ ...dasar, jenis: 'TERLAMBAT', jamHadir: '07:25:00' });
    expect(terlambat).toContain('tercatat Terlambat, tiba di sekolah pukul 07:25');
  });

  test('Izin pulang ke ortu: kategori + jam keluar + penjemput', () => {
    const teks = teksPesanWa({
      ...dasar, jenis: 'IZIN_PULANG', kategoriIzin: 'SAKIT', jamKeluar: '10:00:00',
      penjemputNama: 'Sari', penjemputHubungan: 'Ibu',
    });
    expect(teks).toContain('izin meninggalkan sekolah pukul 10:00 karena Sakit');
    expect(teks).toContain('Dijemput oleh Sari (Ibu).');
    const sendiri = teksPesanWa({
      ...dasar, jenis: 'IZIN_PULANG', kategoriIzin: 'KEPENTINGAN_KELUARGA',
      jamKeluar: '11:30', penjemputNama: null,
    });
    expect(sendiri).toContain('karena Kepentingan keluarga');
    expect(sendiri).toContain('berangkat sendiri');
  });

  test('ke murid sapaannya untuk murid itu sendiri', () => {
    const teks = teksPesanWa({
      ...dasar, jenis: 'BELUM_ABSEN', tujuan: 'MURID', namaTujuan: 'Budi Santoso', jamBatas: '08:00',
    });
    expect(teks.startsWith('Halo Budi Santoso, saya Gunanto, guru piket SMPN 1 Punggur.')).toBe(true);
    expect(teks).toContain('kamu (kelas 7-1) belum tercatat hadir');
  });
});

describe('tautanWaMe', () => {
  test('nomor + teks ter-encode', () => {
    const url = tautanWaMe('628123456789', 'Halo Bapak/Ibu, ananda Budi & Sari?');
    expect(url).toBe('https://wa.me/628123456789?text=Halo%20Bapak%2FIbu%2C%20ananda%20Budi%20%26%20Sari%3F');
    expect(decodeURIComponent(url.split('?text=')[1])).toBe('Halo Bapak/Ibu, ananda Budi & Sari?');
  });
});
