import { describe, test, expect, beforeAll, afterAll } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import mysql from 'mysql2/promise';
import { app } from '../src/index';
import { hashPassword } from '../src/auth';
import { newQrToken, tokenHash } from '../src/qr';

// Absensi harian per kelas (1.4.0): sesi per kelas per tanggal, scan
// tanpa memilih jadwal, terlambat dari jam masuk sekolah.
// Database uji terpisah (muse_piket_test); TIDAK PERNAH produksi.
// DB_NAME harus diberikan lewat environment saat menjalankan tes.
const cfg = {
  host: '127.0.0.1', port: 3306, user: 'root', password: '',
  database: 'muse_piket_test', multipleStatements: true,
};

let tokens: string[] = []; // kelas VII-6, 5 murid
let tokensLain: string[] = []; // kelas VII-7, 2 murid
let kelasId = 0;
let kelasLainId = 0;
let guruCookie = '';
let piketCookie = '';
let piket2Cookie = '';
let adminCookie = '';
let muridCookie = '';
let ortuCookie = '';
let sesiHariIni = 0;
let conn: any;

const fmt = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const tgl = fmt(new Date());
const kemarin = fmt(new Date(Date.now() - 24 * 3600 * 1000));
/** ISO scannedAt pada jam dinding WIB tertentu di tanggal kemarin. */
const scanKemarin = (jam: string) => `${kemarin}T${jam}:00+07:00`;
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
  return (r.headers.get('set-cookie') || '').split(';')[0];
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
  const admin = await mysql.createConnection({ ...cfg, database: undefined });
  await admin.query('DROP DATABASE IF EXISTS muse_piket_test; CREATE DATABASE muse_piket_test CHARACTER SET utf8mb4');
  await admin.end();
  conn = await mysql.createConnection(cfg);
  for (const f of readdirSync(new URL('../migrations', import.meta.url).pathname).filter((x: string) => x.endsWith('.sql')).sort()) {
    await conn.query(readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  }
  // Migrasi dijalankan ulang harus tetap idempoten (termasuk 006).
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
  const piket2Id = await mkUser('piket2-uji', 'Guru Piket Dua Uji', 'GURU', 'piket123');
  const [kr]: any = await conn.query(
    "INSERT INTO kelas (nama, wali_kelas_id) VALUES ('VII-6', ?)", [guruId],
  );
  kelasId = Number(kr.insertId);
  const [kr2]: any = await conn.query("INSERT INTO kelas (nama) VALUES ('VII-7')");
  kelasLainId = Number(kr2.insertId);

  const buatMurid = async (nis: string, nama: string, kelas: number) => {
    const mu = await mkUser(nis, nama, 'MURID', nis);
    const [mr]: any = await conn.query(
      'INSERT INTO murid (nis, nama, kelas_id, user_id) VALUES (?, ?, ?, ?)',
      [nis, nama, kelas, mu],
    );
    const token = newQrToken();
    await conn.query(
      'INSERT INTO kartu_qr (murid_id, token_hash, status, diterbitkan_oleh) VALUES (?, ?, ?, ?)',
      [Number(mr.insertId), tokenHash(token), 'AKTIF', adminId],
    );
    return { muridId: Number(mr.insertId), token };
  };
  const muridIds: number[] = [];
  for (let i = 1; i <= 5; i++) {
    const m = await buatMurid(`900000${i}`, `Uji ${i}`, kelasId);
    muridIds.push(m.muridId);
    tokens.push(m.token);
  }
  for (let i = 1; i <= 2; i++) {
    const m = await buatMurid(`900010${i}`, `Lain ${i}`, kelasLainId);
    tokensLain.push(m.token);
  }
  const ortuId = await mkUser('ortu-uji', 'Ortu Uji', 'ORTU', 'ortu123');
  await conn.query(
    'INSERT INTO ortu_murid (ortu_user_id, murid_id, hubungan) VALUES (?, ?, ?)',
    [ortuId, muridIds[0], 'Ayah'],
  );
  // Piket hari ini untuk kedua guru piket; jam masuk 07:00 batas 10.
  const hariIni = hariDariTanggal(tgl);
  await conn.query('INSERT INTO jadwal_piket (hari, guru_id) VALUES (?, ?)', [hariIni, piketId]);
  await conn.query('INSERT INTO jadwal_piket (hari, guru_id) VALUES (?, ?)', [hariIni, piket2Id]);
  await conn.query(
    "INSERT INTO pengaturan (kunci, nilai) VALUES ('jam_masuk_sekolah', '07:00'), ('batas_terlambat_menit', '10') ON DUPLICATE KEY UPDATE nilai = VALUES(nilai)",
  );

  adminCookie = await login('admin', 'admin123');
  guruCookie = await login('guru-uji', 'guru123');
  piketCookie = await login('piket-uji', 'piket123');
  piket2Cookie = await login('piket2-uji', 'piket123');
  muridCookie = await login('9000001', '9000001');
  ortuCookie = await login('ortu-uji', 'ortu123');
}, 60000);

