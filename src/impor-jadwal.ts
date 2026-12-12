// Impor CSV jadwal pelajaran + jadwal piket (1.3.0).
//
// Jadwal pelajaran dan jadwal piket adalah data operasional lokal —
// tidak ada di GezyLogin pusat, jadi tidak ikut sinkronisasi data
// master. Admin mengisinya lewat menu Admin -> Jadwal Pelajaran /
// Jadwal Piket: tambah manual satu-satu, atau impor CSV massal di
// modul ini.
//
// Format jadwal : kelas,guru,mapel,hari,jam_mulai,jam_selesai
// Format piket  : hari,guru
// Baris header opsional (urutan kolom mengikuti header bila ada).
// Pemisah koma, titik koma (CSV Excel Indonesia), atau tab (tempel
// dari Excel) — dikenali per baris. Hari nama Senin..Minggu atau
// angka 1..7 (piket hanya 1..6). Jam HH:MM atau HH.MM.
//
// Aturan yang ditegakkan, semua kegagalan dilaporkan per baris
// (tidak ada yang diam-diam hilang):
// - Kelas dicocokkan lewat normalizeClassCode (7.1 = 7-1 = VII-1);
//   tidak ditemukan = baris gagal, kelas TIDAK dibuat diam-diam
//   (kelas datang dari pusat lewat sinkronisasi).
// - Guru dikenali dari NIP (username), nama persis hanya bila unik;
//   hanya peran GURU aktif.
// - Jadwal idempoten dengan kunci (kelas, guru, mapel, hari,
//   jam_mulai): sama persis dilewati, jam_selesai beda diperbarui.
// - Bentrok (kelas yang sama atau guru yang sama, hari sama, jam
//   tumpang tindih) = baris gagal beralasan; baris lain tetap jalan.
// - Piket: satu guru satu hari per minggu, maks 20 guru per hari.
// - Mode ganti total (checkbox): jadwal lama dihapus dulu, kecuali
//   jadwal yang sudah punya sesi_absensi (riwayat kehadiran) —
//   yang itu dipertahankan dan jumlahnya dilaporkan. Jadwal piket
//   boleh dihapus semua pada mode ganti.

import { q, namaHari, type Row } from './db';
import { logAktivitas } from './auth';
import { normalizeClassCode } from './sync';

export interface BarisGagal {
  baris: number;
  isi: string;
  alasan: string;
}

export interface LaporanImpor {
  dibuat: number;
  diperbarui: number;
  dilewati: number;
  gagal: number;
  dihapus: number;
  dipertahankan: number;
  errors: BarisGagal[];
  catatan: string[];
}

function laporanKosong(): LaporanImpor {
  return {
    dibuat: 0, diperbarui: 0, dilewati: 0, gagal: 0,
    dihapus: 0, dipertahankan: 0, errors: [], catatan: [],
  };
}

export const TEMPLATE_JADWAL_CSV =
  'kelas,guru,mapel,hari,jam_mulai,jam_selesai\n' +
  '7.1,196805121994121001,Matematika,Senin,07:00,08:20\n' +
  '7.1,197203152005011002,Bahasa Indonesia,Senin,08:20,09:40\n' +
  'VII-2,196805121994121001,Matematika,Selasa,07.00,08.20\n';

export const TEMPLATE_PIKET_CSV =
  'hari,guru\n' +
  'Senin,196805121994121001\n' +
  'Senin,197203152005011002\n' +
  'Selasa,198001012006041003\n';

// ---------------------------------------------------------------------------
// Parsing murni (diuji unit di tests/impor-jadwal.test.ts)
// ---------------------------------------------------------------------------

/** Belah satu baris CSV; pemisah tab > titik koma > koma. Kutip ganda dihormati. */
export function belahBarisCsv(baris: string): string[] {
  const pemisah = baris.includes('\t') ? '\t' : baris.includes(';') ? ';' : ',';
  const hasil: string[] = [];
  let kini = '';
  let dalamKutip = false;
  for (let i = 0; i < baris.length; i++) {
    const c = baris[i];
    if (dalamKutip) {
      if (c === '"') {
        if (baris[i + 1] === '"') { kini += '"'; i++; }
        else dalamKutip = false;
      } else kini += c;
    } else if (c === '"') {
      dalamKutip = true;
    } else if (c === pemisah) {
      hasil.push(kini);
      kini = '';
    } else kini += c;
  }
  hasil.push(kini);
  return hasil.map((s) => s.trim());
}

