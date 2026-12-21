import { describe, test, expect, beforeAll, afterAll } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import mysql from 'mysql2/promise';
import { app } from '../src/index';
import { hashPassword } from '../src/auth';
import { pesanBentrokTautanPengguna } from '../src/sync';
import { terapkanNamaSekolahPusat, resetNamaSekolahUntukTes } from '../src/sekolah';

// Lepas tautan SSO (1.17.2, pola GezyDafnil 1.1.3/1.1.4): admin
// melihat pengguna tertaut pusat + akun pusatnya di daftar Pengguna
// dan daftar Sudah tertaut Tautan SSO, tombol Lepas tautan konfirmasi
// dua langkah (klik kedua benar-benar bisa ditekan), endpoint
// admin-only melepas gezylogin_sub + cabut sesi + log aktivitas,
// tetap boleh saat saklar master baca-saja. Pesan Baris Gagal bentrok
// menyebut baris lokal persis + jalur cocok + tombol Lepas tautan.
// Database uji terpisah; TIDAK PERNAH produksi. DB_NAME dari
// environment (suite penuh memakai muse_piket_test), bawaan
// muse_piket_lepas_test untuk jalan sendiri.
const DB = process.env.DB_NAME || 'muse_piket_lepas_test';
const cfg = {
  host: '127.0.0.1', port: 3306, user: 'root', password: '',
  database: DB, multipleStatements: true,
};

let conn: any;
let adminCookie = '';
let guruId = 0;