afterAll(async () => {
  await conn?.end();
  // Pool aplikasi SENGAJA tidak ditutup di sini (1.17.0): pool itu
  // dipakai bersama berkas tes lain (crud-pengguna-kelas) dan urutan
  // berkas bun test tidak dijamin — menutupnya di sini membuat tes
  // sesudahnya gagal "Pool is closed" saat login.
});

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
  test('tanpa login, API menolak 401; API jadwal lama sudah dicabut 404', async () => {
    expect((await app.handle(new Request('http://localhost/api/absensi/ringkasan'))).status).toBe(401);
    const r = await req('/api/jadwal/hari-ini', 'GET', guruCookie);
    expect(r.status).toBe(404);
  });
});

describe('sesi harian & scan tanpa jadwal', () => {
  test('buka sesi harian kelas membuat 5 baris BELUM_ABSEN, buka ulang idempoten', async () => {
    const r = await req('/api/sesi', 'POST', guruCookie, { kelasId, tanggal: tgl });
    const d: any = await r.json();
    expect(r.status).toBe(200);
    expect(d.ok).toBe(true);
    sesiHariIni = d.sesiId;
    const ulang = await req('/api/sesi', 'POST', guruCookie, { kelasId, tanggal: tgl });
    expect((await ulang.json()).sesiId).toBe(sesiHariIni);
    const k = await req(`/api/sesi/${sesiHariIni}/kehadiran`, 'GET', guruCookie);
    const kd: any = await k.json();
    expect(kd.sesi.kelas_id).toBe(kelasId);
    expect(kd.sesi.jadwal_id).toBeNull();
    expect(kd.kehadiran).toHaveLength(5);
    expect(kd.kehadiran.every((x: any) => x.status === 'BELUM_ABSEN')).toBe(true);
  });

  test('scan sebelum jam masuk tercatat HADIR (antrean luring kemarin 06:55)', async () => {
    const r = await req('/api/scan', 'POST', guruCookie, {
      token: tokens[0], clientScanId: 'scan-1', scannedAt: scanKemarin('06:55'),
    });
    const d: any = await r.json();
    expect(r.status).toBe(200);
    expect(d.hasil).toBe('HADIR');
    expect(d.kelas).toBe('VII-6');
    expect(d.tanggal).toBe(kemarin);
    expect(d.sudah).toBe(1);
    expect(d.total).toBe(5);
  });

  test('scan lewat jam masuk + batas tercatat TERLAMBAT, tepat batas HADIR', async () => {
    const telat = await req('/api/scan', 'POST', guruCookie, {
      token: tokens[1], clientScanId: 'scan-2', scannedAt: scanKemarin('07:11'),
    });
    expect((await telat.json()).hasil).toBe('TERLAMBAT');
    const tepat = await req('/api/scan', 'POST', guruCookie, {
      token: tokens[2], clientScanId: 'scan-3', scannedAt: scanKemarin('07:10'),
    });
    expect((await tepat.json()).hasil).toBe('HADIR');
  });

  test('scan murid kelas lain masuk sesi harian kelasnya sendiri', async () => {
    const r = await req('/api/scan', 'POST', guruCookie, {
      token: tokensLain[0], clientScanId: 'scan-lain', scannedAt: scanKemarin('06:50'),
    });
    const d: any = await r.json();
    expect(d.hasil).toBe('HADIR');
    expect(d.kelas).toBe('VII-7');
    expect(d.total).toBe(2);
    const ringkas = await req(`/api/absensi/ringkasan?tanggal=${kemarin}`, 'GET', guruCookie);
    const rd: any = await ringkas.json();
    expect(rd.total.hadir).toBe(3);
    expect(rd.total.terlambat).toBe(1);
    expect(rd.total.belum).toBe(3); // 2 di VII-6 + 1 di VII-7
    // Label kelas ber-tahun ajaran (1.17.0): kelas kembar terbedakan.
    expect(rd.perKelas.find((k: any) => k.kelas === 'VII-7 · 2026/2027').belum).toBe(1);
  });

  test('scan ganda + clientScanId sama + payload antrean lama diterima aman', async () => {
    const ganda = await req('/api/scan', 'POST', guruCookie, {
      token: tokens[0], clientScanId: 'scan-1b', scannedAt: scanKemarin('06:56'),
    });
    expect((await ganda.json()).hasil).toBe('SUDAH_TERCATAT');
    const idempoten = await req('/api/scan', 'POST', guruCookie, {
      token: tokens[0], clientScanId: 'scan-1', scannedAt: scanKemarin('06:55'),
    });
    expect((await idempoten.json()).hasil).toBe('SUDAH_TERCATAT');
    // Antrean versi lama membawa sesiId/jadwalId: diabaikan, tetap tercatat.
    const lama = await req('/api/scan', 'POST', guruCookie, {
      sesiId: 9999, jadwalId: 8888, token: tokens[3],
      clientScanId: 'scan-lama', scannedAt: scanKemarin('06:58'),
    });
    const ld: any = await lama.json();
    expect(lama.status).toBe(200);
    expect(ld.hasil).toBe('HADIR');
  });

  test('token tidak dikenal → TIDAK_DIKENAL', async () => {
    const r = await req('/api/scan', 'POST', guruCookie, {
      token: 'gza_tidakada1234567890abcdef', clientScanId: 'scan-x',
    });
    expect((await r.json()).hasil).toBe('TIDAK_DIKENAL');
  });

  test('batch luring tanpa sesiId tersinkron tanpa ganda', async () => {
    const items = [
      { token: tokens[4], clientScanId: 'b-1', scannedAt: scanKemarin('06:59') },
      { token: tokens[4], clientScanId: 'b-1', scannedAt: scanKemarin('06:59') },
      { token: tokensLain[1], clientScanId: 'b-2', scannedAt: scanKemarin('07:20') },
      { token: 'gza_tidakada1234567890abcdef', clientScanId: 'b-3' },
    ];
    const r = await req('/api/scan/batch', 'POST', guruCookie, { items });
    const d: any = await r.json();
    expect(r.status).toBe(200);
    expect(d.hasil).toHaveLength(4);
    expect(d.hasil[2].hasil).toBe('TERLAMBAT');
    const ringkas = await req(`/api/absensi/ringkasan?tanggal=${kemarin}`, 'GET', guruCookie);
    const rd: any = await ringkas.json();
    expect(rd.total.belum).toBe(0);
    expect(rd.total.hadir + rd.total.terlambat).toBe(7);
  });

  test('murid tanpa scan tetap BELUM_ABSEN, tidak otomatis ALPA', async () => {
    const k = await req(`/api/sesi/${sesiHariIni}/kehadiran`, 'GET', guruCookie);
    const kd: any = await k.json();
    expect(kd.kehadiran.filter((x: any) => x.status === 'BELUM_ABSEN')).toHaveLength(5);
    expect(kd.kehadiran.filter((x: any) => x.status === 'ALPA')).toHaveLength(0);
  });

  test('murid baru masuk kelas sesudah sesi dibuka ikut muncul', async () => {
    const [mr]: any = await conn.query(
      "INSERT INTO murid (nis, nama, kelas_id, aktif) VALUES ('9000006', 'Uji Enam', ?, 1)",
      [kelasId],
    );
    expect(Number(mr.insertId)).toBeGreaterThan(0);
    const k = await req(`/api/sesi/${sesiHariIni}/kehadiran`, 'GET', guruCookie);
    const kd: any = await k.json();
    expect(kd.kehadiran).toHaveLength(6);
    expect(kd.kehadiran.find((x: any) => x.nis === '9000006').status).toBe('BELUM_ABSEN');
  });

  test('kartu dicabut tidak bisa dipakai lagi', async () => {
    const k = await req(`/api/sesi/${sesiHariIni}/kehadiran`, 'GET', adminCookie);
    const murid2 = (await k.json()).kehadiran.find((x: any) => x.nis === '9000002');
    const t = await req('/api/kartu/terbitkan', 'POST', adminCookie, { muridId: murid2.murid_id });
    expect(t.status).toBe(200);
    const r = await req('/api/scan', 'POST', guruCookie, {
      token: tokens[1], clientScanId: 'cabut-1',
    });
    expect((await r.json()).hasil).toBe('TOKEN_MATI');
  });
});

