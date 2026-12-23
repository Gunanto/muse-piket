// Sinkronisasi data master GezyLogin -> GezyPiket (1.2.0).
//
// Pola mengikuti GezyTeach directory-sync yang sudah jalan: minta token
// client_credentials (scope directory:read) ke GezyLogin, tarik data
// master lewat Directory API, upsert lokal. SATU ARAH pusat -> lokal;
// tidak ada tulisan apa pun ke GezyLogin.
//
// Directory API tidak punya daftar semua pengguna, jadi sumbernya:
//   guru/staf : /teachers (penugasan) + wali kelas di /classes +
//               guru wali di /mentor-assignments, profil per orang
//               lewat /users/:sub
//   murid     : /student-enrollments periode aktif + daftar siswa per
//               kelas + profil per murid (jenis kelamin, NIS/NISN,
//               orang tua)
//   ortu      : parents[] di profil murid, lalu profil ortu per orang
// Guru yang tidak punya penugasan, bukan wali kelas, dan bukan guru
// wali tidak terlihat dari Directory API — baris lokalnya dibiarkan dan
// dilaporkan sebagai catatan, tidak dinonaktifkan.
//
// Yang TIDAK PERNAH disentuh sync (data kerja): jadwal_piket,
// kartu_qr, sesi_absensi, kehadiran, laporan_harian, pengaturan
// (kecuali kunci sync_periode_aktif + cache nama_sekolah_pusat
// milik sync sendiri), kata sandi lokal pengguna lama. Murid yang hilang dari pusat dinonaktifkan,
// TIDAK dihapus — riwayat kehadiran + kartu QR tetap utuh. Admin
// lokal murni (tidak ada di pusat) tidak dinonaktifkan/dihapus.
// Orang pusat berstatus nonaktif yang BELUM ada lokal dilewati +
// dicatat satu-satu (1.17.3, pola GezyRaport 1.1.3): murid/guru
// yang sudah keluar tidak lahir sebagai baris/akun baru, ortu murid
// yang dilewati tidak dibuat yatim, akun login murid nonaktif yang
// barisnya sudah ada lokal tidak dibuatkan. Yang sudah ada lokal
// tetap ditandai nonaktif + sesi dicabut.
//
// Simulasi (dry-run) memakai jalur keputusan yang sama persis dengan
// terapkan, hanya tanpa menulis data master (baris riwayat sync_runs
// tetap dicatat). Sync berjalan di latar belakang: menarik profil
// ~800 murid bisa lama, request HTTP tidak boleh menggantung.
//
// Nomor HP/WA (1.7.0): kontrak Directory field `phone` string|null
// pada semua bentuk pengguna (profil, parents[], guru penugasan/
// wali, siswa kelas). Disimpan apa adanya ke users.phone untuk guru,
// murid, dan ortu — pusat menang termasuk dikosongkan. Field phone
// yang TIDAK ADA sama sekali (GezyLogin lama / fallback tanpa phone)
// tidak mengosongkan nomor lokal; hanya null eksplisit yang menang.
//
// Nama sekolah + teks footer pusat (1.10.0 + 1.11.0): GET
// /api/directory/school {name, footer_text} diambil dengan token
// yang sama dan disimpan sebagai cache tampilan (pengaturan
// 'nama_sekolah_pusat', src/sekolah.ts) saat terapkan; simulasi
// hanya melaporkan nilainya tanpa menyimpan. Field kosong tidak
// menimpa cache terakhir. Gagal ambil TIDAK menggagalkan
// sinkronisasi data master — nilai terakhir/bawaan tetap tampil,
// dicatat di catatan laporan. Kop cetak resmi (pengaturan lokal
// nama_sekolah/teks_kop_cetak) tidak disentuh.
//
// Foto profil pusat (1.19.0): baris Directory membawa penanda
// has_photo + photo_updated_at (GezyLogin 1.45.0); salinan lokal
// di tabel foto_pengguna disegarkan di akhir terapkan — unduh
// hanya bila penanda berubah, hapus salinan bila foto pusat
// dihapus pengguna, baris tanpa penanda tidak menyentuh apa pun
// (src/foto.ts). Simulasi hanya melaporkan jumlahnya. Kegagalan
// unduh foto tidak menggagalkan sinkronisasi data master.
//
// Jenis kelamin (1.8.0): profil Directory mengekspos jenis_kelamin
// L/P/null; disalin ke users.jenis_kelamin (migrasi 009) untuk sapaan
// Beranda Bpk./Ibu, pola sama dengan phone — pusat menang termasuk
// dikosongkan, field tidak ada sama sekali tidak mengosongkan lokal.

import { randomBytes } from 'node:crypto';
import { q, q1, type Row } from './db';
import { hashPassword, logAktivitas } from './auth';
import { ssoConfig, hanyaLihatDariRoles, type PeranLokal } from './sso';
import { parseNamaSekolahPusat, parseTeksFooterPusat, parseKelolaMasterLokalPusat, terapkanNamaSekolahPusat } from './sekolah';
import { notifikasiBarisGagalSync } from './notifikasi';
import {
  keputusanFoto,
  penandaFotoDariBaris,
  petaFotoLokal,
  segarkanFotoPengguna,
  type PenandaFoto,
} from './foto';

// ---------------------------------------------------------------------------
// Konfigurasi
// ---------------------------------------------------------------------------

export interface DirectoryConfig {
  baseUrl: string;
  clientId: string;
  clientSecret: string;
  fetchTimeoutMs: number;
}

export function directoryConfig(
  env: Record<string, string | undefined> = process.env,
): DirectoryConfig {
  const sso = ssoConfig(env);
  return {
    baseUrl: sso.baseUrl,
    clientId: sso.clientId,
    // Secret TIDAK PERNAH punya bawaan dan tidak pernah dicatat di log.
    // Dibuat di Panel Admin GezyLogin -> Klien Aplikasi -> GezyPiket:
    // jadikan klien confidential, buat client_secret, salin ke .env
    // GezyPiket sebagai GEZYLOGIN_CLIENT_SECRET, lalu restart.
    // PENTING urutan: deploy GezyPiket 1.2.0 dulu (callback SSO
    // mengirim secret ini saat tukar code bila terisi), baru jadikan
    // klien confidential — klien confidential wajib secret di grant
    // authorization_code, jadi membaliknya akan memutus login SSO.
    clientSecret: env.GEZYLOGIN_CLIENT_SECRET ?? '',
    fetchTimeoutMs:
      Number(env.GEZYLOGIN_FETCH_TIMEOUT_MS) > 0
        ? Number(env.GEZYLOGIN_FETCH_TIMEOUT_MS)
        : 15_000,
  };
}

export function syncConfigured(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return directoryConfig(env).clientSecret.length > 0;
}

export class SyncError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SyncError';
  }
}

type FetchFn = typeof fetch;

function isTimeoutError(e: unknown): boolean {
  return e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError');
}

// Diekspor untuk pengalih aplikasi header (1.9.0, src/aplikasi.ts):
// pola token client_credentials yang sama persis dengan sinkronisasi.
export async function requestToken(cfg: DirectoryConfig, fetchFn: FetchFn): Promise<string> {
  if (!cfg.clientSecret) {
    throw new SyncError(
      'Sinkronisasi belum dikonfigurasi: GEZYLOGIN_CLIENT_SECRET kosong. ' +
        'Di Panel Admin GezyLogin -> Klien Aplikasi -> GezyPiket, jadikan klien confidential ' +
        'dan buat client_secret, salin ke .env GezyPiket, lalu restart layanan muse-piket.',
    );
  }
  let res: Response;
  try {
    res = await fetchFn(`${cfg.baseUrl}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        grant_type: 'client_credentials',
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        scope: 'directory:read',
      }),
      signal: AbortSignal.timeout(cfg.fetchTimeoutMs),
    });
  } catch (e) {
    throw new SyncError(
      isTimeoutError(e)
        ? `GezyLogin tidak menjawab dalam ${Math.round(cfg.fetchTimeoutMs / 1000)} detik saat meminta token Directory. Coba lagi sebentar lagi.`
        : 'GezyLogin tidak bisa dihubungi. Periksa koneksi dan GEZYLOGIN_BASE_URL, lalu coba lagi.',
    );
  }
  const body: any = await res.json().catch(() => null);
  if (!res.ok || !body?.access_token) {
    throw new SyncError(
      'GezyLogin menolak kredensial Directory (client_id/secret tidak cocok atau klien bukan confidential). ' +
        'Periksa GEZYLOGIN_CLIENT_SECRET dan jenis klien GezyPiket di Panel Admin GezyLogin.',
    );
  }
  return String(body.access_token);
}

export async function directoryGet(
  cfg: DirectoryConfig,
  token: string,
  path: string,
  fetchFn: FetchFn,
): Promise<any> {
  let res: Response;
  try {
    res = await fetchFn(`${cfg.baseUrl}${path}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(cfg.fetchTimeoutMs),
    });
  } catch (e) {
    throw new SyncError(
      isTimeoutError(e)
        ? `Directory API tidak menjawab dalam ${Math.round(cfg.fetchTimeoutMs / 1000)} detik untuk ${path}.`
        : `Directory API tidak bisa dihubungi untuk ${path}.`,
    );
  }
  const body: any = await res.json().catch(() => null);
  if (!res.ok) {
    throw new SyncError(`Directory API menolak ${path}: ${res.status} ${body?.error ?? ''}`.trim());
  }
  return body;
}

