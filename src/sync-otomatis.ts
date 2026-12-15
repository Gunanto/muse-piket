// Sinkronisasi otomatis data master GezyLogin — sisi klien (1.12.0).
//
// Kontrak bersama GezyLogin <-> klien:
//   pusat  : GET  /api/directory/version      -> {version, changed_at}
//            POST /api/directory/sync-status  (token client_credentials
//            scope directory:read yang sama dengan sinkronisasi manual)
//            body {version, status, failed_rows, message, duration_ms,
//            trigger}; status berhasil|sebagian|gagal|menunggu,
//            trigger ketukan|berkala|harian|manual|mulai.
//            Ketukan webhook pusat ke POST /api/directory-sync/knock.
//   klien  : ketukan HANYA sinyal — isi body tidak dipercaya/dipakai;
//            klien mengecek versi lalu menarik data dengan kredensial
//            sendiri lewat jalur terapkan yang sudah ada (src/sync.ts
//            startSync mode 'terapkan'), tidak menulis ulang logika
//            sinkronisasi. Termasuk nomor HP pusat untuk WA, sama
//            persis dengan Sinkronkan Sekarang manual.
//
// Pemicu otomatis: cek saat aplikasi mulai (jeda singkat), berkala
// tiap 15 menit pada geseran menit deterministik khas klien ini
// (hash FNV-1a client_id muse-piket % 15 = menit ke-3, jadi :03,
// :18, :33, :48), paksa harian 01.00 WIB, dan ketukan webhook.
// GEZYLOGIN_AUTO_SYNC=0 mematikan semuanya (saklar halaman
// Sinkronisasi + sinkronisasi manual tetap jalan).
//
// Gerbang awal: otomatis hanya sesudah sinkronisasi manual terapkan
// BERHASIL pernah terjadi (status selesai dan tanpa Baris Gagal;
// simulasi tidak dihitung). Riwayat sync_runs diaudit: run manual
// dikenali dari started_by terisi (run otomatis started_by NULL),
// jadi instalasi lama yang sudah pernah Sinkronkan Sekarang bersih
// langsung lolos tanpa sinkronisasi manual ulang sesudah deploy.
// Sebelum lolos, status 'menunggu sinkronisasi awal manual', tidak
// menerapkan apa pun, dan status 'menunggu' dilaporkan ke pusat
// best effort paling sering 6 jam sekali (anti-spam). Saklar
// Otomatis/Manual di halaman Sinkronisasi (admin), bawaan Otomatis
// sesudah gerbang lolos.
//
// Keadaan tersimpan di sync_otomatis_state (migrasi 010): mode,
// gerbang, versi terakhir berhasil, cek/sinkron terakhir, status,
// jumlah gagal, pesan. Baris Gagal > 0 -> status 'sebagian', versi
// TIDAK maju, putaran berikutnya mencoba lagi. Versi pusat <= versi
// terakhir dan bukan paksa harian -> dilewati. Kegagalan cek/sync
// dicatat tampil di halaman + dilaporkan best effort; tanpa retry
// beruntun (putaran berkala/ketukan/harian berikutnya yang mencoba
// lagi) dan tidak pernah memblokir request pengguna.
//
// Coalesce: satu proses cek/sync otomatis pada satu waktu; ketukan
// saat berjalan menandai cek ulang sesudahnya (paksa harian ikut
// terbawa), jeda minimum antar mulai sinkronisasi otomatis 30
// detik. Timeout cek versi + laporan status ~5 detik.
//
// Tanda tangan ketukan: GEZYLOGIN_WEBHOOK_SECRET terisi -> header
// X-Gezy-Signature wajib cocok, salah/kosong ditolak 401. Format
// persisnya belum ditetapkan kontrak, jadi ASUMSI: HMAC-SHA256 hex
// atas body mentah persis seperti diterima, boleh berawalan
// 'sha256='. Secret kosong -> ketukan diterima sebagai sinyal saja
// (aman karena isinya tidak dipakai; data tetap ditarik dengan
// kredensial sendiri, jadi ketukan palsu paling jauh memicu satu
// cek versi yang ter-coalesce dan berjeda).
//
// Hilang dari pusat tidak dihapus: jalur terapkan yang dipakai ulang
// menonaktifkan murid yang hilang (riwayat kehadiran + kartu QR
// utuh), membiarkan guru/kelas/ortu lokal-saja sebagai catatan, dan
// hanya menghapus relasi ortu_murid basi (tanpa riwayat) serta sesi
// pengguna yang dinonaktifkan. Tidak ada jalur hapus berriwayat.

