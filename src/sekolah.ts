// Nama sekolah + teks footer pusat GezyLogin (1.10.0 + 1.11.0) —
// satu sumber untuk nama sekolah yang TAMPIL di GezyPiket
// (sidebar/header, halaman login, teks WA Perlu Dihubungi) dan
// baris pertama footer semua halaman:
//
//   GET /api/directory/school
//     -> {"name":"SMPN 1 Punggur","footer_text":"© 2026 ..."}
//   GET /api/directory/users/:sub/apps
//     -> {..., "school":{"name":..., "footer_text":...}}
//   auth client_credentials scope directory:read (secret yang sama
//   dengan sinkronisasi, GEZYLOGIN_CLIENT_SECRET)
//
// Nilai terakhir yang berhasil diambil disimpan persisten di tabel
// pengaturan yang sudah ada (kunci 'nama_sekolah_pusat', JSON
// {name, footer_text, fetched_at}) — TIDAK perlu migrasi, dan cache
// lama 1.10.0 {name, fetched_at} tetap terbaca. Pusat mati/gagal
// atau field kosong -> nilai terakhir tersimpan tetap tampil;
// belum pernah berhasil -> bawaan "SMPN 1 Punggur" dan
// "© 2026 GezyTech App · Dikembangkan oleh PakGun". Nama dan teks
// footer tampil tidak pernah kosong; baris "Versi x.y.z" footer
// tetap versi aplikasi lokal, bukan dari pusat.
//
// SENGAJA terpisah dari pengaturan lokal 'nama_sekolah' +
// 'teks_kop_cetak': dokumen cetak resmi (kop surat izin pulang,
// kartu QR) tetap memakai pengaturan lokal itu dan tidak berubah
// oleh nama pusat. Modul ini tidak pernah menulis kedua kunci itu.
//
// Saklar kelola pengguna & kelas lokal (1.15.0) ikut menumpang
// respons yang sama sebagai local_master_management (boolean):
// true = Aktif (admin boleh menambah pengguna/kelas manual),
// false = Baca-saja (menu Pengguna/Kelas hanya daftar, pengelolaan
// lewat GezyLogin). Diatur superadmin di Panel Admin GezyLogin >
// Klien Aplikasi; perubahan mengetuk webhook sinkronisasi, dan
// sinkronisasi yang jalan menyegarkan cache ini. Field tidak ada
// (GezyLogin lama / belum pernah berhasil mengambil) -> Aktif,
// yaitu perilaku sebelum saklar ada.
//
// Penyegaran: saat Sinkronisasi terapkan (src/sync.ts, token yang
// sama), dari respons apps pengalih aplikasi (src/aplikasi.ts),
// dan di latar belakang saat startup/login/berkala (src/index.ts,
// ter-throttle di sini supaya pusat tidak dihantam tiap login).

import { q, q1 } from './db';

export const NAMA_SEKOLAH_BAWAAN = 'SMPN 1 Punggur';
export const TEKS_FOOTER_BAWAAN = '© 2026 GezyTech App · Dikembangkan oleh PakGun';
export const KUNCI_NAMA_SEKOLAH_PUSAT = 'nama_sekolah_pusat';

/** Segarkan paling sering 6 jam sekali sesudah berhasil. */
export const SEGAR_BERHASIL_MS = 6 * 60 * 60 * 1000;
/** Sesudah gagal, coba lagi paling cepat 15 menit kemudian. */
export const SEGAR_GAGAL_MS = 15 * 60 * 1000;

const MAKS_PANJANG_NAMA = 120;
const MAKS_PANJANG_FOOTER = 240;

function rapikanTeks(v: unknown, maks: number): string | null {
  if (typeof v !== 'string') return null;
  const s = v.replace(/\s+/g, ' ').trim().slice(0, maks).trim();
  return s || null;
}

/** Rapikan nama dari pusat; kosong/bukan teks -> null (tidak ditebak). */
export function rapikanNamaSekolah(v: unknown): string | null {
  return rapikanTeks(v, MAKS_PANJANG_NAMA);
}

/** Rapikan teks footer dari pusat; kosong/bukan teks -> null. */
export function rapikanTeksFooter(v: unknown): string | null {
  return rapikanTeks(v, MAKS_PANJANG_FOOTER);
}

function objekSekolah(data: unknown): Record<string, unknown> | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, unknown>;
  if (d.school && typeof d.school === 'object') {
    return d.school as Record<string, unknown>;
  }
  return d;
}

