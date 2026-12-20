// E2E perbaikan sebelum Genap nomor 7 (1.17.0): label kelas
// ber-tahun/semester, rekap + ringkasan tanggal lampau berbasis
// kehadiran sesi saat kejadian, membuka tanggal lampau tidak
// menulis baris BELUM_ABSEN baru, snapshot kelas_id izin pulang.
// Skenario wajib audit: sesudah murid pindah kelas periode Genap,
// rekap tanggal Ganjil tetap menampilkan roster + angka Ganjil.
// Jalankan: DB_NAME=muse_piket_genap_test bun run scripts/verify-genap.ts
// TIDAK PERNAH database produksi: nama DB wajib mengandung "_test".
import { readFileSync, readdirSync } from 'node:fs';
import mysql from 'mysql2/promise';

const DB_NAME = process.env.DB_NAME || '';
if (!DB_NAME.includes('_test')) {
  console.error(`DB_NAME harus database uji (mengandung _test), dapat: ${DB_NAME || '(kosong)'}`);
  process.exit(1);
}

let lolos = 0;
let gagal = 0;
function check(nama: string, ok: boolean, detail = '') {
  if (ok) { lolos++; console.log(`  ok ${nama}`); }
  else { gagal++; console.log(`  GAGAL ${nama} ${detail}`); }
}

const fmt = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const hariMs = 24 * 3600 * 1000;
const tgl = fmt(new Date());
const ganjil = fmt(new Date(Date.now() - 30 * hariMs));
const ganjil2 = fmt(new Date(Date.now() - 29 * hariMs));
const hariDariTanggal = (s: string) => {
  const [y, m, d] = s.split('-').map(Number);
  return ((new Date(y, m - 1, d).getDay() + 6) % 7) + 1;
};