import { createHmac, timingSafeEqual } from 'node:crypto';
import { q, q1, type Row } from './db';
import {
  directoryConfig, syncConfigured, requestToken, directoryGet,
  startSync, getRunningRun, whenSyncDone,
  type DirectoryConfig, type SyncReport,
} from './sync';

export type TriggerSyncOtomatis = 'ketukan' | 'berkala' | 'harian' | 'manual' | 'mulai';
export type StatusSyncOtomatis = 'menunggu' | 'berhasil' | 'sebagian' | 'gagal';
export type ModeSyncOtomatis = 'otomatis' | 'manual';

export const JEDA_MINIMUM_SINKRON_MS = 30_000;
export const INTERVAL_BERKALA_MS = 15 * 60_000;
export const JEDA_CEK_AWAL_MS = 10_000;
export const TIMEOUT_CEK_MS = 5_000;
export const ANTI_SPAM_MENUNGGU_MS = 6 * 60 * 60_000;

type FetchFn = typeof fetch;
type Env = Record<string, string | undefined>;

// ---------------------------------------------------------------------------
// Logika murni (diuji unit di tests/sync-otomatis.test.ts)
// ---------------------------------------------------------------------------

/** GEZYLOGIN_AUTO_SYNC=0 (atau false/off) mematikan sinkronisasi otomatis. */
export function autoSyncDimatikan(env: Env = process.env): boolean {
  const v = String(env.GEZYLOGIN_AUTO_SYNC ?? '').trim().toLowerCase();
  return v === '0' || v === 'false' || v === 'off';
}

/**
 * Geseran menit cek berkala, deterministik dari client_id supaya
 * klien-klien Gezy tidak mengecek pusat pada menit yang sama.
 * muse-piket -> 3 (cek pada menit :03, :18, :33, :48).
 */
