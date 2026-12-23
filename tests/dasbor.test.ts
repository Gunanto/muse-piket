import { describe, test, expect, beforeAll, afterAll } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import mysql from 'mysql2/promise';
import { app } from '../src/index';
import { hashPassword } from '../src/auth';
import { APP_VERSION, CSS } from '../src/views';
import { resetNamaSekolahUntukTes } from '../src/sekolah';

// Kartu dasbor warna-warni teks di tengah (1.17.4, pola GezyAsko
// 0.2.1): enam kartu status kehadiran hari ini, hitungan hanya
// murid aktif pada kelas periode berjalan. Baris kelas periode
// lama/mendatang dan murid nonaktif tidak boleh ikut terhitung;
// kelas manual tanpa rentang periode (sekolah mandiri) tetap
// dihitung. Database uji terpisah; TIDAK PERNAH produksi. DB_NAME
// dari environment (suite penuh memakai muse_piket_test), bawaan
// muse_piket_dasbor_test untuk jalan sendiri.
const DB = process.env.DB_NAME || 'muse_piket_dasbor_test';
const cfg = {
  host: '127.0.0.1', port: 3306, user: 'root', password: '',
  database: DB, multipleStatements: true,
};

let conn: any;
let guruCookie = '';

// Tanggal hari ini zona Asia/Jakarta (sama seperti todayStr aplikasi).
function hariIniWib(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
}