const HARI_NAMA: Record<string, number> = {
  senin: 1, sen: 1,
  selasa: 2, sel: 2,
  rabu: 3, rab: 3,
  kamis: 4, kam: 4,
  jumat: 5, jum: 5, "jum'at": 5,
  sabtu: 6, sab: 6,
  minggu: 7, min: 7, ahad: 7,
};

/** Hari dari nama (Senin..Minggu, singkatan 3 huruf) atau angka 1..7; null bila tidak dikenal. */
export function parseHari(s: string | null | undefined): number | null {
  const v = String(s ?? '').trim().toLowerCase().replace(/\.$/, '');
  if (!v) return null;
  if (/^[1-7]$/.test(v)) return Number(v);
  return HARI_NAMA[v] ?? null;
}

/** Jam "HH:MM" / "HH.MM" / "H:MM" (detik opsional dibuang) -> "HH:MM"; null bila tidak valid. */
export function parseJam(s: string | null | undefined): string | null {
  const m = String(s ?? '').trim().match(/^(\d{1,2})[:.](\d{2})(?::\d{2})?$/);
  if (!m) return null;
  const jam = Number(m[1]);
  const menit = Number(m[2]);
  if (jam > 23 || menit > 59) return null;
  return `${String(jam).padStart(2, '0')}:${m[2]}`;
}

export function menitDariJam(jam: string): number {
  const [h, m] = String(jam).split(':').map(Number);
  return h * 60 + (m || 0);
}

function kunciHeader(s: string): string {
  return s.toLowerCase().replace(/[^a-z]/g, '');
}

interface BarisMentah {
  baris: number;
  isi: string;
  kolom: string[];
}

function barisData(csv: string): BarisMentah[] {
  const teks = String(csv ?? '').replace(/^\uFEFF/, '');
  const hasil: BarisMentah[] = [];
  teks.split(/\r\n|\r|\n/).forEach((isi, i) => {
    if (!isi.trim()) return;
    hasil.push({ baris: i + 1, isi: isi.trim(), kolom: belahBarisCsv(isi) });
  });
  return hasil;
}

/**
 * Peta urutan kolom dari baris header bila baris pertama header.
 * Mengembalikan { peta, sisa } — peta null bila tanpa header
 * (urutan baku), atau { galat } bila header tidak lengkap.
 */
function petaHeader(
  baris: BarisMentah[],
  alias: Record<string, string[]>,
): { peta: Record<string, number> | null; sisa: BarisMentah[]; galat?: string } {
  if (!baris.length) return { peta: null, sisa: baris };
  const pertama = baris[0].kolom.map(kunciHeader);
  const dikenal = new Set(Object.values(alias).flat());
  const cocok = pertama.filter((k) => dikenal.has(k)).length;
  // Header bila minimal dua kolom dikenal, atau kolom pertama persis
  // nama kolom baku pertama (mis. "kelas"/"hari").
  const aliasPertama = Object.values(alias)[0];
  if (cocok < 2 && !aliasPertama.includes(pertama[0])) {
    return { peta: null, sisa: baris };
  }
  const peta: Record<string, number> = {};
  for (const [nama, daftar] of Object.entries(alias)) {
    const idx = pertama.findIndex((k) => daftar.includes(k));
    if (idx < 0) {
      return {
        peta: null,
        sisa: baris,
        galat: `Baris header tidak lengkap: kolom "${nama}" tidak ada. Header yang dikenali: ${Object.keys(alias).join(', ')}.`,
      };
    }
    peta[nama] = idx;
  }
  return { peta, sisa: baris.slice(1) };
}

export interface BarisJadwal {
  baris: number;
  isi: string;
  kelas: string;
  guru: string;
  mapel: string;
  hari: number;
  jamMulai: string;
  jamSelesai: string;
}

export interface HasilParse<T> {
  rows: T[];
  errors: BarisGagal[];
  catatan: string[];
  dilewati: number;
}

