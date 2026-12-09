import { describe, test, expect, beforeAll } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import mysql from 'mysql2/promise';
import { app } from '../src/index';
import { hashPassword } from '../src/auth';
import { newQrToken, tokenHash } from '../src/qr';

// Database uji terpisah (muse_piket_test); TIDAK PERNAH database produksi.
// DB_NAME harus diberikan lewat environment saat menjalankan tes, karena pool
// dibuat saat modul src/db.ts diimpor.
const cfg = {
  host: '127.0.0.1', port: 3306, user: 'root', password: '',
  database: 'muse_piket_test', multipleStatements: true,
};

let tokens: string[] = [];
let jadwalId = 0;
let guruCookie = '';
let piketCookie = '';
let piket2Cookie = '';
let adminCookie = '';
let muridCookie = '';
let ortuCookie = '';
let sesiId = 0;
const today = new Date();
const tgl = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
const jamMulaiBesok = (() => {
  const d = new Date(Date.now() + 60 * 60 * 1000);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:00`;
})();

/** Hari-dalam-minggu (1=Senin..7=Minggu) dari tanggal 'YYYY-MM-DD'. */
const hariDariTanggal = (s: string) => {
  const [y, m, d] = s.split('-').map(Number);
  return ((new Date(y, m - 1, d).getDay() + 6) % 7) + 1;
};

async function login(username: string, password: string): Promise<string> {
  const r = await app.handle(
    new Request('http://localhost/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    }),
  );
  expect(r.status).toBe(200);
  const setCookie = r.headers.get('set-cookie') || '';
  return setCookie.split(';')[0];
}

function req(path: string, method: string, cookie: string, body?: unknown) {
  return app.handle(
    new Request(`http://localhost${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: body ? JSON.stringify(body) : undefined,
    }),
  );
}

beforeAll(async () => {
  const admin = await mysql.createConnection({ ...cfg, database: undefined, multipleStatements: true });
  await admin.query('DROP DATABASE IF EXISTS muse_piket_test; CREATE DATABASE muse_piket_test CHARACTER SET utf8mb4');
  await admin.end();
  const conn = await mysql.createConnection(cfg);
  for (const f of readdirSync(new URL('../migrations', import.meta.url).pathname).filter((x: string) => x.endsWith('.sql')).sort()) {
    await conn.query(readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  }
  const mkUser = async (username: string, nama: string, peran: string, pw: string) => {
    const [r]: any = await conn.query(
      'INSERT INTO users (username, password_hash, nama, peran) VALUES (?, ?, ?, ?)',
      [username, await hashPassword(pw), nama, peran],
    );
    return Number(r.insertId);
  };
  const adminId = await mkUser('admin', 'Administrator', 'ADMIN', 'admin123');
  const guruId = await mkUser('guru-uji', 'Guru Uji', 'GURU', 'guru123');
  const piketId = await mkUser('piket-uji', 'Guru Piket Uji', 'GURU', 'piket123');
  const [kr]: any = await conn.query("INSERT INTO kelas (nama) VALUES ('VII-6')");
  const kelasId = Number(kr.insertId);
  const muridIds: number[] = [];
  for (let i = 1; i <= 5; i++) {
    const mu = await mkUser(`900000${i}`, `Uji ${i}`, 'MURID', `900000${i}`);
    const [mr]: any = await conn.query(
      'INSERT INTO murid (nis, nama, kelas_id, user_id) VALUES (?, ?, ?, ?)',
      [`900000${i}`, `Uji ${i}`, kelasId, mu],
    );
    muridIds.push(Number(mr.insertId));
    const token = newQrToken();
    tokens.push(token);
    await conn.query('INSERT INTO kartu_qr (murid_id, token_hash, status, diterbitkan_oleh) VALUES (?, ?, ?, ?)', [
      muridIds[i - 1], tokenHash(token), 'AKTIF', adminId,
    ]);
  }
  const ortuId = await mkUser('ortu-uji', 'Ortu Uji', 'ORTU', 'ortu123');
  await conn.query('INSERT INTO ortu_murid (ortu_user_id, murid_id, hubungan) VALUES (?, ?, ?)', [ortuId, muridIds[0], 'Ayah']);
  const [jr]: any = await conn.query(
    'INSERT INTO jadwal (kelas_id, guru_id, mapel, hari, jam_mulai, jam_selesai) VALUES (?, ?, ?, ?, ?, ?)',
    [kelasId, guruId, 'Matematika', 3, jamMulaiBesok, '23:59:00'],
  );
  jadwalId = Number(jr.insertId);
  // Piket diatur per hari: piket-uji dan piket2-uji sama-sama piket hari Kamis (2026-12-10).
  const hariKamis = hariDariTanggal('2026-12-10');
  const piket2Id = await mkUser('piket2-uji', 'Guru Piket Dua Uji', 'GURU', 'piket123');
  await conn.query('INSERT INTO jadwal_piket (hari, guru_id) VALUES (?, ?)', [hariKamis, piketId]);
  await conn.query('INSERT INTO jadwal_piket (hari, guru_id) VALUES (?, ?)', [hariKamis, piket2Id]);
  await conn.end();

  adminCookie = await login('admin', 'admin123');
  guruCookie = await login('guru-uji', 'guru123');
  piketCookie = await login('piket-uji', 'piket123');
  piket2Cookie = await login('piket2-uji', 'piket123');
  muridCookie = await login('9000001', '9000001');
  ortuCookie = await login('ortu-uji', 'ortu123');
}, 60000);

describe('auth', () => {
  test('login salah ditolak 401', async () => {
    const r = await app.handle(
      new Request('http://localhost/api/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'admin', password: 'salah' }),
      }),
    );
    expect(r.status).toBe(401);
  });
  test('tanpa login, API menolak 401', async () => {
    const r = await app.handle(new Request('http://localhost/api/jadwal/hari-ini'));
    expect(r.status).toBe(401);
  });
});

