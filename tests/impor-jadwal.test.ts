import { describe, expect, test } from 'bun:test';
import {
  belahBarisCsv,
  parseHari,
  parseJam,
  parseJadwalCsv,
  parsePiketCsv,
  matchKelas,
  matchGuru,
  jadwalBentrok,
} from '../src/impor-jadwal';

describe('belahBarisCsv', () => {
  test('koma, titik koma, tab, dan kutip', () => {
    expect(belahBarisCsv('7.1,123,Matematika')).toEqual(['7.1', '123', 'Matematika']);
    expect(belahBarisCsv('7.1;123;Matematika')).toEqual(['7.1', '123', 'Matematika']);
    expect(belahBarisCsv('7.1\t123\tMatematika')).toEqual(['7.1', '123', 'Matematika']);
    expect(belahBarisCsv('"7.1","Guru, Satu",Matematika')).toEqual(['7.1', 'Guru, Satu', 'Matematika']);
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
  });
});

describe('parseJadwalCsv', () => {
  test('header dilewati, varian kelas/hari/jam diterima', () => {
    const hasil = parseJadwalCsv(
      'kelas,guru,mapel,hari,jam_mulai,jam_selesai\n' +
      '7.1,196805121994121001,Matematika,Senin,07:00,08:20\n' +
      'VII-2,196805121994121001,Matematika,2,07.00,08.20\n',
    );
    expect(hasil.errors).toEqual([]);
    expect(hasil.rows).toHaveLength(2);
    expect(hasil.rows[0]).toMatchObject({ baris: 2, kelas: '7.1', hari: 1, jamMulai: '07:00' });
    expect(hasil.rows[1]).toMatchObject({ baris: 3, kelas: 'VII-2', hari: 2, jamSelesai: '08:20' });
  });

  test('tanpa header, titik koma Excel Indonesia', () => {
    const hasil = parseJadwalCsv('7-1;123456;Bahasa Indonesia;Rabu;08:20;09:40');
    expect(hasil.errors).toEqual([]);
    expect(hasil.rows[0]).toMatchObject({ kelas: '7-1', guru: '123456', hari: 3 });
  });

  test('urutan kolom mengikuti header', () => {
    const hasil = parseJadwalCsv(
      'hari,kelas,guru,mapel,jam_mulai,jam_selesai\nSenin,7.1,123,Matematika,07:00,08:20',
    );
    expect(hasil.errors).toEqual([]);
    expect(hasil.rows[0]).toMatchObject({ kelas: '7.1', guru: '123', hari: 1 });
  });

  test('baris rusak dilaporkan beralasan, baris baik tetap jalan', () => {
    const hasil = parseJadwalCsv(
      '7.1,123,Matematika,Senin,08:20,07:00\n' + // selesai sebelum mulai
      '7.1,123,Matematika\n' + // kolom kurang
      '7.1,123,Matematika,Kemarin,07:00,08:20\n' + // hari tidak dikenal
      '7.1,123,Matematika,Senin,pagi,08:20\n' + // jam tidak valid
      '7.1,123,Matematika,Senin,07:00,08:20\n',
    );
    expect(hasil.rows).toHaveLength(1);
    expect(hasil.errors).toHaveLength(4);
    expect(hasil.errors[0].alasan).toContain('sesudah jam mulai');
    expect(hasil.errors[1].alasan).toContain('tidak lengkap');
    expect(hasil.errors[2].alasan).toContain('tidak dikenal');
    expect(hasil.errors[3].alasan).toContain('tidak valid');
    expect(hasil.errors.map((e) => e.baris)).toEqual([1, 2, 3, 4]);
  });

  test('duplikat persis dalam berkas dilewati + dicatat, duplikat beda jam selesai gagal', () => {
    const hasil = parseJadwalCsv(
      '7.1,123,Matematika,Senin,07:00,08:20\n' +
      'VII-1,123,Matematika,Senin,07:00,08:20\n' +
      '7-1,123,Matematika,Senin,07:00,09:00\n',
    );
    expect(hasil.rows).toHaveLength(1);
    expect(hasil.dilewati).toBe(1);
    expect(hasil.catatan[0]).toContain('duplikat persis');
    expect(hasil.errors).toHaveLength(1);
    expect(hasil.errors[0].alasan).toContain('jam selesai beda');
  });

  test('CSV kosong gagal beralasan', () => {
    const hasil = parseJadwalCsv('  \n\n');
    expect(hasil.rows).toEqual([]);
    expect(hasil.errors[0].alasan).toContain('kosong');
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
});

describe('matchKelas', () => {
  const daftar = [
    { id: 1, nama: '7-1', semester: 'Genap 2026/2027', central_id: 11 },
    { id: 2, nama: '7.2', semester: 'Genap 2026/2027', central_id: 12 },
    { id: 3, nama: 'VII-6', semester: null, central_id: null },
  ];

  test('kode kanonis dan varian cocok ke nama lokal', () => {
    expect(matchKelas(daftar, '7.1').kelas?.id).toBe(1);
    expect(matchKelas(daftar, 'VII-1').kelas?.id).toBe(1);
    expect(matchKelas(daftar, '7-2').kelas?.id).toBe(2);
    expect(matchKelas(daftar, '7.6').kelas?.id).toBe(3);
    expect(matchKelas(daftar, 'vii-6').kelas?.id).toBe(3);
  });

  test('tidak ditemukan gagal beralasan, tidak dibuat diam-diam', () => {
    const hasil = matchKelas(daftar, '9.9');
    expect(hasil.kelas).toBeNull();
    expect(hasil.alasan).toContain('tidak ditemukan');
    expect(hasil.alasan).toContain('Sinkronisasi');
  });

  test('ambigu: baris tertaut pusat menang, selain itu dilaporkan', () => {
    const ganda = [
      { id: 4, nama: '7.1', semester: 'Ganjil 2025/2026', central_id: null },
      { id: 5, nama: '7-1', semester: 'Genap 2026/2027', central_id: 11 },
    ];
    expect(matchKelas(ganda, '7.1').kelas?.id).toBe(5);
    const samaSamaLokal = [
      { id: 6, nama: '7.1', semester: null, central_id: null },
      { id: 7, nama: '7-1', semester: null, central_id: null },
    ];
    const hasil = matchKelas(samaSamaLokal, 'VII-1');
    expect(hasil.kelas).toBeNull();
    expect(hasil.alasan).toContain('ambigu');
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

describe('jadwalBentrok', () => {
  const daftar = [
    {
      id: 1, kelas_id: 10, guru_id: 20, mapel: 'Matematika', hari: 1,
      jam_mulai: '07:00:00', jam_selesai: '08:20:00',
      kelas_nama: '7-1', guru_nama: 'Gunanto',
    },
  ];

  test('kelas sama tumpang tindih bentrok, jam bersebelahan tidak', () => {
    expect(jadwalBentrok(daftar, {
      kelas_id: 10, guru_id: 99, hari: 1, jamMulai: '08:00', jamSelesai: '09:00',
    })?.jenis).toBe('kelas');
    expect(jadwalBentrok(daftar, {
      kelas_id: 10, guru_id: 99, hari: 1, jamMulai: '08:20', jamSelesai: '09:40',
    })).toBeNull();
  });

  test('guru sama di kelas lain bentrok, hari lain tidak', () => {
    expect(jadwalBentrok(daftar, {
      kelas_id: 11, guru_id: 20, hari: 1, jamMulai: '07:30', jamSelesai: '08:30',
    })?.jenis).toBe('guru');
    expect(jadwalBentrok(daftar, {
      kelas_id: 11, guru_id: 20, hari: 2, jamMulai: '07:30', jamSelesai: '08:30',
    })).toBeNull();
  });

  test('dirinya sendiri diabaikan saat memperbarui', () => {
    expect(jadwalBentrok(daftar, {
      kelas_id: 10, guru_id: 20, hari: 1, jamMulai: '07:00', jamSelesai: '08:40',
    }, 1)).toBeNull();
  });
});