describe('koreksi manual guru piket', () => {
  test('guru biasa ditolak 403, guru piket bertugas boleh koreksi', async () => {
    const k = await req(`/api/sesi/${sesiHariIni}/kehadiran`, 'GET', piketCookie);
    const kd: any = await k.json();
    const target = kd.kehadiran.find((x: any) => x.status === 'BELUM_ABSEN');
    const ditolak = await req(`/api/sesi/${sesiHariIni}/kehadiran`, 'PUT', guruCookie, {
      items: [{ muridId: target.murid_id, status: 'SAKIT' }],
    });
    expect(ditolak.status).toBe(403);
    const boleh = await req(`/api/sesi/${sesiHariIni}/kehadiran`, 'PUT', piketCookie, {
      items: [{ muridId: target.murid_id, status: 'SAKIT', keterangan: 'surat orang tua' }],
    });
    expect(boleh.status).toBe(200);
    const k2 = await req(`/api/sesi/${sesiHariIni}/kehadiran`, 'GET', piketCookie);
    const k2d: any = await k2.json();
    expect(k2d.kehadiran.find((x: any) => x.murid_id === target.murid_id).status).toBe('SAKIT');
  });

  test('dua guru piket di hari yang sama sama-sama boleh koreksi', async () => {
    const k = await req(`/api/sesi/${sesiHariIni}/kehadiran`, 'GET', piket2Cookie);
    const kd: any = await k.json();
    const target = kd.kehadiran.find((x: any) => x.status === 'BELUM_ABSEN');
    const r = await req(`/api/sesi/${sesiHariIni}/kehadiran`, 'PUT', piket2Cookie, {
      items: [{ muridId: target.murid_id, status: 'IZIN' }],
    });
    expect(r.status).toBe(200);
  });

  test('guru piket hari ini tidak bisa koreksi sesi kemarin', async () => {
    const s = await req('/api/sesi', 'POST', guruCookie, { kelasId, tanggal: kemarin });
    const sesiKemarin = (await s.json()).sesiId;
    const r = await req(`/api/sesi/${sesiKemarin}/kehadiran`, 'PUT', piketCookie, {
      items: [{ muridId: 1, status: 'SAKIT' }],
    });
    expect(r.status).toBe(403);
  });

  test('daftar Belum Absen hanya untuk piket/admin, mencakup kelas tanpa sesi', async () => {
    expect((await req(`/api/belum-absen?tanggal=${tgl}`, 'GET', guruCookie)).status).toBe(403);
    const r = await req(`/api/belum-absen?tanggal=${tgl}`, 'GET', piketCookie);
    const d: any = await r.json();
    expect(r.status).toBe(200);
    // VII-7 sesinya belum dibuka hari ini: kedua muridnya tetap terdaftar belum.
    expect(d.belumAbsen.filter((x: any) => x.kelas === 'VII-7 · 2026/2027')).toHaveLength(2);
    expect(d.belumAbsen.every((x: any) => x.mapel === undefined)).toBe(true);
  });
});