const admin = await mysql.createConnection({
  host: '127.0.0.1', port: 3306, user: 'root', password: '', multipleStatements: true,
});
await admin.query(`DROP DATABASE IF EXISTS \`${DB_NAME}\``);
await admin.query(`CREATE DATABASE \`${DB_NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
await admin.end();

const conn = await mysql.createConnection({
  host: '127.0.0.1', port: 3306, user: 'root', password: '',
  database: DB_NAME, multipleStatements: true,
});
const migDir = new URL('../migrations', import.meta.url).pathname;
const berkasMigrasi = readdirSync(migDir).filter((x) => x.endsWith('.sql')).sort();
// Migrasi 011 dijalankan belakangan, sesudah izin lama ada, supaya
// pengisian snapshot baris lama ikut teruji seperti deploy nyata.
for (const f of berkasMigrasi.filter((x) => !x.startsWith('011'))) {
  await conn.query(readFileSync(`${migDir}/${f}`, 'utf8'));
}

const { hashPassword, sha256 } = await import('../src/auth');
const hash = await hashPassword('sandi-uji-123');
async function buatUser(username: string, nama: string, peran: string) {
  const [r]: any = await conn.query(
    'INSERT INTO users (username, password_hash, nama, peran, aktif) VALUES (?, ?, ?, ?, 1)',
    [username, hash, nama, peran],
  );
  return Number(r.insertId);
}
const adminId = await buatUser('admin', 'Administrator', 'ADMIN');
const piketId = await buatUser('piket-uji', 'Guru Piket Uji', 'GURU');
const waliGanjilId = await buatUser('wali-ganjil', 'Wali Ganjil', 'GURU');
const waliGenapId = await buatUser('wali-genap', 'Wali Genap', 'GURU');
await conn.query('INSERT INTO jadwal_piket (hari, guru_id) VALUES (?, ?)', [
  hariDariTanggal(tgl), piketId,
]);

async function buatKelas(nama: string, semester: string, waliId: number) {
  const [r]: any = await conn.query(
    'INSERT INTO kelas (nama, tahun_ajaran, semester, wali_kelas_id) VALUES (?, ?, ?, ?)',
    [nama, '2026/2027', semester, waliId],
  );
  return Number(r.insertId);
}
// Kelas kembar: nama sama, semester berbeda, baris berbeda.
const kelasGanjil = await buatKelas('7.1', 'Ganjil 2026/2027', waliGanjilId);
const kelasGenap = await buatKelas('7.1', 'Genap 2026/2027', waliGenapId);
const kelasGenap2 = await buatKelas('7.2', 'Genap 2026/2027', waliGenapId);

async function buatMurid(nis: string, nama: string, kelas: number) {
  const [r]: any = await conn.query(
    'INSERT INTO murid (nis, nama, kelas_id, aktif) VALUES (?, ?, ?, 1)',
    [nis, nama, kelas],
  );
  return Number(r.insertId);
}
// Roster Ganjil 7.1: Andi, Budi, Citra.
const andi = await buatMurid('9100001', 'Andi Ganjil', kelasGanjil);
const budi = await buatMurid('9100002', 'Budi Ganjil', kelasGanjil);
const citra = await buatMurid('9100003', 'Citra Ganjil', kelasGanjil);

async function buatSesi(kelas: number, tanggal: string, baris: [number, string][]) {
  const [r]: any = await conn.query(
    `INSERT INTO sesi_absensi (kelas_id, jadwal_id, tanggal, dibuka_oleh, jam_masuk_sekolah)
     VALUES (?, NULL, ?, ?, '07:00')`,
    [kelas, tanggal, piketId],
  );
  const sesiId = Number(r.insertId);
  for (const [muridId, status] of baris) {
    await conn.query(
      'INSERT INTO kehadiran (sesi_id, murid_id, status) VALUES (?, ?, ?)',
      [sesiId, muridId, status],
    );
  }
  return sesiId;
}
const sesiGanjil = await buatSesi(kelasGanjil, ganjil, [
  [andi, 'HADIR'], [budi, 'SAKIT'], [citra, 'BELUM_ABSEN'],
]);
await buatSesi(kelasGanjil, ganjil2, [
  [andi, 'HADIR'], [budi, 'HADIR'], [citra, 'ALPA'],
]);

// Izin pulang lama (sebelum migrasi 011, belum ada kolom kelas_id).
const [izinLamaR]: any = await conn.query(
  `INSERT INTO izin_pulang
     (murid_id, tanggal, jam_keluar, kategori, alasan, penjemput_nama,
      disetujui_oleh, wali_kelas_id)
   VALUES (?, ?, '10:00', 'SAKIT', 'sakit perut', 'Ibu Andi', ?, ?)`,
  [andi, ganjil, piketId, waliGanjilId],
);
const izinLamaId = Number(izinLamaR.insertId);

// Migrasi 011 dua kali: snapshot baris lama terisi + idempoten.
await conn.query(readFileSync(`${migDir}/011_izin_pulang_kelas.sql`, 'utf8'));
await conn.query(readFileSync(`${migDir}/011_izin_pulang_kelas.sql`, 'utf8'));
const [izinLamaRows]: any = await conn.query(
  'SELECT kelas_id FROM izin_pulang WHERE id = ?', [izinLamaId],
);
check('migrasi 011: izin lama terisi snapshot kelas Ganjil, jalan dua kali',
  Number(izinLamaRows[0].kelas_id) === kelasGanjil);

// --- Ganti semester: murid pindah kelas (simulasi sinkronisasi Genap) ---
await conn.query('UPDATE murid SET kelas_id = ? WHERE id IN (?, ?)', [kelasGenap, andi, budi]);
await conn.query('UPDATE murid SET kelas_id = ? WHERE id = ?', [kelasGenap2, citra]);
const dodi = await buatMurid('9100004', 'Dodi Baru Genap', kelasGenap);

async function buatSesiLogin(userId: number, token: string) {
  await conn.query(
    'INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, DATE_ADD(NOW(), INTERVAL 7 DAY))',
    [sha256(token), userId],
  );
}
await buatSesiLogin(adminId, 'token-admin');
await buatSesiLogin(piketId, 'token-piket');

const { app } = await import('../src/index');
async function get(path: string, token = 'token-admin') {
  const r = await app.handle(new Request(`http://localhost${path}`, {
    headers: { Cookie: `sesi=${token}` },
  }));
  return { status: r.status, text: await r.text(), headers: r.headers };
}
async function postForm(path: string, data: Record<string, string>, token = 'token-admin') {
  const r = await app.handle(new Request(`http://localhost${path}`, {
    method: 'POST',
    headers: {
      Cookie: `sesi=${token}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams(data).toString(),
  }));
  return { status: r.status, text: await r.text(), headers: r.headers };
}
async function putJson(path: string, data: unknown, token = 'token-admin') {
  const r = await app.handle(new Request(`http://localhost${path}`, {
    method: 'PUT',
    headers: { Cookie: `sesi=${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  }));
  return { status: r.status, text: await r.text() };
}
async function hitung(sql: string, params: any[] = []): Promise<number> {
  const [rows]: any = await conn.query(sql, params);
  return Number(rows[0].n);
}

// ---------- 1) Label kelas kembar di dropdown ----------
for (const [path, nama] of [
  ['/absensi', 'Absensi'], ['/rekap', 'Rekap'], ['/kartu', 'Kartu'],
  ['/izin-pulang', 'Izin Pulang'], ['/perlu-dihubungi', 'Perlu Dihubungi'],
] as const) {
  const halaman = await get(path);
  check(`dropdown ${nama}: kelas kembar berlabel Ganjil + Genap`,
    halaman.status === 200 &&
    halaman.text.includes('7.1 · Ganjil 2026/2027') &&
    halaman.text.includes('7.1 · Genap 2026/2027'));
}

// ---------- 2) Rekap kelas lama = roster + angka Ganjil ----------
const rekap = await get(`/rekap?kelasId=${kelasGanjil}&dari=${ganjil}&sampai=${ganjil2}`);
check('rekap Ganjil sesudah pindah: roster Ganjil tampil, murid baru Genap tidak',
  rekap.text.includes('Andi Ganjil') && rekap.text.includes('Budi Ganjil') &&
  rekap.text.includes('Citra Ganjil') && !rekap.text.includes('Dodi Baru Genap'));
check('rekap Ganjil: angka kepala dari sesi saat kejadian',
  rekap.text.includes(
    'Jumlah kelas: 3 hadir · 0 terlambat · 1 sakit · 0 izin · 1 alpa · 1 belum absen · 1 izin pulang.'),
  rekap.text.match(/Jumlah kelas:[^<]*/)?.[0]);
const rekapCsv = await get(
  `/api/rekap?kelasId=${kelasGanjil}&dari=${ganjil}&sampai=${ganjil2}&format=csv`,
);
const barisCsv = (nis: string) =>
  (rekapCsv.text.split('\n').find((l) => l.startsWith(nis)) || '').split(',');
check('rekap CSV Ganjil: Andi hadir 2 + izin pulang 1 (snapshot kelas)',
  barisCsv('9100001')[2] === '2' && barisCsv('9100001')[8] === '1', rekapCsv.text);
check('rekap CSV Ganjil: Citra alpa 1 + belum 1 (tidak scan bukan Alfa)',
  barisCsv('9100003')[6] === '1' && barisCsv('9100003')[7] === '1', rekapCsv.text);
const rekapGenapLampau = await get(
  `/api/rekap?kelasId=${kelasGenap}&dari=${ganjil}&sampai=${ganjil2}&format=csv`,
);
check('rekap kelas Genap rentang lampau: roster kini tidak dikarang masuk',
  !rekapGenapLampau.text.includes('9100001') &&
  !rekapGenapLampau.text.includes('9100004'), rekapGenapLampau.text);

// ---------- 3) Ringkasan tanggal lampau berbasis sesi ----------
const ringkasan = JSON.parse(
  (await get(`/api/absensi/ringkasan?tanggal=${ganjil}`)).text,
);
check('ringkasan tanggal Ganjil: hanya kelas bersesi, angka saat kejadian',
  ringkasan.perKelas.length === 1 &&
  ringkasan.perKelas[0].kelas_id === kelasGanjil &&
  ringkasan.perKelas[0].kelas === '7.1 · Ganjil 2026/2027' &&
  ringkasan.total.total === 3 && ringkasan.total.hadir === 1 &&
  ringkasan.total.sakit === 1 && ringkasan.total.belum === 1 &&
  ringkasan.total.alpa === 0,
  JSON.stringify(ringkasan));
const ringkasanHariIni = JSON.parse(
  (await get(`/api/absensi/ringkasan?tanggal=${tgl}`)).text,
);
const perKelasHariIni = Object.fromEntries(
  ringkasanHariIni.perKelas.map((r: any) => [r.kelas_id, r]),
);
check('ringkasan hari ini tetap roster terkini (Genap 7.1 = 3, Ganjil = 0)',
  perKelasHariIni[kelasGenap]?.total === 3 &&
  perKelasHariIni[kelasGanjil]?.total === 0 &&
  perKelasHariIni[kelasGenap2]?.total === 1,
  JSON.stringify(ringkasanHariIni.perKelas));

// ---------- 4) Membuka tanggal lampau tidak menulis baris baru ----------
const kehadiranSebelum = await hitung('SELECT COUNT(*) n FROM kehadiran');
const sesiSebelum = await hitung('SELECT COUNT(*) n FROM sesi_absensi');
const halamanLampau = await get(`/absensi?kelasId=${kelasGanjil}&tanggal=${ganjil}`);
check('halaman kelas Ganjil tanggal lampau: roster sesi tampil berlabel semester',
  halamanLampau.status === 200 &&
  halamanLampau.text.includes('Kelas 7.1 · Ganjil 2026/2027') &&
  halamanLampau.text.includes('Andi Ganjil') &&
  halamanLampau.text.includes('Citra Ganjil') &&
  !halamanLampau.text.includes('Dodi Baru Genap'));
const halamanTanpaSesi = await get(`/absensi?kelasId=${kelasGenap}&tanggal=${ganjil}`);
check('kelas Genap tanggal Ganjil tanpa sesi: kosong berpenjelasan',
  halamanTanpaSesi.text.includes('tidak punya sesi harian pada tanggal itu'));
const kehadiranSesi = JSON.parse(
  (await get(`/api/sesi/${sesiGanjil}/kehadiran`)).text,
);
check('API kehadiran sesi lampau: 3 baris roster saat kejadian',
  kehadiranSesi.kehadiran.length === 3);
const belumLampau = JSON.parse(
  (await get(`/api/belum-absen?tanggal=${ganjil}`)).text,
);
check('belum-absen tanggal lampau: hanya Citra yang tercatat BELUM_ABSEN',
  belumLampau.belumAbsen.length === 1 &&
  belumLampau.belumAbsen[0].nama === 'Citra Ganjil' &&
  belumLampau.belumAbsen[0].kelas === '7.1 · Ganjil 2026/2027',
  JSON.stringify(belumLampau));
check('membuka tanggal lampau tidak menambah sesi/baris kehadiran',
  (await hitung('SELECT COUNT(*) n FROM kehadiran')) === kehadiranSebelum &&
  (await hitung('SELECT COUNT(*) n FROM sesi_absensi')) === sesiSebelum);

// ---------- 5) Izin pulang: snapshot buat + edit + filter ----------
const daftarIzinGanjil = await get(
  `/izin-pulang?tanggal=${ganjil}&kelasId=${kelasGanjil}`,
);
check('daftar izin filter kelas Ganjil: izin lama tampil berlabel Ganjil',
  daftarIzinGanjil.text.includes('Andi Ganjil') &&
  daftarIzinGanjil.text.includes('Kelas 7.1 · Ganjil 2026/2027'));
const daftarIzinGenap = await get(
  `/izin-pulang?tanggal=${ganjil}&kelasId=${kelasGenap}`,
);
check('daftar izin filter kelas Genap tanggal Ganjil: izin lama tidak ikut',
  !daftarIzinGenap.text.includes('<b>Andi Ganjil</b>'));

// Edit izin lama sesudah murid pindah: snapshot kelas + wali bertahan.
const editIzin = await postForm(`/izin-pulang/${izinLamaId}/edit`, {
  muridId: String(andi), tanggal: ganjil, jam_keluar: '10:15',
  kategori: 'SAKIT', alasan: 'sakit perut, diperiksa di RS',
  tujuan: 'RS', penjemput_nama: 'Ibu Andi', penjemput_hubungan: 'Ibu',
});
const [izinSesudahEdit]: any = await conn.query(
  'SELECT kelas_id, wali_kelas_id FROM izin_pulang WHERE id = ?', [izinLamaId],
);
check('edit izin lama: snapshot kelas Ganjil + wali Ganjil tidak berubah',
  editIzin.status === 302 &&
  Number(izinSesudahEdit[0].kelas_id) === kelasGanjil &&
  Number(izinSesudahEdit[0].wali_kelas_id) === waliGanjilId);

// Izin baru hari ini: snapshot kelas Genap murid sekarang.
const buatIzin = await postForm('/izin-pulang', {
  muridId: String(andi), tanggal: tgl, jam_keluar: '10:00',
  kategori: 'KEPENTINGAN_KELUARGA', alasan: 'dijemput keluarga',
  tujuan: 'rumah', penjemput_nama: 'Ayah Andi', penjemput_hubungan: 'Ayah',
}, 'token-piket');
const [izinBaruRows]: any = await conn.query(
  'SELECT kelas_id, wali_kelas_id FROM izin_pulang WHERE murid_id = ? AND tanggal = ?',
  [andi, tgl],
);
check('izin baru: snapshot kelas Genap + wali Genap',
  buatIzin.status === 302 && izinBaruRows.length === 1 &&
  Number(izinBaruRows[0].kelas_id) === kelasGenap &&
  Number(izinBaruRows[0].wali_kelas_id) === waliGenapId,
  buatIzin.text.slice(0, 200));

// ---------- 6) Koreksi sesi lama murid yang sudah pindah ----------
const simpanLampau = await postForm('/absensi/simpan', {
  sesiId: String(sesiGanjil), [`st_${citra}`]: 'IZIN',
});
check('koreksi sesi Ganjil untuk Citra (kini 7.2 Genap) tersimpan',
  simpanLampau.status === 302 &&
  (await hitung(
    "SELECT COUNT(*) n FROM kehadiran WHERE sesi_id = ? AND murid_id = ? AND status = 'IZIN'",
    [sesiGanjil, citra],
  )) === 1);
const putLuar = await putJson(`/api/sesi/${sesiGanjil}/kehadiran`, {
  items: [{ muridId: dodi, status: 'HADIR' }],
});
check('API koreksi: murid luar tanpa baris di sesi lama tetap ditolak 422',
  putLuar.status === 422, putLuar.text);
const ringkasanSesudahKoreksi = JSON.parse(
  (await get(`/api/absensi/ringkasan?tanggal=${ganjil}`)).text,
);
check('ringkasan Ganjil sesudah koreksi: izin 1, belum 0',
  ringkasanSesudahKoreksi.total.izin === 1 &&
  ringkasanSesudahKoreksi.total.belum === 0,
  JSON.stringify(ringkasanSesudahKoreksi.total));

await conn.end();
const { pool } = await import('../src/db');
await pool.end();
console.log(`\nverify-genap: ${lolos} lolos, ${gagal} gagal`);
process.exit(gagal ? 1 : 0);