function geserHari(tanggal: string, hari: number): string {
  const d = new Date(`${tanggal}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + hari);
  return d.toISOString().slice(0, 10);
}

async function buatKelas(
  nama: string, semester: string | null,
  mulai: string | null, selesai: string | null,
): Promise<number> {
  const [r]: any = await conn.query(
    'INSERT INTO kelas (nama, tahun_ajaran, semester, periode_mulai, periode_selesai) VALUES (?, ?, ?, ?, ?)',
    [nama, '2026/2027', semester, mulai, selesai],
  );
  return Number(r.insertId);
}

async function buatMurid(nis: string, kelasId: number, aktif = 1): Promise<number> {
  const [r]: any = await conn.query(
    'INSERT INTO murid (nis, nama, kelas_id, aktif) VALUES (?, ?, ?, ?)',
    [nis, `Murid ${nis}`, kelasId, aktif],
  );
  return Number(r.insertId);
}

beforeAll(async () => {
  resetNamaSekolahUntukTes();
  const admin = await mysql.createConnection({ ...cfg, database: undefined });
  await admin.query(`DROP DATABASE IF EXISTS ${DB}; CREATE DATABASE ${DB} CHARACTER SET utf8mb4`);
  await admin.end();
  conn = await mysql.createConnection(cfg);
  for (const f of readdirSync(new URL('../migrations', import.meta.url).pathname).filter((x: string) => x.endsWith('.sql')).sort()) {
    await conn.query(readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  }
  const [g]: any = await conn.query(
    'INSERT INTO users (username, password_hash, nama, peran) VALUES (?, ?, ?, ?)',
    ['guru-dasbor', await hashPassword('sandi123'), 'Guru Dasbor', 'GURU'],
  );
  const guruId = Number(g.insertId);

  const hariIni = hariIniWib();
  // Kelas periode berjalan: rentang mencakup hari ini.
  const kelasKini = await buatKelas(
    '7.1', 'Ganjil 2026/2027', geserHari(hariIni, -30), geserHari(hariIni, 30),
  );
  // Kelas periode lama: rentang sudah lewat, masih ada murid aktif
  // tertinggal di dalamnya — tidak boleh ikut hitungan hari ini.
  const kelasLama = await buatKelas(
    '7.1', 'Genap 2025/2026', geserHari(hariIni, -210), geserHari(hariIni, -31),
  );
  // Kelas periode mendatang: belum mulai.
  const kelasDepan = await buatKelas(
    '8.1', 'Genap 2026/2027', geserHari(hariIni, 31), geserHari(hariIni, 210),
  );
  // Kelas manual sekolah mandiri: tanpa semester/rentang periode.
  const kelasManual = await buatKelas('9.9', null, null, null);

  const hadir = await buatMurid('D001', kelasKini);
  const sakit = await buatMurid('D002', kelasKini);
  await buatMurid('D003', kelasKini); // aktif, belum absen
  await buatMurid('D004', kelasKini, 0); // nonaktif: tidak dihitung
  await buatMurid('D005', kelasLama); // aktif di kelas lama
  await buatMurid('D006', kelasLama);
  await buatMurid('D007', kelasDepan); // aktif di kelas mendatang
  await buatMurid('D008', kelasManual); // aktif, belum absen

  const [s]: any = await conn.query(
    'INSERT INTO sesi_absensi (kelas_id, jadwal_id, tanggal, dibuka_oleh, status) VALUES (?, NULL, ?, ?, ?)',
    [kelasKini, hariIni, guruId, 'DIBUKA'],
  );
  const sesiId = Number(s.insertId);
  await conn.query(
    'INSERT INTO kehadiran (sesi_id, murid_id, status, jam_hadir) VALUES (?, ?, ?, ?), (?, ?, ?, NULL)',
    [sesiId, hadir, 'HADIR', '06:55:00', sesiId, sakit, 'SAKIT'],
  );

  const r = await app.handle(new Request('http://localhost/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'guru-dasbor', password: 'sandi123' }),
  }));
  expect(r.status).toBe(200);
  guruCookie = (r.headers.get('set-cookie') || '').split(';')[0];
}, 60000);

afterAll(async () => {
  resetNamaSekolahUntukTes();
  await conn?.end();
});

describe('kartu dasbor warna-warni (1.17.4)', () => {
  test('versi 1.18.1', () => {
    expect(APP_VERSION).toBe('1.18.1');
  });

  test('CSS kartu gradasi teks tengah pola GezyAsko', () => {
    expect(CSS).toContain('.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr))');
    expect(CSS).toContain('text-align:center;color:#fff');
    expect(CSS).toContain('.stat:nth-child(6n+1){background:linear-gradient(135deg,#2563eb,#1d4ed8)}');
    expect(CSS).toContain('.stat:nth-child(6n+6){background:linear-gradient(135deg,#0891b2,#0e7490)}');
    expect(CSS).toContain('.stat b{display:block;font-size:30px');
  });

  test('hitungan hanya murid aktif periode berjalan + kelas manual', async () => {
    const r = await app.handle(new Request('http://localhost/api/absensi/ringkasan', {
      headers: { Cookie: guruCookie },
    }));
    expect(r.status).toBe(200);
    const d: any = await r.json();
    // 3 aktif kelas kini + 1 aktif kelas manual; murid nonaktif,
    // 2 murid kelas lama, dan 1 murid kelas mendatang tidak ikut.
    expect(d.total).toEqual({
      total: 4, hadir: 1, terlambat: 0, sakit: 1, izin: 0, alpa: 0, belum: 2,
    });
    const namaKelas = d.perKelas.map((k: any) => k.kelas);
    expect(namaKelas).toContain('7.1 · Ganjil 2026/2027');
    expect(namaKelas).not.toContain('7.1 · Genap 2025/2026');
    expect(namaKelas).not.toContain('8.1 · Genap 2026/2027');
  });

  test('beranda menampilkan enam kartu berlabel periode aktif', async () => {
    const r = await app.handle(new Request('http://localhost/', {
      headers: { Cookie: guruCookie },
    }));
    expect(r.status).toBe(200);
    const teks = await r.text();
    expect(teks).toContain('Periode aktif: <b>Ganjil 2026/2027</b>');
    expect(teks).toContain('hitungan hanya murid aktif pada periode ini, dari 4 murid aktif');
    expect(teks).toContain('<div class="cards">');
    for (const label of ['Hadir', 'Terlambat', 'Sakit', 'Izin', 'Alpa', 'Belum absen']) {
      expect(teks).toContain(`<span>${label}</span>`);
    }
    expect(teks).toContain('<b>1</b><span>Hadir</span>');
    expect(teks).toContain('<b>2</b><span>Belum absen</span>');
    // Kartu besar Belum absen lama sudah menyatu ke kisi kartu.
    expect(teks).not.toContain('<p class="big">');
  });
});