describe('sesi & scan', () => {
  test('buka sesi membuat 5 baris BELUM_ABSEN', async () => {
    const r = await req('/api/sesi', 'POST', guruCookie, { jadwalId, tanggal: tgl });
    const d: any = await r.json();
    expect(r.status).toBe(200);
    expect(d.ok).toBe(true);
    sesiId = d.sesiId;
    const k = await req(`/api/sesi/${sesiId}/kehadiran`, 'GET', guruCookie);
    const kd: any = await k.json();
    expect(kd.kehadiran).toHaveLength(5);
    expect(kd.kehadiran.every((x: any) => x.status === 'BELUM_ABSEN')).toBe(true);
  });

  test('scan valid tercatat HADIR (jadwal mulai 1 jam lagi)', async () => {
    const r = await req('/api/scan', 'POST', guruCookie, { sesiId, token: tokens[0], clientScanId: 'scan-1' });
    const d: any = await r.json();
    expect(r.status).toBe(200);
    expect(d.hasil).toBe('HADIR');
    expect(d.sudah).toBe(1);
    expect(d.total).toBe(5);
  });

  test('scan ganda token sama → SUDAH_TERCATAT tanpa baris baru', async () => {
    const r = await req('/api/scan', 'POST', guruCookie, { sesiId, token: tokens[0], clientScanId: 'scan-1b' });
    const d: any = await r.json();
    expect(d.hasil).toBe('SUDAH_TERCATAT');
    expect(d.sudah).toBe(1);
  });

  test('clientScanId sama dikirim ulang → SUDAH_TERCATAT (idempoten)', async () => {
    const r = await req('/api/scan', 'POST', guruCookie, { sesiId, token: tokens[0], clientScanId: 'scan-1' });
    const d: any = await r.json();
    expect(d.hasil).toBe('SUDAH_TERCATAT');
  });

  test('token tidak dikenal → TIDAK_DIKENAL', async () => {
    const r = await req('/api/scan', 'POST', guruCookie, { sesiId, token: 'gza_tidakada1234567890abcdef', clientScanId: 'scan-x' });
    const d: any = await r.json();
    expect(d.hasil).toBe('TIDAK_DIKENAL');
  });

  test('batch 10 item luring tersinkron tanpa ganda', async () => {
    const items = [
      { sesiId, token: tokens[1], clientScanId: 'b-1' },
      { sesiId, token: tokens[2], clientScanId: 'b-2' },
      { sesiId, token: tokens[1], clientScanId: 'b-1' }, // kirim ulang item yang sama
      { sesiId, token: tokens[3], clientScanId: 'b-3' },
      { sesiId, token: 'gza_tidakada1234567890abcdef', clientScanId: 'b-4' },
      { sesiId, token: tokens[4], clientScanId: 'b-5' },
      { sesiId, token: tokens[4], clientScanId: 'b-5' },
      { sesiId, token: tokens[2], clientScanId: 'b-6' },
      { sesiId, token: tokens[0], clientScanId: 'b-7' },
      { sesiId, token: tokens[3], clientScanId: 'b-8' },
    ];
    const r = await req('/api/scan/batch', 'POST', guruCookie, { items });
    const d: any = await r.json();
    expect(r.status).toBe(200);
    expect(d.hasil).toHaveLength(10);
    const k = await req(`/api/sesi/${sesiId}/kehadiran`, 'GET', guruCookie);
    const kd: any = await k.json();
    const hadir = kd.kehadiran.filter((x: any) => x.status === 'HADIR' || x.status === 'TERLAMBAT');
    expect(hadir).toHaveLength(5); // kelima murid tercatat tepat sekali
  });

  test('murid tanpa scan tetap BELUM_ABSEN — caranya: sesi kedua, 1 scan saja', async () => {
    const r = await req('/api/sesi', 'POST', guruCookie, { jadwalId, tanggal: '2026-12-10' });
    const d: any = await r.json();
    const sesi2 = d.sesiId;
    await req('/api/scan', 'POST', guruCookie, { sesiId: sesi2, token: tokens[0], clientScanId: 's2-1' });
    const k = await req(`/api/sesi/${sesi2}/kehadiran`, 'GET', guruCookie);
    const kd: any = await k.json();
    const belum = kd.kehadiran.filter((x: any) => x.status === 'BELUM_ABSEN');
    const alpa = kd.kehadiran.filter((x: any) => x.status === 'ALPA');
    expect(belum).toHaveLength(4);
    expect(alpa).toHaveLength(0); // tidak ada jalur otomatis ke ALPA
  });

  test('kartu dicabut tidak bisa dipakai lagi', async () => {
    // Terbitkan ulang kartu murid 2 (mencabut token lama), lalu scan token lama.
    const murid2 = (await (await req(`/api/sesi/${sesiId}/kehadiran`, 'GET', adminCookie)).json()).kehadiran[1];
    const t = await req('/api/kartu/terbitkan', 'POST', adminCookie, { muridId: murid2.murid_id });
    expect(t.status).toBe(200);
    const r = await req('/api/scan', 'POST', guruCookie, { sesiId, token: tokens[1], clientScanId: 'cabut-1' });
    const d: any = await r.json();
    expect(d.hasil).toBe('TOKEN_MATI');
  });
});

