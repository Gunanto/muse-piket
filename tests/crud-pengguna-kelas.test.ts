import { describe, test, expect, beforeAll, afterAll } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import mysql from 'mysql2/promise';
import { app } from '../src/index';
import { hashPassword } from '../src/auth';
import { terapkanNamaSekolahPusat, resetNamaSekolahUntukTes } from '../src/sekolah';

// Ubah/hapus pengguna & kelas (1.16.0): CRUD lokal utuh untuk
// pemakaian berdiri sendiri, saklar baca-saja mengunci ubah/hapus
// tetapi reset sandi + nonaktifkan tetap jalan (tuas darurat).
// Database uji terpisah; TIDAK PERNAH produksi. DB_NAME dari
// environment (suite penuh memakai muse_piket_test), bawaan
// muse_piket_crud_test untuk jalan sendiri.
const DB = process.env.DB_NAME || 'muse_piket_crud_test';
const cfg = {
  host: '127.0.0.1', port: 3306, user: 'root', password: '',
  database: DB, multipleStatements: true,
};

let conn: any;
let adminCookie = '';
let adminId = 0;
let guruId = 0;
let kelasId = 0;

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

async function buatPengguna(username: string, nama: string, peran: string, ekstra = ''): Promise<number> {
  const [r]: any = await conn.query(
    `INSERT INTO users (username, password_hash, nama, peran ${ekstra}) VALUES (?, ?, ?, ? ${ekstra ? ', ?' : ''})`,
    ekstra
      ? [username, await hashPassword('sandi123'), nama, peran, 'sub-pusat-uji']
      : [username, await hashPassword('sandi123'), nama, peran],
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
  adminId = await buatPengguna('admin-crud', 'Admin CRUD', 'ADMIN');
  guruId = await buatPengguna('guru-crud', 'Guru CRUD', 'GURU');
  const [kr]: any = await conn.query("INSERT INTO kelas (nama, tahun_ajaran) VALUES ('VII-6', '2026/2027')");
  kelasId = Number(kr.insertId);
  adminCookie = await login('admin-crud', 'sandi123');
}, 60000);

afterAll(async () => {
  resetNamaSekolahUntukTes();
  await conn?.end();
  // pool aplikasi tidak ditutup di sini: berkas tes lain dalam
  // suite yang sama masih memakainya (scan.test.ts yang menutup).
});

describe('ubah pengguna', () => {
  test('edit nama/username/peran/HP/L-P tersimpan + tercatat log', async () => {
    const id = await buatPengguna('edit-uji', 'Nama Lama', 'GURU');
    const r = await form(`/admin/pengguna/${id}/ubah`, adminCookie, {
      username: 'edit-baru', nama: 'Nama Baru', peran: 'GURU',
      phone: '081234567890', jenis_kelamin: 'P',
    });
    expect(r.status).toBe(302);
    expect(decodeURIComponent(r.headers.get('location') || '')).toContain('diperbarui');
    const row = await barisPengguna(id);
    expect(row.username).toBe('edit-baru');
    expect(row.nama).toBe('Nama Baru');
    expect(row.phone).toBe('081234567890');
    expect(row.jenis_kelamin).toBe('P');
    const [log]: any = await conn.query(
      "SELECT COUNT(*) AS n FROM log_aktivitas WHERE aksi = 'ubah_pengguna' AND entitas_id = ?", [id]);
    expect(Number(log[0].n)).toBe(1);
  });

  test('username bentrok ditolak berpesan jelas, data tidak berubah', async () => {
    const id = await buatPengguna('bentrok-uji', 'Bentrok Uji', 'GURU');
    const r = await form(`/admin/pengguna/${id}/ubah`, adminCookie, {
      username: 'guru-crud', nama: 'Bentrok Uji', peran: 'GURU', phone: '', jenis_kelamin: '',
    });
    expect(r.status).toBe(302);
    expect(decodeURIComponent(r.headers.get('location') || '')).toContain('sudah dipakai');
    expect((await barisPengguna(id)).username).toBe('bentrok-uji');
  });

  test('pengguna tertaut pusat diberi tanda + peringatan ditimpa sinkronisasi', async () => {
    const id = await buatPengguna('pusat-uji', 'Pusat Uji', 'GURU', ', gezylogin_sub');
    const halaman = await (await get(`/admin/pengguna/${id}/ubah`, adminCookie)).text();
    expect(halaman).toContain('tertaut pusat');
    expect(halaman).toContain('ditimpa sinkronisasi berikutnya');
    const daftar = await (await get('/admin/pengguna', adminCookie)).text();
    expect(daftar).toContain('Tertaut pusat');
  });
});