/**
 * Nama sekolah dari respons pusat, bentuk kontrak GezyLogin:
 * endpoint school {"name": ...}, endpoint apps {"school":{"name":...}}.
 * Bentuk lain (school string, nama) diterima defensif; selain itu null.
 */
export function parseNamaSekolahPusat(data: unknown): string | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, unknown>;
  const langsung = rapikanNamaSekolah(d.name ?? d.nama);
  if (langsung) return langsung;
  if (typeof d.school === 'string') return rapikanNamaSekolah(d.school);
  const s = objekSekolah(data);
  return s ? rapikanNamaSekolah(s.name ?? s.nama) : null;
}

/**
 * Teks footer dari respons pusat, bentuk kontrak GezyLogin:
 * endpoint school {"footer_text": ...}, endpoint apps
 * {"school":{"footer_text":...}}. Kosong/bukan teks -> null,
 * pemanggil mempertahankan cache terakhir/bawaan.
 */
export function parseTeksFooterPusat(data: unknown): string | null {
  const s = objekSekolah(data);
  if (!s) return null;
  const langsung = rapikanTeksFooter(s.footer_text ?? s.footerText ?? s.teks_footer);
  if (langsung) return langsung;
  // Respons apps yang school-nya objek sudah ditangani di atas;
  // jaga-jaga footer_text di level terluar tetap diterima.
  const d = data as Record<string, unknown>;
  return s === d ? null : rapikanTeksFooter(d.footer_text ?? d.footerText ?? d.teks_footer);
}

/**
 * Saklar kelola pengguna & kelas lokal dari respons pusat (1.15.0),
 * bentuk kontrak GezyLogin: endpoint school
 * {"local_master_management": bool}, endpoint apps
 * {"school":{"local_master_management": bool}}.
 * Field tidak ada / nilai tak dikenal -> null (pemanggil
 * mempertahankan nilai terakhir; belum pernah tahu -> Aktif).
 */
