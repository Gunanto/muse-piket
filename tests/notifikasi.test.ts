import { describe, test, expect, beforeAll, afterAll } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import mysql from 'mysql2/promise';
import { app } from '../src/index';
import { hashPassword, mutasiDitolakHanyaLihat } from '../src/auth';
import { APP_VERSION, CSS, layout } from '../src/views';
import { hariDariTanggal } from '../src/db';
import {
  periksaBelumAbsenLewatBatas, notifikasiBarisGagalSync,
  jumlahBelumDibaca, daftarNotifikasi,
} from '../src/notifikasi';
import { resetNamaSekolahUntukTes } from '../src/sekolah';

// Notifikasi lonceng header (1.18.0, perintah Pak Gun 23 Des 2026):
// angka belum dibaca + panel daftar + klik menuju halaman terkait
// + tandai dibaca per notifikasi/semua, tersimpan di database
// aplikasi (migrasi 013) sehingga mode mandiri tetap jalan.
// Peristiwa: (1) murid Belum Absen lewat jam batas -> guru piket
// bertugas + wali kelasnya, satu per kelas per hari per penerima
// (kunci dedup anti spam); (2) sinkronisasi Baris Gagal -> admin,
// pelaku sendiri tidak dinotifikasi. Database uji terpisah; TIDAK
// PERNAH produksi. DB_NAME dari environment (suite penuh memakai
// muse_piket_test), bawaan muse_piket_notifikasi_test.
const DB = process.env.DB_NAME || 'muse_piket_notifikasi_test';
const cfg = {
  host: '127.0.0.1', port: 3306, user: 'root', password: '',
  database: DB, multipleStatements: true,
};

// Tanggal uji tetap (Senin) supaya jadwal piket deterministik;
// hari-dalam-minggunya dihitung, tidak ditebak.
const TANGGAL = '2026-12-21';

let conn: any;
const id: Record<string, number> = {};
let piketCookie = '';

async function buatPengguna(
  username: string, nama: string, peran: string, hanyaLihat = 0,
): Promise<number> {
  const [r]: any = await conn.query(
    'INSERT INTO users (username, password_hash, nama, peran, hanya_lihat) VALUES (?, ?, ?, ?, ?)',
    [username, await hashPassword('sandi123'), nama, peran, hanyaLihat],
  );
  return Number(r.insertId);
}

async function buatKelas(
  nama: string, waliId: number | null,
  mulai: string | null, selesai: string | null,
): Promise<number> {
  const [r]: any = await conn.query(
    `INSERT INTO kelas (nama, tahun_ajaran, semester, periode_mulai, periode_selesai, wali_kelas_id)
     VALUES (?, '2026/2027', 'Ganjil 2026/2027', ?, ?, ?)`,
    [nama, mulai, selesai, waliId],
  );
  return Number(r.insertId);
}

async function buatMurid(nis: string, kelasId: number): Promise<void> {
  await conn.query(
    'INSERT INTO murid (nis, nama, kelas_id, aktif) VALUES (?, ?, ?, 1)',
    [nis, `Murid ${nis}`, kelasId],
  );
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

  id.admin1 = await buatPengguna('admin-notif-1', 'Admin Satu', 'ADMIN');
  id.admin2 = await buatPengguna('admin-notif-2', 'Admin Dua', 'ADMIN');
  id.piket = await buatPengguna('piket-notif', 'Guru Piket', 'GURU');
  id.wali = await buatPengguna('wali-notif', 'Wali Kelas', 'GURU');
  id.lain = await buatPengguna('lain-notif', 'Guru Lain', 'GURU');
  id.pengawas = await buatPengguna('pengawas-notif', 'Pengawas', 'GURU', 1);

  // Guru piket bertugas pada hari tanggal uji; pengawas juga
  // tercantum di jadwal piket hari itu (tidak boleh dinotifikasi:
  // hanya-lihat bukan piket, 1.17.5).
  const hari = hariDariTanggal(TANGGAL);
  await conn.query(
    'INSERT INTO jadwal_piket (hari, guru_id) VALUES (?, ?), (?, ?)',
    [hari, id.piket, hari, id.pengawas],
  );

  // Kelas periode berjalan mencakup tanggal uji; kelas lama
  // rentangnya sudah lewat (murid aktif tertinggal tidak boleh
  // melahirkan notifikasi).
  const kelas71 = await buatKelas('7.1', id.wali, '2026-07-01', '2026-12-31');
  const kelas72 = await buatKelas('7.2', null, '2026-07-01', '2026-12-31');
  const kelasLama = await buatKelas('7.1', id.wali, '2026-01-01', '2026-06-30');
  id.kelas71 = kelas71;
  await buatMurid('N001', kelas71);
  await buatMurid('N002', kelas71);
  await buatMurid('N003', kelas71);
  await buatMurid('N004', kelas72);
  await buatMurid('N005', kelas72);
  await buatMurid('N006', kelasLama);

  const r = await app.handle(new Request('http://localhost/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'piket-notif', password: 'sandi123' }),
  }));
  expect(r.status).toBe(200);
  piketCookie = (r.headers.get('set-cookie') || '').split(';')[0];
}, 60000);