const ALIAS_JADWAL: Record<string, string[]> = {
  kelas: ['kelas', 'rombel', 'kelasrombel'],
  guru: ['guru', 'nip', 'namaguru', 'pengampu'],
  mapel: ['mapel', 'matapelajaran', 'pelajaran'],
  hari: ['hari'],
  jam_mulai: ['jammulai', 'mulai', 'jammulaipelajaran'],
  jam_selesai: ['jamselesai', 'selesai', 'jamberakhir', 'berakhir'],
};

export function parseJadwalCsv(csv: string): HasilParse<BarisJadwal> {
  const hasil: HasilParse<BarisJadwal> = { rows: [], errors: [], catatan: [], dilewati: 0 };
  const semua = barisData(csv);
  if (!semua.length) {
    hasil.errors.push({ baris: 0, isi: '', alasan: 'CSV kosong. Tempel baris jadwal atau unduh template-nya dulu.' });
    return hasil;
  }
  const { peta, sisa, galat } = petaHeader(semua, ALIAS_JADWAL);
  if (galat) {
    hasil.errors.push({ baris: semua[0].baris, isi: semua[0].isi, alasan: galat });
    return hasil;
  }
  const urutanBaku = ['kelas', 'guru', 'mapel', 'hari', 'jam_mulai', 'jam_selesai'];
  const ambil = (kolom: string[], nama: string) =>
    (kolom[peta ? peta[nama] : urutanBaku.indexOf(nama)] ?? '').trim();

  const terlihat = new Map<string, BarisJadwal>();
  for (const b of sisa) {
    const kelas = ambil(b.kolom, 'kelas');
    const guru = ambil(b.kolom, 'guru');
    const mapel = ambil(b.kolom, 'mapel').replace(/\s+/g, ' ');
    const hariTeks = ambil(b.kolom, 'hari');
    const mulaiTeks = ambil(b.kolom, 'jam_mulai');
    const selesaiTeks = ambil(b.kolom, 'jam_selesai');
    const gagal = (alasan: string) => hasil.errors.push({ baris: b.baris, isi: b.isi, alasan });

    if (b.kolom.length < 6 || !kelas || !guru || !mapel || !hariTeks || !mulaiTeks || !selesaiTeks) {
      gagal('Kolom tidak lengkap. Format: kelas,guru,mapel,hari,jam_mulai,jam_selesai (6 kolom, semua terisi).');
      continue;
    }
    const hari = parseHari(hariTeks);
    if (!hari) {
      gagal(`Hari "${hariTeks}" tidak dikenal. Tulis nama hari Senin..Minggu atau angka 1..7.`);
      continue;
    }
    const jamMulai = parseJam(mulaiTeks);
    const jamSelesai = parseJam(selesaiTeks);
    if (!jamMulai || !jamSelesai) {
      gagal(`Jam "${!jamMulai ? mulaiTeks : selesaiTeks}" tidak valid. Tulis HH:MM atau HH.MM, mis. 07:00.`);
      continue;
    }
    if (menitDariJam(jamSelesai) <= menitDariJam(jamMulai)) {
      gagal(`Jam selesai ${jamSelesai} harus sesudah jam mulai ${jamMulai}.`);
      continue;
    }
    const row: BarisJadwal = { baris: b.baris, isi: b.isi, kelas, guru, mapel, hari, jamMulai, jamSelesai };
    const kunci = [
      normalizeClassCode(kelas) ?? kelas.toLowerCase(),
      guru.toLowerCase().replace(/\s+/g, ''),
      mapel.toLowerCase(), hari, jamMulai,
    ].join('|');
    const duplikat = terlihat.get(kunci);
    if (duplikat) {
      if (duplikat.jamSelesai === jamSelesai) {
        hasil.dilewati++;
        hasil.catatan.push(`Baris ${b.baris} duplikat persis baris ${duplikat.baris} di berkas yang sama, dilewati.`);
      } else {
        gagal(`Duplikat baris ${duplikat.baris} (kelas, guru, mapel, hari, jam mulai sama) tapi jam selesai beda (${duplikat.jamSelesai} vs ${jamSelesai}). Betulkan salah satunya.`);
      }
      continue;
    }
    terlihat.set(kunci, row);
    hasil.rows.push(row);
  }
  return hasil;
}

export interface BarisPiket {
  baris: number;
  isi: string;
  hari: number;
  guru: string;
}

const ALIAS_PIKET: Record<string, string[]> = {
  hari: ['hari'],
  guru: ['guru', 'nip', 'namaguru', 'gurupiket'],
};

