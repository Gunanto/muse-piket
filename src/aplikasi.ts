// Pengalih aplikasi di header (1.9.0) — daftar aplikasi Gezy yang
// boleh dibuka pengguna ini, diambil server-side dari GezyLogin:
//
//   GET /api/directory/users/:sub/apps
//   auth client_credentials scope directory:read (pola sinkronisasi,
//   secret klien muse-piket di GEZYLOGIN_CLIENT_SECRET)
//
// Respons pusat: daftar {client_id, name, icon, sort_order, href,
// sso_ready}. Bentuk akhir endpoint masih dibangun di GezyLogin, jadi
// parser defensif: menerima array langsung atau {apps:[...]}
// (juga {data:[...]}), nama field alternatif (nama/url/urutan), dan
// membuang baris tanpa nama / href bukan http(s).
//
// Kegagalan apa pun (pusat mati, endpoint belum ada, secret kosong,
// pengguna lokal tanpa gezylogin_sub) TIDAK PERNAH menggagalkan
// halaman: hasil cadangan hanya tautan Portal GezyLogin. Secret dan
// token tidak pernah dikirim ke peramban — peramban hanya menerima
// daftar nama+ikon+href dari endpoint lokal /api/aplikasi.
//
// Respons apps juga memuat school:{name, footer_text} (kontrak
// GezyLogin): keduanya diterapkan sebagai nama sekolah + teks
// footer tampil dan cache persisten (1.10.0 + 1.11.0,
// src/sekolah.ts) tanpa request tambahan.
//
// Cache per pengguna 5 menit (keberhasilan) / 1 menit (kegagalan,
// supaya endpoint pusat yang belum terpasang tidak dihantam tiap
// klik), token client_credentials dipakai ulang sampai dekat
// kedaluwarsa.

import { directoryConfig, requestToken, directoryGet } from './sync';
import { terapkanNamaSekolahPusat, type PenyimpanNamaSekolah } from './sekolah';

export interface AplikasiGezy {
  clientId: string;
  nama: string;
  /** URL gambar http(s), teks pendek (emoji), atau null. */
  ikon: string | null;
  urutan: number;
  href: string | null;
  ssoSiap: boolean;
  /** Aplikasi yang sedang dibuka (GezyPiket) — ditandai, tidak diklik. */
  diSini: boolean;
}

export interface DaftarAplikasi {
  apps: AplikasiGezy[];
  portal: string;
  sumber: 'pusat' | 'cadangan';
}

export const NAMA_APLIKASI_INI = 'GezyPiket';

function teks(v: unknown): string {
  return typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim();
}