describe('koreksi manual guru piket', () => {
  test('guru tanpa jadwal piket ditolak 403', async () => {
    const r = await req(`/api/sesi/${sesiId}/kehadiran`, 'PUT', guruCookie, {
      items: [{ muridId: 1, status: 'SAKIT' }],
    });
    expect(r.status).toBe(403);
  });
  test('guru piket bertugas boleh koreksi', async () => {
    const k = await req(`/api/sesi/${sesiId}/kehadiran`, 'GET', piketCookie);
    const kd: any = await k.json();
    // Setelah batch, semua sudah HADIR; pakai sesi 2026-12-10 yang masih punya BELUM_ABSEN.
    const s2 = await req('/api/sesi', 'POST', guruCookie, { jadwalId, tanggal: '2026-12-10' });
    const s2d: any = await s2.json();
    const k2 = await req(`/api/sesi/${s2d.sesiId}/kehadiran`, 'GET', piketCookie);
    const k2d: any = await k2.json();
    const target = k2d.kehadiran.find((x: any) => x.status === 'BELUM_ABSEN');
    const r = await req(`/api/sesi/${s2d.sesiId}/kehadiran`, 'PUT', piketCookie, {
      items: [{ muridId: target.murid_id, status: 'SAKIT', keterangan: 'surat orang tua' }],
    });
    expect(r.status).toBe(200);
    const k3 = await req(`/api/sesi/${s2d.sesiId}/kehadiran`, 'GET', piketCookie);
    const k3d: any = await k3.json();
    expect(k3d.kehadiran.find((x: any) => x.murid_id === target.murid_id).status).toBe('SAKIT');
    void kd;
  });
  test('dua guru piket di hari yang sama sama-sama boleh koreksi', async () => {
    const s2 = await req('/api/sesi', 'POST', guruCookie, { jadwalId, tanggal: '2026-12-10' });
    const s2d: any = await s2.json();
    const k = await req(`/api/sesi/${s2d.sesiId}/kehadiran`, 'GET', piket2Cookie);
    const kd: any = await k.json();
    const target = kd.kehadiran.find((x: any) => x.status === 'BELUM_ABSEN');
    const r = await req(`/api/sesi/${s2d.sesiId}/kehadiran`, 'PUT', piket2Cookie, {
      items: [{ muridId: target.murid_id, status: 'IZIN' }],
    });
    expect(r.status).toBe(200);
    const k2 = await req(`/api/sesi/${s2d.sesiId}/kehadiran`, 'GET', piket2Cookie);
    const k2d: any = await k2.json();
    expect(k2d.kehadiran.find((x: any) => x.murid_id === target.murid_id).status).toBe('IZIN');
  });
  test('guru piket hari Kamis tidak bisa koreksi sesi hari Rabu', async () => {
    const r = await req(`/api/sesi/${sesiId}/kehadiran`, 'PUT', piketCookie, {
      items: [{ muridId: 1, status: 'SAKIT' }],
    });
    expect(r.status).toBe(403);
  });
  test('daftar Belum Absen hanya untuk piket/admin', async () => {
    const r1 = await req(`/api/belum-absen?tanggal=${tgl}`, 'GET', guruCookie);
    expect(r1.status).toBe(403);
    const r2 = await req(`/api/belum-absen?tanggal=2026-12-10`, 'GET', piketCookie);
    const d: any = await r2.json();
    expect(r2.status).toBe(200);
    expect(d.belumAbsen.length).toBeGreaterThan(0);
  });
});