export function parsePiketCsv(csv: string): HasilParse<BarisPiket> {
  const hasil: HasilParse<BarisPiket> = { rows: [], errors: [], catatan: [], dilewati: 0 };
  const semua = barisData(csv);
  if (!semua.length) {
    hasil.errors.push({ baris: 0, isi: '', alasan: 'CSV kosong. Tempel baris piket atau unduh template-nya dulu.' });
    return hasil;
  }
  const { peta, sisa, galat } = petaHeader(semua, ALIAS_PIKET);
  if (galat) {
    hasil.errors.push({ baris: semua[0].baris, isi: semua[0].isi, alasan: galat });
    return hasil;
  }
  const terlihat = new Map<string, BarisPiket>();
  for (const b of sisa) {
    const hariTeks = (b.kolom[peta ? peta.hari : 0] ?? '').trim();
    const guru = (b.kolom[peta ? peta.guru : 1] ?? '').trim();
    const gagal = (alasan: string) => hasil.errors.push({ baris: b.baris, isi: b.isi, alasan });
    if (b.kolom.length < 2 || !hariTeks || !guru) {
      gagal('Kolom tidak lengkap. Format: hari,guru (2 kolom, semua terisi).');
      continue;
    }
    const hari = parseHari(hariTeks);
    if (!hari || hari > 6) {
      gagal(`Hari piket "${hariTeks}" tidak valid. Piket hanya Senin..Sabtu (angka 1..6).`);
      continue;
    }
    const row: BarisPiket = { baris: b.baris, isi: b.isi, hari, guru };
    const kunci = `${hari}|${guru.toLowerCase().replace(/\s+/g, '')}`;
    const duplikat = terlihat.get(kunci);
    if (duplikat) {
      hasil.dilewati++;
      hasil.catatan.push(`Baris ${b.baris} duplikat persis baris ${duplikat.baris} di berkas yang sama, dilewati.`);
      continue;
    }
    terlihat.set(kunci, row);
    hasil.rows.push(row);
  }
  return hasil;
}

// ---------------------------------------------------------------------------
// Pencocokan murni ke data lokal
// ---------------------------------------------------------------------------

export interface KelasRingkas {
  id: number;
  nama: string;
  tahun_ajaran?: string | null;
  semester?: string | null;
  central_id?: number | null;
  [key: string]: any;
}

/**
 * Cocokkan teks kelas CSV ke kelas lokal: nama persis (tanpa peduli
 * huruf besar/kecil) atau kode ternormalisasi sama (7.1 = 7-1 =
 * VII-1). Bila beberapa baris cocok (mis. kelas lama + hasil sync),
 * baris tertaut pusat (central_id terisi) yang menang; selain itu
 * ambigu dilaporkan, tidak ditebak.
 */
export function matchKelas(
  daftar: KelasRingkas[],
  teks: string,
): { kelas: KelasRingkas | null; alasan?: string } {
  const v = teks.trim();
  const kode = normalizeClassCode(v);
  const kandidat = daftar.filter(
    (k) =>
      k.nama.trim().toLowerCase() === v.toLowerCase() ||
      (kode !== null && normalizeClassCode(k.nama) === kode),
  );
  if (!kandidat.length) {
    return {
      kelas: null,
      alasan: `Kelas "${v}" tidak ditemukan. Kelas datang dari sinkronisasi GezyLogin — periksa kodenya (mis. 7.1) atau jalankan Sinkronisasi dulu. Kelas tidak dibuat otomatis dari impor jadwal.`,
    };
  }
  if (kandidat.length === 1) return { kelas: kandidat[0] };
  const tertaut = kandidat.filter((k) => k.central_id !== null && k.central_id !== undefined);
  if (tertaut.length === 1) return { kelas: tertaut[0] };
  return {
    kelas: null,
    alasan: `Kelas "${v}" ambigu: cocok ke ${kandidat.length} baris lokal (${kandidat.map((k) => `${k.nama}${k.semester ? ` ${k.semester}` : ''}`).join(', ')}). Betulkan data kelasnya dulu.`,
  };
}

export interface PenggunaRingkas {
  id: number;
  username: string;
  nama: string;
  peran: string;
  aktif: number;
  [key: string]: any;
}

