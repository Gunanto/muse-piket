import { describe, test, expect, beforeAll, afterAll } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import mysql from 'mysql2/promise';
import { app } from '../src/index';
import { hashPassword, mutasiDitolakHanyaLihat } from '../src/auth';
import { resetNamaSekolahUntukTes } from '../src/sekolah';

// Guru hanya-lihat (1.17.5): pengawas/kepala sekolah murni masuk
// sebagai GURU ber-flag hanya_lihat=1 — cakupan lihat semua kelas,
// semua mutasi ditolak server (gerbang global), kecuali keluar +
// ganti kata sandi sendiri. Guru biasa tetap penuh. Database uji
// terpisah; TIDAK PERNAH produksi.
const DB = process.env.DB_NAME || 'muse_piket_hanya_lihat_test';
const cfg = {
  host: '127.0.0.1', port: 3306, user: 'root', password: '',
  database: DB, multipleStatements: true,
};

let conn: any;
let pengawasCookie = '';
let guruCookie = '';
let kelasId = 0;
let muridId = 0;

async function login(username: string): Promise<string> {
  const r = await app.handle(new Request('http://localhost/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password: 'sandi123' }),
  }));
  expect(r.status).toBe(200);
  return (r.headers.get('set-cookie') || '').split(';')[0];
}

function get(path: string, cookie: string) {
  return app.handle(new Request(`http://localhost${path}`, {
    headers: { Cookie: cookie },
  }));
}

function post(path: string, cookie: string, body: unknown, jsonBody = true) {
  return app.handle(new Request(`http://localhost${path}`, {
    method: 'POST',
    headers: {
      Cookie: cookie,
      'Content-Type': jsonBody ? 'application/json' : 'application/x-www-form-urlencoded',
    },
    body: jsonBody ? JSON.stringify(body) : String(body),
  }));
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
  const sandi = await hashPassword('sandi123');
  await conn.query(
    'INSERT INTO users (username, password_hash, nama, peran, hanya_lihat) VALUES (?, ?, ?, ?, ?), (?, ?, ?, ?, ?)',
    ['pengawas-uji', sandi, 'Pengawas Uji', 'GURU', 1, 'guru-uji', sandi, 'Guru Uji', 'GURU', 0],
  );
  const [k]: any = await conn.query(
    'INSERT INTO kelas (nama, tahun_ajaran) VALUES (?, ?)', ['7.1', '2026/2027'],
  );
  kelasId = Number(k.insertId);
  const [m]: any = await conn.query(
    'INSERT INTO murid (nis, nama, kelas_id, aktif) VALUES (?, ?, ?, 1)',
    ['H001', 'Murid Hanya Lihat', kelasId],
  );
  muridId = Number(m.insertId);
  pengawasCookie = await login('pengawas-uji');
  guruCookie = await login('guru-uji');
}, 60000);

afterAll(async () => {
  resetNamaSekolahUntukTes();
  await conn?.end();
});

describe('gerbang mutasi hanya-lihat (unit)', () => {
  test('non-GET ditolak kecuali keluar/ganti sandi; GET WA ikut ditolak', () => {
    expect(mutasiDitolakHanyaLihat('POST', '/api/scan')).toBe(true);
    expect(mutasiDitolakHanyaLihat('PUT', '/api/sesi/1/kehadiran')).toBe(true);
    expect(mutasiDitolakHanyaLihat('DELETE', '/api/sesi/1')).toBe(true);
    expect(mutasiDitolakHanyaLihat('GET', '/wa/hubungi')).toBe(true);
    expect(mutasiDitolakHanyaLihat('GET', '/absensi')).toBe(false);
    expect(mutasiDitolakHanyaLihat('POST', '/api/auth/logout')).toBe(false);
    expect(mutasiDitolakHanyaLihat('POST', '/ganti-sandi')).toBe(false);
  });
});

describe('pengawas hanya-lihat (integrasi)', () => {
  test('beranda tampil berlabel Hanya lihat, tanpa menu Scan', async () => {
    const r = await get('/', pengawasCookie);
    expect(r.status).toBe(200);
    const html = await r.text();
    expect(html).toContain('Hanya lihat');
    expect(html).toContain('hanya lihat semua kelas');
    expect(html).not.toContain('href="/scan"');
  });

  test('melihat ringkasan + Belum Absen semua kelas', async () => {
    const ringkasan = await get('/api/absensi/ringkasan', pengawasCookie);
    expect(ringkasan.status).toBe(200);
    const belum = await get('/api/belum-absen', pengawasCookie);
    expect(belum.status).toBe(200);
    const data: any = await belum.json();
    expect(JSON.stringify(data)).toContain('Murid Hanya Lihat');
    const halaman = await get('/perlu-dihubungi', pengawasCookie);
    expect(halaman.status).toBe(200);
    expect(await halaman.text()).toContain('hanya lihat');
  });

  test('membuka halaman kelas tidak membuat sesi/baris baru', async () => {
    const r = await get(`/absensi?kelasId=${kelasId}`, pengawasCookie);
    expect(r.status).toBe(200);
    const [rows]: any = await conn.query('SELECT COUNT(*) AS n FROM sesi_absensi');
    expect(Number(rows[0].n)).toBe(0);
  });

  test('semua mutasi ditolak 403 berpesan bahasa manusia', async () => {
    const scan = await post('/api/scan', pengawasCookie, { token: 'gza_x' });
    expect(scan.status).toBe(403);
    expect((await scan.json() as any).error).toContain('hanya lihat');

    const sesi = await post('/api/sesi', pengawasCookie, { kelasId });
    expect(sesi.status).toBe(403);

    const simpan = await post('/absensi/simpan', pengawasCookie, 'sesiId=1', false);
    expect(simpan.status).toBe(403);
    expect(await simpan.text()).toContain('Hanya lihat');

    const kartu = await post('/kartu/terbitkan', pengawasCookie, `muridId=${muridId}`, false);
    expect(kartu.status).toBe(403);

    const izin = await post('/izin-pulang', pengawasCookie, `muridId=${muridId}`, false);
    expect(izin.status).toBe(403);

    const wa = await get(`/wa/hubungi?muridId=${muridId}&jenis=ALPA&tujuan=MURID`, pengawasCookie);
    expect(wa.status).toBe(403);
    const [log]: any = await conn.query('SELECT COUNT(*) AS n FROM wa_hubungi_log');
    expect(Number(log[0].n)).toBe(0);
  });

  test('ganti kata sandi sendiri + keluar tetap boleh', async () => {
    const ganti = await post('/ganti-sandi', pengawasCookie, 'password=sandi456', false);
    expect(ganti.status).toBe(302);
    const keluar = await post('/api/auth/logout', pengawasCookie, {});
    expect(keluar.status).toBe(200);
  });

  test('guru biasa tetap penuh: membuka sesi jalan', async () => {
    const sesi = await post('/api/sesi', guruCookie, { kelasId });
    expect(sesi.status).toBe(200);
    const [rows]: any = await conn.query('SELECT COUNT(*) AS n FROM sesi_absensi');
    expect(Number(rows[0].n)).toBe(1);
    const beranda = await get('/', guruCookie);
    expect(await beranda.text()).toContain('href="/scan"');
  });
});