async function login(username: string, password: string): Promise<string> {
  const r = await app.handle(
    new Request('http://localhost/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    }),
  );
  expect(r.status).toBe(200);
  return (r.headers.get('set-cookie') || '').split(';')[0];
}

function form(path: string, cookie: string, fields: Record<string, string>) {
  return app.handle(
    new Request(`http://localhost${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookie },
      body: new URLSearchParams(fields).toString(),
    }),
  );
}

function get(path: string, cookie: string) {
  return app.handle(new Request(`http://localhost${path}`, { headers: { Cookie: cookie } }));
}

async function buatPengguna(
  username: string, nama: string, peran: string, sub: string | null = null,
): Promise<number> {
  const [r]: any = await conn.query(
    'INSERT INTO users (username, password_hash, nama, peran, gezylogin_sub) VALUES (?, ?, ?, ?, ?)',
    [username, await hashPassword('sandi123'), nama, peran, sub],
  );
  return Number(r.insertId);
}

async function barisPengguna(id: number): Promise<any> {
  const [rows]: any = await conn.query('SELECT * FROM users WHERE id = ?', [id]);
  return rows[0] ?? null;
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
  await buatPengguna('admin-lepas', 'Admin Lepas', 'ADMIN');
  guruId = await buatPengguna('guru-lepas', 'Guru Lepas', 'GURU', 'pusat-999');
  adminCookie = await login('admin-lepas', 'sandi123');
}, 60000);

afterAll(async () => {
  resetNamaSekolahUntukTes();
  await conn?.end();
  // pool aplikasi tidak ditutup di sini: berkas tes lain dalam
  // suite yang sama masih memakainya (scan.test.ts yang menutup).
});

describe('pesan Baris Gagal bentrok tautan', () => {
  test('menyebut username+nama lokal, akun pusat pemegang, jalur cocok, tombol Lepas tautan', () => {
    const pesan = pesanBentrokTautanPengguna(
      {
        name: 'Gunanto', username: 'gunanto',
        identities: [{ type: 'NIP', value: '197510102006041007' }],
      },
      { username: 'gunanto', nama: 'Gunanto Lokal', gezylogin_sub: 'pusat-999' },
      'username pusat gunanto',
    );
    expect(pesan).toContain('baris lokal username "gunanto"');
    expect(pesan).toContain('nama lokal Gunanto Lokal');
    expect(pesan).toContain('akun pusat #pusat-999');
    expect(pesan).toContain('cocok lewat username pusat gunanto');
    expect(pesan).toContain('NIP pusat 197510102006041007');
    expect(pesan).toContain('tombol Lepas tautan di Admin > Pengguna');
  });

  test('jalur tautan murid lokal disebut apa adanya', () => {
    const pesan = pesanBentrokTautanPengguna(
      { name: 'Murid Pusat', username: '9001' },
      { username: 'murid-lokal', nama: 'Murid Lokal', gezylogin_sub: 'pusat-111' },
      'tautan akun ke data murid lokal',
    );
    expect(pesan).toContain('cocok lewat tautan akun ke data murid lokal');
    expect(pesan).toContain('baris lokal username "murid-lokal"');
  });
});

describe('daftar pengguna tertaut pusat + tombol Lepas tautan', () => {
  test('akun pusat tampil di Pengguna, Tautan SSO, dan halaman Darurat', async () => {
    const daftar = await (await get('/admin/pengguna', adminCookie)).text();
    expect(daftar).toContain('Tertaut pusat');
    expect(daftar).toContain('akun pusat #pusat-999');
    expect(daftar).toContain(`action="/admin/pengguna/${guruId}/lepas-tautan"`);
    expect(daftar).toContain('Lepas tautan</button>');

    const tautan = await (await get('/admin/tautan-sso', adminCookie)).text();
    expect(tautan).toContain('Sudah tertaut (1)');
    expect(tautan).toContain('akun pusat #pusat-999');
    expect(tautan).toContain(`action="/admin/pengguna/${guruId}/lepas-tautan"`);
    expect(tautan).toContain('name="kembali" value="tautan-sso"');

    const darurat = await (await get(`/admin/pengguna/${guruId}/ubah`, adminCookie)).text();
    expect(darurat).toContain('akun pusat #pusat-999');
    expect(darurat).toContain(`action="/admin/pengguna/${guruId}/lepas-tautan"`);
  });

  test('konfirmasi dua langkah: klik pertama mempersenjatai, klik kedua mengirim', async () => {
    const daftar = await (await get('/admin/pengguna', adminCookie)).text();
    const m = daftar.match(/function konfirmasiLepasTautan[\s\S]*?\n}\n/);
    expect(m).not.toBeNull();
    const fn = new Function(`${m![0]}; return konfirmasiLepasTautan;`)();
    const btn: any = {
      dataset: { username: 'guru-lepas' },
      textContent: 'Lepas tautan',
      disabled: false,
      isConnected: true,
      classList: { add() {}, remove() {} },
    };
    expect(fn(btn)).toBe(false); // klik pertama: belum mengirim
    expect(btn.disabled).toBe(false); // klik kedua harus bisa ditekan
    expect(btn.textContent).toContain('Klik lagi');
    expect(fn(btn)).toBe(true); // klik kedua: form terkirim
  });

  test('pengguna belum tertaut tidak diberi tombol', async () => {
    const id = await buatPengguna('lokal-murni', 'Lokal Murni', 'GURU');
    const daftar = await (await get('/admin/pengguna', adminCookie)).text();
    expect(daftar).not.toContain(`action="/admin/pengguna/${id}/lepas-tautan"`);
    const r = await form(`/admin/pengguna/${id}/lepas-tautan`, adminCookie, {});
    expect(r.status).toBe(302);
    expect(decodeURIComponent(r.headers.get('location') || '')).toContain('tidak tertaut ke GezyLogin');
  });
});

describe('endpoint lepas tautan', () => {
  test('non-admin 403, tautan utuh', async () => {
    const guruCookie = await login('guru-lepas', 'sandi123');
    const r = await form(`/admin/pengguna/${guruId}/lepas-tautan`, guruCookie, {});
    expect(r.status).toBe(403);
    expect((await barisPengguna(guruId)).gezylogin_sub).toBe('pusat-999');
  });

  test('tetap boleh saat saklar baca-saja: tautan lepas, sesi dicabut, log tercatat', async () => {
    await login('guru-lepas', 'sandi123');
    const [sebelum]: any = await conn.query(
      'SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?', [guruId]);
    expect(Number(sebelum[0].n)).toBeGreaterThan(0);

    await terapkanNamaSekolahPusat(
      { name: 'SMPN 1 Punggur', local_master_management: false },
      { simpan: false },
    );
    try {
      const daftar = await (await get('/admin/pengguna', adminCookie)).text();
      expect(daftar).toContain('Lepas tautan SSO juga tetap boleh');
      expect(daftar).toContain(`action="/admin/pengguna/${guruId}/lepas-tautan"`);

      const r = await form(`/admin/pengguna/${guruId}/lepas-tautan`, adminCookie, {});
      expect(r.status).toBe(302);
      const tujuan = decodeURIComponent(r.headers.get('location') || '');
      expect(tujuan).toContain('akun pusat #pusat-999');
      expect(tujuan).toContain('dilepas dan sesinya dicabut');
      expect(tujuan).toContain('Sinkronkan Sekarang');
    } finally {
      await terapkanNamaSekolahPusat(
        { name: 'SMPN 1 Punggur', local_master_management: true },
        { simpan: false },
      );
      resetNamaSekolahUntukTes();
    }

    expect((await barisPengguna(guruId)).gezylogin_sub).toBeNull();
    const [sesi]: any = await conn.query(
      'SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?', [guruId]);
    expect(Number(sesi[0].n)).toBe(0);
    const [log]: any = await conn.query(
      "SELECT sebelum FROM log_aktivitas WHERE aksi = 'lepas_tautan_sso' AND entitas_id = ?",
      [guruId]);
    expect(log.length).toBe(1);
    const sebelumLog = typeof log[0].sebelum === 'string' ? JSON.parse(log[0].sebelum) : log[0].sebelum;
    expect(sebelumLog.gezylogin_sub).toBe('pusat-999');
    expect(sebelumLog.username).toBe('guru-lepas');
  });

  test('kembali=tautan-sso mengalihkan ke halaman Tautan SSO; tidak ditemukan berpesan jelas', async () => {
    const id = await buatPengguna('guru-dua', 'Guru Dua', 'GURU', 'pusat-222');
    const r = await form(`/admin/pengguna/${id}/lepas-tautan`, adminCookie, { kembali: 'tautan-sso' });
    expect(r.status).toBe(302);
    expect(r.headers.get('location') || '').toContain('/admin/tautan-sso?pesan=');
    expect((await barisPengguna(id)).gezylogin_sub).toBeNull();

    const hilang = await form('/admin/pengguna/999999/lepas-tautan', adminCookie, {});
    expect(decodeURIComponent(hilang.headers.get('location') || '')).toContain('Pengguna tidak ditemukan');
  });
});