/**
 * Cocokkan teks guru CSV ke pengguna lokal: NIP (username) utama,
 * nama persis hanya bila unik. Hanya peran GURU aktif yang diterima.
 */
export function matchGuru(
  daftar: PenggunaRingkas[],
  teks: string,
): { guru: PenggunaRingkas | null; alasan?: string } {
  const v = teks.trim();
  const vPadat = v.replace(/\s+/g, '').toLowerCase();
  const perUsername = daftar.find(
    (u) => u.username.replace(/\s+/g, '').toLowerCase() === vPadat,
  );
  if (perUsername) {
    if (perUsername.peran !== 'GURU') {
      return { guru: null, alasan: `"${v}" adalah ${perUsername.nama} (${perUsername.username}) berperan ${perUsername.peran}, bukan guru.` };
    }
    if (!perUsername.aktif) {
      return { guru: null, alasan: `Guru ${perUsername.nama} (${perUsername.username}) berstatus nonaktif.` };
    }
    return { guru: perUsername };
  }
  const namaNorm = v.replace(/\s+/g, ' ').toLowerCase();
  const perNama = daftar.filter((u) => u.nama.replace(/\s+/g, ' ').trim().toLowerCase() === namaNorm);
  const guruAktif = perNama.filter((u) => u.peran === 'GURU' && u.aktif);
  if (guruAktif.length === 1) return { guru: guruAktif[0] };
  if (guruAktif.length > 1) {
    return {
      guru: null,
      alasan: `Nama guru "${v}" ambigu: ada ${guruAktif.length} guru bernama sama (${guruAktif.map((u) => u.username).join(', ')}). Tulis NIP-nya.`,
    };
  }
  if (perNama.length) {
    const u = perNama[0];
    return {
      guru: null,
      alasan: u.peran !== 'GURU'
        ? `"${v}" berperan ${u.peran}, bukan guru.`
        : `Guru ${u.nama} berstatus nonaktif.`,
    };
  }
  return {
    guru: null,
    alasan: `Guru "${v}" tidak ditemukan. Tulis NIP persis seperti username, atau nama persis; guru datang dari sinkronisasi GezyLogin.`,
  };
}

export interface JadwalRingkas {
  id: number;
  kelas_id: number;
  guru_id: number;
  mapel: string;
  hari: number;
  jam_mulai: string;
  jam_selesai: string;
  kelas_nama?: string;
  guru_nama?: string;
  [key: string]: any;
}

/**
 * Bentrok jadwal: hari sama dan jam tumpang tindih, untuk kelas yang
 * sama atau guru yang sama. Baris `abaikanId` (dirinya sendiri saat
 * memperbarui jam_selesai) tidak dihitung.
 */
export function jadwalBentrok(
  daftar: JadwalRingkas[],
  kandidat: { kelas_id: number; guru_id: number; hari: number; jamMulai: string; jamSelesai: string },
  abaikanId?: number,
): { jenis: 'kelas' | 'guru'; row: JadwalRingkas } | null {
  const mulai = menitDariJam(kandidat.jamMulai);
  const selesai = menitDariJam(kandidat.jamSelesai);
  for (const j of daftar) {
    if (abaikanId !== undefined && Number(j.id) === abaikanId) continue;
    if (Number(j.hari) !== kandidat.hari) continue;
    const tumpang = mulai < menitDariJam(String(j.jam_selesai)) && selesai > menitDariJam(String(j.jam_mulai));
    if (!tumpang) continue;
    if (Number(j.kelas_id) === kandidat.kelas_id) return { jenis: 'kelas', row: j };
    if (Number(j.guru_id) === kandidat.guru_id) return { jenis: 'guru', row: j };
  }
  return null;
}

function alasanBentrok(
  bentrok: { jenis: 'kelas' | 'guru'; row: JadwalRingkas },
  hari: number,
): string {
  const j = bentrok.row;
  const jam = `${String(j.jam_mulai).slice(0, 5)}–${String(j.jam_selesai).slice(0, 5)}`;
  return bentrok.jenis === 'kelas'
    ? `Bentrok: kelas ${j.kelas_nama ?? j.kelas_id} sudah ada ${j.mapel} hari ${namaHari(hari)} ${jam} (${j.guru_nama ?? 'guru lain'}).`
    : `Bentrok: guru ${j.guru_nama ?? j.guru_id} sudah mengajar ${j.mapel} di kelas ${j.kelas_nama ?? j.kelas_id} hari ${namaHari(hari)} ${jam}.`;
}