describe('portal murid & ortu', () => {
  test('murid hanya melihat riwayat hariannya sendiri, tanpa mapel', async () => {
    const r = await req('/api/saya/kehadiran', 'GET', muridCookie);
    const d: any = await r.json();
    expect(r.status).toBe(200);
    expect(d.murid.nis).toBe('9000001');
    expect(d.kehadiran.length).toBeGreaterThan(0);
    expect(d.kehadiran.every((x: any) => x.mapel === undefined)).toBe(true);
    expect((await req('/api/saya/kartu', 'GET', muridCookie)).status).toBe(200);
  });
  test('ortu melihat anaknya, ditolak untuk anak lain', async () => {
    const r = await req('/api/anak', 'GET', ortuCookie);
    expect((await r.json()).anak).toHaveLength(1);
    expect((await req('/api/anak/9999/kehadiran', 'GET', ortuCookie)).status).toBe(403);
  });
});

describe('impor CSV, rekap, admin', () => {
  test('impor CSV menambah murid; baris rusak ditolak dulu', async () => {
    const bad = await req('/api/murid/import', 'POST', adminCookie, { csv: '9000010,,VII-6,L' });
    expect(bad.status).toBe(422);
    const ok = await req('/api/murid/import', 'POST', adminCookie, {
      csv: 'nis,nama,kelas\n9000010,Uji Sepuluh,VII-6,L',
    });
    expect((await ok.json()).masuk).toBe(1);
  });

  test('rekap harian mengembalikan hitungan per status untuk semua murid kelas', async () => {
    const r = await req(`/api/rekap?kelasId=${kelasId}&dari=${kemarin}&sampai=${tgl}`, 'GET', adminCookie);
    const d: any = await r.json();
    expect(r.status).toBe(200);
    const uji1 = d.rekap.find((x: any) => x.nis === '9000001');
    expect(Number(uji1.hadir)).toBe(1); // kemarin 06:55
    const uji2 = d.rekap.find((x: any) => x.nis === '9000002');
    expect(Number(uji2.terlambat)).toBe(1); // kemarin 07:11
    expect(d.rekap.length).toBeGreaterThanOrEqual(6);
  });

  test('admin landing 6 kartu tanpa Jadwal Pelajaran; rute lama 404', async () => {
    const landing = await app.handle(new Request('http://localhost/admin', {
      headers: { Cookie: adminCookie },
    }));
    const teks = await landing.text();
    expect(landing.status).toBe(200);
    for (const label of ['Sinkronisasi', 'Tautan SSO', 'Jadwal Piket', 'Pengguna', 'Kelas', 'Pengaturan']) {
      expect(teks).toContain(`Buka ${label}`);
    }
    expect(teks).not.toContain('Buka Jadwal Pelajaran');
    for (const rute of ['/admin/jadwal-pelajaran', '/admin/jadwal-pelajaran/template.csv']) {
      const r = await app.handle(new Request(`http://localhost${rute}`, {
        headers: { Cookie: adminCookie },
      }));
      expect(r.status).toBe(404);
    }
    const imporLama = await app.handle(new Request('http://localhost/admin/impor-jadwal', {
      method: 'POST',
      headers: { Cookie: adminCookie, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'csv=Senin,123',
    }));
    expect(imporLama.status).toBe(404);
  });

  test('pengaturan jam masuk sekolah tersimpan dan tampil', async () => {
    const r = await app.handle(new Request('http://localhost/admin/pengaturan', {
      method: 'POST',
      headers: { Cookie: adminCookie, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        jam_masuk_sekolah: '06:45', batas_terlambat_menit: '15',
      }).toString(),
    }));
    expect(r.status).toBe(302);
    const halaman = await app.handle(new Request('http://localhost/admin/pengaturan', {
      headers: { Cookie: adminCookie },
    }));
    const teks = await halaman.text();
    expect(teks).toContain('Jam masuk sekolah');
    expect(teks).toContain('value="06:45"');
    // Kembalikan untuk tes lain yang mungkin menyusul.
    await conn.query(
      "UPDATE pengaturan SET nilai = '07:00' WHERE kunci = 'jam_masuk_sekolah'",
    );
    await conn.query(
      "UPDATE pengaturan SET nilai = '10' WHERE kunci = 'batas_terlambat_menit'",
    );
  });

  test('layar absensi kelas (1.13.0): pop-up/halaman penuh, Simpan+Tutup atas-bawah, tanpa ringkasan', async () => {
    const r = await app.handle(new Request(
      `http://localhost/absensi?kelasId=${kelasId}&tanggal=${tgl}&filter=semua`,
      { headers: { Cookie: adminCookie } },
    ));
    expect(r.status).toBe(200);
    const teks = await r.text();
    expect(teks).toContain('class="absen-layar"');
    expect(teks).toContain('class="absen-bar atas"');
    expect(teks).toContain('class="absen-bar bawah"');
    // Simpan dan Tutup masing-masing dua: bar atas + bar bawah.
    expect(teks.split('<button class="btn">Simpan</button>').length - 1).toBe(2);
    expect(teks.split(`href="/absensi?tanggal=${tgl}"`).length - 1).toBe(2);
    expect(teks).toContain('konfirmasiTutup()');
    // Ringkasan semua kelas tidak ikut dirender saat kelas terbuka.
    expect(teks).not.toContain('Belum absen hari ini — semua kelas');
    // Filter di dalam layar absensi, dengan jumlahnya.
    expect(teks).toContain('Semua murid (');
    expect(teks).toContain('Belum absen (');
    expect(teks).toContain('Sudah tercatat (');
    // Tanpa kelasId: halaman ringkasan seperti semula.
    const ringkas = await app.handle(new Request(
      `http://localhost/absensi?tanggal=${tgl}`,
      { headers: { Cookie: adminCookie } },
    ));
    const teksRingkas = await ringkas.text();
    expect(teksRingkas).toContain('Belum absen hari ini — semua kelas');
    expect(teksRingkas).not.toContain('class="absen-layar"');
  });
});
