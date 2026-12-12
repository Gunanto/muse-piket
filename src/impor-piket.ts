// Impor CSV jadwal piket.
//
// Jadwal piket adalah data operasional lokal GezyPiket — tidak ada di
// GezyLogin pusat, jadi tidak ikut sinkronisasi data master. Admin
// mengisinya lewat Admin -> Jadwal Piket: tambah manual satu-satu,
// atau impor CSV massal di modul ini (unggah berkas CSV sebagai
// cara utama, tempel teks sebagai pilihan kedua — src/impor-berkas.ts).
//
// Jadwal PELAJARAN tidak ada di GezyPiket (sejak 1.4.0): itu wilayah
// GezyTeach. GezyPiket hanya kehadiran harian per kelas.
//
// Format piket: hari,guru — satu baris per guru piket. Baris header
// opsional (urutan kolom mengikuti header bila ada). Pemisah koma,
// titik koma (CSV Excel Indonesia), atau tab (tempel dari Excel) —
// dikenali per baris. Hari nama Senin..Sabtu atau angka 1..6.
//
// Aturan yang ditegakkan, semua kegagalan dilaporkan per baris
// (tidak ada yang diam-diam hilang):
// - Guru dikenali dari NIP (username), nama persis hanya bila unik;
//   hanya peran GURU aktif.
// - Satu guru satu hari piket per minggu, maks 20 guru per hari.
// - Yang sudah ada persis dilewati (impor ulang aman).
// - Mode ganti total (checkbox): jadwal piket lama dihapus semua
//   dulu, lalu diganti isi CSV.

import { q, namaHari, type Row } from './db';
import { logAktivitas } from './auth';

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

export function laporanKosong(): LaporanImpor {
  return {
    dibuat: 0, diperbarui: 0, dilewati: 0, gagal: 0,
    dihapus: 0, dipertahankan: 0, errors: [], catatan: [],
  };
}

export const TEMPLATE_PIKET_CSV =
  'hari,guru\n' +
  'Senin,196805121994121001\n' +
  'Senin,197203152005011002\n' +
  'Selasa,198001012006041003\n';

// ---------------------------------------------------------------------------
// Parsing murni (diuji unit di tests/impor-piket.test.ts)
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

function kunciHeader(s: string): string {
  return s.toLowerCase().replace(/[^a-z]/g, '');
}

export interface BarisMentah {
  baris: number;
  isi: string;
  kolom: string[];
}

export function barisData(csv: string): BarisMentah[] {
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
  // nama kolom baku pertama (mis. "hari").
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

export interface HasilParse<T> {
  rows: T[];
  errors: BarisGagal[];
  catatan: string[];
  dilewati: number;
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
    hasil.errors.push({ baris: 0, isi: '', alasan: 'CSV kosong. Unggah berkas CSV piket, tempel barisnya, atau unduh template-nya dulu.' });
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

// ---------------------------------------------------------------------------
// Impor ke database
// ---------------------------------------------------------------------------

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