/** Jalankan fn per item dengan batas konkurensi, urutan hasil dipertahankan. */
async function mapPool<T, R>(items: T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i] as T);
    }
  });
  await Promise.all(workers);
  return results;
}

// ---------------------------------------------------------------------------
// Pemetaan murni (diuji unit di tests/sync.test.ts)
// ---------------------------------------------------------------------------

const ROMAWI: Record<string, number> = {
  I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6, VII: 7, VIII: 8, IX: 9,
  X: 10, XI: 11, XII: 12,
};

/**
 * Normalisasi nama/kode kelas lokal ke kode kanonis pusat "7.1".
 * Mengenali "7.1", "7-1", "7/1", "7.01", "VII-1", "VII.1",
 * "Kelas 7.1", "KELAS VII-1". Selain itu null (tidak ditebak).
 */
export function normalizeClassCode(nama: string | null | undefined): string | null {
  const s = String(nama ?? '').trim().toUpperCase().replace(/^KELAS\s+/, '');
  const m = s.match(/^(\d{1,2}|[IVX]{1,4})[.\-/ ](\d{1,2})$/);
  if (!m) return null;
  const tingkat = /^\d+$/.test(m[1]) ? Number(m[1]) : ROMAWI[m[1]];
  const rombel = Number(m[2]);
  if (!tingkat || !rombel) return null;
  return `${tingkat}.${rombel}`;
}

/**
 * Peran lokal staf dari peran pusat; null bila bukan guru/admin.
 * roles dari Directory adalah peran EFEKTIF untuk aplikasi ini
 * (GezyLogin 1.46.0): app_admin berlingkup GezyPiket tiba sebagai
 * "admin", app_admin lingkup lain tidak memberi peran apa pun.
 */
export function peranStafDariRoles(roles: string[]): PeranLokal | null {
  if (roles.includes('admin') || roles.includes('superadmin')) return 'ADMIN';
  if (roles.includes('guru')) return 'GURU';
  // Pengawas/kepala sekolah murni jadi guru HANYA LIHAT (1.17.5,
  // keputusan Pak Gun 23 Des 2026) — sama persis pemetaan login
  // SSO di src/sso.ts; flag hanya_lihat-nya diisi di upsertUser.
  if (roles.includes('pengawas') || roles.includes('kepala_sekolah')) return 'GURU';
  return null;
}

/**
 * Bolehkah sinkronisasi mengubah peran baris lokal ini mengikuti
 * pusat (1.14.0)? Hanya pengguna yang sudah tertaut pusat
 * (gezylogin_sub cocok) dan hanya transisi ADMIN<->GURU — kenaikan
 * app_admin berlingkup maupun penurunannya sesudah lingkup dicabut.
 * Admin lokal murni tanpa tautan pusat dan beda peran lain
 * (mis. MURID vs GURU) tetap konflik, tidak diambil alih.
 */
export function transisiPeranSinkron(
  peranLokal: string,
  peranTarget: PeranLokal,
  tertautPusat: boolean,
): boolean {
  return (
    tertautPusat &&
    peranLokal !== peranTarget &&
    (peranLokal === 'ADMIN' || peranLokal === 'GURU') &&
    (peranTarget === 'ADMIN' || peranTarget === 'GURU')
  );
}

/**
 * Bentuk-bentuk NIS yang dianggap sama untuk pencocokan murid lama:
 * persis, tanpa nol depan, dan awalan format lama "NIS/NIS-lokal".
 * Mengembalikan daftar kunci yang boleh dicocokkan ke murid.nis lokal.
 */
export function nisMatchKeys(nis: string | null | undefined): string[] {
  const v = String(nis ?? '').trim();
  if (!v) return [];
  const keys = new Set<string>([v]);
  if (/^\d+$/.test(v)) {
    const stripped = v.replace(/^0+/, '');
    if (stripped) keys.add(stripped);
  }
  return [...keys];
}

export interface MuridLokalRingkas {
  id: number;
  nis: string;
  central_id: number | null;
  [key: string]: any;
}

/**
 * Cocokkan murid pusat ke baris lokal: central_id dulu, lalu NIS,
 * lalu NISN, lalu varian nol-depan/awalan "NIS/..." (pola Teach —
 * NISN nol depan hilang bekas tersimpan sebagai angka, dan format
 * lama "NISN/NIS-lokal"). Ambigu (>1 kandidat belum tertaut) tidak
 * ditebak: dikembalikan sebagai ambiguous supaya dilaporkan gagal.
 */
export function matchMuridLocal<T extends MuridLokalRingkas>(
  lokal: T[],
  pusat: { centralId: number; nis: string | null; nisn: string | null },
): { row: T | null; ambiguous: T[] } {
  const byCentral = lokal.find((r) => r.central_id === pusat.centralId);
  if (byCentral) return { row: byCentral, ambiguous: [] };
  for (const kunci of [pusat.nis, pusat.nisn]) {
    if (!kunci) continue;
    const exact = lokal.filter((r) => r.nis === kunci);
    if (exact.length === 1) return { row: exact[0], ambiguous: [] };
    if (exact.length > 1) return { row: null, ambiguous: exact };
  }
  for (const kunci of [pusat.nis, pusat.nisn]) {
    if (!kunci || !/^[\w-]+$/.test(kunci)) continue;
    const keys = nisMatchKeys(kunci);
    const candidates = lokal.filter(
      (r) =>
        r.central_id === null &&
        (keys.includes(r.nis) || r.nis.startsWith(`${kunci}/`)),
    );
    if (candidates.length === 1) return { row: candidates[0], ambiguous: [] };
    if (candidates.length > 1) return { row: null, ambiguous: candidates };
  }
  return { row: null, ambiguous: [] };
}

// ---------------------------------------------------------------------------
// Bentuk data Directory + laporan
// ---------------------------------------------------------------------------

export interface DirectoryPeriod {
  id: number;
  academic_year: string;
  semester: string;
  starts_on?: string | null;
  ends_on?: string | null;
}

export interface DirectoryClass {
  id: number;
  period_id: number;
  code: string;
  name: string;
  status?: string;
  wali?: { sub: string; name: string; username: string; phone?: string | null } | null;
}

export interface DirectoryProfile {
  sub: string;
  name: string;
  username: string;
  roles: string[];
  status?: string;
  /** Nomor HP pusat (1.7.0); null = belum diisi di pusat. */
  phone?: string | null;
  jenis_kelamin?: string | null;
  /** Penanda foto profil pusat (1.19.0, GezyLogin 1.45.0). */
  has_photo?: boolean;
  photo_updated_at?: string | null;
  identities?: { type: string; value: string }[];
  parents?: { sub: string; name: string; username: string; relation: string | null; phone?: string | null; jenis_kelamin?: string | null; has_photo?: boolean; photo_updated_at?: string | null }[];
  children?: { sub: string; name: string; username: string; relation: string | null; phone?: string | null }[];
}

/**
 * Nomor phone yang berlaku sesudah sync: nilai pusat apa adanya
 * (termasuk null = dikosongkan di pusat) BILA field-nya ada; bila
 * field tidak ada sama sekali, nomor lokal dipertahankan.
 */
export function phoneDariPusat(
  profile: DirectoryProfile,
  phoneLokal: string | null | undefined,
): string | null {
  if (!Object.prototype.hasOwnProperty.call(profile, 'phone')) {
    return phoneLokal ?? null;
  }
  const v = String(profile.phone ?? '').trim().slice(0, 32);
  return v || null;
}

/**
 * Jenis kelamin yang berlaku sesudah sync: nilai pusat ('L'/'P',
 * selain itu null = dikosongkan di pusat) BILA field-nya ada di
 * profil; bila field tidak ada sama sekali (GezyLogin lama /
 * fallback daftar tanpa jenis_kelamin), nilai lokal dipertahankan.
 */
export function jenisKelaminDariPusat(
  profile: DirectoryProfile,
  jkLokal: string | null | undefined,
): 'L' | 'P' | null {
  if (!Object.prototype.hasOwnProperty.call(profile, 'jenis_kelamin')) {
    return jkLokal === 'L' || jkLokal === 'P' ? jkLokal : null;
  }
  const v = String(profile.jenis_kelamin ?? '').trim().toUpperCase();
  return v === 'L' || v === 'P' ? v : null;
}

export type EntityCounts = { dibuat: number; diperbarui: number; dilewati: number; gagal: number };
export type SyncCounts = Record<string, EntityCounts>;
export interface SyncErrorEntry { entitas: string; kunci: string; pesan: string }
export interface SyncReport {
  mode: 'simulasi' | 'terapkan';
  status: 'selesai' | 'gagal';
  counts: SyncCounts;
  errors: SyncErrorEntry[];
  catatan: string[];
  runId: number | null;
  /** Durasi jalan sinkronisasi (1.12.0, untuk laporan status ke pusat). */
  durasiMs: number;
}

export const SYNC_GROUPS = ['periode', 'kelas', 'guru', 'murid', 'ortu', 'relasi'] as const;

function emptyCounts(): SyncCounts {
  const c: SyncCounts = {};
  for (const g of SYNC_GROUPS) c[g] = { dibuat: 0, diperbarui: 0, dilewati: 0, gagal: 0 };
  return c;
}