export function offsetMenitKlien(clientId: string): number {
  let hash = 2166136261; // FNV-1a 32-bit
  for (let i = 0; i < clientId.length; i++) {
    hash ^= clientId.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % 15;
}

/** Waktu cek berkala berikutnya (menit % 15 == offset, detik 0), sesudah `dari`. */
export function jadwalBerkalaBerikutnya(dari: Date, offsetMenit: number): Date {
  const t = new Date(dari.getTime());
  t.setSeconds(0, 0);
  t.setMinutes(t.getMinutes() + 1);
  while (t.getMinutes() % 15 !== offsetMenit) {
    t.setMinutes(t.getMinutes() + 1);
  }
  return t;
}

/** 01.00 WIB berikutnya sesudah `dari` (WIB = UTC+7 tetap, tanpa DST). */
export function jadwalHarianBerikutnya(dari: Date): Date {
  const WIB_MS = 7 * 60 * 60_000;
  const wib = new Date(dari.getTime() + WIB_MS);
  const targetWib = Date.UTC(
    wib.getUTCFullYear(), wib.getUTCMonth(), wib.getUTCDate(), 1, 0, 0, 0,
  );
  const target = targetWib - WIB_MS;
  return new Date(target > dari.getTime() ? target : target + 24 * 60 * 60_000);
}

/** Perlu menerapkan? Paksa harian selalu; versi belum diketahui selalu. */
export function perluSinkron(
  versiPusat: number,
  versiTerakhir: number | null,
  paksa: boolean,
): boolean {
  if (paksa) return true;
  if (versiTerakhir === null) return true;
  return versiPusat > versiTerakhir;
}

/**
 * Jumlah Baris Gagal satu laporan: hitungan gagal per kelompok dan
 * daftar errors sama-sama dihitung, diambil yang lebih besar supaya
 * tidak ada kegagalan yang lolos dari status 'sebagian'.
 */
export function jumlahBarisGagal(report: SyncReport): number {
  const dariHitungan = Object.values(report.counts)
    .reduce((total, c) => total + (c?.gagal ?? 0), 0);
  return Math.max(dariHitungan, report.errors.length);
}

export function statusDariLaporan(report: SyncReport): StatusSyncOtomatis {
  if (report.status === 'gagal') return 'gagal';
  return jumlahBarisGagal(report) > 0 ? 'sebagian' : 'berhasil';
}

/** Baca {version, changed_at} dari respons pusat; null bila tidak dikenal. */
export function parseVersiPusat(
  body: unknown,
): { version: number; changedAt: string | null } | null {
  const b = body as { version?: unknown; changed_at?: unknown } | null;
  const version = Number(b?.version);
  if (!Number.isInteger(version) || version < 0) return null;
  return {
    version,
    changedAt: typeof b?.changed_at === 'string' ? b.changed_at : null,
  };
}

export interface PayloadLaporanStatus {
  version: number;
  status: StatusSyncOtomatis;
  failed_rows: number;
  message: string;
  duration_ms: number;
  trigger: TriggerSyncOtomatis;
}

export function buatPayloadLaporanStatus(input: {
  version: number;
  status: StatusSyncOtomatis;
  failedRows: number;
  message: string;
  durationMs: number;
  trigger: TriggerSyncOtomatis;
}): PayloadLaporanStatus {
  return {
    version: input.version,
    status: input.status,
    failed_rows: Math.max(0, Math.trunc(input.failedRows)),
    message: String(input.message ?? '').slice(0, 500),
    duration_ms: Math.max(0, Math.round(input.durationMs)),
    trigger: input.trigger,
  };
}

/**
 * Verifikasi X-Gezy-Signature: HMAC-SHA256 hex body mentah dengan
 * GEZYLOGIN_WEBHOOK_SECRET, boleh berawalan 'sha256=' (asumsi format,
 * lihat kepala berkas). Secret kosong -> terima sebagai sinyal.
 */
export function tandaTanganKetukanValid(
  bodyMentah: string,
  headerTandaTangan: string | null | undefined,
  secret: string,
): boolean {
  if (!secret) return true;
  const diberikan = String(headerTandaTangan ?? '').trim().toLowerCase()
    .replace(/^sha256=/, '');
  if (!/^[0-9a-f]{64}$/.test(diberikan)) return false;
  const diharapkan = createHmac('sha256', secret).update(bodyMentah, 'utf8').digest('hex');
  return timingSafeEqual(Buffer.from(diberikan), Buffer.from(diharapkan));
}

/** Sisa jeda minimum sebelum sinkronisasi otomatis berikutnya boleh mulai. */
export function sisaJedaSinkronMs(
  sinkronOtomatisTerakhirMulaiMs: number | null,
  sekarangMs: number,
): number {
  if (sinkronOtomatisTerakhirMulaiMs === null) return 0;
  return Math.max(0, JEDA_MINIMUM_SINKRON_MS - (sekarangMs - sinkronOtomatisTerakhirMulaiMs));
}

/**
 * Antrean cek ter-coalesce: satu proses pada satu waktu; permintaan
 * saat berjalan digabung jadi satu cek ulang sesudahnya (paksa ikut
 * terbawa). Hasil 'sibuk' (sinkronisasi manual sedang jalan)
 * menjadwalkan cek ulang 30 detik lagi, bukan berputar sibuk.
 */
export function buatAntreanCek(
  cek: (trigger: TriggerSyncOtomatis, paksa: boolean) => Promise<'selesai' | 'sibuk'>,
  jadwalUlang: (fn: () => void, ms: number) => void = (fn, ms) => {
    const timer = setTimeout(fn, ms);
    (timer as any).unref?.();
  },
): { minta: (trigger: TriggerSyncOtomatis, paksa?: boolean) => Promise<void> } {
  let berjalan: Promise<void> | null = null;
  let antrean: { trigger: TriggerSyncOtomatis; paksa: boolean } | null = null;

  const minta = (trigger: TriggerSyncOtomatis, paksa = false): Promise<void> => {
    if (berjalan) {
      antrean = antrean
        ? { trigger, paksa: antrean.paksa || paksa }
        : { trigger, paksa };
      return berjalan;
    }
    berjalan = (async () => {
      let sekarang: { trigger: TriggerSyncOtomatis; paksa: boolean } | null =
        { trigger, paksa };
      try {
        while (sekarang) {
          const hasil = await cek(sekarang.trigger, sekarang.paksa);
          const berikut = antrean;
          antrean = null;
          if (hasil === 'sibuk') {
            const ulang = berikut
              ? { trigger: berikut.trigger, paksa: sekarang.paksa || berikut.paksa }
              : sekarang;
            jadwalUlang(() => { void minta(ulang.trigger, ulang.paksa); }, JEDA_MINIMUM_SINKRON_MS);
            break;
          }
          sekarang = berikut;
        }
      } finally {
        berjalan = null;
        antrean = null;
      }
    })();
    return berjalan;
  };

  return { minta };
}

// ---------------------------------------------------------------------------
// Keadaan tersimpan (migrasi 010)
// ---------------------------------------------------------------------------

export interface KeadaanSyncOtomatis {
  mode: ModeSyncOtomatis;
  gerbangLolos: boolean;
  versiTerakhir: number | null;
  cekTerakhirAt: Date | null;
  sinkronTerakhirAt: Date | null;
  status: StatusSyncOtomatis;
  jumlahGagal: number;
  pesan: string | null;
  laporanTerakhirAt: Date | null;
}

function tanggalAtauNull(v: unknown): Date | null {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d;
}

function normalisasiKeadaan(row: Row): KeadaanSyncOtomatis {
  return {
    mode: row.mode === 'manual' ? 'manual' : 'otomatis',
    gerbangLolos: Number(row.gerbang_lolos) === 1,
    versiTerakhir: row.versi_terakhir === null || row.versi_terakhir === undefined
      ? null
      : Number(row.versi_terakhir),
    cekTerakhirAt: tanggalAtauNull(row.cek_terakhir_at),
    sinkronTerakhirAt: tanggalAtauNull(row.sinkron_terakhir_at),
    status: (['menunggu', 'berhasil', 'sebagian', 'gagal'].includes(row.status)
      ? row.status
      : 'menunggu') as StatusSyncOtomatis,
    jumlahGagal: Number(row.jumlah_gagal ?? 0),
    pesan: row.pesan ? String(row.pesan) : null,
    laporanTerakhirAt: tanggalAtauNull(row.laporan_terakhir_at),
  };
}

/**
 * Ambil keadaan; gerbang yang belum tercatat diaudit dari riwayat
 * sync_runs (manual terapkan selesai tanpa Baris Gagal, dikenali
 * dari started_by terisi) supaya instalasi lama tidak perlu
 * sinkronisasi manual ulang sesudah deploy.
 */
export async function ambilKeadaanSyncOtomatis(): Promise<KeadaanSyncOtomatis> {
  await q('INSERT IGNORE INTO sync_otomatis_state (id) VALUES (1)');
  let row = await q1<Row>('SELECT * FROM sync_otomatis_state WHERE id = 1');
  if (!row) throw new Error('Baris keadaan sinkronisasi otomatis tidak ditemukan');
  if (Number(row.gerbang_lolos) !== 1) {
    const manual = await q1<Row>(
      `SELECT finished_at FROM sync_runs
       WHERE mode = 'terapkan' AND status = 'selesai' AND started_by IS NOT NULL
         AND (errors IS NULL OR JSON_LENGTH(errors) = 0)
       ORDER BY id DESC LIMIT 1`,
    );
    if (manual) {
      await q(
        `UPDATE sync_otomatis_state
         SET gerbang_lolos = 1,
             sinkron_terakhir_at = COALESCE(sinkron_terakhir_at, ?),
             pesan = CASE WHEN status = 'menunggu' THEN NULL ELSE pesan END,
             status = CASE WHEN status = 'menunggu' THEN 'berhasil' ELSE status END
         WHERE id = 1`,
        [manual.finished_at ?? null],
      );
      row = await q1<Row>('SELECT * FROM sync_otomatis_state WHERE id = 1');
      if (!row) throw new Error('Baris keadaan sinkronisasi otomatis tidak ditemukan');
    }
  }
  return normalisasiKeadaan(row);
}

const KOLOM_KEADAAN: Record<string, string> = {
  mode: 'mode',
  gerbangLolos: 'gerbang_lolos',
  versiTerakhir: 'versi_terakhir',
  cekTerakhirAt: 'cek_terakhir_at',
  sinkronTerakhirAt: 'sinkron_terakhir_at',
  status: 'status',
  jumlahGagal: 'jumlah_gagal',
  pesan: 'pesan',
  laporanTerakhirAt: 'laporan_terakhir_at',
};

async function perbaruiKeadaan(
  ubah: Partial<Record<keyof typeof KOLOM_KEADAAN, unknown>>,
): Promise<void> {
  const kolom = Object.keys(ubah).filter((k) => k in KOLOM_KEADAAN);
  if (!kolom.length) return;
  await q(
    `UPDATE sync_otomatis_state SET ${kolom.map((k) => `${KOLOM_KEADAAN[k]} = ?`).join(', ')} WHERE id = 1`,
    kolom.map((k) => {
      const v = ubah[k as keyof typeof KOLOM_KEADAAN];
      return typeof v === 'boolean' ? (v ? 1 : 0) : v;
    }),
  );
}

/** Saklar Otomatis/Manual halaman Sinkronisasi (admin). */
export async function aturModeSyncOtomatis(
  mode: ModeSyncOtomatis,
): Promise<KeadaanSyncOtomatis> {
  await ambilKeadaanSyncOtomatis();
  await perbaruiKeadaan({ mode });
  return ambilKeadaanSyncOtomatis();
}

// ---------------------------------------------------------------------------
// Bicara ke pusat: cek versi + laporan status (timeout ~5 detik)
// ---------------------------------------------------------------------------

function cfgCepat(cfg: DirectoryConfig): DirectoryConfig {
  return { ...cfg, fetchTimeoutMs: Math.min(cfg.fetchTimeoutMs, TIMEOUT_CEK_MS) };
}

/** Kegagalan ambil versi sesudah token didapat: token ikut dibawa
 * supaya laporan status 'gagal' tetap bisa dikirim tanpa minta
 * token lagi (tanpa retry beruntun). */
class GagalAmbilVersi extends Error {
  token: string;
  constructor(message: string, token: string) {
    super(message);
    this.token = token;
  }
}

async function ambilVersiPusat(
  cfg: DirectoryConfig,
  fetchFn: FetchFn,
): Promise<{ token: string; version: number; changedAt: string | null }> {
  const cepat = cfgCepat(cfg);
  const token = await requestToken(cepat, fetchFn);
  let body: unknown;
  try {
    body = await directoryGet(cepat, token, '/api/directory/version', fetchFn);
  } catch (e) {
    throw new GagalAmbilVersi(
      e instanceof Error ? e.message : 'Directory API tidak bisa dihubungi untuk /api/directory/version.',
      token,
    );
  }
  const versi = parseVersiPusat(body);
  if (!versi) {
    throw new GagalAmbilVersi(
      'GezyLogin menjawab /api/directory/version tanpa version yang dikenal.',
      token,
    );
  }
  return { token, ...versi };
}

/**
 * Laporkan status ke pusat, best effort: kegagalan dicatat di pesan
 * keadaan oleh pemanggil bila perlu, tidak pernah melempar. Token
 * lama yang ditolak (mis. kedaluwarsa selama sinkronisasi panjang)
 * dicoba sekali lagi dengan token baru.
 */
async function laporStatusKePusat(
  cfg: DirectoryConfig,
  token: string | null,
  payload: PayloadLaporanStatus,
  fetchFn: FetchFn,
): Promise<boolean> {
  const cepat = cfgCepat(cfg);
  const kirim = async (t: string): Promise<boolean> => {
    const res = await fetchFn(`${cepat.baseUrl}/api/directory/sync-status`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${t}`,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(cepat.fetchTimeoutMs),
    });
    return res.ok;
  };
  try {
    const t = token ?? (await requestToken(cepat, fetchFn));
    if (await kirim(t)) return true;
    if (token) return await kirim(await requestToken(cepat, fetchFn));
    return false;
  } catch {
    return false;
  }
}

async function catatLaporanTerakhir(): Promise<void> {
  try {
    await perbaruiKeadaan({ laporanTerakhirAt: new Date() });
  } catch { /* anti-spam saja; jangan gagalkan alur utama */ }
}

// ---------------------------------------------------------------------------
// Satu putaran cek otomatis
// ---------------------------------------------------------------------------

let sinkronOtomatisTerakhirMulaiMs: number | null = null;

const tidur = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function cekSekali(
  trigger: TriggerSyncOtomatis,
  paksa: boolean,
  opts: { fetchFn?: FetchFn; env?: Env } = {},
): Promise<'selesai' | 'sibuk'> {
  const env = opts.env ?? process.env;
  const fetchFn = opts.fetchFn ?? fetch;
  if (autoSyncDimatikan(env)) return 'selesai';

  let keadaan: KeadaanSyncOtomatis;
  try {
    keadaan = await ambilKeadaanSyncOtomatis();
  } catch (e) {
    // Tabel keadaan belum ada (migrasi 010 belum jalan) / DB gangguan:
    // catat di log, jangan ganggu aplikasi; putaran berikut mencoba lagi.
    console.error('Sinkronisasi otomatis: keadaan tidak bisa dibaca:', e);
    return 'selesai';
  }

  if (keadaan.mode === 'manual') return 'selesai';

  if (!syncConfigured(env)) {
    await perbaruiKeadaan({
      cekTerakhirAt: new Date(),
      status: 'menunggu',
      pesan: 'Sinkronisasi otomatis menunggu konfigurasi: GEZYLOGIN_CLIENT_SECRET kosong di .env.',
    }).catch(() => {});
    return 'selesai';
  }

  const cfg = directoryConfig(env);
  const mulaiMs = Date.now();

  // Gerbang awal belum lolos: tidak menerapkan apa pun.
  if (!keadaan.gerbangLolos) {
    const pesan = 'Menunggu sinkronisasi awal manual: jalankan Sinkronkan Sekarang sekali dan pastikan tanpa Baris Gagal, sesudah itu sinkronisasi otomatis berjalan sendiri.';
    await perbaruiKeadaan({
      cekTerakhirAt: new Date(), status: 'menunggu', jumlahGagal: 0, pesan,
    }).catch(() => {});
    const laporanTerakhirMs = keadaan.laporanTerakhirAt?.getTime() ?? 0;
    if (Date.now() - laporanTerakhirMs >= ANTI_SPAM_MENUNGGU_MS) {
      try {
        const { token, version } = await ambilVersiPusat(cfg, fetchFn);
        await laporStatusKePusat(cfg, token, buatPayloadLaporanStatus({
          version, status: 'menunggu', failedRows: 0, message: pesan,
          durationMs: Date.now() - mulaiMs, trigger,
        }), fetchFn);
        // Anti-spam hanya sesudah laporan benar-benar dicoba kirim;
        // pusat tak terjangkau dicoba lagi putaran berikutnya.
        await catatLaporanTerakhir();
      } catch { /* best effort; status menunggu tetap tampil lokal */ }
    }
    return 'selesai';
  }

  let token: string;
  let versiPusat: number;
  try {
    ({ token, version: versiPusat } = await ambilVersiPusat(cfg, fetchFn));
  } catch (e) {
    const pesan = `Cek versi data master ke GezyLogin gagal: ${e instanceof Error ? e.message : 'kesalahan tidak dikenal'} Putaran berikutnya mencoba lagi.`;
    // jumlahGagal lama dipertahankan: Baris Gagal putaran sebelumnya
    // belum tentu beres hanya karena cek versi kali ini gagal.
    await perbaruiKeadaan({
      cekTerakhirAt: new Date(), status: 'gagal', pesan,
    }).catch(() => {});
    // Laporan gagal hanya bila token sudah didapat (versi gagal);
    // token gagal berarti pusat/kredensial bermasalah dan laporan
    // pun tidak bisa diautentikasi — jangan minta token lagi.
    if (e instanceof GagalAmbilVersi) {
      await catatLaporanTerakhir();
      await laporStatusKePusat(cfg, e.token, buatPayloadLaporanStatus({
        version: keadaan.versiTerakhir ?? 0, status: 'gagal', failedRows: 0,
        message: pesan, durationMs: Date.now() - mulaiMs, trigger,
      }), fetchFn);
    }
    return 'selesai';
  }

  await perbaruiKeadaan({ cekTerakhirAt: new Date() }).catch(() => {});

  if (!perluSinkron(versiPusat, keadaan.versiTerakhir, paksa)) {
    const pesan = `Data master sudah mutakhir pada versi ${versiPusat}.`;
    if (keadaan.status === 'menunggu' || keadaan.status === 'gagal') {
      await perbaruiKeadaan({ status: 'berhasil', jumlahGagal: 0, pesan }).catch(() => {});
    } else {
      await perbaruiKeadaan({ pesan }).catch(() => {});
    }
    if (trigger === 'ketukan') {
      // Pusat mengetuk karena mengira ada perubahan; jawab supaya
      // status di Panel Admin pusat tidak menggantung.
      await catatLaporanTerakhir();
      await laporStatusKePusat(cfg, token, buatPayloadLaporanStatus({
        version: versiPusat, status: 'berhasil', failedRows: 0, message: pesan,
        durationMs: Date.now() - mulaiMs, trigger,
      }), fetchFn);
    }
    return 'selesai';
  }

  // Sinkronisasi manual sedang jalan: jangan tumpuk, cek ulang nanti.
  if (await getRunningRun().catch(() => null)) return 'sibuk';

  const sisaJeda = sisaJedaSinkronMs(sinkronOtomatisTerakhirMulaiMs, Date.now());
  if (sisaJeda > 0) await tidur(sisaJeda);

  sinkronOtomatisTerakhirMulaiMs = Date.now();
  const hasil = await startSync({ mode: 'terapkan', triggeredBy: null, fetchFn, env });
  if (!hasil.started) return 'sibuk';

  const report = await whenSyncDone();
  const selesaiAt = new Date();
  if (!report) {
    const pesan = 'Sinkronisasi otomatis tidak menghasilkan laporan; lihat Riwayat di halaman Sinkronisasi. Putaran berikutnya mencoba lagi.';
    await perbaruiKeadaan({
      sinkronTerakhirAt: selesaiAt, status: 'gagal', jumlahGagal: 0, pesan,
    }).catch(() => {});
    await catatLaporanTerakhir();
    await laporStatusKePusat(cfg, token, buatPayloadLaporanStatus({
      version: versiPusat, status: 'gagal', failedRows: 0, message: pesan,
      durationMs: Date.now() - mulaiMs, trigger,
    }), fetchFn);
    return 'selesai';
  }

  const status = statusDariLaporan(report);
  const gagal = jumlahBarisGagal(report);
  const pesan = status === 'berhasil'
    ? `Sinkronisasi otomatis berhasil pada versi ${versiPusat} (${trigger}).`
    : status === 'sebagian'
      ? `Sinkronisasi otomatis sebagian pada versi ${versiPusat}: ${gagal} Baris Gagal (lihat laporan run terakhir). Versi tidak dimajukan; putaran berikutnya mencoba lagi.`
      : `Sinkronisasi otomatis gagal pada versi ${versiPusat}: ${report.errors[0]?.pesan ?? 'lihat laporan run terakhir.'} Putaran berikutnya mencoba lagi.`;
  await perbaruiKeadaan({
    sinkronTerakhirAt: selesaiAt,
    status,
    jumlahGagal: gagal,
    pesan,
    // Versi hanya maju bila bersih; sebagian/gagal dicoba lagi.
    ...(status === 'berhasil' ? { versiTerakhir: versiPusat } : {}),
  }).catch(() => {});
  await catatLaporanTerakhir();
  await laporStatusKePusat(cfg, token, buatPayloadLaporanStatus({
    version: versiPusat, status, failedRows: gagal, message: pesan,
    durationMs: Date.now() - mulaiMs, trigger,
  }), fetchFn);
  return 'selesai';
}

const antreanCek = buatAntreanCek((trigger, paksa) =>
  cekSekali(trigger, paksa).catch((e) => {
    console.error('Sinkronisasi otomatis gagal tak terduga:', e);
    return 'selesai' as const;
  }),
);

/** Minta satu putaran cek otomatis (ter-coalesce, latar belakang). */
export function mintaCekSyncOtomatis(
  trigger: TriggerSyncOtomatis,
  paksa = false,
): Promise<void> {
  return antreanCek.minta(trigger, paksa);
}

// ---------------------------------------------------------------------------
// Ketukan webhook pusat
// ---------------------------------------------------------------------------

/**
 * Terima ketukan POST /api/directory-sync/knock. Isi body tidak
 * dipakai sama sekali (hanya untuk verifikasi tanda tangan bila
 * secret terisi); respons 202 dan cek berjalan di latar belakang.
 */
export function terimaKetukanSync(
  bodyMentah: string,
  headerTandaTangan: string | null | undefined,
  env: Env = process.env,
  minta: (trigger: TriggerSyncOtomatis, paksa?: boolean) => Promise<void> =
    mintaCekSyncOtomatis,
): { status: 202 | 401; diterima: boolean; pesan: string } {
  const secret = env.GEZYLOGIN_WEBHOOK_SECRET ?? '';
  if (!tandaTanganKetukanValid(bodyMentah, headerTandaTangan, secret)) {
    return { status: 401, diterima: false, pesan: 'Tanda tangan ketukan tidak cocok' };
  }
  void minta('ketukan').catch(() => {});
  return { status: 202, diterima: true, pesan: 'Ketukan diterima; cek versi berjalan di latar belakang' };
}

// ---------------------------------------------------------------------------
// Hasil sinkronisasi manual: gerbang + keadaan + laporan 'manual'
// ---------------------------------------------------------------------------

/**
 * Catat hasil Sinkronkan Sekarang (terapkan) ke keadaan otomatis dan
 * laporkan ke pusat dengan trigger 'manual'. Berhasil bersih
 * meloloskan gerbang awal dan memajukan versi ke versi pusat saat
 * ini; sebagian/gagal tidak memajukan versi. Best effort penuh:
 * kegagalan di sini tidak mengubah hasil sinkronisasi manualnya.
 */
export async function catatHasilSinkronisasiManual(
  report: SyncReport,
  opts: { fetchFn?: FetchFn; env?: Env } = {},
): Promise<void> {
  if (report.mode !== 'terapkan') return;
  const env = opts.env ?? process.env;
  const fetchFn = opts.fetchFn ?? fetch;
  try {
    const keadaan = await ambilKeadaanSyncOtomatis();
    const status = statusDariLaporan(report);
    const gagal = jumlahBarisGagal(report);
    const cfg = directoryConfig(env);

    let token: string | null = null;
    let versiPusat: number | null = null;
    if (syncConfigured(env)) {
      try {
        ({ token, version: versiPusat } = await ambilVersiPusat(cfg, fetchFn));
      } catch (e) {
        // Versi gagal tapi token ada: laporan tetap bisa dikirim.
        if (e instanceof GagalAmbilVersi) token = e.token;
      }
    }

    const pesan = status === 'berhasil'
      ? `Sinkronisasi manual berhasil${versiPusat !== null ? ` pada versi ${versiPusat}` : ''}; sinkronisasi otomatis ${keadaan.mode === 'otomatis' ? 'berjalan sendiri sesudah ini' : 'tetap Manual sampai saklar diubah ke Otomatis'}.`
      : status === 'sebagian'
        ? `Sinkronisasi manual sebagian: ${gagal} Baris Gagal (lihat laporan run terakhir). Versi tidak dimajukan.`
        : `Sinkronisasi manual gagal: ${report.errors[0]?.pesan ?? 'lihat laporan run terakhir.'}`;

    await perbaruiKeadaan({
      sinkronTerakhirAt: new Date(),
      status,
      jumlahGagal: gagal,
      pesan,
      ...(status === 'berhasil' ? { gerbangLolos: true } : {}),
      ...(status === 'berhasil' && versiPusat !== null
        ? { versiTerakhir: versiPusat }
        : {}),
    });

    if (token) {
      await catatLaporanTerakhir();
      await laporStatusKePusat(cfg, token, buatPayloadLaporanStatus({
        version: versiPusat ?? keadaan.versiTerakhir ?? 0,
        status, failedRows: gagal, message: pesan,
        durationMs: report.durasiMs, trigger: 'manual',
      }), fetchFn);
    }
  } catch (e) {
    console.error('Pencatatan hasil sinkronisasi manual gagal:', e);
  }
}

// ---------------------------------------------------------------------------
// Penjadwal: mulai (jeda singkat) + berkala 15 menit + paksa harian
// ---------------------------------------------------------------------------

let penjadwalJalan = false;

/**
 * Mulai penjadwal sinkronisasi otomatis. Mengembalikan fungsi
 * berhenti. GEZYLOGIN_AUTO_SYNC=0 -> tidak menjadwalkan apa pun.
 * Semua timer unref: tidak menahan proses dan tidak memblokir request.
 */
export function mulaiPenjadwalSyncOtomatis(
  env: Env = process.env,
): () => void {
  if (autoSyncDimatikan(env) || penjadwalJalan) return () => {};
  penjadwalJalan = true;
  const timers: ReturnType<typeof setTimeout>[] = [];
  let berhenti = false;

  const jadwalkan = (fn: () => void, ms: number) => {
    const timer = setTimeout(fn, Math.max(0, ms));
    (timer as any).unref?.();
    timers.push(timer);
  };

  const offset = offsetMenitKlien(directoryConfig(env).clientId);

  jadwalkan(() => { void mintaCekSyncOtomatis('mulai'); }, JEDA_CEK_AWAL_MS);

  const berkala = () => {
    if (berhenti) return;
    const berikut = jadwalBerkalaBerikutnya(new Date(), offset);
    jadwalkan(() => {
      void mintaCekSyncOtomatis('berkala');
      berkala();
    }, berikut.getTime() - Date.now());
  };
  berkala();

  const harian = () => {
    if (berhenti) return;
    const berikut = jadwalHarianBerikutnya(new Date());
    jadwalkan(() => {
      void mintaCekSyncOtomatis('harian', true);
      harian();
    }, berikut.getTime() - Date.now());
  };
  harian();

  return () => {
    berhenti = true;
    penjadwalJalan = false;
    for (const timer of timers) clearTimeout(timer);
  };
}

/** Perkiraan cek berkala berikutnya untuk halaman Sinkronisasi. */
export function perkiraanCekBerikutnya(
  sekarang: Date,
  env: Env = process.env,
): Date | null {
  if (autoSyncDimatikan(env)) return null;
  return jadwalBerkalaBerikutnya(
    sekarang,
    offsetMenitKlien(directoryConfig(env).clientId),
  );
}