describe('portal murid & ortu', () => {
  test('murid hanya melihat datanya sendiri', async () => {
    const r = await req('/api/saya/kehadiran', 'GET', muridCookie);
    const d: any = await r.json();
    expect(r.status).toBe(200);
    expect(d.murid.nis).toBe('9000001');
    const k = await req('/api/saya/kartu', 'GET', muridCookie);
    expect(k.status).toBe(200);
  });
  test('ortu melihat anaknya, ditolak untuk anak lain', async () => {
    const r = await req('/api/anak', 'GET', ortuCookie);
    const d: any = await r.json();
    expect(d.anak).toHaveLength(1);
    const lain = await req('/api/anak/9999/kehadiran', 'GET', ortuCookie);
    expect(lain.status).toBe(403);
  });
});

describe('impor CSV & rekap', () => {
  test('impor CSV menambah murid; baris rusak ditolak dulu', async () => {
    const bad = await req('/api/murid/import', 'POST', adminCookie, { csv: '9000010,,VII-6,L' });
    expect(bad.status).toBe(422);
    const ok = await req('/api/murid/import', 'POST', adminCookie, { csv: 'nis,nama,kelas\n9000010,Uji Sepuluh,VII-6,L' });
    const d: any = await ok.json();
    expect(d.ok).toBe(true);
    expect(d.masuk).toBe(1);
  });
  test('rekap mengembalikan hitungan per status', async () => {
    const r = await req(`/api/rekap?kelasId=1&dari=${tgl}&sampai=${tgl}`, 'GET', adminCookie);
    const d: any = await r.json();
    expect(r.status).toBe(200);
    expect(d.rekap.length).toBeGreaterThan(0);
  });
});