function bump(counts: SyncCounts, entitas: string, field: keyof EntityCounts) {
  counts[entitas] ??= { dibuat: 0, diperbarui: 0, dilewati: 0, gagal: 0 };
  counts[entitas][field] += 1;
}

// ---------------------------------------------------------------------------
// Konteks penerapan: snapshot lokal + penulisan baris-per-baris.
// Simulasi memakai keputusan yang sama; id baris baru virtual negatif.
// ---------------------------------------------------------------------------

interface Ctx {
  write: boolean;
  counts: SyncCounts;
  errors: SyncErrorEntry[];
  catatan: string[];
  users: Row[];
  kelas: Row[];
  murid: Row[];
  relasi: Row[];
  matchedUserIds: Set<number>;
  matchedMuridIds: Set<number>;
  matchedKelasIds: Set<number>;
  virtualId: number;
  passwordHash: string | null;
}

async function insertRow(ctx: Ctx, sql: string, params: any[]): Promise<number> {
  if (!ctx.write) return ctx.virtualId--;
  const r: any = await q(sql, params);
  return Number(r.insertId);
}

async function updateRow(ctx: Ctx, sql: string, params: any[]): Promise<void> {
  if (ctx.write) await q(sql, params);
}

async function hashSandiAcak(ctx: Ctx): Promise<string> {
  // Satu hash per jalan sync untuk semua akun baru: kata sandinya acak
  // 32 byte dan tidak pernah ditampilkan — akun masuk lewat SSO, sandi
  // lokalnya memang tidak untuk dipakai. Meng-hash argon2 per akun
  // (~800 murid) hanya memperlama sync tanpa menambah keamanan.
  if (!ctx.passwordHash) {
    ctx.passwordHash = await hashPassword(`sso-sync:${randomBytes(32).toString('hex')}`);
  }
  return ctx.passwordHash;
}

function identityValue(p: DirectoryProfile, type: string): string | null {
  const v = p.identities?.find((i) => i.type === type)?.value;
  return v ? String(v).trim() || null : null;
}

async function revokeSessions(ctx: Ctx, userId: number) {
  if (ctx.write && userId > 0) await q('DELETE FROM sessions WHERE user_id = ?', [userId]);
}

/**
 * Pesan Baris Gagal bentrok tautan pengguna (1.17.2, pola GezyDafnil
 * 1.1.4): sebutkan baris lokal persisnya (username lokal, nama lokal,
 * akun pusat pemegang tautan) dan jalur pencocokannya, supaya admin
 * tahu baris mana yang dilepas tautannya dengan tombol Lepas tautan
 * di Admin > Pengguna / Admin > Tautan SSO. NIP pusat yang berbeda
 * dari username pusat ikut disebut bila Directory mengirimnya.
 */
export function pesanBentrokTautanPengguna(
  profile: { name: string; username: string; identities?: { type: string; value: string }[] },
  lokal: Row, // baris users lokal: username, nama, gezylogin_sub
  jalur: string,
): string {
  const nip = profile.identities?.find((i) => i.type === 'NIP')?.value?.trim();
  const nipPusat = nip && nip !== profile.username ? `, NIP pusat ${nip}` : '';
  return (
    `Pengguna pusat ${profile.name} (username ${profile.username}${nipPusat}) bentrok dengan ` +
    `baris lokal username "${lokal.username}" (nama lokal ${lokal.nama}) yang sudah tertaut ke akun ` +
    `GezyLogin lain (akun pusat #${lokal.gezylogin_sub}), cocok lewat ${jalur}. ` +
    `Tidak diubah — lepas tautan baris lokal "${lokal.username}" dengan tombol Lepas tautan di ` +
    `Admin > Pengguna (atau Admin > Tautan SSO, daftar Sudah tertaut), lalu sinkronkan lagi.`
  );
}

/**
 * Catatan satu-satu orang pusat nonaktif yang belum ada lokal
 * (1.17.3, pola GezyRaport 1.1.3): dilewati, tidak ditambah —
 * Simulasi menyebutkannya supaya admin tidak mengira murid/guru
 * yang sudah keluar itu murid/guru baru.
 */
export function catatanNonaktifBaru(
  sebutan: string,
  nama: string,
  username: string,
  aplikasi = 'GezyPiket',
): string {
  return `${sebutan} pusat ${nama} (${username}) berstatus nonaktif di GezyLogin dan belum ada di ${aplikasi}; dilewati, tidak ditambah.`;
}

export function sebutanGrupSync(grup: string): string {
  return grup === 'guru' ? 'Guru'
    : grup === 'ortu' ? 'Orang tua'
    : grup === 'murid' ? 'Murid' : 'Pengguna';
}

/**
 * Upsert satu pengguna lokal dari profil pusat. Mengembalikan baris
 * lokal (snapshot) atau null bila dilewati/gagal (sudah dicatat).
 * peranTarget menentukan peran lokal yang wajib; baris lokal ber-peran
 * lain dengan username/sub sama adalah konflik, tidak diambil alih.
 */
async function upsertUser(
  ctx: Ctx,
  grup: string,
  profile: DirectoryProfile,
  peranTarget: PeranLokal,
): Promise<Row | null> {
  const sub = String(profile.sub);
  const aktifPusat = profile.status !== 'nonaktif';
  // Flag hanya-lihat mengikuti peran pusat (1.17.5): hanya akun
  // GURU dari pengawas/kepala sekolah murni. Guru merangkap
  // pengawas, admin, murid, dan ortu selalu 0.
  const hanyaLihat = peranTarget === 'GURU' && hanyaLihatDariRoles(profile.roles ?? []) ? 1 : 0;
  let row =
    ctx.users.find((u) => u.gezylogin_sub === sub) ??
    ctx.users.find((u) => u.username === profile.username) ??
    null;

  if (row && row.gezylogin_sub && row.gezylogin_sub !== sub) {
    ctx.errors.push({
      entitas: grup, kunci: profile.username,
      pesan: pesanBentrokTautanPengguna(profile, row, `username pusat ${profile.username}`),
    });
    bump(ctx.counts, grup, 'gagal');
    return null;
  }
  // Beda peran pada baris tertaut pusat khusus transisi ADMIN<->GURU
  // bukan konflik: itu penempatan/pencabutan app_admin berlingkup
  // (atau perubahan peran admin pusat) yang memang harus diikuti.
  const gantiPeran = row ? transisiPeranSinkron(row.peran, peranTarget, row.gezylogin_sub === sub) : false;
  if (row && row.peran !== peranTarget && !gantiPeran) {
    ctx.errors.push({
      entitas: grup, kunci: profile.username,
      pesan: `Username ${profile.username} di GezyPiket berperan ${row.peran}, sedangkan di pusat berperan ${profile.roles.join(', ') || '—'}. Tidak diambil alih — betulkan peran di salah satu sisi.`,
    });
    bump(ctx.counts, grup, 'gagal');
    return null;
  }

  if (!row) {
    if (!aktifPusat) {
      // Akun nonaktif di pusat yang belum ada lokal: jangan
      // dibuat (1.17.3); catat satu-satu, bukan senyap.
      bump(ctx.counts, grup, 'dilewati');
      ctx.catatan.push(catatanNonaktifBaru(sebutanGrupSync(grup), profile.name, profile.username));
      return null;
    }
    const id = await insertRow(
      ctx,
      'INSERT INTO users (username, password_hash, nama, peran, aktif, harus_ganti_sandi, gezylogin_sub, phone, jenis_kelamin, hanya_lihat) VALUES (?, ?, ?, ?, 1, 0, ?, ?, ?, ?)',
      [profile.username, ctx.write ? await hashSandiAcak(ctx) : 'simulasi', profile.name, peranTarget, sub, phoneDariPusat(profile, null), jenisKelaminDariPusat(profile, null), hanyaLihat],
    );
    row = {
      id, username: profile.username, nama: profile.name, peran: peranTarget,
      aktif: 1, harus_ganti_sandi: 0, gezylogin_sub: sub,
      phone: phoneDariPusat(profile, null),
      jenis_kelamin: jenisKelaminDariPusat(profile, null),
      hanya_lihat: hanyaLihat,
    };
    ctx.users.push(row);
    ctx.matchedUserIds.add(id);
    bump(ctx.counts, grup, 'dibuat');
    return row;
  }

  ctx.matchedUserIds.add(row.id);
  const aktifBaru = aktifPusat ? 1 : 0;
  // Username pusat bisa berubah; ikuti bila tidak dipakai orang lain.
  let usernameBaru = row.username;
  if (row.username !== profile.username) {
    const pemilik = ctx.users.find((u) => u.username === profile.username && u.id !== row!.id);
    if (pemilik) {
      ctx.errors.push({
        entitas: grup, kunci: profile.username,
        pesan: `Username pusat ${profile.username} sudah dipakai pengguna GezyPiket lain (${pemilik.nama}). Username lokal dipertahankan ${row.username}.`,
      });
      bump(ctx.counts, grup, 'gagal');
    } else {
      usernameBaru = profile.username;
    }
  }
  const phoneBaru = phoneDariPusat(profile, row.phone);
  const jkBaru = jenisKelaminDariPusat(profile, row.jenis_kelamin);
  const berubah =
    row.nama !== profile.name ||
    row.aktif !== aktifBaru ||
    row.gezylogin_sub !== sub ||
    row.username !== usernameBaru ||
    row.peran !== peranTarget ||
    (row.phone ?? null) !== phoneBaru ||
    (row.jenis_kelamin ?? null) !== jkBaru ||
    Number(row.hanya_lihat ?? 0) !== hanyaLihat;
  if (!berubah) {
    bump(ctx.counts, grup, 'dilewati');
    return row;
  }
  await updateRow(
    ctx,
    'UPDATE users SET nama = ?, aktif = ?, gezylogin_sub = ?, username = ?, peran = ?, phone = ?, jenis_kelamin = ?, hanya_lihat = ? WHERE id = ?',
    [profile.name, aktifBaru, sub, usernameBaru, peranTarget, phoneBaru, jkBaru, hanyaLihat, row.id],
  );
  const wasAktif = row.aktif;
  const turunDariAdmin = row.peran === 'ADMIN' && peranTarget === 'GURU';
  row.nama = profile.name;
  row.aktif = aktifBaru;
  row.gezylogin_sub = sub;
  row.username = usernameBaru;
  row.peran = peranTarget;
  row.phone = phoneBaru;
  row.jenis_kelamin = jkBaru;
  row.hanya_lihat = hanyaLihat;
  // Penurunan dari ADMIN mencabut sesi lokalnya: hak admin tidak
  // boleh hidup terus di sesi lama sesudah lingkup/peran dicabut.
  if ((wasAktif && !aktifBaru) || turunDariAdmin) await revokeSessions(ctx, row.id);
  bump(ctx.counts, grup, 'diperbarui');
  return row;
}