export function parseKelolaMasterLokalPusat(data: unknown): boolean | null {
  const s = objekSekolah(data);
  if (!s) return null;
  const v = s.local_master_management ?? (data as Record<string, unknown>).local_master_management;
  if (v === true || v === 1 || v === '1') return true;
  if (v === false || v === 0 || v === '0') return false;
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
let footerTerakhir: string | null = null;
/** Saklar kelola master lokal terakhir dari pusat; null = belum tahu. */
let kelolaMasterLokalTerakhir: boolean | null = null;
let diambilPada: number | null = null;
let percobaanTerakhirPada: number | null = null;
let sedangSegar: Promise<string> | null = null;

/** Untuk tes: kosongkan cache memori antar skenario. */
export function resetNamaSekolahUntukTes(): void {
  namaTerakhir = null;
  footerTerakhir = null;
  kelolaMasterLokalTerakhir = null;
  diambilPada = null;
  percobaanTerakhirPada = null;
  sedangSegar = null;
}

/** Nama sekolah yang ditampilkan sekarang; tidak pernah kosong. */
export function namaSekolahTampil(): string {
  return namaTerakhir ?? NAMA_SEKOLAH_BAWAAN;
}

/** Teks baris pertama footer sekarang; tidak pernah kosong. */
export function teksFooterTampil(): string {
  return footerTerakhir ?? TEKS_FOOTER_BAWAAN;
}

/**
 * Apakah kelola pengguna & kelas lokal sedang Aktif (1.15.0).
 * Baca sinkron untuk handler halaman/rute admin. Belum pernah
 * berhasil mengambil dari pusat -> Aktif (perilaku lama);
 * hanya nilai false tegas dari pusat yang berarti Baca-saja.
 */
export function kelolaMasterLokalAktif(): boolean {
  return kelolaMasterLokalTerakhir !== false;
}

/**
 * Muat nama + teks footer terakhir tersimpan dari pengaturan
 * (startup). Cache lama 1.10.0 tanpa footer_text -> footer bawaan.
 * Nilai rusak/kosong/DB gagal -> bawaan, tidak pernah melempar.
 */
export async function muatNamaSekolahTersimpan(
  penyimpan: PenyimpanNamaSekolah = penyimpanDb,
): Promise<string> {
  try {
    const mentah = await penyimpan.baca();
    if (mentah) {
      let nama: string | null = null;
      let footer: string | null = null;
      let kelola: boolean | null = null;
      let fetchedAt: number | null = null;
      try {
        const parsed = JSON.parse(mentah);
        nama = parseNamaSekolahPusat(parsed);
        footer = parseTeksFooterPusat(parsed);
        kelola = parseKelolaMasterLokalPusat(parsed);
        const t = Number((parsed as any)?.fetched_at);
        fetchedAt = Number.isFinite(t) && t > 0 ? t : null;
      } catch {
        // Bukan JSON: terima sebagai nama polos (toleran).
        nama = rapikanNamaSekolah(mentah);
      }
      if (nama) namaTerakhir = nama;
      if (footer) footerTerakhir = footer;
      if (kelola !== null) kelolaMasterLokalTerakhir = kelola;
      if (nama || footer || kelola !== null) diambilPada = fetchedAt;
    }
  } catch {
    // DB belum siap/gagal: nilai bawaan/terakhir di memori tetap tampil.
  }
  return namaSekolahTampil();
}

export interface HasilTerapkanNamaSekolah {
  nama: string;
  footer: string;
  /** Saklar kelola master lokal yang kini berlaku (1.15.0). */
  kelolaMasterLokal: boolean;
  /** true bila nama pusat valid dan kini yang tampil. */
  diperbarui: boolean;
  /** true bila teks footer pusat valid dan kini yang tampil. */
  footerDiperbarui: boolean;
  /** true bila saklar pusat valid dan kini yang berlaku. */
  kelolaDiperbarui: boolean;
  /** true bila berhasil disimpan persisten (atau simpan=false). */
  tersimpan: boolean;
}

/**
 * Terapkan respons pusat (endpoint school/apps) sebagai nama +
 * teks footer tampil, lalu simpan persisten sebagai satu cache.
 * Field yang kosong/tidak valid tidak menimpa nilai terakhir
 * (mis. respons lama tanpa footer_text mempertahankan footer
 * tersimpan/bawaan, dan sebaliknya). Respons tanpa keduanya tidak
 * mengubah apa pun. Kegagalan simpan tidak menggagalkan tampilan
 * (memori tetap memakai nilai baru; restart kembali ke cache lama).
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
  const footer = parseTeksFooterPusat(data);
  const kelola = parseKelolaMasterLokalPusat(data);
  if (!nama && !footer && kelola === null) {
    return {
      nama: namaSekolahTampil(), footer: teksFooterTampil(),
      kelolaMasterLokal: kelolaMasterLokalAktif(),
      diperbarui: false, footerDiperbarui: false, kelolaDiperbarui: false,
      tersimpan: false,
    };
  }
  const sekarang = opts.sekarang ?? Date.now();
  if (nama) namaTerakhir = nama;
  if (footer) footerTerakhir = footer;
  if (kelola !== null) kelolaMasterLokalTerakhir = kelola;
  diambilPada = sekarang;
  percobaanTerakhirPada = sekarang;
  const hasil = {
    nama: namaSekolahTampil(), footer: teksFooterTampil(),
    kelolaMasterLokal: kelolaMasterLokalAktif(),
    diperbarui: !!nama, footerDiperbarui: !!footer,
    kelolaDiperbarui: kelola !== null,
  };
  if (opts.simpan === false) return { ...hasil, tersimpan: true };
  try {
    // Simpan gabungan nilai tampil terakhir supaya field yang
    // kosong pada respons ini tidak menghapus cache field lain.
    const cache: Record<string, unknown> = {};
    if (namaTerakhir) cache.name = namaTerakhir;
    if (footerTerakhir) cache.footer_text = footerTerakhir;
    if (kelolaMasterLokalTerakhir !== null) {
      cache.local_master_management = kelolaMasterLokalTerakhir;
    }
    cache.fetched_at = sekarang;
    await (opts.penyimpan ?? penyimpanDb).simpan(JSON.stringify(cache));
    return { ...hasil, tersimpan: true };
  } catch {
    return { ...hasil, tersimpan: false };
  }
}

/**
 * Segarkan nama + teks footer dari pusat lewat pengambil yang
 * diberikan pemanggil (token/endpoint urusan pemanggil).
 * Ter-throttle: sesudah berhasil 6 jam, sesudah gagal 15 menit,
 * kecuali paksa (Sinkronisasi). Panggilan bersamaan digabung jadi
 * satu. Tidak pernah melempar: gagal -> nilai terakhir/bawaan.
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