// ---------------------------------------------------------------------------
// Impor ke database
// ---------------------------------------------------------------------------

export async function imporJadwal(
  csv: string,
  opts: { gantiTotal: boolean; userId: number },
): Promise<LaporanImpor> {
  const parse = parseJadwalCsv(csv);
  const laporan = laporanKosong();
  laporan.errors.push(...parse.errors);
  laporan.catatan.push(...parse.catatan);
  laporan.dilewati += parse.dilewati;
  laporan.gagal += parse.errors.length;

  const kelasList = await q<KelasRingkas>('SELECT id, nama, tahun_ajaran, semester, central_id FROM kelas');
  const penggunaList = await q<PenggunaRingkas>('SELECT id, username, nama, peran, aktif FROM users');

  if (opts.gantiTotal) {
    const dipertahankan = await q<Row>(
      'SELECT COUNT(DISTINCT jadwal_id) AS n FROM sesi_absensi',
    );
    laporan.dipertahankan = Number(dipertahankan[0]?.n ?? 0);
    const r: any = await q(
      'DELETE FROM jadwal WHERE id NOT IN (SELECT jadwal_id FROM sesi_absensi)',
    );
    laporan.dihapus = Number(r?.affectedRows ?? 0);
    laporan.catatan.push(
      `Mode ganti total: ${laporan.dihapus} jadwal lama tanpa sesi dihapus; ${laporan.dipertahankan} jadwal yang sudah punya sesi absensi dipertahankan (riwayat kehadiran).`,
    );
  }

  const existing = await q<JadwalRingkas>(
    `SELECT j.*, k.nama AS kelas_nama, u.nama AS guru_nama
     FROM jadwal j JOIN kelas k ON k.id = j.kelas_id JOIN users u ON u.id = j.guru_id`,
  );

  for (const row of parse.rows) {
    const gagal = (alasan: string) => {
      laporan.gagal++;
      laporan.errors.push({ baris: row.baris, isi: row.isi, alasan });
    };
    const { kelas, alasan: alasanKelas } = matchKelas(kelasList, row.kelas);
    if (!kelas) { gagal(alasanKelas!); continue; }
    const { guru, alasan: alasanGuru } = matchGuru(penggunaList, row.guru);
    if (!guru) { gagal(alasanGuru!); continue; }

    const sama = existing.filter(
      (j) =>
        Number(j.kelas_id) === Number(kelas.id) &&
        Number(j.guru_id) === Number(guru.id) &&
        j.mapel.trim().toLowerCase() === row.mapel.toLowerCase() &&
        Number(j.hari) === row.hari &&
        String(j.jam_mulai).slice(0, 5) === row.jamMulai,
    );
    try {
      if (sama.length) {
        const lama = sama[0];
        if (sama.length > 1) {
          laporan.catatan.push(
            `Baris ${row.baris}: ada ${sama.length} jadwal lama berkunci sama (kelas ${kelas.nama}, ${row.mapel}, ${namaHari(row.hari)} ${row.jamMulai}); yang diperbarui/dilewati baris pertama.`,
          );
        }
        if (String(lama.jam_selesai).slice(0, 5) === row.jamSelesai) {
          laporan.dilewati++;
          continue;
        }
        const bentrok = jadwalBentrok(
          existing,
          { kelas_id: Number(kelas.id), guru_id: Number(guru.id), hari: row.hari, jamMulai: row.jamMulai, jamSelesai: row.jamSelesai },
          Number(lama.id),
        );
        if (bentrok) { gagal(alasanBentrok(bentrok, row.hari)); continue; }
        await q('UPDATE jadwal SET jam_selesai = ? WHERE id = ?', [row.jamSelesai, lama.id]);
        lama.jam_selesai = row.jamSelesai;
        laporan.diperbarui++;
        continue;
      }
      const bentrok = jadwalBentrok(existing, {
        kelas_id: Number(kelas.id), guru_id: Number(guru.id),
        hari: row.hari, jamMulai: row.jamMulai, jamSelesai: row.jamSelesai,
      });
      if (bentrok) { gagal(alasanBentrok(bentrok, row.hari)); continue; }
      const r: any = await q(
        'INSERT INTO jadwal (kelas_id, guru_id, mapel, hari, jam_mulai, jam_selesai) VALUES (?, ?, ?, ?, ?, ?)',
        [kelas.id, guru.id, row.mapel, row.hari, row.jamMulai, row.jamSelesai],
      );
      existing.push({
        id: Number(r.insertId), kelas_id: Number(kelas.id), guru_id: Number(guru.id),
        mapel: row.mapel, hari: row.hari, jam_mulai: row.jamMulai, jam_selesai: row.jamSelesai,
        kelas_nama: kelas.nama, guru_nama: guru.nama,
      });
      laporan.dibuat++;
    } catch (e: any) {
      gagal(`Gagal menyimpan ke database (${e?.code || 'galat database'}). Baris lain tetap diproses.`);
    }
  }

  laporan.errors.sort((a, b) => a.baris - b.baris);
  await logAktivitas(opts.userId, 'impor_jadwal', 'jadwal', null, null, {
    gantiTotal: opts.gantiTotal,
    dibuat: laporan.dibuat, diperbarui: laporan.diperbarui,
    dilewati: laporan.dilewati, gagal: laporan.gagal,
    dihapus: laporan.dihapus, dipertahankan: laporan.dipertahankan,
  });
  return laporan;
}