async function fetchProfiles(
  cfg: DirectoryConfig,
  token: string,
  fetchFn: FetchFn,
  subs: string[],
  grup: string,
  errors: SyncErrorEntry[],
  fallback: Map<string, DirectoryProfile>,
): Promise<Map<string, DirectoryProfile>> {
  const hasil = new Map<string, DirectoryProfile>();
  const rows = await mapPool(subs, 10, async (sub) => {
    try {
      const res = await directoryGet(cfg, token, `/api/directory/users/${sub}`, fetchFn);
      return { sub, profile: res.user as DirectoryProfile, ok: true };
    } catch (e) {
      errors.push({
        entitas: grup, kunci: fallback.get(sub)?.username ?? sub,
        pesan: `Profil ${fallback.get(sub)?.name ?? sub} tidak bisa diambil dari Directory (${e instanceof Error ? e.message : 'gagal'}). Data daftar dipakai apa adanya; status/peran mungkin belum mutakhir.`,
      });
      const fb = fallback.get(sub);
      return { sub, profile: fb ?? null, ok: false };
    }
  });
  for (const r of rows) if (r.profile) hasil.set(r.sub, r.profile);
  return hasil;
}

// ---------------------------------------------------------------------------
// Menjalankan sync
// ---------------------------------------------------------------------------

export interface RunSyncOpts {
  mode: 'simulasi' | 'terapkan';
  triggeredBy: { id: number; nama: string } | null;
  fetchFn?: FetchFn;
  env?: Record<string, string | undefined>;
  /**
   * Dipanggil sesudah laporan tercatat di sync_runs (1.12.0: pencatatan
   * keadaan sinkronisasi otomatis + laporan status manual ke pusat).
   * Best effort — kegagalannya tidak menggagalkan sinkronisasi.
   */
  onSelesai?: (report: SyncReport) => Promise<void>;
}

const STALE_RUN_MS = 15 * 60 * 1000;

export async function failStaleRuns(now = Date.now()): Promise<number> {
  const stale = await q<Row>(
    "SELECT id, started_at, mode, started_by FROM sync_runs WHERE status = 'berjalan'",
  );
  let n = 0;
  for (const run of stale) {
    if (new Date(run.started_at).getTime() < now - STALE_RUN_MS) {
      await q(
        "UPDATE sync_runs SET status = 'gagal', finished_at = NOW(), errors = ? WHERE id = ?",
        [JSON.stringify([{ entitas: 'sync', kunci: String(run.id), pesan: 'Sinkronisasi macet (tidak selesai dalam 15 menit, kemungkinan aplikasi restart di tengah jalan) dan ditandai gagal. Data yang sudah tertulis sebelum macet tetap ada; jalankan sinkronisasi lagi untuk melengkapinya.' }]), run.id],
      );
      // Lonceng admin (1.18.0): run macet yang ditandai gagal
      // sama perlunya diketahui admin seperti Baris Gagal biasa.
      await notifikasiBarisGagalSync({
        runId: Number(run.id),
        mode: run.mode === 'simulasi' ? 'simulasi' : 'terapkan',
        jumlahGagal: 1,
        pelakuUserId: run.started_by ? Number(run.started_by) : null,
      });
      n++;
    }
  }
  return n;
}

export async function getRunningRun(): Promise<Row | null> {
  return q1<Row>("SELECT * FROM sync_runs WHERE status = 'berjalan' ORDER BY id DESC LIMIT 1");
}

export async function listSyncRuns(limit = 10): Promise<Row[]> {
  const rows = await q<Row>('SELECT * FROM sync_runs ORDER BY id DESC LIMIT ?', [limit]);
  return rows.map((r) => ({
    ...r,
    counts: typeof r.counts === 'string' ? JSON.parse(r.counts) : r.counts,
    errors: typeof r.errors === 'string' ? JSON.parse(r.errors) : r.errors,
    catatan: typeof r.catatan === 'string' ? JSON.parse(r.catatan) : r.catatan,
  }));
}

let backgroundPromise: Promise<SyncReport> | null = null;

export async function whenSyncDone(): Promise<SyncReport | null> {
  return backgroundPromise ? backgroundPromise.catch(() => null) : null;
}

/** Mulai sync di latar belakang; langsung kembali dengan runId. */
export async function startSync(
  opts: RunSyncOpts,
): Promise<{ started: boolean; runId: number | null }> {
  await failStaleRuns();
  const running = await getRunningRun();
  if (running || backgroundPromise) {
    return { started: false, runId: running?.id ?? null };
  }
  const r: any = await q(
    "INSERT INTO sync_runs (mode, status, started_by) VALUES (?, 'berjalan', ?)",
    [opts.mode, opts.triggeredBy?.id ?? null],
  );
  const runId = Number(r.insertId);
  const promise = executeSync(opts, runId);
  backgroundPromise = promise;
  promise
    .catch(async (e) => {
      try {
        await q(
          "UPDATE sync_runs SET status = 'gagal', finished_at = NOW(), errors = ? WHERE id = ?",
          [JSON.stringify([{ entitas: 'sync', kunci: String(runId), pesan: `Sinkronisasi latar belakang gagal: ${e instanceof Error ? e.message : 'kesalahan tidak dikenal'}.` }]), runId],
        );
        await notifikasiBarisGagalSync({
          runId,
          mode: opts.mode,
          jumlahGagal: 1,
          pelakuUserId: opts.triggeredBy?.id ?? null,
        });
      } catch { /* run macet akan ditandai failStaleRuns */ }
    })
    .finally(() => {
      if (backgroundPromise === promise) backgroundPromise = null;
    });
  return { started: true, runId };
}

/** Jalankan sync dan tunggu selesai (dipakai tes + simulasi sinkron bila perlu). */
export async function runSync(opts: RunSyncOpts): Promise<SyncReport> {
  const r: any = await q(
    "INSERT INTO sync_runs (mode, status, started_by) VALUES (?, 'berjalan', ?)",
    [opts.mode, opts.triggeredBy?.id ?? null],
  );
  return executeSync(opts, Number(r.insertId));
}