describe('hapus pengguna', () => {
  test('tanpa riwayat: form konfirmasi dua langkah tampil, hapus berhasil', async () => {
    const id = await buatPengguna('hapus-uji', 'Hapus Uji', 'ORTU');
    const halaman = await (await get(`/admin/pengguna/${id}/ubah`, adminCookie)).text();
    expect(halaman).toContain(`action="/admin/pengguna/${id}/hapus"`);
    expect(halaman).toContain('confirm(this.dataset.pesan)');
    expect(halaman).toContain('Hapus permanen pengguna Hapus Uji');
    const r = await form(`/admin/pengguna/${id}/hapus`, adminCookie, {});
    expect(r.status).toBe(302);
    expect(decodeURIComponent(r.headers.get('location') || '')).toContain('dihapus');
    expect(await barisPengguna(id)).toBeNull();
  });

  test('berriwayat (jadwal piket + wali kelas) ditolak beralasan, sarankan nonaktifkan', async () => {
    await conn.query('INSERT INTO jadwal_piket (hari, guru_id) VALUES (2, ?)', [guruId]);
    await conn.query('UPDATE kelas SET wali_kelas_id = ? WHERE id = ?', [guruId, kelasId]);
    const halaman = await (await get(`/admin/pengguna/${guruId}/ubah`, adminCookie)).text();
    expect(halaman).toContain('tidak bisa dihapus');
    expect(halaman).toContain('jadwal piket (1)');
    expect(halaman).toContain('masih wali kelas (1)');
    const r = await form(`/admin/pengguna/${guruId}/hapus`, adminCookie, {});
    expect(r.status).toBe(302);
    const tujuan = decodeURIComponent(r.headers.get('location') || '');
    expect(tujuan).toContain('tidak bisa dihapus');
    expect(tujuan).toContain('Nonaktifkan akunnya saja');
    expect(await barisPengguna(guruId)).not.toBeNull();
  });
});

describe('perlindungan admin terakhir & diri sendiri', () => {
  test('admin terakhir tidak bisa dinonaktifkan/diturunkan/dihapus; diri sendiri tidak bisa dikunci keluar', async () => {
    // Hanya admin-crud yang ADMIN aktif saat ini.
    const nonaktif = await form(`/admin/pengguna/${adminId}/aktif`, adminCookie, { aktif: '0' });
    expect(decodeURIComponent(nonaktif.headers.get('location') || '')).toContain('tidak bisa menonaktifkan akun Anda sendiri');
    const turun = await form(`/admin/pengguna/${adminId}/ubah`, adminCookie, {
      username: 'admin-crud', nama: 'Admin CRUD', peran: 'GURU', phone: '', jenis_kelamin: '',
    });
    expect(decodeURIComponent(turun.headers.get('location') || '')).toContain('menurunkan peran admin Anda sendiri');
    const hapus = await form(`/admin/pengguna/${adminId}/hapus`, adminCookie, {});
    expect(decodeURIComponent(hapus.headers.get('location') || '')).toContain('menghapus akun Anda sendiri');
    expect((await barisPengguna(adminId)).peran).toBe('ADMIN');
    expect(Number((await barisPengguna(adminId)).aktif)).toBe(1);

    // Admin kedua yang aktif: menonaktifkannya boleh, sesudah itu
    // admin-crud kembali jadi admin aktif terakhir yang terlindungi
    // dari admin lain pun.
    const admin2 = await buatPengguna('admin-dua', 'Admin Dua', 'ADMIN');
    const cookie2 = await login('admin-dua', 'sandi123');
    const matikan = await form(`/admin/pengguna/${adminId}/aktif`, cookie2, { aktif: '0' });
    expect(decodeURIComponent(matikan.headers.get('location') || '')).toContain('dinonaktifkan');
    const matikanTerakhir = await form(`/admin/pengguna/${admin2}/aktif`, cookie2, { aktif: '0' });
    expect(decodeURIComponent(matikanTerakhir.headers.get('location') || '')).toContain('tidak bisa menonaktifkan akun Anda sendiri');
    // Aktifkan kembali admin-crud untuk tes berikutnya.
    const hidupkan = await form(`/admin/pengguna/${adminId}/aktif`, cookie2, { aktif: '1' });
    expect(decodeURIComponent(hidupkan.headers.get('location') || '')).toContain('diaktifkan kembali');
    adminCookie = await login('admin-crud', 'sandi123');
  });
});

describe('reset sandi & aktif/nonaktif', () => {
  test('reset sandi: wajib ganti + sesi lama dicabut', async () => {
    const id = await buatPengguna('reset-uji', 'Reset Uji', 'GURU');
    await login('reset-uji', 'sandi123');
    const r = await form(`/admin/pengguna/${id}/reset-sandi`, adminCookie, { password: 'baru12345' });
    expect(r.status).toBe(302);
    const row = await barisPengguna(id);
    expect(Number(row.harus_ganti_sandi)).toBe(1);
    const [sesi]: any = await conn.query('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?', [id]);
    expect(Number(sesi[0].n)).toBe(0);
    await login('reset-uji', 'baru12345');
  });
});

