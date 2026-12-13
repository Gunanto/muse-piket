// Nama sekolah pusat GezyLogin (1.10.0) — satu sumber untuk nama
// sekolah yang TAMPIL di GezyPiket (sidebar/header, halaman login,
// teks WA Perlu Dihubungi):
//
//   GET /api/directory/school        -> {"name":"SMPN 1 Punggur"}
//   GET /api/directory/users/:sub/apps -> {..., "school":{"name":...}}
//   auth client_credentials scope directory:read (secret yang sama
//   dengan sinkronisasi, GEZYLOGIN_CLIENT_SECRET)
//
// Nama terakhir yang berhasil diambil disimpan persisten di tabel
// pengaturan yang sudah ada (kunci 'nama_sekolah_pusat', JSON
// {name, fetched_at}) — TIDAK perlu migrasi. Pusat mati/gagal ->
// nama terakhir tersimpan tetap tampil; belum pernah berhasil ->
// bawaan "SMPN 1 Punggur". Nama tampil tidak pernah kosong.
//
// SENGAJA terpisah dari pengaturan lokal 'nama_sekolah' +
// 'teks_kop_cetak': dokumen cetak resmi (kop surat izin pulang,
// kartu QR) tetap memakai pengaturan lokal itu dan tidak berubah
// oleh nama pusat. Modul ini tidak pernah menulis kedua kunci itu.
//
// Penyegaran: saat Sinkronisasi terapkan (src/sync.ts, token yang
// sama), dari respons apps pengalih aplikasi (src/aplikasi.ts),
// dan di latar belakang saat startup/login/berkala (src/index.ts,
// ter-throttle di sini supaya pusat tidak dihantam tiap login).

import { q, q1 } from './db';

export const NAMA_SEKOLAH_BAWAAN = 'SMPN 1 Punggur';
export const KUNCI_NAMA_SEKOLAH_PUSAT = 'nama_sekolah_pusat';

/** Segarkan paling sering 6 jam sekali sesudah berhasil. */
export const SEGAR_BERHASIL_MS = 6 * 60 * 60 * 1000;
/** Sesudah gagal, coba lagi paling cepat 15 menit kemudian. */
export const SEGAR_GAGAL_MS = 15 * 60 * 1000;

const MAKS_PANJANG_NAMA = 120;

/** Rapikan nama dari pusat; kosong/bukan teks -> null (tidak ditebak). */
export function rapikanNamaSekolah(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.replace(/\s+/g, ' ').trim().slice(0, MAKS_PANJANG_NAMA).trim();
  return s || null;
}

/**
 * Nama sekolah dari respons pusat, bentuk kontrak 1.35.0:
 * endpoint school {"name": ...}, endpoint apps {"school":{"name":...}}.
 * Bentuk lain (school string, nama) diterima defensif; selain itu null.
 */
export function parseNamaSekolahPusat(data: unknown): string | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, unknown>;
  const langsung = rapikanNamaSekolah(d.name ?? d.nama);
  if (langsung) return langsung;
  if (typeof d.school === 'string') return rapikanNamaSekolah(d.school);
  if (d.school && typeof d.school === 'object') {
    const s = d.school as Record<string, unknown>;
    return rapikanNamaSekolah(s.name ?? s.nama);
  }
  return null;
}

// ---------------------------------------------------------------------------
// Cache memori + persisten (pengaturan)
// ---------------------------------------------------------------------------

export interface PenyimpanNamaSekolah {
  baca(): Promise<string | null>;
  simpan(nilai: string): Promise<void>;
}

const penyimpanDb: PenyimpanNamaSekolah = {
  async baca() {
    const row = await q1<{ nilai: string }>(
      'SELECT nilai FROM pengaturan WHERE kunci = ?',
      [KUNCI_NAMA_SEKOLAH_PUSAT],
    );
    return row?.nilai ?? null;
  },
  async simpan(nilai: string) {
    await q(
      'INSERT INTO pengaturan (kunci, nilai) VALUES (?, ?) ON DUPLICATE KEY UPDATE nilai = VALUES(nilai)',
      [KUNCI_NAMA_SEKOLAH_PUSAT, nilai],
    );
  },
};

let namaTerakhir: string | null = null;
let diambilPada: number | null = null;
let percobaanTerakhirPada: number | null = null;
let sedangSegar: Promise<string> | null = null;

/** Untuk tes: kosongkan cache memori antar skenario. */
export function resetNamaSekolahUntukTes(): void {
  namaTerakhir = null;
  diambilPada = null;
  percobaanTerakhirPada = null;
  sedangSegar = null;
}