async function executeSync(opts: RunSyncOpts, runId: number): Promise<SyncReport> {
  const cfg = directoryConfig(opts.env);
  const fetchFn = opts.fetchFn ?? fetch;
  const write = opts.mode === 'terapkan';
  const counts = emptyCounts();
  const errors: SyncErrorEntry[] = [];
  const catatan: string[] = [];
  const mulaiMs = Date.now();

  const finish = async (status: 'selesai' | 'gagal'): Promise<SyncReport> => {
    await q(
      'UPDATE sync_runs SET status = ?, counts = ?, errors = ?, catatan = ?, finished_at = NOW() WHERE id = ?',
      [status, JSON.stringify(counts), JSON.stringify(errors.slice(0, 500)), JSON.stringify(catatan), runId],
    );
    if (opts.triggeredBy) {
      await logAktivitas(opts.triggeredBy.id, `sinkronisasi_${opts.mode}`, 'sync_runs', runId, null, {
        status, counts,
      });
    }
    const report: SyncReport = {
      mode: opts.mode, status, counts, errors, catatan, runId,
      durasiMs: Date.now() - mulaiMs,
    };
    // Lonceng admin (1.18.0): terapkan dengan Baris Gagal
    // menotifikasi admin lain (pelaku sendiri tidak; sinkronisasi
    // otomatis menotifikasi semua admin). Best effort di dalam
    // notifikasiBarisGagalSync — tidak menggagalkan sinkronisasi.
    await notifikasiBarisGagalSync({
      runId,
      mode: opts.mode,
      jumlahGagal: errors.length,
      pelakuUserId: opts.triggeredBy?.id ?? null,
    });
    if (opts.onSelesai) {
      try {
        await opts.onSelesai(report);
      } catch (e) {
        console.error('Pencatatan sesudah sinkronisasi gagal:', e);
      }
    }
    return report;
  };

  try {
    const token = await requestToken(cfg, fetchFn);

    // Penanda foto pusat per sub (1.19.0), dikumpulkan dari semua
    // baris Directory yang membawanya (daftar guru/staf/siswa,
    // profil, parents[]); profil yang berhasil diambil menimpa
    // penanda daftar karena paling mutakhir. Dipakai langkah 9.
    const penandaFoto = new Map<string, PenandaFoto>();
    const catatPenandaFoto = (sub: unknown, row: any) => {
      const penanda = penandaFotoDariBaris(row);
      if (penanda && sub !== undefined && sub !== null && String(sub)) {
        penandaFoto.set(String(sub), penanda);
      }
    };

    // Nama sekolah + teks footer pusat (1.10.0 + 1.11.0):
    // kegagalan di sini tidak boleh menggagalkan sinkronisasi
    // data master di bawah.
    try {
      const dataSekolah = await directoryGet(cfg, token, '/api/directory/school', fetchFn);
      const namaPusat = parseNamaSekolahPusat(dataSekolah);
      const footerPusat = parseTeksFooterPusat(dataSekolah);
      // Saklar kelola pengguna & kelas lokal (1.15.0) ikut respons
      // yang sama; sinkronisasi yang diketuk perubahan saklar di
      // pusat menyegarkannya di sini.
      const kelolaPusat = parseKelolaMasterLokalPusat(dataSekolah);
      if (!namaPusat && !footerPusat && kelolaPusat === null) {
        catatan.push('Nama sekolah + teks footer pusat kosong/tidak dikenal dari GezyLogin; nilai terakhir tersimpan (atau bawaan) tetap tampil.');
      } else if (write) {
        const hasil = await terapkanNamaSekolahPusat(dataSekolah);
        const bagian = [
          namaPusat ? `Nama sekolah pusat: ${namaPusat} — kini tampil di sidebar/header/login dan teks WA` : null,
          footerPusat ? `Teks footer pusat: ${footerPusat} — kini baris pertama footer` : null,
          kelolaPusat !== null ? `Kelola pengguna & kelas lokal: ${kelolaPusat ? 'Aktif' : 'Baca-saja (menu Pengguna/Kelas hanya daftar; pengelolaan lewat GezyLogin)'}` : null,
        ].filter(Boolean).join('. ');
        catatan.push(
          bagian +
          (hasil.tersimpan ? ' (tersimpan sebagai cache lokal).' : ' (cache lokal gagal disimpan; nilai tampil sampai aplikasi restart).') +
          (namaPusat ? ' Kop cetak resmi tetap pengaturan lokal nama_sekolah/teks_kop_cetak.' : ''),
        );
      } else {
        const bagian = [
          namaPusat ? `Nama sekolah pusat: ${namaPusat}` : null,
          footerPusat ? `Teks footer pusat: ${footerPusat}` : null,
          kelolaPusat !== null ? `Kelola pengguna & kelas lokal: ${kelolaPusat ? 'Aktif' : 'Baca-saja'}` : null,
        ].filter(Boolean).join('. ');
        catatan.push(`${bagian} (simulasi: belum disimpan; jalankan Sinkronkan Sekarang untuk menyimpannya sebagai tampilan).`);
      }
    } catch {
      catatan.push('Nama sekolah + teks footer pusat belum bisa diambil dari GezyLogin; sinkronisasi data master tetap dilanjutkan dan nilai terakhir tersimpan (atau bawaan) tetap tampil.');
    }

    const { period } = await directoryGet(cfg, token, '/api/directory/periods/active', fetchFn);
    if (!period) {
      errors.push({
        entitas: 'periode', kunci: '-',
        pesan: 'Tidak ada periode aktif di GezyLogin — isi dulu Data Master di Panel Admin GezyLogin.',
      });
      return finish('gagal');
    }
    const periode = period as DirectoryPeriod;
    const semesterLabel = `${periode.semester} ${periode.academic_year}`;

    const [{ classes: dirClasses }, { teachers: dirTeachers }, { mentors: dirMentors }, { enrollments }] =
      await Promise.all([
        directoryGet(cfg, token, `/api/directory/classes?period_id=${periode.id}`, fetchFn),
        directoryGet(cfg, token, `/api/directory/teachers?period_id=${periode.id}`, fetchFn),
        directoryGet(cfg, token, `/api/directory/mentor-assignments?period_id=${periode.id}`, fetchFn),
        directoryGet(cfg, token, `/api/directory/student-enrollments?period_id=${periode.id}`, fetchFn),
      ]);

    // --- Kumpulkan sub staf: penugasan + wali kelas + guru wali ---
    const staffFallback = new Map<string, DirectoryProfile>();
    for (const t of dirTeachers as any[]) {
      catatPenandaFoto(t.sub, t);
      if (!staffFallback.has(String(t.sub))) {
        staffFallback.set(String(t.sub), {
          sub: String(t.sub), name: t.name, username: t.username, roles: ['guru'],
          identities: t.nip ? [{ type: 'NIP', value: t.nip }] : [],
          ...('phone' in t ? { phone: t.phone ?? null } : {}),
        });
      }
    }
    for (const c of dirClasses as DirectoryClass[]) {
      if (c.wali) catatPenandaFoto(c.wali.sub, c.wali);
      if (c.wali && !staffFallback.has(String(c.wali.sub))) {
        staffFallback.set(String(c.wali.sub), {
          sub: String(c.wali.sub), name: c.wali.name, username: c.wali.username, roles: ['guru'],
          ...('phone' in c.wali ? { phone: c.wali.phone ?? null } : {}),
        });
      }
    }
    for (const m of dirMentors as any[]) {
      const sub = String(m.mentor_user_id);
      if (!staffFallback.has(sub)) {
        staffFallback.set(sub, {
          sub, name: m.mentor_nama ?? sub, username: sub, roles: ['guru'],
          ...('phone' in m ? { phone: m.phone ?? null } : {}),
          ...('mentor_phone' in m ? { phone: m.mentor_phone ?? null } : {}),
        });
      }
    }
    // Pengawas/kepala sekolah murni tidak mengajar dan tidak jadi
    // wali, jadi tidak terlihat dari penugasan/wali/guru wali di
    // atas; sejak 1.17.5 mereka guru hanya-lihat, jadi ikut
    // ditarik dari /staff supaya tersinkron sebelum login
    // pertamanya. Staf lain (tu/staff)
    // tidak ditarik. Gagal mengambil /staff tidak menggagalkan
    // sinkronisasi.
    try {
      const { staff } = await directoryGet(cfg, token, '/api/directory/staff', fetchFn);
      for (const s of (staff ?? []) as any[]) {
        catatPenandaFoto(s.sub, s);
        const sub = String(s.sub);
        if (staffFallback.has(sub)) continue;
        const roles = Array.isArray(s.roles) ? s.roles.map(String) : [];
        if (!roles.includes('pengawas') && !roles.includes('kepala_sekolah')) continue;
        staffFallback.set(sub, {
          sub, name: s.name, username: s.username, roles,
          ...(s.status ? { status: s.status } : {}),
          identities: s.nip ? [{ type: 'NIP', value: s.nip }] : [],
          ...('phone' in s ? { phone: s.phone ?? null } : {}),
          ...('jenis_kelamin' in s ? { jenis_kelamin: s.jenis_kelamin ?? null } : {}),
        });
      }
    } catch {
      errors.push({
        entitas: 'guru', kunci: 'staff',
        pesan: 'Daftar staf pusat tidak bisa diambil; pengawas/kepala sekolah mungkin belum tersinkron pada putaran ini.',
      });
    }
    const staffProfiles = await fetchProfiles(
      cfg, token, fetchFn, [...staffFallback.keys()], 'guru', errors, staffFallback,
    );

    // --- Murid: enrolmen aktif menentukan siapa + kelasnya ---
    const activeEnrollments = (enrollments as any[]).filter((e) => !e.left_at);
    const closedEnrollments = (enrollments as any[]).filter((e) => e.left_at);
    const enrollmentByStudent = new Map<number, any>();
    for (const e of activeEnrollments) {
      const sid = Number(e.student_user_id);
      if (enrollmentByStudent.has(sid)) {
        errors.push({
          entitas: 'murid', kunci: String(sid),
          pesan: `Murid pusat ${e.student_nama ?? sid} punya lebih dari satu enrolmen aktif pada periode ini; yang pertama dipakai. Betulkan enrolmennya di GezyLogin.`,
        });
        continue;
      }
      enrollmentByStudent.set(sid, e);
    }
    // Daftar siswa per kelas: nama + NIS cadangan bila profil gagal.
    const classStudentLists = await mapPool(dirClasses as DirectoryClass[], 8, async (c) => {
      try {
        const { students } = await directoryGet(cfg, token, `/api/directory/classes/${c.id}/students`, fetchFn);
        return students as any[];
      } catch (e) {
        errors.push({
          entitas: 'murid', kunci: c.code,
          pesan: `Daftar siswa kelas ${c.name} tidak bisa diambil dari Directory (${e instanceof Error ? e.message : 'gagal'}). Profil enrolmen tetap dipakai.`,
        });
        return [] as any[];
      }
    });
    const studentFallback = new Map<string, DirectoryProfile>();
    for (const rows of classStudentLists) {
      for (const s of rows) {
        catatPenandaFoto(s.sub, s);
        if (!studentFallback.has(String(s.sub))) {
          studentFallback.set(String(s.sub), {
            sub: String(s.sub), name: s.name, username: s.username, roles: ['murid'],
            identities: s.nis ? [{ type: 'NIS', value: s.nis }] : [],
            ...('phone' in s ? { phone: s.phone ?? null } : {}),
          });
        }
      }
    }
    for (const e of activeEnrollments) {
      const sub = String(e.student_user_id);
      if (!studentFallback.has(sub)) {
        studentFallback.set(sub, {
          sub, name: e.student_nama ?? sub, username: sub, roles: ['murid'],
          ...('phone' in e ? { phone: e.phone ?? null } : {}),
        });
      }
    }
    const studentSubs = [...enrollmentByStudent.keys()].map(String);
    const studentProfiles = await fetchProfiles(
      cfg, token, fetchFn, studentSubs, 'murid', errors, studentFallback,
    );
    const profileOkStudents = new Set<string>();
    // fetchProfiles mencatat error sendiri; profil yang sama persis
    // dengan fallback berarti pengambilan gagal (relasi tidak dipangkas).
    for (const sub of studentSubs) {
      const p = studentProfiles.get(sub);
      if (p && p !== studentFallback.get(sub)) profileOkStudents.add(sub);
    }

    // --- Ortu dari parents[] profil murid ---
    const ortuFallback = new Map<string, DirectoryProfile>();
    const relasiPusat: { ortuSub: string; muridSub: string; hubungan: string }[] = [];
    for (const sub of studentSubs) {
      const p = studentProfiles.get(sub);
      for (const parent of p?.parents ?? []) {
        if (!ortuFallback.has(String(parent.sub))) {
          ortuFallback.set(String(parent.sub), {
            sub: String(parent.sub), name: parent.name, username: parent.username, roles: ['ortu'],
            ...('phone' in parent ? { phone: parent.phone ?? null } : {}),
            ...('jenis_kelamin' in parent ? { jenis_kelamin: parent.jenis_kelamin ?? null } : {}),
          });
        }
        relasiPusat.push({
          ortuSub: String(parent.sub), muridSub: sub,
          hubungan: parent.relation || 'Wali',
        });
      }
    }
    const ortuProfiles = await fetchProfiles(
      cfg, token, fetchFn, [...ortuFallback.keys()], 'ortu', errors, ortuFallback,
    );
    // Penanda foto dari profil (bila pusat mengirimnya di profil)
    // menimpa penanda daftar; parents[] ikut dicatat supaya ortu
    // yang fotonya diatur di pusat ikut tersegarkan.
    for (const profiles of [staffProfiles, studentProfiles, ortuProfiles]) {
      for (const [sub, profile] of profiles) {
        catatPenandaFoto(sub, profile);
        for (const parent of profile.parents ?? []) {
          catatPenandaFoto(parent.sub, parent);
        }
      }
    }

    // --- Snapshot lokal ---
    const ctx: Ctx = {
      write, counts, errors, catatan,
      users: await q<Row>('SELECT * FROM users'),
      kelas: await q<Row>('SELECT * FROM kelas'),
      murid: await q<Row>('SELECT * FROM murid'),
      relasi: await q<Row>('SELECT * FROM ortu_murid'),
      matchedUserIds: new Set(), matchedMuridIds: new Set(), matchedKelasIds: new Set(),
      virtualId: -1, passwordHash: null,
    };

    // 1) Periode aktif -> kunci pengaturan milik sync.
    const periodeKey = JSON.stringify({
      id: periode.id, academic_year: periode.academic_year, semester: periode.semester,
    });
    const periodeLama = await q1<Row>(
      "SELECT nilai FROM pengaturan WHERE kunci = 'sync_periode_aktif'",
    );
    if (periodeLama?.nilai === periodeKey) {
      bump(counts, 'periode', 'dilewati');
    } else {
      if (write) {
        await q(
          "INSERT INTO pengaturan (kunci, nilai) VALUES ('sync_periode_aktif', ?) ON DUPLICATE KEY UPDATE nilai = VALUES(nilai)",
          [periodeKey],
        );
      }
      bump(counts, 'periode', periodeLama ? 'diperbarui' : 'dibuat');
    }

    // 2) Guru/staf.
    const staffLocalBySub = new Map<string, Row>();
    for (const [sub, profile] of staffProfiles) {
      if (profile.username === sub) {
        // Hanya dikenal sebagai guru wali dan profilnya gagal diambil:
        // username aslinya tidak diketahui, jangan buat akun username=id.
        bump(counts, 'guru', 'gagal');
        continue;
      }
      const peran = peranStafDariRoles(profile.roles ?? []);
      if (!peran) {
        bump(counts, 'guru', 'dilewati');
        catatan.push(`Pengguna pusat ${profile.name} (${profile.username}) tidak berperan guru/admin, dilewati.`);
        continue;
      }
      try {
        const row = await upsertUser(ctx, 'guru', profile, peran);
        if (row) staffLocalBySub.set(sub, row);
      } catch (e) {
        errors.push({ entitas: 'guru', kunci: profile.username, pesan: `Gagal menyinkronkan guru ${profile.name}: ${e instanceof Error ? e.message : 'kesalahan database'}.` });
        bump(counts, 'guru', 'gagal');
      }
    }

    // 3) Kelas (+ wali bila ditemukan).
    const classLocalByCentral = new Map<number, Row>();
    for (const c of dirClasses as DirectoryClass[]) {
      try {
        let row = ctx.kelas.find((k) => k.central_id === c.id) ?? null;
        if (!row) {
          const candidates = ctx.kelas.filter(
            (k) => k.central_id === null && normalizeClassCode(k.nama) === normalizeClassCode(c.code),
          );
          const sameYear = candidates.filter((k) => k.tahun_ajaran === periode.academic_year);
          const pool = sameYear.length ? sameYear : candidates;
          if (pool.length === 1) row = pool[0];
          else if (pool.length > 1) {
            errors.push({
              entitas: 'kelas', kunci: c.code,
              pesan: `Ada ${pool.length} kelas lokal yang cocok dengan kode pusat ${c.code} (${pool.map((k) => k.nama).join(', ')}). Tidak ditebak — gabungkan/betulkan dulu kelas lokalnya.`,
            });
            bump(counts, 'kelas', 'gagal');
            continue;
          }
        }
        const waliLocal = c.wali ? staffLocalBySub.get(String(c.wali.sub)) : undefined;
        if (c.wali && !waliLocal) {
          catatan.push(`Wali kelas ${c.code} (${c.wali.name}) belum tersinkron sebagai guru; wali lokal dipertahankan.`);
        }
        if (!row) {
          const id = await insertRow(
            ctx,
            'INSERT INTO kelas (nama, tahun_ajaran, semester, periode_mulai, periode_selesai, wali_kelas_id, central_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
            [c.code, periode.academic_year, semesterLabel, periode.starts_on ?? null, periode.ends_on ?? null, waliLocal?.id ?? null, c.id],
          );
          row = {
            id, nama: c.code, tahun_ajaran: periode.academic_year, semester: semesterLabel,
            periode_mulai: periode.starts_on ?? null, periode_selesai: periode.ends_on ?? null,
            wali_kelas_id: waliLocal?.id ?? null, central_id: c.id,
          };
          ctx.kelas.push(row);
          bump(counts, 'kelas', 'dibuat');
        } else {
          // Nama tampil lokal TIDAK diganti (7-1 tetap 7-1).
          const waliBaru = waliLocal ? waliLocal.id : row.wali_kelas_id;
          const berubah =
            row.central_id !== c.id ||
            row.tahun_ajaran !== periode.academic_year ||
            row.semester !== semesterLabel ||
            row.wali_kelas_id !== waliBaru;
          if (!berubah) {
            bump(counts, 'kelas', 'dilewati');
          } else {
            await updateRow(
              ctx,
              'UPDATE kelas SET central_id = ?, tahun_ajaran = ?, semester = ?, periode_mulai = ?, periode_selesai = ?, wali_kelas_id = ? WHERE id = ?',
              [c.id, periode.academic_year, semesterLabel, periode.starts_on ?? null, periode.ends_on ?? null, waliBaru, row.id],
            );
            row.central_id = c.id;
            row.tahun_ajaran = periode.academic_year;
            row.semester = semesterLabel;
            row.wali_kelas_id = waliBaru;
            bump(counts, 'kelas', 'diperbarui');
          }
        }
        ctx.matchedKelasIds.add(row.id);
        classLocalByCentral.set(c.id, row);
      } catch (e) {
        errors.push({ entitas: 'kelas', kunci: c.code, pesan: `Gagal menyinkronkan kelas ${c.code}: ${e instanceof Error ? e.message : 'kesalahan database'}.` });
        bump(counts, 'kelas', 'gagal');
      }
    }

    // 4) Murid + akun MURID.
    const muridLocalBySub = new Map<string, Row>();
    const activeCentralStudentIds = new Set<number>();
    for (const [sid, enrollment] of enrollmentByStudent) {
      const sub = String(sid);
      activeCentralStudentIds.add(sid);
      const profile = studentProfiles.get(sub);
      if (!profile || profile.username === sub) {
        // Profil gagal dan tidak ada data daftar siswa: NIS/username
        // asli tidak diketahui, jangan buat baris murid ber-NIS id pusat.
        if (profile) {
          errors.push({
            entitas: 'murid', kunci: sub,
            pesan: 'Murid dilewati pada sync ini karena profilnya tidak bisa diambil dan tidak ada di daftar siswa kelas.',
          });
        }
        bump(counts, 'murid', 'gagal');
        continue;
      }
      const kelasLocal = classLocalByCentral.get(Number(enrollment.class_id));
      if (!kelasLocal) {
        errors.push({
          entitas: 'murid', kunci: profile.username,
          pesan: `Murid ${profile.name} dilewati: kelas pusatnya (${enrollment.class_code ?? enrollment.class_id}) gagal tersinkron.`,
        });
        bump(counts, 'murid', 'gagal');
        continue;
      }
      try {
        const nis = identityValue(profile, 'NIS') ?? profile.username;
        const nisn = identityValue(profile, 'NISN');
        const { row: existing, ambiguous } = matchMuridLocal(ctx.murid as any[], {
          centralId: sid, nis, nisn,
        });
        if (ambiguous.length) {
          errors.push({
            entitas: 'murid', kunci: nis,
            pesan: `Ada ${ambiguous.length} murid lokal yang mungkin sama dengan ${profile.name} (NIS ${ambiguous.map((r) => r.nis).join(', ')}). Tidak ditebak — bersihkan data gandanya, lalu sync lagi.`,
          });
          bump(counts, 'murid', 'gagal');
          continue;
        }
        const aktifPusat = profile.status !== 'nonaktif' ? 1 : 0;
        const jk = jenisKelaminDariPusat(profile, existing?.jenis_kelamin);
        let muridRow = existing;
        let muridDibuat = false;
        let muridBerubah = false;
        if (!muridRow) {
          if (!aktifPusat) {
            bump(counts, 'murid', 'dilewati');
            catatan.push(catatanNonaktifBaru('Murid', profile.name, nis));
            continue;
          }
          const id = await insertRow(
            ctx,
            'INSERT INTO murid (nis, nama, kelas_id, jenis_kelamin, aktif, central_id) VALUES (?, ?, ?, ?, 1, ?)',
            [nis, profile.name, kelasLocal.id, jk, sid],
          );
          muridRow = {
            id, nis, nama: profile.name, kelas_id: kelasLocal.id,
            jenis_kelamin: jk, aktif: 1, user_id: null, central_id: sid,
          };
          ctx.murid.push(muridRow);
          muridDibuat = true;
        } else {
          muridBerubah =
            muridRow.nis !== nis ||
            muridRow.nama !== profile.name ||
            muridRow.kelas_id !== kelasLocal.id ||
            muridRow.jenis_kelamin !== jk ||
            muridRow.aktif !== aktifPusat ||
            muridRow.central_id !== sid;
          if (muridBerubah) {
            await updateRow(
              ctx,
              'UPDATE murid SET nis = ?, nama = ?, kelas_id = ?, jenis_kelamin = ?, aktif = ?, central_id = ? WHERE id = ?',
              [nis, profile.name, kelasLocal.id, jk, aktifPusat, sid, muridRow.id],
            );
            Object.assign(muridRow, {
              nis, nama: profile.name, kelas_id: kelasLocal.id,
              jenis_kelamin: jk, aktif: aktifPusat, central_id: sid,
            });
          }
        }
        ctx.matchedMuridIds.add(muridRow.id);
        muridLocalBySub.set(sub, muridRow);

        // Akun MURID: cocokkan sub -> murid.user_id -> username.
        let userRow =
          ctx.users.find((u) => u.gezylogin_sub === sub) ??
          (muridRow.user_id ? ctx.users.find((u) => u.id === muridRow.user_id) : undefined) ??
          ctx.users.find((u) => u.username === profile.username) ??
          null;
        let userBerubah = false;
        if (userRow && userRow.peran !== 'MURID') {
          errors.push({
            entitas: 'murid', kunci: profile.username,
            pesan: `Akun GezyPiket ${userRow.username} berperan ${userRow.peran}, bukan MURID. Akun murid ${profile.name} tidak ditautkan ke sana.`,
          });
          bump(counts, 'murid', 'gagal');
          continue;
        }
        if (userRow && userRow.gezylogin_sub && userRow.gezylogin_sub !== sub) {
          errors.push({
            entitas: 'murid', kunci: profile.username,
            pesan: pesanBentrokTautanPengguna(
              profile,
              userRow,
              userRow.username === profile.username
                ? `username pusat ${profile.username}`
                : 'tautan akun ke data murid lokal',
            ),
          });
          bump(counts, 'murid', 'gagal');
          continue;
        }
        if (!userRow && !aktifPusat) {
          // Baris murid sudah ada lokal + ditandai nonaktif di
          // atas, tetapi akun login baru tidak dibuatkan untuk
          // murid nonaktif (1.17.3, pola GezyRaport 1.1.3).
          catatan.push(`Akun login murid ${profile.name} (${profile.username}) tidak dibuat: muridnya berstatus nonaktif di GezyLogin (baris murid lokalnya ditandai nonaktif).`);
        } else if (!userRow) {
          const id = await insertRow(
            ctx,
            'INSERT INTO users (username, password_hash, nama, peran, aktif, harus_ganti_sandi, gezylogin_sub, phone, jenis_kelamin) VALUES (?, ?, ?, \'MURID\', ?, 0, ?, ?, ?)',
            [profile.username, ctx.write ? await hashSandiAcak(ctx) : 'simulasi', profile.name, aktifPusat, sub, phoneDariPusat(profile, null), jenisKelaminDariPusat(profile, null)],
          );
          userRow = {
            id, username: profile.username, nama: profile.name, peran: 'MURID',
            aktif: aktifPusat, harus_ganti_sandi: 0, gezylogin_sub: sub,
            phone: phoneDariPusat(profile, null),
            jenis_kelamin: jenisKelaminDariPusat(profile, null),
          };
          ctx.users.push(userRow);
          userBerubah = true;
        } else {
          const usernamePemilik = ctx.users.find(
            (u) => u.username === profile.username && u.id !== userRow!.id,
          );
          const usernameBaru = usernamePemilik ? userRow.username : profile.username;
          if (usernamePemilik && userRow.username !== profile.username) {
            errors.push({
              entitas: 'murid', kunci: profile.username,
              pesan: `Username pusat ${profile.username} sudah dipakai pengguna GezyPiket lain (${usernamePemilik.nama}). Username akun murid dipertahankan ${userRow.username}.`,
            });
          }
          const phoneBaru = phoneDariPusat(profile, userRow.phone);
          const jkBaru = jenisKelaminDariPusat(profile, userRow.jenis_kelamin);
          userBerubah =
            userRow.nama !== profile.name ||
            userRow.aktif !== aktifPusat ||
            userRow.gezylogin_sub !== sub ||
            userRow.username !== usernameBaru ||
            (userRow.phone ?? null) !== phoneBaru ||
            (userRow.jenis_kelamin ?? null) !== jkBaru;
          if (userBerubah) {
            await updateRow(
              ctx,
              'UPDATE users SET nama = ?, aktif = ?, gezylogin_sub = ?, username = ?, phone = ?, jenis_kelamin = ? WHERE id = ?',
              [profile.name, aktifPusat, sub, usernameBaru, phoneBaru, jkBaru, userRow.id],
            );
            const wasAktif = userRow.aktif;
            Object.assign(userRow, {
              nama: profile.name, aktif: aktifPusat, gezylogin_sub: sub,
              username: usernameBaru, phone: phoneBaru, jenis_kelamin: jkBaru,
            });
            if (wasAktif && !aktifPusat) await revokeSessions(ctx, userRow.id);
          }
        }
        if (userRow) {
          ctx.matchedUserIds.add(userRow.id);
          if (muridRow.user_id !== userRow.id) {
            await updateRow(ctx, 'UPDATE murid SET user_id = ? WHERE id = ?', [userRow.id, muridRow.id]);
            muridRow.user_id = userRow.id;
            userBerubah = true;
          }
        }
        if (muridDibuat) bump(counts, 'murid', 'dibuat');
        else if (muridBerubah || userBerubah) bump(counts, 'murid', 'diperbarui');
        else bump(counts, 'murid', 'dilewati');
      } catch (e) {
        errors.push({ entitas: 'murid', kunci: profile.username, pesan: `Gagal menyinkronkan murid ${profile.name}: ${e instanceof Error ? e.message : 'kesalahan database'}. Kemungkinan NIS/username ganda.` });
        bump(counts, 'murid', 'gagal');
      }
    }

    // Murid enrolmen tertutup pada periode ini: laporkan dilewati
    // (penonaktifan baris lokalnya di langkah 7).
    for (const e of closedEnrollments) {
      if (!activeCentralStudentIds.has(Number(e.student_user_id))) {
        bump(counts, 'murid', 'dilewati');
        catatan.push(`Murid pusat ${e.student_nama ?? e.student_user_id} enrolmennya sudah tertutup pada periode aktif; tidak dibuatkan baris baru.`);
      }
    }

    // 5) Ortu. Ortu hanya diproses bila anaknya benar-benar ada
    // lokal sesudah langkah murid, atau akun ortunya sendiri sudah
    // ada lokal (ditandai mengikuti status pusat): ortu murid
    // nonaktif baru yang dilewati tidak boleh lahir sebagai akun
    // yatim (1.17.3, pola GezyRaport 1.1.3).
    const ortuLocalBySub = new Map<string, Row>();
    for (const [sub, profile] of ortuProfiles) {
      const anakLokal = relasiPusat.some(
        (r) => r.ortuSub === sub && muridLocalBySub.has(r.muridSub),
      );
      const akunAda = ctx.users.some(
        (u) => u.gezylogin_sub === sub || u.username === profile.username,
      );
      if (!anakLokal && !akunAda) {
        bump(counts, 'ortu', 'dilewati');
        const anakNama = relasiPusat
          .filter((r) => r.ortuSub === sub)
          .map((r) => studentProfiles.get(r.muridSub)?.name ?? r.muridSub)
          .join(', ');
        catatan.push(
          `Orang tua pusat ${profile.name} (${profile.username}) tidak ditambah: anaknya (${anakNama}) belum ada/tidak tersinkron di GezyPiket (mis. murid nonaktif yang dilewati), jadi akun ortu tidak dibuat yatim.`,
        );
        continue;
      }
      if (!(profile.roles ?? []).includes('ortu')) {
        bump(counts, 'ortu', 'dilewati');
        catatan.push(`Orang tua pusat ${profile.name} (${profile.username}) tidak berperan ortu, dilewati.`);
        continue;
      }
      try {
        const row = await upsertUser(ctx, 'ortu', profile, 'ORTU');
        if (row) ortuLocalBySub.set(sub, row);
      } catch (e) {
        errors.push({ entitas: 'ortu', kunci: profile.username, pesan: `Gagal menyinkronkan ortu ${profile.name}: ${e instanceof Error ? e.message : 'kesalahan database'}.` });
        bump(counts, 'ortu', 'gagal');
      }
    }

    // 6) Relasi ortu-murid.
    const relasiPusatKeys = new Set<string>();
    for (const rel of relasiPusat) {
      const ortu = ortuLocalBySub.get(rel.ortuSub);
      const muridRow = muridLocalBySub.get(rel.muridSub);
      if (!ortu || !muridRow) {
        bump(counts, 'relasi', 'dilewati');
        continue;
      }
      relasiPusatKeys.add(`${ortu.id}:${muridRow.id}`);
      const existing = ctx.relasi.find(
        (r) => r.ortu_user_id === ortu.id && r.murid_id === muridRow.id,
      );
      if (!existing) {
        const id = await insertRow(
          ctx,
          'INSERT INTO ortu_murid (ortu_user_id, murid_id, hubungan) VALUES (?, ?, ?)',
          [ortu.id, muridRow.id, rel.hubungan],
        );
        ctx.relasi.push({ id, ortu_user_id: ortu.id, murid_id: muridRow.id, hubungan: rel.hubungan });
        bump(counts, 'relasi', 'dibuat');
      } else if (existing.hubungan !== rel.hubungan) {
        await updateRow(ctx, 'UPDATE ortu_murid SET hubungan = ? WHERE id = ?', [rel.hubungan, existing.id]);
        existing.hubungan = rel.hubungan;
        bump(counts, 'relasi', 'diperbarui');
      } else {
        bump(counts, 'relasi', 'dilewati');
      }
    }
    // Pangkas relasi basi hanya untuk murid yang profilnya berhasil
    // dibaca (profil gagal = relasi pusat tidak diketahui, jangan hapus).
    const muridProfilOkIds = new Set(
      [...profileOkStudents]
        .map((sub) => muridLocalBySub.get(sub)?.id)
        .filter((id): id is number => id !== undefined),
    );
    for (const rel of [...ctx.relasi]) {
      if (!muridProfilOkIds.has(rel.murid_id)) continue;
      const ortu = ctx.users.find((u) => u.id === rel.ortu_user_id);
      if (!ortu?.gezylogin_sub) continue; // relasi lokal murni, biarkan
      if (relasiPusatKeys.has(`${rel.ortu_user_id}:${rel.murid_id}`)) continue;
      if (write && rel.id > 0) await q('DELETE FROM ortu_murid WHERE id = ?', [rel.id]);
      ctx.relasi = ctx.relasi.filter((r) => r.id !== rel.id);
      bump(counts, 'relasi', 'diperbarui');
      catatan.push(`Relasi ortu ${ortu.nama} ke murid id ${rel.murid_id} dihapus karena sudah tidak ada di pusat.`);
    }

    // 7) Murid tersinkron yang tidak lagi enrolmen aktif: nonaktifkan,
    // jangan hapus (riwayat kehadiran + kartu QR utuh).
    for (const m of ctx.murid) {
      if (m.central_id === null || activeCentralStudentIds.has(Number(m.central_id))) continue;
      if (!m.aktif) continue;
      await updateRow(ctx, 'UPDATE murid SET aktif = 0 WHERE id = ?', [m.id]);
      m.aktif = 0;
      const userRow = m.user_id ? ctx.users.find((u) => u.id === m.user_id) : undefined;
      if (userRow && userRow.aktif) {
        await updateRow(ctx, 'UPDATE users SET aktif = 0 WHERE id = ?', [userRow.id]);
        userRow.aktif = 0;
        await revokeSessions(ctx, userRow.id);
        ctx.matchedUserIds.add(userRow.id);
      }
      ctx.matchedMuridIds.add(m.id);
      bump(counts, 'murid', 'diperbarui');
      catatan.push(`Murid ${m.nama} (${m.nis}) dinonaktifkan karena tidak lagi punya enrolmen aktif di pusat. Riwayat kehadiran dan kartu QR tetap tersimpan.`);
    }

    // 8) Catatan lokal-saja: tidak disentuh sync.
    const lokalSaja = (label: string, rows: Row[], nama: (r: Row) => string) => {
      if (!rows.length) return;
      const contoh = rows.slice(0, 10).map(nama).join(', ');
      catatan.push(
        `${label} lokal saja (${rows.length}), tidak diubah sync: ${contoh}${rows.length > 10 ? ', …' : ''}.`,
      );
    };
    lokalSaja(
      'Pengguna',
      ctx.users.filter((u) => u.id > 0 && !ctx.matchedUserIds.has(u.id)),
      (u) => `${u.nama} (${u.username} · ${u.peran})`,
    );
    lokalSaja(
      'Kelas',
      ctx.kelas.filter((k) => k.id > 0 && !ctx.matchedKelasIds.has(k.id)),
      (k) => k.nama,
    );
    lokalSaja(
      'Murid',
      ctx.murid.filter((m) => m.id > 0 && !ctx.matchedMuridIds.has(m.id)),
      (m) => `${m.nama} (${m.nis})`,
    );

    // 9) Foto profil pusat (1.19.0): segarkan salinan lokal
    // pengguna tertaut yang penandanya dikenal. Pengguna yang
    // belum mengatur foto di pusat tidak disentuh (header
    // inisial); foto pusat yang dihapus menghapus salinannya.
    // Simulasi hanya menghitung; terapkan mengunduh yang berubah.
    try {
      const fotoLokal = await petaFotoLokal();
      const tugasFoto: { userId: number; sub: string; penanda: PenandaFoto }[] = [];
      for (const [sub, penanda] of penandaFoto) {
        const lokal = ctx.users.find((u) => u.gezylogin_sub === sub && u.id > 0);
        if (lokal) tugasFoto.push({ userId: Number(lokal.id), sub, penanda });
      }
      const perluUnduh = tugasFoto.filter(
        (t) => keputusanFoto(t.penanda, fotoLokal.has(t.userId), fotoLokal.get(t.userId) ?? null) === 'unduh',
      );
      const perluHapus = tugasFoto.filter(
        (t) => keputusanFoto(t.penanda, fotoLokal.has(t.userId), fotoLokal.get(t.userId) ?? null) === 'hapus',
      );
      if (!write) {
        if (perluUnduh.length || perluHapus.length) {
          catatan.push(
            `Foto profil pusat (simulasi): ${perluUnduh.length} foto akan diunduh/diperbarui` +
            (perluHapus.length ? `, ${perluHapus.length} salinan akan dihapus karena foto pusatnya sudah dihapus` : '') +
            '; jalankan Sinkronkan Sekarang untuk menerapkannya.',
          );
        }
      } else if (perluUnduh.length || perluHapus.length) {
        const hasil = await mapPool([...perluUnduh, ...perluHapus], 8, (t) =>
          segarkanFotoPengguna({
            baseUrl: cfg.baseUrl,
            token,
            fetchFn,
            fetchTimeoutMs: cfg.fetchTimeoutMs,
            userId: t.userId,
            sub: t.sub,
            penanda: t.penanda,
            lokalAda: fotoLokal.has(t.userId),
            lokalPada: fotoLokal.get(t.userId) ?? null,
          }),
        );
        const diunduh = hasil.filter((h) => h === 'diunduh').length;
        const dihapus = hasil.filter((h) => h === 'dihapus').length;
        const gagal = hasil.filter((h) => h === 'gagal').length;
        catatan.push(
          `Foto profil pusat: ${diunduh} foto diunduh/diperbarui ke salinan lokal` +
          (dihapus ? `, ${dihapus} salinan dihapus mengikuti penghapusan di pusat` : '') +
          (gagal ? `, ${gagal} gagal diunduh (foto lama/inisial tetap tampil; coba sinkronisasi lagi)` : '') +
          '.',
        );
      }
    } catch {
      catatan.push('Foto profil pusat belum bisa disegarkan pada putaran ini; data master tetap tersinkron dan foto lama/inisial tetap tampil.');
    }

    return finish('selesai');
  } catch (e) {
    errors.push({
      entitas: 'sync', kunci: '-',
      pesan: e instanceof Error ? e.message : 'Terjadi kesalahan saat sinkronisasi.',
    });
    return finish('gagal');
  }
}