export const MAKS_PIKET_PER_HARI = 20;

export async function imporPiket(
  csv: string,
  opts: { gantiTotal: boolean; userId: number },
): Promise<LaporanImpor> {
  const parse = parsePiketCsv(csv);
  const laporan = laporanKosong();
  laporan.errors.push(...parse.errors);
  laporan.catatan.push(...parse.catatan);
  laporan.dilewati += parse.dilewati;
  laporan.gagal += parse.errors.length;

  const penggunaList = await q<PenggunaRingkas>('SELECT id, username, nama, peran, aktif FROM users');

  if (opts.gantiTotal) {
    const r: any = await q('DELETE FROM jadwal_piket');
    laporan.dihapus = Number(r?.affectedRows ?? 0);
    laporan.catatan.push(`Mode ganti total: ${laporan.dihapus} jadwal piket lama dihapus.`);
  }

  const existing = await q<Row>(
    'SELECT jp.hari, jp.guru_id, u.nama AS guru_nama FROM jadwal_piket jp JOIN users u ON u.id = jp.guru_id',
  );

  for (const row of parse.rows) {
    const gagal = (alasan: string) => {
      laporan.gagal++;
      laporan.errors.push({ baris: row.baris, isi: row.isi, alasan });
    };
    const { guru, alasan } = matchGuru(penggunaList, row.guru);
    if (!guru) { gagal(alasan!); continue; }
    if (existing.some((p) => Number(p.hari) === row.hari && Number(p.guru_id) === Number(guru.id))) {
      laporan.dilewati++;
      continue;
    }
    const hariLain = existing.find((p) => Number(p.guru_id) === Number(guru.id));
    if (hariLain) {
      gagal(`Guru ${guru.nama} sudah piket hari ${namaHari(Number(hariLain.hari))} — satu guru hanya satu hari piket per minggu.`);
      continue;
    }
    const jumlahHari = existing.filter((p) => Number(p.hari) === row.hari).length;
    if (jumlahHari >= MAKS_PIKET_PER_HARI) {
      gagal(`Hari ${namaHari(row.hari)} sudah berisi ${MAKS_PIKET_PER_HARI} guru piket (batas maksimal per hari).`);
      continue;
    }
    try {
      await q('INSERT INTO jadwal_piket (hari, guru_id) VALUES (?, ?)', [row.hari, guru.id]);
      existing.push({ hari: row.hari, guru_id: Number(guru.id), guru_nama: guru.nama });
      laporan.dibuat++;
    } catch (e: any) {
      gagal(`Gagal menyimpan ke database (${e?.code || 'galat database'}). Baris lain tetap diproses.`);
    }
  }

  laporan.errors.sort((a, b) => a.baris - b.baris);
  await logAktivitas(opts.userId, 'impor_piket', 'jadwal_piket', null, null, {
    gantiTotal: opts.gantiTotal,
    dibuat: laporan.dibuat, diperbarui: laporan.diperbarui,
    dilewati: laporan.dilewati, gagal: laporan.gagal, dihapus: laporan.dihapus,
  });
  return laporan;
}
