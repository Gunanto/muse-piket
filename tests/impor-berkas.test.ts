import { describe, expect, test } from 'bun:test';
import { csvDariForm, dekodeTeksCsv, MAKS_BERKAS_CSV } from '../src/impor-berkas';
import { parseMuridCsv } from '../src/impor-murid';

describe('csvDariForm (unggah berkas CSV)', () => {
  test('berkas CSV terbaca, BOM Excel dibuang', async () => {
    const berkas = new File(['\uFEFFhari,guru\nSenin,123\n'], 'piket.csv', { type: 'text/csv' });
    const hasil = await csvDariForm({ berkas, csv: '' });
    expect('galat' in hasil).toBe(false);
    if (!('galat' in hasil)) {
      expect(hasil.sumber).toBe('berkas');
      expect(hasil.csv.startsWith('hari,guru')).toBe(true);
      expect(hasil.namaBerkas).toBe('piket.csv');
    }
  });

  test('berkas menang atas textarea, dicatat', async () => {
    const berkas = new File(['Senin,123\n'], 'piket.csv');
    const hasil = await csvDariForm({ berkas, csv: 'Selasa,456' });
    if (!('galat' in hasil)) {
      expect(hasil.csv).toContain('Senin');
      expect(hasil.catatan).toContain('diabaikan');
    } else throw new Error(hasil.galat);
  });

  test('tempel textarea tetap jalan tanpa berkas', async () => {
    const hasil = await csvDariForm({ berkas: new File([], ''), csv: 'Senin,123' });
    if (!('galat' in hasil)) {
      expect(hasil.sumber).toBe('tempel');
      expect(hasil.csv).toBe('Senin,123');
    } else throw new Error(hasil.galat);
  });

  test('kosong semua ditolak jelas', async () => {
    const hasil = await csvDariForm({ csv: '  ' });
    expect('galat' in hasil && hasil.galat).toContain('Pilih berkas CSV');
  });

  test('berkas bernama tapi kosong ditolak jelas', async () => {
    const hasil = await csvDariForm({ berkas: new File([], 'kosong.csv'), csv: '' });
    expect('galat' in hasil && hasil.galat).toContain('kosong');
  });

  test('berkas terlalu besar ditolak jelas', async () => {
    const besar = new File([new Uint8Array(MAKS_BERKAS_CSV + 1)], 'besar.csv');
    const hasil = await csvDariForm({ berkas: besar, csv: '' });
    expect('galat' in hasil && hasil.galat).toContain('terlalu besar');
  });

  test('berkas biner ditolak jelas', async () => {
    const biner = new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0, 1, 2])], 'data.xlsx');
    const hasil = await csvDariForm({ berkas: biner, csv: '' });
    expect('galat' in hasil && hasil.galat).toContain('bukan berkas teks CSV');
  });

  test('dekodeTeksCsv: teks biasa lolos, biner null', () => {
    expect(dekodeTeksCsv(new TextEncoder().encode('a,b\n1,2'))).toBe('a,b\n1,2');
    expect(dekodeTeksCsv(new Uint8Array([0xff, 0xfe, 0x00, 0x01]))).toBeNull();
  });
});

describe('parseMuridCsv', () => {
  test('header, titik koma, L/P, baris gagal beralasan', () => {
    const hasil = parseMuridCsv([
      'nis;nama;kelas;L/P',
      '9001;Budi;7-1;L',
      '9002;Sari;7-1;Perempuan',
      '9003;;7-1;L',
      '9004;Dodi;7-1;X',
    ].join('\n'));
    expect(hasil.rows.map((r) => r.nis)).toEqual(['9001', '9002']);
    expect(hasil.rows[1].jk).toBe('P');
    expect(hasil.errors.length).toBe(2);
    expect(hasil.errors[0].alasan).toContain('tidak lengkap');
    expect(hasil.errors[1].alasan).toContain('Jenis kelamin');
  });

  test('CSV kosong jadi baris gagal, bukan diam', () => {
    const hasil = parseMuridCsv('');
    expect(hasil.rows.length).toBe(0);
    expect(hasil.errors[0].alasan).toContain('CSV kosong');
  });
});