describe('ubah & hapus kelas', () => {
  test('edit nama/tahun ajaran/semester/wali dropdown nama tersimpan', async () => {
    const halaman = await (await get(`/admin/kelas/${kelasId}/ubah`, adminCookie)).text();
    expect(halaman).toContain('Guru CRUD (guru-crud)');
    const r = await form(`/admin/kelas/${kelasId}/ubah`, adminCookie, {
      nama: 'VII-6A', tahun_ajaran: '2027/2028', semester: 'Ganjil',
      wali_kelas_id: String(guruId),
    });
    expect(r.status).toBe(302);
    const [rows]: any = await conn.query('SELECT * FROM kelas WHERE id = ?', [kelasId]);
    expect(rows[0].nama).toBe('VII-6A');
    expect(rows[0].tahun_ajaran).toBe('2027/2028');
    expect(rows[0].semester).toBe('Ganjil');
    expect(Number(rows[0].wali_kelas_id)).toBe(guruId);
  });

  test('kelas kosong boleh dihapus; kelas berisi murid/sesi ditolak beralasan', async () => {
    const [kr]: any = await conn.query("INSERT INTO kelas (nama) VALUES ('KOSONG-1')");
    const kosongId = Number(kr.insertId);
    const hapus = await form(`/admin/kelas/${kosongId}/hapus`, adminCookie, {});
    expect(decodeURIComponent(hapus.headers.get('location') || '')).toContain('dihapus');
    const [sisa]: any = await conn.query('SELECT COUNT(*) AS n FROM kelas WHERE id = ?', [kosongId]);
    expect(Number(sisa[0].n)).toBe(0);

    await conn.query(
      "INSERT INTO murid (nis, nama, kelas_id) VALUES ('crud001', 'Murid CRUD', ?)", [kelasId]);
    const tolak = await form(`/admin/kelas/${kelasId}/hapus`, adminCookie, {});
    const tujuan = decodeURIComponent(tolak.headers.get('location') || '');
    expect(tujuan).toContain('tidak bisa dihapus');
    expect(tujuan).toContain('murid (1)');
    const halaman = await (await get(`/admin/kelas/${kelasId}/ubah`, adminCookie)).text();
    expect(halaman).toContain('tidak bisa dihapus');
  });
});

describe('saklar baca-saja mengunci ubah/hapus, tuas darurat tetap jalan', () => {
  test('false: POST ubah/hapus pengguna+kelas 403, form hilang, reset+nonaktif jalan; true: aktif lagi', async () => {
    const id = await buatPengguna('saklar-uji', 'Saklar Uji', 'GURU');
    await terapkanNamaSekolahPusat(
      { name: 'SMPN 1 Punggur', local_master_management: false },
      { simpan: false },
    );
    try {
      const ubah = await form(`/admin/pengguna/${id}/ubah`, adminCookie, {
        username: 'saklar-uji', nama: 'Nama Diganti', peran: 'GURU', phone: '', jenis_kelamin: '',
      });
      expect(ubah.status).toBe(403);
      expect((await barisPengguna(id)).nama).toBe('Saklar Uji');
      expect((await form(`/admin/pengguna/${id}/hapus`, adminCookie, {})).status).toBe(403);
      expect((await form(`/admin/kelas/${kelasId}/ubah`, adminCookie, {
        nama: 'DIGANTI', tahun_ajaran: '2026/2027', semester: '', wali_kelas_id: '',
      })).status).toBe(403);
      expect((await form(`/admin/kelas/${kelasId}/hapus`, adminCookie, {})).status).toBe(403);

      const halaman = await (await get(`/admin/pengguna/${id}/ubah`, adminCookie)).text();
      expect(halaman).toContain('Baca-saja dari GezyLogin');
      expect(halaman).not.toContain(`action="/admin/pengguna/${id}/ubah"`);
      expect(halaman).not.toContain(`action="/admin/pengguna/${id}/hapus"`);
      expect(halaman).toContain(`action="/admin/pengguna/${id}/reset-sandi"`);
      expect(halaman).toContain(`action="/admin/pengguna/${id}/aktif"`);
      const daftar = await (await get('/admin/pengguna', adminCookie)).text();
      expect(daftar).toContain('Darurat');
      expect(daftar).toContain('Reset kata sandi dan nonaktifkan/aktifkan akun lokal tetap boleh');

      const reset = await form(`/admin/pengguna/${id}/reset-sandi`, adminCookie, { password: 'darurat123' });
      expect(reset.status).toBe(302);
      const nonaktif = await form(`/admin/pengguna/${id}/aktif`, adminCookie, { aktif: '0' });
      expect(nonaktif.status).toBe(302);
      expect(Number((await barisPengguna(id)).aktif)).toBe(0);
      const aktifkan = await form(`/admin/pengguna/${id}/aktif`, adminCookie, { aktif: '1' });
      expect(aktifkan.status).toBe(302);
      expect(Number((await barisPengguna(id)).aktif)).toBe(1);
    } finally {
      await terapkanNamaSekolahPusat(
        { name: 'SMPN 1 Punggur', local_master_management: true },
        { simpan: false },
      );
    }
    const ubahLagi = await form(`/admin/pengguna/${id}/ubah`, adminCookie, {
      username: 'saklar-uji', nama: 'Nama Diganti', peran: 'GURU', phone: '', jenis_kelamin: '',
    });
    expect(ubahLagi.status).toBe(302);
    expect((await barisPengguna(id)).nama).toBe('Nama Diganti');
    resetNamaSekolahUntukTes();
  });
});