/** Hanya http(s) yang boleh jadi href/ikon — javascript: dsb dibuang. */
function urlAman(v: unknown): string | null {
  const s = teks(v);
  if (!s) return null;
  try {
    const u = new URL(s);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
}

function ikonAman(v: unknown): string | null {
  const s = teks(v);
  if (!s) return null;
  const url = urlAman(s);
  if (url) return url;
  // Emoji/teks sangat pendek boleh tampil apa adanya; nama ikon
  // panjang (mis. "clipboard-check") tidak dikenal di sini -> null,
  // panel memakai huruf awal nama aplikasi.
  return [...s].length <= 4 ? s : null;
}

/**
 * Normalisasi respons pusat jadi daftar siap tampil: terurut
 * sort_order lalu nama, tanpa duplikat, aplikasi ini ditandai
 * diSini (dan disisipkan bila pusat tidak mencantumkannya).
 */
export function parseDaftarAplikasi(data: unknown, clientIdSendiri: string): AplikasiGezy[] {
  const mentah: unknown[] = Array.isArray(data)
    ? data
    : Array.isArray((data as any)?.apps)
      ? (data as any).apps
      : Array.isArray((data as any)?.data)
        ? (data as any).data
        : [];
  const hasil: AplikasiGezy[] = [];
  const terlihat = new Set<string>();
  for (const baris of mentah) {
    if (!baris || typeof baris !== 'object') continue;
    const b = baris as Record<string, unknown>;
    const clientId = teks(b.client_id ?? b.clientId ?? b.id);
    const nama = teks(b.name ?? b.nama);
    if (!nama) continue;
    const diSini =
      (clientId !== '' && clientId === clientIdSendiri) ||
      nama.toLowerCase() === NAMA_APLIKASI_INI.toLowerCase();
    const href = urlAman(b.href ?? b.url);
    // Aplikasi lain tanpa href aman tidak bisa diklik -> jangan tampil.
    if (!diSini && !href) continue;
    const kunci = clientId || nama.toLowerCase();
    if (terlihat.has(kunci)) continue;
    terlihat.add(kunci);
    const urutan = Number(b.sort_order ?? b.urutan);
    hasil.push({
      clientId,
      nama: diSini ? NAMA_APLIKASI_INI : nama,
      ikon: ikonAman(b.icon ?? b.ikon),
      urutan: Number.isFinite(urutan) ? urutan : 999,
      href,
      ssoSiap: b.sso_ready === true || b.ssoReady === true,
      diSini,
    });
  }
  if (!hasil.some((a) => a.diSini)) {
    hasil.push({
      clientId: clientIdSendiri,
      nama: NAMA_APLIKASI_INI,
      ikon: null,
      urutan: 999,
      href: null,
      ssoSiap: true,
      diSini: true,
    });
  }
  hasil.sort((a, b) => a.urutan - b.urutan || a.nama.localeCompare(b.nama, 'id'));
  return hasil;
}

// ---------------------------------------------------------------------------
// Pengambilan server-side + cache
// ---------------------------------------------------------------------------

type FetchFn = typeof fetch;

const CACHE_BERHASIL_MS = 5 * 60 * 1000;
const CACHE_GAGAL_MS = 60 * 1000;
/** Panel header tidak boleh menggantung lama menunggu pusat. */
const TIMEOUT_PANEL_MS = 5_000;

const cachePerPengguna = new Map<string, { sampai: number; data: DaftarAplikasi }>();
let cacheToken: { token: string; sampai: number } | null = null;

/** Untuk tes: kosongkan cache antar skenario. */
export function resetCacheAplikasi(): void {
  cachePerPengguna.clear();
  cacheToken = null;
}

export interface OpsiAmbilAplikasi {
  env?: Record<string, string | undefined>;
  fetchFn?: FetchFn;
  /** Jam suntikan untuk tes cache (ms epoch). */
  sekarang?: number;
  /** Penyimpan cache nama sekolah + footer suntikan untuk tes. */
  penyimpanSekolah?: PenyimpanNamaSekolah;
}

/**
 * Daftar aplikasi untuk pengguna ini. Tidak pernah melempar:
 * kegagalan -> { apps: [], portal, sumber: 'cadangan' } sehingga
 * panel hanya menampilkan tautan Portal GezyLogin.
 */
export async function ambilDaftarAplikasi(
  user: { gezylogin_sub?: string | null } | null,
  opts: OpsiAmbilAplikasi = {},
): Promise<DaftarAplikasi> {
  const cfg = directoryConfig(opts.env);
  const portal = `${cfg.baseUrl}/portal`;
  const cadangan: DaftarAplikasi = { apps: [], portal, sumber: 'cadangan' };
  const sub = teks(user?.gezylogin_sub);
  if (!sub || !cfg.clientSecret) return cadangan;

  const sekarang = opts.sekarang ?? Date.now();
  const tersimpan = cachePerPengguna.get(sub);
  if (tersimpan && tersimpan.sampai > sekarang) return tersimpan.data;

  const fetchFn = opts.fetchFn ?? fetch;
  const cfgPanel = { ...cfg, fetchTimeoutMs: Math.min(cfg.fetchTimeoutMs, TIMEOUT_PANEL_MS) };
  try {
    let token: string;
    if (cacheToken && cacheToken.sampai > sekarang) {
      token = cacheToken.token;
    } else {
      token = await requestToken(cfgPanel, fetchFn);
      // requestToken tidak mengekspos expires_in; token Directory
      // GezyLogin berumur 15 menit — pakai ulang 10 menit, dan
      // kegagalan berikutnya membuang cache token (lihat catch).
      cacheToken = { token, sampai: sekarang + 10 * 60 * 1000 };
    }
    const data = await directoryGet(
      cfgPanel,
      token,
      `/api/directory/users/${encodeURIComponent(sub)}/apps`,
      fetchFn,
    );
    // Nama sekolah + teks footer pusat ikut respons ini; terapkan
    // sebagai cache tampilan (tidak pernah melempar, nilai lama
    // tetap bila field kosong).
    await terapkanNamaSekolahPusat(data, { sekarang, penyimpan: opts.penyimpanSekolah });
    const hasil: DaftarAplikasi = {
      apps: parseDaftarAplikasi(data, cfg.clientId),
      portal,
      sumber: 'pusat',
    };
    cachePerPengguna.set(sub, { sampai: sekarang + CACHE_BERHASIL_MS, data: hasil });
    return hasil;
  } catch {
    // Token mungkin kedaluwarsa/ditolak — jangan pakai ulang.
    cacheToken = null;
    cachePerPengguna.set(sub, { sampai: sekarang + CACHE_GAGAL_MS, data: cadangan });
    return cadangan;
  }
}