afterAll(async () => {
  resetNamaSekolahUntukTes();
  await conn?.end();
});

describe('notifikasi lonceng (1.18.0)', () => {
  test('versi 1.18.0', () => {
    expect(APP_VERSION).toBe('1.18.0');
  });

  test('header punya lonceng berangka + panel daftar', () => {
    const html = layout('Beranda', { nama: 'Guru Piket', peran: 'GURU' } as any, '');
    expect(html).toContain('id="notifBtn"');
    expect(html).toContain('id="notifBadge"');
    expect(html).toContain('id="notifPanel"');
    expect(html).toContain('id="notifIsi"');
    expect(html).toContain('Tandai semua sudah dibaca');
    expect(html).toContain("/api/notifikasi");
    expect(CSS).toContain('.notif-badge');
    expect(CSS).toContain('.notif-item');
    // Placeholder lama sudah diganti sistem sungguhan.
    expect(html).not.toContain('belum ada sistem notifikasi');
  });

  test('sebelum jam batas tidak melahirkan notifikasi', async () => {
    const baru = await periksaBelumAbsenLewatBatas({
      tanggal: TANGGAL, menitSekarang: 7 * 60 + 59, jamBatas: '08:00',
    });
    expect(baru).toBe(0);
    expect(await jumlahBelumDibaca(id.piket)).toBe(0);
  });

  test('lewat jam batas: piket semua kelas, wali kelasnya saja', async () => {
    const baru = await periksaBelumAbsenLewatBatas({
      tanggal: TANGGAL, menitSekarang: 8 * 60, jamBatas: '08:00',
    });
    // Piket: 7.1 + 7.2. Wali: 7.1 saja. Kelas lama dilewati.
    expect(baru).toBe(3);
    expect(await jumlahBelumDibaca(id.piket)).toBe(2);
    expect(await jumlahBelumDibaca(id.wali)).toBe(1);
    expect(await jumlahBelumDibaca(id.lain)).toBe(0);
    expect(await jumlahBelumDibaca(id.pengawas)).toBe(0);
    expect(await jumlahBelumDibaca(id.admin1)).toBe(0);

    const daftar = await daftarNotifikasi(id.wali);
    expect(daftar.length).toBe(1);
    expect(daftar[0].jenis).toBe('belum_absen');
    expect(daftar[0].judul).toContain('3 murid kelas 7.1');
    expect(daftar[0].tautan).toBe(`/absensi?kelasId=${id.kelas71}&filter=belum`);
  });

  test('pemeriksaan ulang hari yang sama tidak menumpuk spam', async () => {
    const baru = await periksaBelumAbsenLewatBatas({
      tanggal: TANGGAL, menitSekarang: 10 * 60, jamBatas: '08:00',
    });
    expect(baru).toBe(0);
    expect(await jumlahBelumDibaca(id.piket)).toBe(2);
    expect(await jumlahBelumDibaca(id.wali)).toBe(1);
  });

  test('API daftar + tandai dibaca per notifikasi dan semua', async () => {
    const r = await app.handle(new Request('http://localhost/api/notifikasi', {
      headers: { Cookie: piketCookie },
    }));
    expect(r.status).toBe(200);
    const d: any = await r.json();
    expect(d.ok).toBe(true);
    expect(d.belumDibaca).toBe(2);
    expect(d.notifikasi.length).toBe(2);
    expect(d.notifikasi[0].judul).toContain('Belum Absen');
    expect(d.notifikasi[0].dibaca).toBe(false);

    // Tandai satu.
    const satu = await app.handle(new Request(
      `http://localhost/api/notifikasi/${d.notifikasi[0].id}/dibaca`,
      { method: 'POST', headers: { Cookie: piketCookie } },
    ));
    expect(satu.status).toBe(200);
    expect((await satu.json() as any).belumDibaca).toBe(1);

    // Notifikasi milik wali tidak bisa ditandai lewat akun piket.
    const milikWali = (await daftarNotifikasi(id.wali))[0];
    await app.handle(new Request(
      `http://localhost/api/notifikasi/${milikWali.id}/dibaca`,
      { method: 'POST', headers: { Cookie: piketCookie } },
    ));
    expect(await jumlahBelumDibaca(id.wali)).toBe(1);

    // Tandai semua.
    const semua = await app.handle(new Request(
      'http://localhost/api/notifikasi/dibaca-semua',
      { method: 'POST', headers: { Cookie: piketCookie } },
    ));
    expect(semua.status).toBe(200);
    expect((await semua.json() as any).belumDibaca).toBe(0);
    expect(await jumlahBelumDibaca(id.piket)).toBe(0);
    // Wali tidak ikut tertandai.
    expect(await jumlahBelumDibaca(id.wali)).toBe(1);
  });

  test('tanpa login API notifikasi ditolak', async () => {
    const r = await app.handle(new Request('http://localhost/api/notifikasi'));
    expect(r.status).toBe(401);
  });

  test('Baris Gagal sinkronisasi: admin lain dapat, pelaku tidak', async () => {
    const baru = await notifikasiBarisGagalSync({
      runId: 9001, mode: 'terapkan', jumlahGagal: 4, pelakuUserId: id.admin1,
    });
    expect(baru).toBe(1);
    expect(await jumlahBelumDibaca(id.admin1)).toBe(0);
    expect(await jumlahBelumDibaca(id.admin2)).toBe(1);
    const daftar = await daftarNotifikasi(id.admin2);
    expect(daftar[0].jenis).toBe('sync_baris_gagal');
    expect(daftar[0].judul).toContain('4 Baris Gagal');
    expect(daftar[0].tautan).toBe('/admin/sinkronisasi');

    // Run yang sama tidak dinotifikasi dua kali ke penerima sama.
    expect(await notifikasiBarisGagalSync({
      runId: 9001, mode: 'terapkan', jumlahGagal: 4, pelakuUserId: id.admin1,
    })).toBe(0);
    expect(await jumlahBelumDibaca(id.admin1)).toBe(0);
    expect(await jumlahBelumDibaca(id.admin2)).toBe(1);

    // Simulasi dan run bersih tidak melahirkan notifikasi.
    expect(await notifikasiBarisGagalSync({
      runId: 9002, mode: 'simulasi', jumlahGagal: 4, pelakuUserId: null,
    })).toBe(0);
    expect(await notifikasiBarisGagalSync({
      runId: 9003, mode: 'terapkan', jumlahGagal: 0, pelakuUserId: null,
    })).toBe(0);

    // Sinkronisasi otomatis (tanpa pelaku): semua admin dapat.
    expect(await notifikasiBarisGagalSync({
      runId: 9004, mode: 'terapkan', jumlahGagal: 2, pelakuUserId: null,
    })).toBe(2);
    expect(await jumlahBelumDibaca(id.admin1)).toBe(1);
    expect(await jumlahBelumDibaca(id.admin2)).toBe(2);
  });

  test('akun hanya-lihat boleh menandai notifikasinya sendiri', () => {
    expect(mutasiDitolakHanyaLihat('POST', '/api/notifikasi/1/dibaca')).toBe(false);
    expect(mutasiDitolakHanyaLihat('POST', '/api/notifikasi/dibaca-semua')).toBe(false);
    expect(mutasiDitolakHanyaLihat('POST', '/api/scan')).toBe(true);
  });
});