/** Nama sekolah yang ditampilkan sekarang; tidak pernah kosong. */
export function namaSekolahTampil(): string {
  return namaTerakhir ?? NAMA_SEKOLAH_BAWAAN;
}

/**
 * Muat nama terakhir tersimpan dari pengaturan (startup). Nilai
 * rusak/kosong/DB gagal -> bawaan, tidak pernah melempar.
 */
export async function muatNamaSekolahTersimpan(
  penyimpan: PenyimpanNamaSekolah = penyimpanDb,
): Promise<string> {
  try {
    const mentah = await penyimpan.baca();
    if (mentah) {
      let nama: string | null = null;
      let fetchedAt: number | null = null;
      try {
        const parsed = JSON.parse(mentah);
        nama = parseNamaSekolahPusat(parsed);
        const t = Number((parsed as any)?.fetched_at);
        fetchedAt = Number.isFinite(t) && t > 0 ? t : null;
      } catch {
        // Bukan JSON: terima sebagai nama polos (toleran).
        nama = rapikanNamaSekolah(mentah);
      }
      if (nama) {
        namaTerakhir = nama;
        diambilPada = fetchedAt;
      }
    }
  } catch {
    // DB belum siap/gagal: nama bawaan/terakhir di memori tetap tampil.
  }
  return namaSekolahTampil();
}

export interface HasilTerapkanNamaSekolah {
  nama: string;
  /** true bila nama pusat valid dan kini yang tampil. */
  diperbarui: boolean;
  /** true bila berhasil disimpan persisten (atau simpan=false). */
  tersimpan: boolean;
}

/**
 * Terapkan respons pusat (endpoint school/apps) sebagai nama tampil
 * + simpan persisten. Respons tanpa nama valid tidak mengubah apa
 * pun. Kegagalan simpan tidak menggagalkan tampilan (memori tetap
 * memakai nama baru; restart kembali ke nama tersimpan sebelumnya).
 */
export async function terapkanNamaSekolahPusat(
  data: unknown,
  opts: {
    penyimpan?: PenyimpanNamaSekolah;
    sekarang?: number;
    simpan?: boolean;
  } = {},
): Promise<HasilTerapkanNamaSekolah> {
  const nama = parseNamaSekolahPusat(data);
  if (!nama) return { nama: namaSekolahTampil(), diperbarui: false, tersimpan: false };
  const sekarang = opts.sekarang ?? Date.now();
  namaTerakhir = nama;
  diambilPada = sekarang;
  percobaanTerakhirPada = sekarang;
  if (opts.simpan === false) return { nama, diperbarui: true, tersimpan: true };
  try {
    await (opts.penyimpan ?? penyimpanDb).simpan(
      JSON.stringify({ name: nama, fetched_at: sekarang }),
    );
    return { nama, diperbarui: true, tersimpan: true };
  } catch {
    return { nama, diperbarui: true, tersimpan: false };
  }
}

/**
 * Segarkan nama dari pusat lewat pengambil yang diberikan pemanggil
 * (token/endpoint urusan pemanggil). Ter-throttle: sesudah berhasil
 * 6 jam, sesudah gagal 15 menit, kecuali paksa (Sinkronisasi).
 * Panggilan bersamaan digabung jadi satu. Tidak pernah melempar:
 * gagal -> nama terakhir/bawaan.
 */
export async function segarkanNamaSekolahPusat(
  ambil: () => Promise<unknown>,
  opts: {
    penyimpan?: PenyimpanNamaSekolah;
    sekarang?: number;
    paksa?: boolean;
  } = {},
): Promise<string> {
  const sekarang = opts.sekarang ?? Date.now();
  if (!opts.paksa) {
    if (diambilPada !== null && sekarang - diambilPada < SEGAR_BERHASIL_MS) {
      return namaSekolahTampil();
    }
    if (
      percobaanTerakhirPada !== null &&
      sekarang - percobaanTerakhirPada < SEGAR_GAGAL_MS
    ) {
      return namaSekolahTampil();
    }
  }
  if (sedangSegar) return sedangSegar;
  percobaanTerakhirPada = sekarang;
  sedangSegar = (async () => {
    try {
      const data = await ambil();
      const hasil = await terapkanNamaSekolahPusat(data, {
        penyimpan: opts.penyimpan,
        sekarang,
      });
      return hasil.nama;
    } catch {
      return namaSekolahTampil();
    } finally {
      sedangSegar = null;
    }
  })();
  return sedangSegar;
}
