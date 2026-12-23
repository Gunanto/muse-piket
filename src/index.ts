import { Elysia, t } from 'elysia';
import { pool, q, q1, getSetting, todayStr, tanggalStr, esc, namaHari, hariIni, hariDariTanggal, type Row } from './db';
import {
  hashPassword, verifyPassword, createSession, destroySession, userFromToken,
  logAktivitas, isPiketOnDuty, isHanyaLihat, mutasiDitolakHanyaLihat,
  PESAN_HANYA_LIHAT, sha256, type User,
} from './auth';
import { newQrToken, tokenHash, qrDataUrl } from './qr';
import { layout, loginPage, dashboardPage, fieldSandi } from './views';
import {
  ssoConfig, authorizeUrl, newSsoState, newCodeVerifier, pkceChallenge,
  stateCocok, parseUserinfo, decideSsoLink, peranCocok, peranSelarasTertaut,
  hanyaLihatDariRoles,
} from './sso';
import {
  directoryConfig, syncConfigured, startSync, listSyncRuns, getRunningRun,
  failStaleRuns, SYNC_GROUPS, requestToken, directoryGet,
} from './sync';
import {
  ambilKeadaanSyncOtomatis, aturModeSyncOtomatis, autoSyncDimatikan,
  catatHasilSinkronisasiManual, jadwalHarianBerikutnya, mintaCekSyncOtomatis,
  mulaiPenjadwalSyncOtomatis, offsetMenitKlien, perkiraanCekBerikutnya,
  terimaKetukanSync, type KeadaanSyncOtomatis,
} from './sync-otomatis';
import {
  namaSekolahTampil, teksFooterTampil, muatNamaSekolahTersimpan, segarkanNamaSekolahPusat,
  kelolaMasterLokalAktif,
  SEGAR_BERHASIL_MS,
} from './sekolah';
import {
  imporPiket, MAKS_PIKET_PER_HARI, TEMPLATE_PIKET_CSV, type LaporanImpor,
} from './impor-piket';
import { csvDariForm } from './impor-berkas';
import { imporMurid, parseMuridCsv } from './impor-murid';
import {
  parseJam, isTerlambat, waktuScan, tanggalValid, wibDariDate,
  statusTampilManual, hitungStatusManual, STATUS_HALAMAN_KELAS, labelKelas,
} from './absensi';
import {
  KATEGORI_IZIN, LABEL_KATEGORI, validasiFormIzin, efekAbsensiIzin,
  catatanIzinPulang, tanggalIndonesia, type FormIzin,
} from './izin-pulang';
import {
  normalisasiNomorWa, samarkanNomor, perluDihubungi, teksPesanWa,
  tautanWaMe, jenisHubungiValid, LABEL_JENIS_HUBUNGI, type JenisHubungi,
} from './wa';
import { sapaanBeranda } from './sapaan';
import { ambilDaftarAplikasi } from './aplikasi';
import { bacaFotoPengguna, segarkanFotoPengguna } from './foto';
import {
  daftarNotifikasi, jumlahBelumDibaca, tandaiDibaca, tandaiSemuaDibaca,
  picuPeriksaBelumAbsenDiLatar, parseTanggalLibur,
} from './notifikasi';

const PORT = Number(process.env.PORT || 3106);
const loginAttempts = new Map<string, { n: number; until: number }>();

function ipOf(request: Request): string {
  return request.headers.get('x-forwarded-for')?.split(',')[0].trim() || 'local';
}

function needLogin(user: User | null) {
  if (!user) throw new Error('LOGIN');
  return user;
}

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function errJson(message: string, status = 400) {
  return json({ ok: false, error: message }, status);
}

// ---------- Absensi harian per kelas (1.4.0) ----------
// Sesi = satu kelas pada satu tanggal. Jadwal pelajaran + absensi per
// jam pelajaran milik GezyTeach; di sini kehadiran harian sekolah.
// Sesi lama berbasis jadwal (jadwal_id terisi, legacy) tetap terbaca
// di riwayat/rekap lewat COALESCE(kelas_id, jadwal.kelas_id).

// ---------- Nama sekolah + teks footer pusat (1.10.0 + 1.11.0) ----------
// Nama tampil (sidebar/header/login/teks WA) dan baris pertama
// footer dari GET /api/directory/school {name, footer_text},
// cache persisten di pengaturan 'nama_sekolah_pusat'
// (src/sekolah.ts, tanpa migrasi). Disegarkan saat Sinkronisasi
// terapkan, dari respons apps, dan di latar belakang saat
// startup/login/berkala 6 jam (ter-throttle). Pusat gagal/field
// kosong -> nilai terakhir/bawaan, tidak pernah kosong dan tidak
// pernah menggagalkan login/halaman. Kop cetak resmi tetap
// pengaturan lokal nama_sekolah/teks_kop_cetak (kartu QR + surat
// izin pulang di bawah tidak berubah sumbernya).
function segarkanNamaSekolahDiLatar(): void {
  if (!syncConfigured()) return;
  const cfg = directoryConfig();
  const cfgCepat = { ...cfg, fetchTimeoutMs: Math.min(cfg.fetchTimeoutMs, 5_000) };
  void segarkanNamaSekolahPusat(async () => {
    const token = await requestToken(cfgCepat, fetch);
    return directoryGet(cfgCepat, token, '/api/directory/school', fetch);
  }).catch(() => { /* segarkan tidak melempar; jaga-jaga saja */ });
}

async function pengaturanAbsensi(): Promise<{ jamMasuk: string; batas: number }> {
  const jamMasuk = parseJam(await getSetting('jam_masuk_sekolah', '07:00')) ?? '07:00';
  const batas = Number(await getSetting('batas_terlambat_menit', '10'));
  return { jamMasuk, batas: Number.isFinite(batas) ? batas : 10 };
}

// ---------- Perlu Dihubungi / kirim WA per murid (1.7.0) ----------
// Nomor HP dari GezyLogin pusat (users.phone hasil sinkronisasi);
// guru piket mengirim WA per murid lewat wa.me teks siap kirim —
// bukan massal otomatis, bukan gateway. Sasaran hari ini: Belum
// Absen sesudah jam batas (pengaturan admin, bawaan 08:00), Alpa,
// Terlambat. Klik tombol WA melewati endpoint /wa/hubungi yang
// mencatat "sudah dihubungi" di server LALU mengalihkan ke wa.me,
// jadi catatan tidak bergantung pada JavaScript dan tidak hilang
// bila tab WhatsApp ditutup; daftar asal tetap terbuka (tab baru)
// dan tanda sudah-dihubungi tampil sesudah halaman dimuat ulang.
//
// Wewenang (keputusan rancangan 1.7.0): guru piket bertugas hari
// ini + admin melihat/menghubungi semua kelas; wali kelas melihat
// dan boleh menghubungi murid kelasnya sendiri (wali yang paling
// kenal ortunya); guru lain tidak; murid/ortu 403. Server memeriksa
// ulang wewenang + nomor + status pada endpoint klik, tidak percaya
// parameter dari peramban selain pilihan murid/tujuan.

async function jamBatasBelumAbsen(): Promise<string> {
  return parseJam(await getSetting('jam_batas_belum_absen', '08:00')) ?? '08:00';
}

interface SasaranWa extends Row {
  murid_id: number;
  status: string;
}

/** Murid sasaran Perlu Dihubungi pada tanggal itu. */
async function sasaranPerluDihubungi(
  tanggal: string,
  menitSekarang: number,
  jamBatas: string,
  opts: { kelasId?: number; status?: string; waliId?: number } = {},
): Promise<SasaranWa[]> {
  const menitBatas = Number(jamBatas.slice(0, 2)) * 60 + Number(jamBatas.slice(3, 5));
  const syarat: string[] = [
    'm.aktif = 1',
    `(COALESCE(kh.status, 'BELUM_ABSEN') IN ('ALPA', 'TERLAMBAT')
      OR (COALESCE(kh.status, 'BELUM_ABSEN') = 'BELUM_ABSEN' AND ? >= ?))`,
  ];
  const params: any[] = [tanggal, menitSekarang, menitBatas];
  if (opts.kelasId) { syarat.push('m.kelas_id = ?'); params.push(opts.kelasId); }
  if (opts.waliId) { syarat.push('k.wali_kelas_id = ?'); params.push(opts.waliId); }
  if (opts.status) { syarat.push("COALESCE(kh.status, 'BELUM_ABSEN') = ?"); params.push(opts.status); }
  return q<SasaranWa>(
    `SELECT m.id AS murid_id, m.nama AS murid_nama, m.nis, m.kelas_id, m.user_id,
            k.nama AS kelas_nama, k.tahun_ajaran, k.semester, k.wali_kelas_id,
            COALESCE(kh.status, 'BELUM_ABSEN') AS status, kh.jam_hadir,
            mu.phone AS murid_phone
     FROM murid m
     JOIN kelas k ON k.id = m.kelas_id
     LEFT JOIN users mu ON mu.id = m.user_id
     LEFT JOIN sesi_absensi s ON s.kelas_harian_id = m.kelas_id AND s.tanggal = ?
     LEFT JOIN kehadiran kh ON kh.sesi_id = s.id AND kh.murid_id = m.id
     WHERE ${syarat.join(' AND ')}
     ORDER BY k.nama, k.tahun_ajaran, k.semester,
       FIELD(COALESCE(kh.status, 'BELUM_ABSEN'), 'BELUM_ABSEN', 'ALPA', 'TERLAMBAT'),
       m.nama`,
    params,
  );
}

/** Kontak ortu (relasi ortu_murid + phone ortu) per murid. */
async function kontakOrtuPerMurid(muridIds: number[]): Promise<Map<number, Row[]>> {
  const hasil = new Map<number, Row[]>();
  if (!muridIds.length) return hasil;
  const rows = await q<Row>(
    `SELECT om.murid_id, om.hubungan, u.id AS ortu_id, u.nama AS ortu_nama, u.phone
     FROM ortu_murid om JOIN users u ON u.id = om.ortu_user_id
     WHERE om.murid_id IN (${muridIds.map(() => '?').join(',')})
     ORDER BY om.murid_id, u.nama`,
    muridIds,
  );
  for (const r of rows) {
    const daftar = hasil.get(Number(r.murid_id)) ?? [];
    daftar.push(r);
    hasil.set(Number(r.murid_id), daftar);
  }
  return hasil;
}

/** Catatan sudah-dihubungi hari itu per murid. */
async function logHubungiPerMurid(
  muridIds: number[],
  tanggal: string,
): Promise<Map<number, Row[]>> {
  const hasil = new Map<number, Row[]>();
  if (!muridIds.length) return hasil;
  const rows = await q<Row>(
    `SELECT l.*, u.nama AS oleh_nama FROM wa_hubungi_log l
     JOIN users u ON u.id = l.oleh_user_id
     WHERE l.tanggal = ? AND l.murid_id IN (${muridIds.map(() => '?').join(',')})
     ORDER BY l.created_at, l.id`,
    [tanggal, ...muridIds],
  );
  for (const r of rows) {
    const daftar = hasil.get(Number(r.murid_id)) ?? [];
    daftar.push(r);
    hasil.set(Number(r.murid_id), daftar);
  }
  return hasil;
}

function sudahDihubungiHtml(logs: Row[]): string {
  if (!logs.length) return '';
  return logs.map((l: any) =>
    `<br><span class="pill ok">Sudah dihubungi</span> <span class="muted">oleh ${esc(l.oleh_nama)} jam ${esc(String(l.created_at).slice(11, 16))} · ${esc(LABEL_JENIS_HUBUNGI[l.jenis as JenisHubungi] || l.jenis)} ke ${l.tujuan === 'ORTU' ? 'ortu' : 'murid'} ${esc(l.tujuan_nama)}</span>`,
  ).join('');
}

const GAYA_TOMBOL_WA = 'min-height:40px;padding:8px 14px;background:#128c4a';

/**
 * Tombol/note WA untuk satu murid: pilihan ortu (beberapa ortu =
 * beberapa tombol) dan/atau murid. Nomor kosong/invalid tampil
 * jelas beralasan, bukan tombol mati tanpa penjelasan. Nomor
 * tampil tersamar; tautan menuju endpoint catat-lalu-wa.me.
 */
function tombolWaHtml(opts: {
  muridId: number;
  jenis: JenisHubungi;
  ortu: Row[];
  muridPhone?: string | null;
  tampilkanMurid: boolean;
  izinId?: number;
}): string {
  const bagian: string[] = [];
  const tautan = (tujuan: string, ortuId?: number) =>
    `/wa/hubungi?muridId=${opts.muridId}&amp;jenis=${opts.jenis}&amp;tujuan=${tujuan}` +
    (ortuId ? `&amp;ortuId=${ortuId}` : '') +
    (opts.izinId ? `&amp;izinId=${opts.izinId}` : '');
  if (!opts.ortu.length) {
    bagian.push(
      '<span class="muted">Orang tua belum terhubung di pusat — nomor ortu belum ada di pusat. ' +
      'Isi data ortu + nomor HP di GezyLogin, lalu Sinkronisasi.</span>',
    );
  }
  for (const o of opts.ortu) {
    const label = `WA ${o.hubungan || 'Ortu'} ${o.ortu_nama}`;
    const hasil = normalisasiNomorWa(o.phone);
    if (hasil.ok) {
      bagian.push(
        `<a class="btn" style="${GAYA_TOMBOL_WA}" target="_blank" rel="noopener" ` +
        `href="${tautan('ORTU', Number(o.ortu_id))}">${esc(label)} (${esc(samarkanNomor(o.phone))})</a>`,
      );
    } else {
      bagian.push(
        `<span class="muted">${esc(label)}: ${hasil.kosong
          ? 'nomor belum ada di pusat'
          : `tidak bisa di-WA — ${esc(hasil.alasan)} (${esc(samarkanNomor(o.phone))})`}. ` +
        'Betulkan di GezyLogin, lalu Sinkronisasi.</span>',
      );
    }
  }
  if (opts.tampilkanMurid) {
    const hasil = normalisasiNomorWa(opts.muridPhone);
    if (hasil.ok) {
      bagian.push(
        `<a class="btn ghost" style="min-height:40px;padding:8px 14px" target="_blank" rel="noopener" ` +
        `href="${tautan('MURID')}">WA Murid (${esc(samarkanNomor(opts.muridPhone))})</a>`,
      );
    } else {
      bagian.push(
        `<span class="muted">WA Murid: ${hasil.kosong
          ? 'nomor murid belum ada di pusat'
          : `tidak bisa di-WA — ${esc(hasil.alasan)}`}.</span>`,
      );
    }
  }
  return `<div class="row" style="flex:none;align-items:center">${bagian.join('')}</div>`;
}

/** Ringkasan Perlu Dihubungi untuk Beranda (piket/admin: semua; wali: kelasnya). */
async function ringkasanPerluDihubungi(u: User, tanggal: string, menit: number) {
  const jamBatas = await jamBatasBelumAbsen();
  // Guru hanya-lihat melihat semua kelas seperti piket/admin
  // (1.17.5), tanpa hak menghubungi WA.
  const piket = (await isPiketOnDuty(u, tanggal)) || isHanyaLihat(u);
  let waliId: number | undefined;
  if (!piket) {
    if (u.peran !== 'GURU') return null;
    const kelasWali = await q1<Row>('SELECT id FROM kelas WHERE wali_kelas_id = ? LIMIT 1', [u.id]);
    if (!kelasWali) return null;
    waliId = u.id;
  }
  const sasaran = await sasaranPerluDihubungi(tanggal, menit, jamBatas, { waliId });
  const logs = await logHubungiPerMurid(sasaran.map((s) => Number(s.murid_id)), tanggal);
  const belumDihubungi = sasaran.filter(
    (s) => !(logs.get(Number(s.murid_id)) ?? []).some((l: any) => l.jenis === s.status),
  ).length;
  return {
    total: sasaran.length,
    belumDihubungi,
    belum: sasaran.filter((s) => s.status === 'BELUM_ABSEN').length,
    alpa: sasaran.filter((s) => s.status === 'ALPA').length,
    terlambat: sasaran.filter((s) => s.status === 'TERLAMBAT').length,
    jamBatas,
    lingkupWali: !!waliId,
  };
}

/** Buat baris BELUM_ABSEN untuk murid aktif kelas yang belum punya baris di sesi ini. */
async function pastikanBarisKehadiran(sesiId: number, kelasId: number) {
  await q(
    `INSERT INTO kehadiran (sesi_id, murid_id, status)
     SELECT ?, m.id, 'BELUM_ABSEN' FROM murid m WHERE m.kelas_id = ? AND m.aktif = 1
     ON DUPLICATE KEY UPDATE status = status`,
    [sesiId, kelasId],
  );
}

/**
 * Buka (atau ambil) sesi harian kelas+tanggal; murid aktif kelas itu
 * mendapat baris BELUM_ABSEN. Murid yang baru masuk kelas sesudah
 * sesi dibuka ikut muncul karena barisnya dipastikan ulang setiap
 * sesi dibuka/ditampilkan/dipindai.
 */
async function openDailySession(user: User, kelasId: number, tanggal: string) {
  const kelas = await q1<Row>('SELECT * FROM kelas WHERE id = ?', [kelasId]);
  if (!kelas) throw new Error('KELAS_TIDAK_DITEMUKAN');
  const { jamMasuk, batas } = await pengaturanAbsensi();
  await q(
    `INSERT IGNORE INTO sesi_absensi
       (kelas_id, jadwal_id, tanggal, dibuka_oleh, batas_terlambat_menit, jam_masuk_sekolah)
     VALUES (?, NULL, ?, ?, ?, ?)`,
    [kelasId, tanggal, user.id, batas, jamMasuk],
  );
  const sesi = await q1<Row>(
    'SELECT * FROM sesi_absensi WHERE kelas_harian_id = ? AND tanggal = ?',
    [kelasId, tanggal],
  );
  if (!sesi) throw new Error('SESI_GAGAL_DIBUKA');
  await pastikanBarisKehadiran(sesi.id, kelasId);
  return { sesiId: Number(sesi.id), sesi, kelas };
}

/** Sesi beserta kelas efektifnya (harian: kelas_id; legacy: dari jadwal). */
async function sesiDenganKelas(sesiId: number) {
  return q1<Row>(
    `SELECT s.id, COALESCE(s.kelas_id, j.kelas_id) AS kelas_id, s.jadwal_id,
            s.tanggal, s.status, s.batas_terlambat_menit, s.jam_masuk_sekolah,
            s.dibuka_oleh, k.nama AS kelas_nama
     FROM sesi_absensi s
     LEFT JOIN jadwal j ON j.id = s.jadwal_id
     LEFT JOIN kelas k ON k.id = COALESCE(s.kelas_id, j.kelas_id)
     WHERE s.id = ?`,
    [sesiId],
  );
}

async function hitunganSesi(sesiId: number) {
  const c = await q1<Row>(
    `SELECT COUNT(*) total,
            SUM(status IN ('HADIR','TERLAMBAT')) sudah,
            SUM(status = 'BELUM_ABSEN') belum
     FROM kehadiran WHERE sesi_id = ?`,
    [sesiId],
  );
  return {
    sudah: Number(c?.sudah || 0),
    total: Number(c?.total || 0),
    belum: Number(c?.belum || 0),
  };
}

export interface RingkasanKelas {
  kelas_id: number;
  kelas: string;
  total: number;
  hadir: number;
  terlambat: number;
  sakit: number;
  izin: number;
  alpa: number;
  belum: number;
}

/**
 * Ringkasan kehadiran harian per kelas pada satu tanggal.
 *
 * Hari ini / tanggal mendatang (1.4.0): berbasis roster terkini —
 * murid aktif yang sesinya belum dibuka / barisnya belum ada /
 * statusnya BELUM_ABSEN semuanya dihitung Belum absen, angka jujur
 * untuk pagi yang sedang berjalan.
 *
 * Tanggal lampau (1.17.0, perbaikan sebelum Genap nomor 7):
 * berbasis baris kehadiran sesi saat kejadian saja. Roster terkini
 * tidak dipakai lagi, jadi sesudah murid pindah kelas periode
 * Genap ringkasan tanggal Ganjil tetap menampilkan kelas + angka
 * Ganjil; kelas yang tidak punya sesi harian tanggal itu tidak
 * tampil (bukan diisi roster hari ini sebagai Belum Absen).
 * Sesi legacy berbasis jadwal tidak ikut ringkasan (sama seperti
 * sebelumnya); riwayatnya tetap terbaca lewat rekap/portal.
 */
async function ringkasanHarian(tanggal: string): Promise<{
  perKelas: RingkasanKelas[];
  total: Omit<RingkasanKelas, 'kelas_id' | 'kelas'>;
}> {
  const lampau = tanggal < todayStr();
  const rows = lampau
    ? await q<Row>(
      `SELECT k.id AS kelas_id, k.nama AS kelas_nama,
              k.tahun_ajaran, k.semester,
              COUNT(kh.id) AS total,
              SUM(kh.status = 'HADIR') AS hadir,
              SUM(kh.status = 'TERLAMBAT') AS terlambat,
              SUM(kh.status = 'SAKIT') AS sakit,
              SUM(kh.status = 'IZIN') AS izin,
              SUM(kh.status = 'ALPA') AS alpa,
              SUM(kh.status = 'BELUM_ABSEN') AS belum
       FROM sesi_absensi s
       JOIN kelas k ON k.id = s.kelas_harian_id
       LEFT JOIN kehadiran kh ON kh.sesi_id = s.id
       WHERE s.tanggal = ?
       GROUP BY k.id, k.nama, k.tahun_ajaran, k.semester
       ORDER BY k.nama, k.tahun_ajaran, k.semester`,
      [tanggal],
    )
    : await q<Row>(
      `SELECT k.id AS kelas_id, k.nama AS kelas_nama,
              k.tahun_ajaran, k.semester,
              COUNT(m.id) AS total,
              SUM(kh.status = 'HADIR') AS hadir,
              SUM(kh.status = 'TERLAMBAT') AS terlambat,
              SUM(kh.status = 'SAKIT') AS sakit,
              SUM(kh.status = 'IZIN') AS izin,
              SUM(kh.status = 'ALPA') AS alpa,
              SUM(m.id IS NOT NULL AND (kh.id IS NULL OR kh.status = 'BELUM_ABSEN')) AS belum
       FROM kelas k
       LEFT JOIN murid m ON m.kelas_id = k.id AND m.aktif = 1
       LEFT JOIN sesi_absensi s ON s.kelas_harian_id = k.id AND s.tanggal = ?
       LEFT JOIN kehadiran kh ON kh.sesi_id = s.id AND kh.murid_id = m.id
       WHERE (
         -- Hanya kelas periode berjalan (1.17.4, pola GezyAsko
         -- 0.2.1): kelas ber-rentang periode yang tidak mencakup
         -- tanggal ini (periode lama/mendatang) tidak ikut hitungan
         -- hari ini, walau masih ada murid aktif tertinggal di
         -- dalamnya. Kelas manual tanpa rentang periode (sekolah
         -- mandiri) tetap dihitung. Bila tidak ada satu pun kelas
         -- ber-rentang yang mencakup tanggal ini (mis. awal
         -- semester sebelum sinkronisasi periode baru), semua kelas
         -- dihitung seperti semula supaya angka tidak mendadak nol.
         (k.periode_mulai IS NULL AND k.periode_selesai IS NULL)
         OR (COALESCE(k.periode_mulai, '1000-01-01') <= ?
             AND COALESCE(k.periode_selesai, '9999-12-31') >= ?)
         OR NOT EXISTS (
           SELECT 1 FROM kelas k2
           WHERE (k2.periode_mulai IS NOT NULL OR k2.periode_selesai IS NOT NULL)
             AND COALESCE(k2.periode_mulai, '1000-01-01') <= ?
             AND COALESCE(k2.periode_selesai, '9999-12-31') >= ?
         )
       )
       GROUP BY k.id, k.nama, k.tahun_ajaran, k.semester
       ORDER BY k.nama, k.tahun_ajaran, k.semester`,
      [tanggal, tanggal, tanggal, tanggal, tanggal],
    );
  const perKelas: RingkasanKelas[] = rows.map((r: any) => ({
    kelas_id: Number(r.kelas_id),
    kelas: labelKelas({
      nama: r.kelas_nama, tahun_ajaran: r.tahun_ajaran, semester: r.semester,
    }),
    total: Number(r.total || 0),
    hadir: Number(r.hadir || 0),
    terlambat: Number(r.terlambat || 0),
    sakit: Number(r.sakit || 0),
    izin: Number(r.izin || 0),
    alpa: Number(r.alpa || 0),
    belum: Number(r.belum || 0),
  }));
  const total = { total: 0, hadir: 0, terlambat: 0, sakit: 0, izin: 0, alpa: 0, belum: 0 };
  for (const r of perKelas) {
    total.total += r.total;
    total.hadir += r.hadir;
    total.terlambat += r.terlambat;
    total.sakit += r.sakit;
    total.izin += r.izin;
    total.alpa += r.alpa;
    total.belum += r.belum;
  }
  return { perKelas, total };
}

interface ScanInput {
  token: string;
  clientScanId?: string;
  scannedAt?: string;
  // Antrean luring versi lama membawa sesiId/jadwalId; diterima dan
  // diabaikan — sesi harian ditentukan dari kelas murid + tanggal scan.
  sesiId?: number;
  jadwalId?: number;
}

async function doScan(user: User, input: ScanInput) {
  const { token, clientScanId } = input;
  // Idempotensi: clientScanId yang sama menjawab hasil yang sama tanpa baris ganda.
  if (clientScanId) {
    const prev = await q1<Row>(
      `SELECT k.*, m.nama, m.nis, kl.nama AS kelas, kl.id AS kelas_id
       FROM kehadiran k JOIN murid m ON m.id = k.murid_id
       JOIN kelas kl ON kl.id = m.kelas_id WHERE k.client_scan_id = ?`,
      [clientScanId],
    );
    if (prev) {
      const counts = await hitunganSesi(prev.sesi_id);
      return {
        hasil: 'SUDAH_TERCATAT', nama: prev.nama, nis: prev.nis,
        kelas: prev.kelas, kelasId: Number(prev.kelas_id),
        jamHadir: prev.jam_hadir ? String(prev.jam_hadir).slice(0, 5) : null,
        ...counts,
      };
    }
  }
  const kartu = await q1<Row>(
    `SELECT k.status AS kartu_status, m.id AS murid_id, m.nama, m.nis,
            m.kelas_id, m.aktif AS murid_aktif, kl.nama AS kelas_nama
     FROM kartu_qr k JOIN murid m ON m.id = k.murid_id
     JOIN kelas kl ON kl.id = m.kelas_id WHERE k.token_hash = ?`,
    [tokenHash(token)],
  );
  if (!kartu) return { hasil: 'TIDAK_DIKENAL' };
  if (kartu.kartu_status !== 'AKTIF') {
    return { hasil: 'TOKEN_MATI', nama: kartu.nama, nis: kartu.nis, kelas: kartu.kelas_nama };
  }
  if (!kartu.murid_aktif) {
    return { hasil: 'MURID_NONAKTIF', nama: kartu.nama, nis: kartu.nis, kelas: kartu.kelas_nama };
  }
  // Kartu dikenali -> kelas murid -> sesi harian tanggal scan dibuka
  // otomatis. Guru mana pun boleh memindai (keputusan lama Pak Gun).
  const waktu = waktuScan(input.scannedAt);
  const { sesiId, sesi } = await openDailySession(user, Number(kartu.kelas_id), waktu.tanggal);
  if (sesi.status === 'TERKUNCI') return { hasil: 'SESI_TERKUNCI', nama: kartu.nama, nis: kartu.nis };
  await q(
    "INSERT IGNORE INTO kehadiran (sesi_id, murid_id, status) VALUES (?, ?, 'BELUM_ABSEN')",
    [sesiId, kartu.murid_id],
  );
  const row = await q1<Row>(
    'SELECT * FROM kehadiran WHERE sesi_id = ? AND murid_id = ?',
    [sesiId, kartu.murid_id],
  );
  if (!row) return { hasil: 'TIDAK_DIKENAL' };
  if (row.status === 'HADIR' || row.status === 'TERLAMBAT') {
    const counts = await hitunganSesi(sesiId);
    return {
      hasil: 'SUDAH_TERCATAT', nama: kartu.nama, nis: kartu.nis,
      kelas: kartu.kelas_nama, kelasId: Number(kartu.kelas_id), tanggal: waktu.tanggal,
      jamHadir: row.jam_hadir ? String(row.jam_hadir).slice(0, 5) : null,
      ...counts,
    };
  }
  const jamMasuk = parseJam(sesi.jam_masuk_sekolah)
    ?? (await pengaturanAbsensi()).jamMasuk;
  const terlambat = isTerlambat(
    waktu.menit, jamMasuk, Number(sesi.batas_terlambat_menit ?? 10),
  );
  const status = terlambat ? 'TERLAMBAT' : 'HADIR';
  await q(
    "UPDATE kehadiran SET status = ?, jam_hadir = ?, sumber = 'SCAN', dicatat_oleh = ?, client_scan_id = ? WHERE sesi_id = ? AND murid_id = ?",
    [status, waktu.jam, user.id, clientScanId || null, sesiId, kartu.murid_id],
  );
  await logAktivitas(user.id, 'scan', 'kehadiran', row.id, { status: row.status }, { status });
  const counts = await hitunganSesi(sesiId);
  return {
    hasil: status, nama: kartu.nama, nis: kartu.nis,
    kelas: kartu.kelas_nama, kelasId: Number(kartu.kelas_id), tanggal: waktu.tanggal,
    jamHadir: waktu.jam.slice(0, 5),
    ...counts,
  };
}

const app = new Elysia()
  .derive(async ({ cookie }) => {
    const token = (cookie as any)?.sesi?.value as string | undefined;
    return { user: await userFromToken(token) };
  })
  // Gerbang mutasi guru hanya-lihat (1.17.5, pengawas/kepala
  // sekolah murni): satu titik untuk SEMUA rute — scan, koreksi
  // S/I/A, kartu, izin pulang, kelola admin, sinkronisasi — bukan
  // per-handler yang mudah terlewat. Pengecualian hanya keluar +
  // ganti kata sandi sendiri; GET /wa/hubungi ikut ditolak karena
  // mencatat "sudah dihubungi" (lihat mutasiDitolakHanyaLihat).
  .onBeforeHandle(({ user, request }) => {
    if (!isHanyaLihat(user)) return;
    const path = new URL(request.url).pathname;
    if (!mutasiDitolakHanyaLihat(request.method, path)) return;
    if (path.startsWith('/api/')) return errJson(PESAN_HANYA_LIHAT, 403);
    const body = `<div class="card" style="max-width:520px;margin:40px auto"><h1>Hanya lihat</h1>
    <p>${esc(PESAN_HANYA_LIHAT)}</p>
    <p style="margin-top:16px"><a class="btn" href="/">Kembali ke Beranda</a></p></div>`;
    return new Response(layout('Hanya lihat', user, body), {
      status: 403,
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
  })
  .onError(({ error, set }) => {
    if ((error as any).code === 'NOT_FOUND') {
      set.status = 404;
      return { ok: false, error: 'Halaman tidak ditemukan' };
    }
    if ((error as Error).message === 'LOGIN') {
      set.status = 401;
      return { ok: false, error: 'Harus login dulu' };
    }
    console.error(error);
    set.status = 500;
    return { ok: false, error: 'Kesalahan server' };
  });

app.get('/public/manifest.json', () => ({
  name: 'GezyPiket', short_name: 'GezyPiket', display: 'standalone',
  start_url: '/', background_color: '#0b0f1a', theme_color: '#7c5cff',
  icons: [{ src: '/public/favicon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }],
}));
// Favicon keluarga GezyTech (1.17.1): kotak hijau centang dalam
// lingkaran jam absensi, pola GezyCBT; berkas public/favicon.svg.
app.get('/public/favicon.svg', async () => {
  const fs = await import('node:fs');
  return new Response(fs.readFileSync(new URL('../public/favicon.svg', import.meta.url), 'utf8'), {
    headers: { 'Content-Type': 'image/svg+xml' },
  });
});
app.get('/public/app.js', async () => {
  const fs = await import('node:fs');
  return new Response(fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8'), {
    headers: { 'Content-Type': 'application/javascript' },
  });
});

// ---------- Auth ----------
app.post('/api/auth/login', async ({ body, cookie, request }) => {
  const ip = ipOf(request);
  const att = loginAttempts.get(ip);
  if (att && att.n >= 5 && Date.now() < att.until) return errJson('Terlalu banyak percobaan. Coba lagi 15 menit.', 429);
  const { username, password } = body as { username: string; password: string };
  const user = await q1<User>('SELECT * FROM users WHERE username = ? AND aktif = 1', [username]);
  const ok = user ? await verifyPassword(password, user.password_hash) : false;
  if (!ok || !user) {
    const cur = loginAttempts.get(ip) || { n: 0, until: 0 };
    cur.n += 1;
    if (cur.n >= 5) cur.until = Date.now() + 15 * 60 * 1000;
    loginAttempts.set(ip, cur);
    return errJson('Username atau kata sandi salah', 401);
  }
  loginAttempts.delete(ip);
  const token = await createSession(user.id);
  await q('UPDATE users SET terakhir_login = NOW() WHERE id = ?', [user.id]);
  await logAktivitas(user.id, 'login', 'users', user.id);
  segarkanNamaSekolahDiLatar();
  (cookie as any).sesi.set({ value: token, httpOnly: true, path: '/', maxAge: 7 * 24 * 3600 });
  return json({ ok: true, peran: user.peran, nama: user.nama, harus_ganti_sandi: !!user.harus_ganti_sandi });
}, { body: t.Object({ username: t.String(), password: t.String() }) });

app.post('/api/auth/logout', async ({ cookie }) => {
  const token = (cookie as any)?.sesi?.value as string | undefined;
  if (token) await destroySession(token);
  (cookie as any).sesi.remove();
  return json({ ok: true });
});

// ---------- Pengalih aplikasi header (1.9.0) ----------
// Daftar aplikasi Gezy untuk pengguna login, diambil server-side
// dari GezyLogin (client_credentials directory:read, pola sync).
// Peramban hanya menerima nama+ikon+href; secret/token tidak pernah
// keluar. Gagal ambil / pengguna lokal tanpa sub -> apps kosong,
// panel hanya menampilkan tautan Portal GezyLogin.
app.get('/api/aplikasi', async ({ user, set }) => {
  const u = needLogin(user);
  const daftar = await ambilDaftarAplikasi(u);
  set.headers['cache-control'] = 'private, no-store';
  return json({
    ok: true,
    portal: daftar.portal,
    apps: daftar.apps.map((a) => ({
      client_id: a.clientId,
      name: a.nama,
      icon: a.ikon,
      href: a.href,
      di_sini: a.diSini,
    })),
  });
});

// ---------- Foto profil pusat header (1.19.0) ----------
// Salinan lokal foto GezyLogin milik pengguna yang sedang login,
// disajikan hanya ke pemiliknya (sesi wajib). Belum ada salinan
// -> 404, header menampilkan inisial. URL berpenanda versi
// (?v=photo_updated_at) jadi cache privat boleh lama; foto baru
// selalu URL baru.
app.get('/foto-saya', async ({ user, set }) => {
  const u = needLogin(user);
  const foto = await bacaFotoPengguna(u.id);
  if (!foto) {
    set.status = 404;
    return { ok: false, error: 'Foto profil belum ada' };
  }
  return new Response(foto.foto as BodyInit, {
    headers: {
      'Content-Type': foto.mime,
      'Cache-Control': 'private, max-age=86400, immutable',
    },
  });
});

// ---------- Notifikasi lonceng header (1.18.0) ----------
// Per pengguna, tersimpan di database aplikasi (migrasi 013),
// mode mandiri tetap jalan. Panel header memuat daftar ini saat
// dibuka; angka lonceng dimuat sekali saat halaman dibuka.
// Peristiwa: Belum Absen lewat jam batas -> piket + wali kelas
// (src/notifikasi.ts, dipicu akses dasbor + berkala), Baris Gagal
// sinkronisasi -> admin (src/sync.ts). Klik notifikasi menandai
// dibaca lalu menuju halaman terkaitnya; ada juga Tandai semua
// sudah dibaca. Akun hanya-lihat boleh menandai notifikasinya
// sendiri (gerbang di src/auth.ts).
app.get('/api/notifikasi', async ({ user, set }) => {
  const u = needLogin(user);
  const [rows, belumDibaca] = await Promise.all([
    daftarNotifikasi(u.id),
    jumlahBelumDibaca(u.id),
  ]);
  set.headers['cache-control'] = 'private, no-store';
  return json({
    ok: true,
    belumDibaca,
    notifikasi: rows.map((r) => ({
      id: Number(r.id),
      jenis: r.jenis,
      judul: r.judul,
      isi: r.isi,
      tautan: r.tautan,
      dibaca: !!r.dibaca_pada,
      dibuat: r.created_at instanceof Date
        ? r.created_at.toISOString()
        : String(r.created_at),
    })),
  });
});

app.post('/api/notifikasi/dibaca-semua', async ({ user }) => {
  const u = needLogin(user);
  const ditandai = await tandaiSemuaDibaca(u.id);
  return json({ ok: true, ditandai, belumDibaca: 0 });
});

app.post('/api/notifikasi/:id/dibaca', async ({ user, params }) => {
  const u = needLogin(user);
  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) return errJson('Notifikasi tidak dikenal', 404);
  await tandaiDibaca(u.id, id);
  return json({ ok: true, belumDibaca: await jumlahBelumDibaca(u.id) });
});

app.get('/logout', async ({ cookie, set }) => {
  const token = (cookie as any)?.sesi?.value as string | undefined;
  if (token) await destroySession(token);
  (cookie as any).sesi.remove();
  set.headers.location = '/login';
  set.status = 302;
  return '';
});

// ---------- Ketukan sinkronisasi otomatis GezyLogin (1.12.0) ----------
// Webhook pusat POST /api/directory-sync/knock: HANYA sinyal bahwa
// data master berubah. Isi body tidak dipakai; GezyPiket mengecek
// versi + menarik data dengan kredensial sendiri di latar belakang
// (src/sync-otomatis.ts). Tanpa login sesi. GEZYLOGIN_WEBHOOK_SECRET
// terisi -> X-Gezy-Signature wajib cocok (HMAC-SHA256 hex body
// mentah, boleh berawalan sha256=), salah ditolak 401. Respons 202.
app.post('/api/directory-sync/knock', async ({ request }) => {
  const bodyMentah = await request.text().catch(() => '');
  const hasil = terimaKetukanSync(
    bodyMentah,
    request.headers.get('x-gezy-signature'),
  );
  return json({ ok: hasil.diterima, pesan: hasil.pesan }, hasil.status);
});


// ---------- SSO GezyLogin (1.1.0) ----------
// OAuth2 authorization code + PKCE S256 + state sekali pakai,
// server-side. Klien publik: tanpa client_secret. Token GezyLogin
// dibuang sesudah userinfo; sesi yang dibuat adalah sesi lokal biasa.
// Pengguna SSO tidak diarahkan ke /ganti-sandi: sandi lokalnya tidak
// dipakai untuk masuk lewat GezyLogin.

function ssoErrorPage(judul: string, pesan: string, status = 403) {
  const cfg = ssoConfig();
  const body = `<div class="card" style="max-width:480px;margin:40px auto"><h1>${esc(judul)}</h1>
  <p>${esc(pesan)}</p>
  <p style="margin-top:16px"><a class="btn" href="${esc(cfg.baseUrl)}/portal">Kembali ke Portal GezyLogin</a>
  <a class="btn ghost" href="/login">Masuk dengan username lokal</a></p></div>`;
  return new Response(layout(judul, null, body), {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });
}

app.get('/auth/sso/start', ({ user, cookie, set }) => {
  if (user) {
    set.headers.location = '/';
    set.status = 302;
    return '';
  }
  // Query dari portal (mis. audience) diterima dan diabaikan: peran
  // ditentukan userinfo GezyLogin, bukan parameter dari peramban.
  const state = newSsoState();
  const verifier = newCodeVerifier();
  const opsi = { httpOnly: true, path: '/auth', maxAge: 600, sameSite: 'lax' as const };
  (cookie as any).mp_sso_state.set({ value: state, ...opsi });
  (cookie as any).mp_sso_verifier.set({ value: verifier, ...opsi });
  set.headers.location = authorizeUrl(ssoConfig(), state, pkceChallenge(verifier));
  set.status = 302;
  return '';
});

app.get('/auth/callback', async ({ query, cookie, set }) => {
  const cfg = ssoConfig();
  const stateCookie = (cookie as any)?.mp_sso_state?.value as string | undefined;
  const verifier = (cookie as any)?.mp_sso_verifier?.value as string | undefined;
  // State + verifier sekali pakai: hapus apa pun hasil callback ini.
  (cookie as any).mp_sso_state.remove();
  (cookie as any).mp_sso_verifier.remove();

  const code = String((query as any).code || '');
  const state = String((query as any).state || '');
  if ((query as any).error) {
    return ssoErrorPage('Masuk dibatalkan', 'GezyLogin mengembalikan galat atau persetujuan dibatalkan. Silakan coba lagi dari portal atau tombol Masuk dengan GezyLogin.', 400);
  }
  if (!code || !verifier || !stateCocok(stateCookie, state)) {
    return ssoErrorPage('Tautan masuk tidak valid', 'State SSO tidak cocok atau sudah kedaluwarsa. Mulai lagi dari tombol Masuk dengan GezyLogin.', 400);
  }

  let identitas = null as ReturnType<typeof parseUserinfo>;
  try {
    const tokenRes = await fetch(`${cfg.baseUrl}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        client_id: cfg.clientId,
        redirect_uri: cfg.redirectUri,
        code_verifier: verifier,
        // Klien confidential (untuk sinkronisasi Directory) wajib
        // membuktikan client_secret juga di grant ini; klien public
        // cukup PKCE. Secret hanya dikirim bila env terisi, pola
        // GezyTeach — deploy kode ini dulu, baru jadikan confidential.
        ...(process.env.GEZYLOGIN_CLIENT_SECRET
          ? { client_secret: process.env.GEZYLOGIN_CLIENT_SECRET }
          : {}),
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (!tokenRes.ok) {
      console.error('SSO: tukar code gagal, status', tokenRes.status);
      return ssoErrorPage('Masuk gagal', 'Kode otorisasi ditolak GezyLogin. Silakan coba lagi; bila berulang, hubungi admin.', 502);
    }
    const token = (await tokenRes.json()) as { access_token?: string };
    if (!token.access_token) {
      return ssoErrorPage('Masuk gagal', 'GezyLogin tidak mengembalikan token akses. Silakan coba lagi; bila berulang, hubungi admin.', 502);
    }
    const infoRes = await fetch(`${cfg.baseUrl}/oauth/userinfo`, {
      headers: { Authorization: `Bearer ${token.access_token}` },
      signal: AbortSignal.timeout(10000),
    });
    if (!infoRes.ok) {
      console.error('SSO: userinfo gagal, status', infoRes.status);
      return ssoErrorPage('Masuk gagal', 'Identitas tidak bisa diambil dari GezyLogin. Silakan coba lagi; bila berulang, hubungi admin.', 502);
    }
    identitas = parseUserinfo(await infoRes.json());
    // Token GezyLogin berhenti di sini: tidak disimpan, tidak diteruskan.
  } catch (e) {
    console.error('SSO: GezyLogin tidak terjangkau', e);
    return ssoErrorPage('GezyLogin tidak terjangkau', 'GezyPiket tidak bisa menghubungi GezyLogin saat ini. Coba lagi sebentar lagi, atau masuk dengan username lokal.', 502);
  }
  if (!identitas) {
    return ssoErrorPage('Masuk gagal', 'Identitas dari GezyLogin tidak lengkap. Hubungi admin.', 502);
  }

  const linkedUser = await q1<User>('SELECT * FROM users WHERE gezylogin_sub = ?', [identitas.sub]);
  const usernameUser = linkedUser
    ? null
    : await q1<User>('SELECT * FROM users WHERE username = ?', [identitas.username]);
  const keputusan = decideSsoLink({
    sub: identitas.sub,
    roles: identitas.roles,
    linkedUser,
    usernameUser,
  });

  if (keputusan.jenis === 'pending') {
    // Catat/segarkan antrean; status DITOLAK tidak dihidupkan lagi.
    await q(
      `INSERT INTO sso_tautan_pending (gezylogin_sub, username, nama, roles)
       VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE username = VALUES(username), nama = VALUES(nama),
         roles = VALUES(roles), terakhir_terlihat = NOW()`,
      [identitas.sub, identitas.username, identitas.name, JSON.stringify(identitas.roles)],
    );
    await logAktivitas(null, 'sso_pending', 'sso_tautan_pending', null, null, {
      username: identitas.username, roles: identitas.roles,
    });
    return ssoErrorPage(
      'Akun belum terhubung',
      `Akun GezyLogin ${identitas.name} (${identitas.username}) belum terhubung ke pengguna GezyPiket. Hubungi admin untuk menautkannya di Admin > Tautan SSO, lalu masuk lagi.`,
      403,
    );
  }
  if (keputusan.jenis === 'konflik') {
    await logAktivitas(null, 'sso_konflik', 'users', keputusan.user.id, null, {
      username: identitas.username, roles: identitas.roles, alasan: keputusan.alasan,
    });
    return ssoErrorPage('Akun bentrok', `${keputusan.alasan} Hubungi admin untuk membetulkannya; Anda belum masuk ke GezyPiket.`, 409);
  }
  if (keputusan.jenis === 'nonaktif') {
    return ssoErrorPage('Akun nonaktif', 'Pengguna GezyPiket yang tertaut ke akun GezyLogin ini sedang nonaktif. Hubungi admin.', 403);
  }

  const u = keputusan.user;
  if (keputusan.jenis === 'tautkan') {
    const r: any = await q(
      'UPDATE users SET gezylogin_sub = ? WHERE id = ? AND gezylogin_sub IS NULL',
      [identitas.sub, u.id],
    );
    if (!r || Number(r.affectedRows) !== 1) {
      return ssoErrorPage('Akun bentrok', 'Pengguna lokal ini baru saja tertaut ke akun GezyLogin lain. Hubungi admin.', 409);
    }
    await logAktivitas(u.id, 'taut_sso', 'users', u.id, null, { username: identitas.username });
  }
  await q('DELETE FROM sso_tautan_pending WHERE gezylogin_sub = ?', [identitas.sub]);
  // Penyelarasan peran pengguna yang sudah tertaut (1.14.0): naik
  // GURU->ADMIN bila pusat kini mengirim admin efektif (app_admin
  // berlingkup GezyPiket / admin pusat), turun ADMIN->GURU bila
  // lingkup/peran itu dicabut — penurunan mencabut sesi lokal lain
  // supaya hak admin lama tidak hidup terus. Akun yang baru
  // ditautkan pada login ini tidak diubah perannya di sini.
  if (keputusan.jenis === 'masuk-tertaut') {
    const peranBaru = peranSelarasTertaut(u.peran, identitas.roles);
    if (peranBaru) {
      await q('UPDATE users SET peran = ? WHERE id = ?', [peranBaru, u.id]);
      if (peranBaru === 'GURU') await q('DELETE FROM sessions WHERE user_id = ?', [u.id]);
      await logAktivitas(u.id, 'peran_sso_selaras', 'users', u.id, null, {
        username: identitas.username, dari: u.peran, ke: peranBaru, roles: identitas.roles,
      });
      u.peran = peranBaru;
    }
  }
  // Flag hanya-lihat mengikuti peran pusat setiap login SSO
  // (1.17.5): pengawas/kepala sekolah murni = guru hanya-lihat;
  // begitu ia diberi peran guru/admin di pusat, flag lepas pada
  // login berikutnya (sinkronisasi juga mengikutinya). Hanya akun
  // GURU; peran lokal lain tidak disentuh.
  if (u.peran === 'GURU') {
    const hanyaLihat = hanyaLihatDariRoles(identitas.roles) ? 1 : 0;
    if (Number(u.hanya_lihat ?? 0) !== hanyaLihat) {
      await q('UPDATE users SET hanya_lihat = ? WHERE id = ?', [hanyaLihat, u.id]);
      await logAktivitas(u.id, 'hanya_lihat_sso', 'users', u.id, null, {
        username: identitas.username, hanyaLihat, roles: identitas.roles,
      });
      u.hanya_lihat = hanyaLihat;
    }
  }
  const token = await createSession(u.id);
  await q('UPDATE users SET terakhir_login = NOW() WHERE id = ?', [u.id]);
  await logAktivitas(u.id, 'login_sso', 'users', u.id, null, { username: identitas.username });
  // Foto profil pusat (1.19.0): bila klaim userinfo membawa
  // penanda foto (picture / has_photo), segarkan salinan lokal
  // sendiri di latar belakang — login tidak menunggu unduhan,
  // halaman berikutnya menampilkan foto terbaru. Tanpa klaim
  // foto / sinkronisasi belum dikonfigurasi: tidak disentuh,
  // sinkronisasi Directory yang menyegarkan.
  if (identitas.foto && syncConfigured()) {
    const penanda = identitas.foto;
    const userId = u.id;
    const sub = identitas.sub;
    void (async () => {
      try {
        const cfgDir = directoryConfig();
        const tokenDir = await requestToken(cfgDir, fetch);
        const lokal = await bacaFotoPengguna(userId);
        await segarkanFotoPengguna({
          baseUrl: cfgDir.baseUrl,
          token: tokenDir,
          fetchFn: fetch,
          fetchTimeoutMs: cfgDir.fetchTimeoutMs,
          userId,
          sub,
          penanda,
          lokalAda: Boolean(lokal),
          lokalPada: lokal?.pusatPada ?? null,
        });
      } catch {
        // Best effort: foto lama/inisial tetap tampil.
      }
    })();
  }
  segarkanNamaSekolahDiLatar();
  (cookie as any).sesi.set({ value: token, httpOnly: true, path: '/', maxAge: 7 * 24 * 3600, sameSite: 'lax' });
  set.headers.location = '/';
  set.status = 302;
  return '';
});

// ---------- Sesi harian & scan ----------
app.post('/api/sesi', async ({ user, body }) => {
  const u = needLogin(user);
  if (u.peran !== 'GURU' && u.peran !== 'ADMIN') return errJson('Hanya guru atau admin', 403);
  const { kelasId, tanggal } = body as { kelasId: number; tanggal?: string };
  const tgl = tanggal || todayStr();
  if (!tanggalValid(tgl)) return errJson('Tanggal tidak valid', 422);
  try {
    const { sesiId, kelas } = await openDailySession(u, Number(kelasId), tgl);
    return json({ ok: true, sesiId, kelasId: Number(kelas.id), kelas: kelas.nama, tanggal: tgl });
  } catch {
    return errJson('Kelas tidak ditemukan', 404);
  }
}, { body: t.Object({ kelasId: t.Number(), tanggal: t.Optional(t.String()) }) });

app.post('/api/sesi/:id/selesai', async ({ user, params }) => {
  const u = needLogin(user);
  if (u.peran !== 'GURU' && u.peran !== 'ADMIN') return errJson('Hanya guru atau admin', 403);
  const sesi = await sesiDenganKelas(Number(params.id));
  if (!sesi) return errJson('Sesi tidak ditemukan', 404);
  await q("UPDATE sesi_absensi SET status = 'SELESAI' WHERE id = ?", [params.id]);
  return json({ ok: true });
});

/** Ringkasan kehadiran harian sekolah + per kelas (halaman Scan/Beranda). */
app.get('/api/absensi/ringkasan', async ({ user, query }) => {
  const u = needLogin(user);
  if (u.peran !== 'GURU' && u.peran !== 'ADMIN') return errJson('Hanya guru atau admin', 403);
  const tanggal = (query as any).tanggal || todayStr();
  if (!tanggalValid(tanggal)) return errJson('Tanggal tidak valid', 422);
  const { perKelas, total } = await ringkasanHarian(tanggal);
  return json({ ok: true, tanggal, total, perKelas });
});

// ---------- Scan ----------
// Tanpa memilih jadwal: kartu murid dikenali, sesi harian kelasnya
// dibuka otomatis. Payload antrean lama (sesiId/jadwalId) diterima
// dan diabaikan dengan aman.
const skemaScan = t.Object({
  token: t.String(),
  clientScanId: t.Optional(t.String()),
  scannedAt: t.Optional(t.String()),
  sesiId: t.Optional(t.Number()),
  jadwalId: t.Optional(t.Number()),
});

app.post('/api/scan', async ({ user, body }) => {
  const u = needLogin(user);
  if (u.peran !== 'GURU' && u.peran !== 'ADMIN') return errJson('Hanya guru yang memindai', 403);
  const input = body as ScanInput;
  if (!input?.token) return errJson('token wajib diisi', 422);
  const r = await doScan(u, input);
  if (r.hasil === 'SESI_TERKUNCI') return errJson('Sesi sudah terkunci', 422);
  return json({ ok: true, ...r });
}, { body: skemaScan });

app.post('/api/scan/batch', async ({ user, body }) => {
  const u = needLogin(user);
  if (u.peran !== 'GURU' && u.peran !== 'ADMIN') return errJson('Hanya guru yang memindai', 403);
  const items = (body as { items: ScanInput[] }).items || [];
  const hasil = [];
  for (const it of items.slice(0, 200)) {
    try {
      hasil.push(await doScan(u, it));
    } catch (e) {
      hasil.push({ hasil: 'GAGAL', error: String(e) });
    }
  }
  return json({ ok: true, hasil });
}, { body: t.Object({ items: t.Array(skemaScan) }) });

// ---------- Kehadiran / manual / belum absen ----------
app.get('/api/sesi/:id/kehadiran', async ({ user, params }) => {
  const u = needLogin(user);
  if (u.peran !== 'GURU' && u.peran !== 'ADMIN') return errJson('Hanya guru atau admin', 403);
  const sesi = await sesiDenganKelas(Number(params.id));
  if (!sesi) return errJson('Sesi tidak ditemukan', 404);
  // Sesi harian hari ini/mendatang: murid yang baru masuk kelas
  // ikut muncul. Sesi tanggal lampau (1.17.0) hanya dibaca apa
  // adanya — membuka riwayat tidak menulis baris BELUM_ABSEN baru
  // untuk roster terkini yang mungkin sudah pindah kelas.
  if (!sesi.jadwal_id && sesi.kelas_id && tanggalStr(sesi.tanggal) >= todayStr()
    && !isHanyaLihat(u)) {
    await pastikanBarisKehadiran(Number(sesi.id), Number(sesi.kelas_id));
  }
  const rows = await q<Row>(
    `SELECT kh.*, m.nama, m.nis FROM kehadiran kh JOIN murid m ON m.id = kh.murid_id WHERE kh.sesi_id = ? ORDER BY m.nama`,
    [params.id],
  );
  return json({ ok: true, sesi, kehadiran: rows });
});

app.get('/api/belum-absen', async ({ user, query }) => {
  const u = needLogin(user);
  const tanggal = (query as any).tanggal || todayStr();
  if (!tanggalValid(tanggal)) return errJson('Tanggal tidak valid', 422);
  // Guru hanya-lihat boleh melihat daftar Belum Absen semua kelas
  // (1.17.5); yang lain tetap piket bertugas/admin.
  if (!(await isPiketOnDuty(u, tanggal)) && !isHanyaLihat(u)) {
    return errJson('Hanya guru piket bertugas atau admin', 403);
  }
  // Hari ini/mendatang: semua murid aktif yang belum berstatus
  // akhir hari itu, termasuk yang sesinya belum dibuka sama sekali.
  // Tanggal lampau (1.17.0): hanya baris BELUM_ABSEN yang benar-
  // benar tercatat di sesi tanggal itu — roster terkini tidak
  // dikarang jadi belum absen di masa lalu.
  const rows = tanggal < todayStr()
    ? await q<Row>(
      `SELECT m.nama, m.nis, k.id AS kelas_id, k.nama AS kelas,
              k.tahun_ajaran, k.semester, ? AS tanggal
       FROM kehadiran kh
       JOIN sesi_absensi s ON s.id = kh.sesi_id AND s.tanggal = ?
       JOIN kelas k ON k.id = s.kelas_harian_id
       JOIN murid m ON m.id = kh.murid_id
       WHERE kh.status = 'BELUM_ABSEN'
       ORDER BY k.nama, k.tahun_ajaran, k.semester, m.nama`,
      [tanggal, tanggal],
    )
    : await q<Row>(
      `SELECT m.nama, m.nis, k.id AS kelas_id, k.nama AS kelas,
              k.tahun_ajaran, k.semester, ? AS tanggal
       FROM murid m JOIN kelas k ON k.id = m.kelas_id
       LEFT JOIN sesi_absensi s ON s.kelas_harian_id = m.kelas_id AND s.tanggal = ?
       LEFT JOIN kehadiran kh ON kh.sesi_id = s.id AND kh.murid_id = m.id
       WHERE m.aktif = 1 AND (kh.id IS NULL OR kh.status = 'BELUM_ABSEN')
       ORDER BY k.nama, k.tahun_ajaran, k.semester, m.nama`,
      [tanggal, tanggal],
    );
  for (const r of rows as any[]) {
    r.kelas = labelKelas({
      nama: r.kelas, tahun_ajaran: r.tahun_ajaran, semester: r.semester,
    });
    delete r.tahun_ajaran;
    delete r.semester;
  }
  return json({ ok: true, tanggal, belumAbsen: rows });
});

const STATUS_MANUAL = ['BELUM_ABSEN', 'HADIR', 'TERLAMBAT', 'SAKIT', 'IZIN', 'ALPA'] as const;

interface ItemManual {
  muridId: number;
  status: string;
  keterangan?: string;
}

/**
 * Simpan status manual dalam transaksi pemanggil (halaman kelas +
 * API memakai jalur yang sama). Status yang sama persis dilewati
 * tanpa disentuh — hasil scan Hadir/Terlambat yang tidak diubah
 * eksplisit mempertahankan sumber SCAN dan jam_hadir-nya. Perubahan
 * eksplisit menjadi MANUAL, jam_hadir asal tetap tercatat.
 */
async function simpanKehadiranManual(
  conn: any,
  u: User,
  sesi: Row,
  items: ItemManual[],
  tolakBukanKelas: boolean,
): Promise<number> {
  let berubah = 0;
  for (const it of items) {
    const [muridRows]: any = await conn.query('SELECT kelas_id FROM murid WHERE id = ?', [it.muridId]);
    const [rows]: any = await conn.query(
      'SELECT status FROM kehadiran WHERE sesi_id = ? AND murid_id = ?',
      [sesi.id, it.muridId],
    );
    // Keanggotaan sesi (1.17.0): murid kelas sesi ini sekarang,
    // ATAU murid yang sudah punya baris kehadiran di sesi ini —
    // yang kedua membuat koreksi sesi lama tetap bisa sesudah
    // murid pindah kelas periode berikutnya. Murid luar yang
    // belum punya baris tetap ditolak/dilewati seperti sebelumnya.
    if (!muridRows[0] ||
      (Number(muridRows[0].kelas_id) !== Number(sesi.kelas_id) && !rows[0])) {
      if (tolakBukanKelas) throw new Error(`Murid ${it.muridId} bukan murid kelas sesi ini`);
      continue;
    }
    const lama = rows[0]?.status;
    if (lama === it.status) continue;
    if (lama === undefined) {
      await conn.query(
        "INSERT INTO kehadiran (sesi_id, murid_id, status, keterangan, sumber, dicatat_oleh) VALUES (?, ?, ?, ?, 'MANUAL', ?)",
        [sesi.id, it.muridId, it.status, it.keterangan || null, u.id],
      );
    } else if (it.keterangan !== undefined) {
      await conn.query(
        "UPDATE kehadiran SET status = ?, keterangan = ?, sumber = 'MANUAL', dicatat_oleh = ? WHERE sesi_id = ? AND murid_id = ?",
        [it.status, it.keterangan || null, u.id, sesi.id, it.muridId],
      );
    } else {
      await conn.query(
        "UPDATE kehadiran SET status = ?, sumber = 'MANUAL', dicatat_oleh = ? WHERE sesi_id = ? AND murid_id = ?",
        [it.status, u.id, sesi.id, it.muridId],
      );
    }
    berubah++;
    await conn.query(
      'INSERT INTO log_aktivitas (user_id, aksi, entitas, entitas_id, sebelum, sesudah) VALUES (?, ?, ?, ?, ?, ?)',
      [u.id, 'koreksi_manual', 'kehadiran', sesi.id,
        JSON.stringify({ muridId: it.muridId, status: lama ?? null }),
        JSON.stringify({ muridId: it.muridId, status: it.status })],
    );
  }
  return berubah;
}
app.put('/api/sesi/:id/kehadiran', async ({ user, params, body }) => {
  const u = needLogin(user);
  const sesi = await sesiDenganKelas(Number(params.id));
  if (!sesi) return errJson('Sesi tidak ditemukan', 404);
  if (sesi.status === 'TERKUNCI') return errJson('Sesi sudah terkunci', 422);
  const tanggalSesi = tanggalStr(sesi.tanggal);
  if (!(await isPiketOnDuty(u, tanggalSesi))) return errJson('Hanya guru piket bertugas hari itu atau admin yang boleh koreksi manual', 403);
  const items = (body as { items: { muridId: number; status: string; keterangan?: string }[] }).items || [];
  for (const it of items) {
    if (!STATUS_MANUAL.includes(it.status as any)) return errJson(`Status tidak valid: ${it.status}`, 422);
  }
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await simpanKehadiranManual(conn, u, sesi, items, true);
    await conn.commit();
  } catch (e: any) {
    await conn.rollback();
    if (String(e?.message || '').includes('bukan murid kelas')) return errJson(e.message, 422);
    throw e;
  } finally {
    conn.release();
  }
  return json({ ok: true });
}, { body: t.Object({ items: t.Array(t.Object({ muridId: t.Number(), status: t.String(), keterangan: t.Optional(t.String()) })) }) });

// ---------- Kartu QR ----------
app.post('/api/kartu/terbitkan', async ({ user, body }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN' && u.peran !== 'GURU') return errJson('Hanya admin atau guru', 403);
  const { muridId } = body as { muridId: number };
  const murid = await q1<Row>('SELECT * FROM murid WHERE id = ?', [muridId]);
  if (!murid) return errJson('Murid tidak ditemukan', 404);
  const token = newQrToken();
  await q("UPDATE kartu_qr SET status = 'DICABUT', dicabut_pada = NOW() WHERE murid_id = ? AND status = 'AKTIF'", [muridId]);
  await q('INSERT INTO kartu_qr (murid_id, token_hash, status, diterbitkan_oleh) VALUES (?, ?, ?, ?)', [muridId, tokenHash(token), 'AKTIF', u.id]);
  await logAktivitas(u.id, 'terbitkan_kartu', 'murid', muridId);
  return json({ ok: true, token });
}, { body: t.Object({ muridId: t.Number() }) });

app.post('/api/kartu/cabut', async ({ user, body }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN' && u.peran !== 'GURU') return errJson('Hanya admin atau guru', 403);
  const { muridId } = body as { muridId: number };
  await q("UPDATE kartu_qr SET status = 'DICABUT', dicabut_pada = NOW() WHERE murid_id = ? AND status = 'AKTIF'", [muridId]);
  await logAktivitas(u.id, 'cabut_kartu', 'murid', muridId);
  return json({ ok: true });
}, { body: t.Object({ muridId: t.Number() }) });

// ---------- Rekap ----------
// Kehadiran harian per murid dalam rentang tanggal. Sesi legacy
// berbasis jadwal ikut terhitung sebisa mungkin (kelasnya dari
// jadwal legacy); sesi harian adalah model sejak 1.4.0.
async function rekapKelas(kelasId: number, dari: string, sampai: string) {
  // Roster rekap (1.17.0, perbaikan sebelum Genap nomor 7):
  // murid yang punya baris kehadiran di sesi kelas ini dalam
  // rentang itu — roster saat kejadian, termasuk yang sekarang
  // sudah pindah kelas/nonaktif. Roster terkini hanya ikut bila
  // rentangnya mencapai hari ini/mendatang (rekap berjalan tetap
  // menampilkan murid aktif yang belum punya baris); rentang yang
  // seluruhnya lampau tidak diisi roster hari ini, jadi rekap
  // kelas lama tidak kosong dan tidak berbohong.
  // Izin pulang dihitung dari snapshot kelas_id saat izin dicatat
  // (migrasi 011), cadangan kelas terkini untuk baris lama yang
  // snapshotnya hilang.
  const sertakanRosterKini = sampai >= todayStr() ? 1 : 0;
  return q<Row>(
    `SELECT m.id AS murid_id, m.nama, m.nis,
       COALESCE(SUM(kh.status='HADIR'), 0) hadir,
       COALESCE(SUM(kh.status='TERLAMBAT'), 0) terlambat,
       COALESCE(SUM(kh.status='SAKIT'), 0) sakit,
       COALESCE(SUM(kh.status='IZIN'), 0) izin,
       COALESCE(SUM(kh.status='ALPA'), 0) alpa,
       COALESCE(SUM(kh.status='BELUM_ABSEN'), 0) belum,
       (SELECT COUNT(*) FROM izin_pulang ip
         WHERE ip.murid_id = m.id AND ip.status = 'AKTIF'
           AND ip.tanggal BETWEEN ? AND ?
           AND COALESCE(ip.kelas_id, m.kelas_id) = ?) izin_pulang
     FROM murid m
     LEFT JOIN sesi_absensi s
       ON s.tanggal BETWEEN ? AND ?
      AND COALESCE(s.kelas_id, (SELECT j.kelas_id FROM jadwal j WHERE j.id = s.jadwal_id)) = ?
     LEFT JOIN kehadiran kh ON kh.sesi_id = s.id AND kh.murid_id = m.id
     WHERE kh.id IS NOT NULL
        OR (? = 1 AND m.kelas_id = ? AND m.aktif = 1)
     GROUP BY m.id, m.nama, m.nis ORDER BY m.nama`,
    [dari, sampai, kelasId, dari, sampai, kelasId, sertakanRosterKini, kelasId],
  );
}

app.get('/api/rekap', async ({ user, query }) => {
  const u = needLogin(user);
  if (u.peran !== 'GURU' && u.peran !== 'ADMIN') return errJson('Hanya guru atau admin', 403);
  const { kelasId, dari, sampai, format } = query as any;
  if (!kelasId || !dari || !sampai) return errJson('kelasId, dari, dan sampai wajib diisi', 422);
  if (!tanggalValid(dari) || !tanggalValid(sampai)) return errJson('Tanggal tidak valid', 422);
  const rows = await rekapKelas(Number(kelasId), dari, sampai);
  if (format === 'csv') {
    const head = 'NIS,Nama,Hadir,Terlambat,Sakit,Izin,Alpa,Belum absen,Izin pulang\n';
    const lines = rows.map((r: any) => [r.nis, `"${String(r.nama).replace(/"/g, '""')}"`, r.hadir, r.terlambat, r.sakit, r.izin, r.alpa, r.belum, r.izin_pulang].join(',')).join('\n');
    return new Response(head + lines, { headers: { 'Content-Type': 'text/csv' } });
  }
  return json({ ok: true, rekap: rows });
});

// ---------- Portal murid / ortu ----------
app.get('/api/saya/kehadiran', async ({ user, query }) => {
  const u = needLogin(user);
  if (u.peran !== 'MURID') return errJson('Hanya murid', 403);
  const murid = await q1<Row>('SELECT * FROM murid WHERE user_id = ?', [u.id]);
  if (!murid) return errJson('Akun belum terhubung ke data murid', 404);
  const bulan = (query as any).bulan || todayStr().slice(0, 7);
  const rows = await q<Row>(
    `SELECT s.tanggal, kh.status, kh.jam_hadir, k.nama AS kelas,
            ip.jam_keluar AS izin_pulang_jam, ip.kategori AS izin_pulang_kategori
     FROM kehadiran kh JOIN sesi_absensi s ON s.id = kh.sesi_id
     LEFT JOIN jadwal j ON j.id = s.jadwal_id
     LEFT JOIN kelas k ON k.id = COALESCE(s.kelas_id, j.kelas_id)
     LEFT JOIN izin_pulang ip ON ip.murid_id = kh.murid_id
       AND ip.tanggal = s.tanggal AND ip.status = 'AKTIF'
     WHERE kh.murid_id = ? AND DATE_FORMAT(s.tanggal, '%Y-%m') = ?
     ORDER BY s.tanggal DESC, s.jadwal_id IS NOT NULL`,
    [murid.id, bulan],
  );
  return json({ ok: true, murid, kehadiran: rows });
});

app.get('/api/saya/kartu', async ({ user }) => {
  const u = needLogin(user);
  if (u.peran !== 'MURID') return errJson('Hanya murid', 403);
  const murid = await q1<Row>('SELECT * FROM murid WHERE user_id = ?', [u.id]);
  if (!murid) return errJson('Akun belum terhubung ke data murid', 404);
  const kartu = await q1<Row>('SELECT status, diterbitkan_pada FROM kartu_qr WHERE murid_id = ? ORDER BY id DESC LIMIT 1', [murid.id]);
  return json({ ok: true, kartu: kartu || { status: 'BELUM_DITERBITKAN' } });
});

app.get('/api/anak', async ({ user }) => {
  const u = needLogin(user);
  if (u.peran !== 'ORTU') return errJson('Hanya orang tua', 403);
  const rows = await q<Row>(
    `SELECT m.*, k.nama AS kelas FROM ortu_murid om JOIN murid m ON m.id = om.murid_id JOIN kelas k ON k.id = m.kelas_id WHERE om.ortu_user_id = ?`,
    [u.id],
  );
  return json({ ok: true, anak: rows });
});

app.get('/api/anak/:muridId/kehadiran', async ({ user, params, query }) => {
  const u = needLogin(user);
  if (u.peran !== 'ORTU') return errJson('Hanya orang tua', 403);
  const link = await q1('SELECT id FROM ortu_murid WHERE ortu_user_id = ? AND murid_id = ?', [u.id, params.muridId]);
  if (!link) return errJson('Bukan anak Anda', 403);
  const bulan = (query as any).bulan || todayStr().slice(0, 7);
  const rows = await q<Row>(
    `SELECT s.tanggal, kh.status, kh.jam_hadir, k.nama AS kelas,
            ip.jam_keluar AS izin_pulang_jam, ip.kategori AS izin_pulang_kategori
     FROM kehadiran kh JOIN sesi_absensi s ON s.id = kh.sesi_id
     LEFT JOIN jadwal j ON j.id = s.jadwal_id
     LEFT JOIN kelas k ON k.id = COALESCE(s.kelas_id, j.kelas_id)
     LEFT JOIN izin_pulang ip ON ip.murid_id = kh.murid_id
       AND ip.tanggal = s.tanggal AND ip.status = 'AKTIF'
     WHERE kh.murid_id = ? AND DATE_FORMAT(s.tanggal, '%Y-%m') = ?
     ORDER BY s.tanggal DESC, s.jadwal_id IS NOT NULL`,
    [params.muridId, bulan],
  );
  return json({ ok: true, kehadiran: rows });
});

// ---------- Impor CSV (admin) ----------
app.post('/api/murid/import', async ({ user, body }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return errJson('Hanya admin', 403);
  // Saklar baca-saja pusat (1.15.0) berlaku juga untuk impor API.
  if (!kelolaMasterLokalAktif()) {
    return errJson('Kelola pengguna & kelas lokal sedang baca-saja dari GezyLogin; impor murid manual ditolak. Kelola data master di Panel Admin GezyLogin, lalu sinkronkan.', 403);
  }
  // Menerima JSON { csv } (lama), form tempel, dan multipart unggah
  // berkas CSV (field "berkas") — aturan unggah sama semua impor.
  const ambil = await csvDariForm(body as any);
  if ('galat' in ambil) return json({ ok: false, errors: [ambil.galat] }, 422);
  // Perilaku API lama dipertahankan: baris tidak valid -> 422 dan
  // tidak ada yang diimpor. Form admin mengimpor baris valid +
  // melaporkan Baris Gagal (lihat POST /admin/import).
  const parse = parseMuridCsv(ambil.csv);
  if (parse.errors.length) {
    return json({
      ok: false,
      errors: parse.errors.map((e) => `Baris ${e.baris}: ${e.alasan}`),
    }, 422);
  }
  const laporan = await imporMurid(ambil.csv, { userId: u.id });
  return json({
    ok: true,
    masuk: laporan.dibuat + laporan.diperbarui + laporan.dilewati,
    laporan,
  });
});

// ---------- Admin ----------
app.get('/api/log', async ({ user }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return errJson('Hanya admin', 403);
  const rows = await q<Row>(
    'SELECT l.*, us.nama FROM log_aktivitas l LEFT JOIN users us ON us.id = l.user_id ORDER BY l.id DESC LIMIT 100',
  );
  return json({ ok: true, log: rows });
});

// ================= HALAMAN HTML =================
app.get('/login', ({ user }) => {
  if (user) return Response.redirect('/', 302);
  return new Response(loginPage(), { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
});

app.post('/login', async ({ body, cookie, request, set }) => {
  const { username, password } = body as { username: string; password: string };
  const user = await q1<User>('SELECT * FROM users WHERE username = ? AND aktif = 1', [username]);
  const ok = user ? await verifyPassword(password, user.password_hash) : false;
  if (!ok || !user) {
    return new Response(loginPage('Username atau kata sandi salah'), { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  }
  const token = await createSession(user.id);
  await q('UPDATE users SET terakhir_login = NOW() WHERE id = ?', [user.id]);
  segarkanNamaSekolahDiLatar();
  (cookie as any).sesi.set({ value: token, httpOnly: true, path: '/', maxAge: 7 * 24 * 3600 });
  if (user.harus_ganti_sandi) {
    set.headers.location = '/ganti-sandi';
  } else {
    set.headers.location = '/';
  }
  set.status = 302;
  return '';
});

app.get('/ganti-sandi', async ({ user }) => {
  const u = needLogin(user);
  return new Response(
    layout('Ganti kata sandi', u, `<div class="card" style="max-width:420px;margin:20px auto"><h1>Ganti kata sandi</h1>
    <p class="muted">Kata sandi awal wajib diganti saat login pertama.</p>
    <form method="post" action="/ganti-sandi">
    <label>Kata sandi baru (min. 6 karakter)</label>${fieldSandi('name="password" autocomplete="new-password" required minlength="6"')}
    <div style="margin-top:14px"><button class="btn" style="width:100%">Simpan kata sandi baru</button></div></form></div>`),
    { headers: { 'Content-Type': 'text/html; charset=utf-8' } },
  );
});

app.post('/ganti-sandi', async ({ user, body, set }) => {
  const u = needLogin(user);
  const pw = (body as { password: string }).password || '';
  if (pw.length < 6) return new Response('Kata sandi minimal 6 karakter', { status: 422 });
  await q('UPDATE users SET password_hash = ?, harus_ganti_sandi = 0 WHERE id = ?', [await hashPassword(pw), u.id]);
  set.headers.location = '/';
  set.status = 302;
  return '';
});

app.get('/', async ({ user, set }) => {
  if (!user) {
    set.headers.location = '/login';
    set.status = 302;
    return '';
  }
  const u = user;
  const data: any = {};
  const tanggal = todayStr();
  if (u.peran === 'GURU' || u.peran === 'ADMIN') {
    // Lonceng (1.18.0): akses dasbor sesudah jam batas melahirkan
    // notifikasi Belum Absen per kelas ke piket + wali kelas
    // (throttled + dedup di src/notifikasi.ts, tidak pernah
    // menggagalkan halaman).
    await picuPeriksaBelumAbsenDiLatar();
    data.piketHariIni = await isPiketOnDuty(u, tanggal);
    // Sapaan Beranda (1.8.0): status piket dari jadwal_piket hari
    // ini zona Asia/Jakarta (bukan zona server), sebutan Bpk./Ibu
    // dari users.jenis_kelamin hasil Sinkronisasi.
    const jadwalSaya = await q1<Row>('SELECT hari FROM jadwal_piket WHERE guru_id = ?', [u.id]);
    const sekarangWib = wibDariDate(new Date());
    data.sapaan = sapaanBeranda({
      nama: u.nama,
      peran: u.peran,
      jenisKelamin: u.jenis_kelamin ?? null,
      hariPiket: jadwalSaya ? Number(jadwalSaya.hari) : null,
      hariIni: hariDariTanggal(sekarangWib.tanggal),
      menitWib: sekarangWib.menit,
    });
    data.piketCadangan = u.peran === 'ADMIN';
    data.hanyaLihat = isHanyaLihat(u);
    if (data.hanyaLihat && data.sapaan) {
      // Bukan "belum terjadwal piket": memang hanya lihat (1.17.5).
      data.sapaan = {
        ...data.sapaan,
        statusPiket: 'Anda masuk sebagai pengawas/kepala sekolah — hanya lihat semua kelas.',
        piketHariIni: false,
      };
    }
    const { perKelas, total } = await ringkasanHarian(tanggal);
    data.ringkasan = total;
    // Label periode aktif untuk kartu dasbor (1.17.4): semester/
    // tahun ajaran kelas ber-rentang periode yang mencakup hari
    // ini; kosong (sekolah mandiri / sebelum sinkronisasi) berarti
    // label tidak ditampilkan, bukan dikarang.
    const periodeRow = await q1<Row>(
      `SELECT semester, tahun_ajaran FROM kelas
       WHERE (periode_mulai IS NOT NULL OR periode_selesai IS NOT NULL)
         AND COALESCE(periode_mulai, '1000-01-01') <= ?
         AND COALESCE(periode_selesai, '9999-12-31') >= ?
       ORDER BY id DESC LIMIT 1`,
      [tanggal, tanggal],
    );
    if (periodeRow) {
      const semester = String(periodeRow.semester ?? '').trim();
      const tahun = String(periodeRow.tahun_ajaran ?? '').trim();
      data.periodeAktif = semester && tahun && !semester.includes(tahun)
        ? `${semester} ${tahun}`
        : semester || tahun || null;
    }
    if (u.peran === 'GURU') {
      const kelasWali = await q<Row>(
        'SELECT id FROM kelas WHERE wali_kelas_id = ?',
        [u.id],
      );
      const idWali = new Set(kelasWali.map((k: any) => Number(k.id)));
      data.kelasWali = perKelas.filter((r) => idWali.has(r.kelas_id));
    }
    // Izin pulang (1.6.0): ringkasan hari ini untuk piket/admin
    // (+ guru hanya-lihat, 1.17.5); wali kelas melihat izin murid
    // kelasnya + yang belum diketahui.
    if (data.piketHariIni || data.hanyaLihat) {
      // Label kelas izin dari snapshot kelas_id saat izin dicatat
      // (1.17.0), bukan kelas murid hari ini.
      data.izinHariIni = (await q<Row>(
        `SELECT ip.id, ip.jam_keluar, ip.kategori, ip.wali_diketahui_at,
                m.nama AS murid_nama, k.nama AS kelas_nama,
                k.tahun_ajaran, k.semester
         FROM izin_pulang ip JOIN murid m ON m.id = ip.murid_id
         JOIN kelas k ON k.id = COALESCE(ip.kelas_id, m.kelas_id)
         WHERE ip.tanggal = ? AND ip.status = 'AKTIF'
         ORDER BY ip.jam_keluar, m.nama`,
        [tanggal],
      )).map((r: any) => ({
        ...r,
        kelas_nama: labelKelas({
          nama: r.kelas_nama, tahun_ajaran: r.tahun_ajaran, semester: r.semester,
        }),
      }));
    }
    // Perlu Dihubungi (1.7.0): piket/admin semua kelas, wali kelasnya.
    data.perluDihubungi = await ringkasanPerluDihubungi(u, tanggal, wibDariDate(new Date()).menit);
    if (u.peran === 'GURU') {
      data.izinWaliBelumDiketahui = (await q<Row>(
        `SELECT ip.id, ip.tanggal, ip.jam_keluar, ip.kategori, ip.alasan,
                m.nama AS murid_nama, m.nis, k.nama AS kelas_nama,
                k.tahun_ajaran, k.semester
         FROM izin_pulang ip JOIN murid m ON m.id = ip.murid_id
         JOIN kelas k ON k.id = COALESCE(ip.kelas_id, m.kelas_id)
         WHERE ip.wali_kelas_id = ? AND ip.wali_diketahui_at IS NULL AND ip.status = 'AKTIF'
         ORDER BY ip.tanggal DESC, ip.jam_keluar DESC LIMIT 20`,
        [u.id],
      )).map((r: any) => ({
        ...r,
        kelas_nama: labelKelas({
          nama: r.kelas_nama, tahun_ajaran: r.tahun_ajaran, semester: r.semester,
        }),
      }));
    }
  }
  if (u.peran === 'MURID') {
    const m = await q1<Row>('SELECT * FROM murid WHERE user_id = ?', [u.id]);
    if (m) {
      const row = await q1<Row>(
        `SELECT kh.status, kh.jam_hadir FROM kehadiran kh
         JOIN sesi_absensi s ON s.id = kh.sesi_id
         WHERE kh.murid_id = ? AND s.tanggal = ? AND s.jadwal_id IS NULL`,
        [m.id, tanggal],
      );
      data.hariIni = row
        ? `${row.status}${row.jam_hadir ? ' · ' + String(row.jam_hadir).slice(0, 5) : ''}`
        : 'BELUM_ABSEN';
      const izinSaya = await q1<Row>(
        `SELECT jam_keluar, kategori FROM izin_pulang
         WHERE murid_id = ? AND tanggal = ? AND status = 'AKTIF'`,
        [m.id, tanggal],
      );
      if (izinSaya) {
        data.hariIni += ` · ${catatanIzinPulang(String(izinSaya.jam_keluar), izinSaya.kategori)}`;
      }
    }
  }
  return new Response(layout('Beranda', u, dashboardPage(u, data)), { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
});

app.get('/scan', async ({ user, set }) => {
  const u = needLogin(user);
  if (u.peran !== 'GURU' && u.peran !== 'ADMIN') {
    set.status = 403;
    return 'Hanya guru yang memindai';
  }
  if (isHanyaLihat(u)) {
    const body = `<div class="card"><h1>Scan QR</h1>
    <p>${esc(PESAN_HANYA_LIHAT)}</p>
    <p><a class="btn" href="/absensi">Lihat Absensi Siswa</a></p></div>`;
    return new Response(layout('Scan QR', u, body), {
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
  }
  const { jamMasuk, batas } = await pengaturanAbsensi();
  const body = `<div class="card"><h1>Scan QR</h1>
    <p class="muted">Arahkan kamera ke kartu murid — tidak perlu memilih jadwal atau kelas.
    Kartu dikenali, sesi harian kelas murid itu dibuka otomatis, dan statusnya tercatat
    Hadir (atau Terlambat bila lewat jam masuk sekolah ${esc(jamMasuk)} + ${batas} menit).
    Satu scan = satu konfirmasi. Tanpa sinyal, scan masuk antrean dan terkirim otomatis.</p>
    <p class="muted">Tanggal: ${esc(todayStr())} · Jam masuk sekolah: ${esc(jamMasuk)} · Batas terlambat: ${batas} menit
    (diatur di Admin → Pengaturan).</p>
    <div style="margin-top:12px"><button class="btn" id="btnMulai" style="width:100%">Mulai Scan</button></div></div>
    <div id="areaScan" style="display:none">
      <div class="card"><div class="row" style="align-items:center"><div><span class="muted">Sudah tercatat hadir hari ini (semua kelas)</span><div class="big" id="hitung">0 / 0</div></div>
      <div><button class="btn ghost" id="btnSelesai">Selesai</button> <a class="btn ghost" href="/absensi">Absensi Siswa</a></div></div>
      <div id="flash"></div>
      <div class="scanbox"><div id="reader"></div></div>
      <p class="muted" id="antrean">Antrean luring: 0 menunggu terkirim</p>
      <label>Atau ketik/tempel token kartu secara manual</label>
      <div class="row"><input id="tokenManual" placeholder="gza_..." autocomplete="off"><button class="btn" id="btnToken">Kirim</button></div>
      <h2>Belum absen per kelas</h2><div id="daftarBelum" class="muted">—</div></div>
    </div>
    <script src="https://unpkg.com/html5-qrcode@2.3.8/html5-qrcode.min.js"></script>
    <script src="/public/app.js"></script>`;
  return new Response(layout('Scan QR', u, body), { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
});

app.get('/absensi', async ({ user, query, set }) => {
  const u = needLogin(user);
  if (u.peran !== 'GURU' && u.peran !== 'ADMIN') {
    set.status = 403;
    return 'Hanya guru atau admin';
  }
  const tanggal = tanggalValid((query as any).tanggal) ? (query as any).tanggal : todayStr();
  const filter = ['semua', 'belum', 'tercatat'].includes((query as any).filter)
    ? (query as any).filter
    : 'semua';
  const kelasList = await q<Row>(
    'SELECT * FROM kelas ORDER BY nama, tahun_ajaran, semester',
  );
  const kelasId = Number((query as any).kelasId || 0);
  const { perKelas, total } = await ringkasanHarian(tanggal);
  const bolehKoreksi = await isPiketOnDuty(u, tanggal);
  // Tanggal lampau (1.17.0): halaman ini membaca sesi saat kejadian
  // apa adanya dan tidak menulis apa pun — tidak membuat sesi baru,
  // tidak menambah baris BELUM_ABSEN roster terkini.
  const lampau = tanggal < todayStr();

  const ringkasanSekolah = `<div class="card"><h2>${lampau
    ? `Ringkasan tanggal lampau — semua kelas`
    : 'Belum absen hari ini — semua kelas'}</h2>
  <p><span class="pill ${total.belum ? 'warn' : 'ok'}">${total.belum} belum absen</span>
  <span class="pill ok">${total.hadir + total.terlambat} hadir</span>
  <span class="pill">${total.sakit} sakit</span> <span class="pill">${total.izin} izin</span>
  <span class="pill ${total.alpa ? 'bad' : ''}">${total.alpa} alpa</span>
  <span class="muted">dari ${total.total} ${lampau
    ? 'murid tercatat di sesi tanggal itu (roster saat kejadian)'
    : 'murid aktif'} · ${esc(tanggal)}</span></p>
  ${lampau
    ? '<p class="muted">Angka tanggal lampau berasal dari baris kehadiran sesi saat kejadian, bukan roster kelas hari ini. Kelas tanpa sesi harian pada tanggal itu tidak tampil. Membuka tanggal lampau tidak menambah baris kehadiran baru.</p>'
    : ''}
  ${lampau ? '' : `<p><a class="btn" style="background:#128c4a" href="/perlu-dihubungi">Perlu Dihubungi — WA ortu/murid</a>
  <span class="muted">Belum Absen lewat jam batas, Alpa, dan Terlambat hari ini.</span></p>`}
  <div class="tabel-gulir"><table><tr><th>Kelas</th><th>Belum</th><th>Hadir</th><th>S/I/A</th><th></th></tr>
  ${perKelas.map((r) => `<tr><td>${esc(r.kelas)}</td><td>${r.belum}</td><td>${r.hadir + r.terlambat}</td>
    <td>${r.sakit}/${r.izin}/${r.alpa}</td>
    <td><a href="/absensi?kelasId=${r.kelas_id}&tanggal=${esc(tanggal)}&filter=belum">Lihat belum</a></td></tr>`).join('')}
  </table></div></div>`;

  let daftar = '';
  let kelasTerbuka = false;
  if (kelasId) {
    try {
      // Hari ini/mendatang: sesi dibuka + baris roster dipastikan
      // seperti sebelumnya. Tanggal lampau (1.17.0): sesi yang
      // sudah ada dibaca apa adanya; bila belum ada sesi, halaman
      // tampil kosong berpenjelasan — membuka riwayat tidak
      // membuat sesi/baris BELUM_ABSEN dari roster terkini.
      let sesiId: number;
      let kelas: Row;
      // Guru hanya-lihat tidak membuka sesi/menulis baris
      // BELUM_ABSEN (1.17.5): sesi yang sudah ada dibaca apa
      // adanya seperti tanggal lampau, walau tanggalnya hari ini.
      const bacaSaja = lampau || isHanyaLihat(u);
      if (bacaSaja) {
        const kelasRow = await q1<Row>('SELECT * FROM kelas WHERE id = ?', [kelasId]);
        if (!kelasRow) throw new Error('KELAS_TIDAK_DITEMUKAN');
        kelas = kelasRow;
        const sesiLampau = await q1<Row>(
          'SELECT id FROM sesi_absensi WHERE kelas_harian_id = ? AND tanggal = ?',
          [kelasId, tanggal],
        );
        sesiId = sesiLampau ? Number(sesiLampau.id) : 0;
      } else {
        ({ sesiId, kelas } = await openDailySession(u, kelasId, tanggal));
      }
      const labelKelasIni = labelKelas(kelas);
      const rows = sesiId
        ? await q<Row>(
          `SELECT kh.*, m.nama, m.nis FROM kehadiran kh JOIN murid m ON m.id = kh.murid_id
           WHERE kh.sesi_id = ? ORDER BY m.nama`,
          [sesiId],
        )
        : [];
      // Catatan izin pulang aktif kelas+tanggal ini per murid
      // (1.6.0), dari snapshot kelas_id izin (1.17.0) supaya izin
      // kelas lama tetap menempel sesudah murid pindah kelas.
      const izinKelas = await q<Row>(
        `SELECT ip.id, ip.murid_id, ip.jam_keluar, ip.kategori
         FROM izin_pulang ip JOIN murid m ON m.id = ip.murid_id
         WHERE COALESCE(ip.kelas_id, m.kelas_id) = ?
           AND ip.tanggal = ? AND ip.status = 'AKTIF'`,
        [kelasId, tanggal],
      );
      const izinPerMurid = new Map(izinKelas.map((r: any) => [Number(r.murid_id), r]));
      const tampil = rows.filter((r: any) =>
        filter === 'semua' ? true
          : filter === 'belum' ? r.status === 'BELUM_ABSEN'
            : r.status !== 'BELUM_ABSEN');
      // Halaman kelas ala GezyTeach (1.5.0): tombol H/S/I/A per
      // murid, simpan sekali sekelas. Murid BELUM_ABSEN tampil
      // terpilih H (default HANYA tampilan — database tetap
      // BELUM_ABSEN sampai Simpan ditekan); hasil scan Hadir/
      // Terlambat tampil apa adanya, tidak ditimpa default.
      const pilihan: { status: string; huruf: string; label: string }[] = [
        { status: 'HADIR', huruf: 'H', label: 'Hadir' },
        { status: 'SAKIT', huruf: 'S', label: 'Sakit' },
        { status: 'IZIN', huruf: 'I', label: 'Izin' },
        { status: 'ALPA', huruf: 'A', label: 'Alpa' },
      ];
      const baris = tampil.map((r: any) => {
        const terpilih = statusTampilManual(r.status);
        const opsi = r.status === 'TERLAMBAT'
          ? [...pilihan, { status: 'TERLAMBAT', huruf: 'T', label: 'Terlambat' }]
          : pilihan;
        const tombol = opsi.map((o) =>
          `<label data-status="${o.status}"><input type="radio" name="st_${r.murid_id}" value="${o.status}"${terpilih === o.status ? ' checked' : ''}${bolehKoreksi ? '' : ' disabled'}><span class="tombol"><b>${o.huruf}</b><small>${o.label}</small></span></label>`,
        ).join('');
        const tanda = r.status === 'BELUM_ABSEN'
          ? ' <span class="pill warn">Belum absen</span>'
          : r.status === 'TERLAMBAT'
            ? ' <span class="pill warn">Terlambat</span>'
            : '';
        const qr = r.sumber === 'SCAN' ? ' <span class="pill">QR</span>' : '';
        const izin = izinPerMurid.get(Number(r.murid_id));
        const catatanIzin = izin
          ? `<br><a href="/izin-pulang?tanggal=${esc(tanggal)}"><span class="pill warn">${esc(catatanIzinPulang(String(izin.jam_keluar), izin.kategori))}</span></a>`
          : '';
        return `<div class="murid-absen" data-belum="${r.status === 'BELUM_ABSEN' ? '1' : '0'}">
        <div class="identitas"><b>${esc(r.nama)}</b>${tanda}${qr}<br>
        <span class="muted">${esc(r.nis)}${r.jam_hadir ? ' · scan ' + esc(String(r.jam_hadir).slice(0, 5)) : ''}</span>${catatanIzin}</div>
        <div class="status-pilih" role="radiogroup" aria-label="Status ${esc(r.nama)}">${tombol}</div></div>`;
      }).join('');
      const hitungKelas = perKelas.find((r) => r.kelas_id === kelasId);
      const awal = hitungStatusManual(tampil.map((r: any) => statusTampilManual(r.status)));
      const belumTampil = tampil.filter((r: any) => r.status === 'BELUM_ABSEN').length;
      const tersimpan = (query as any).tersimpan === '1' && hitungKelas
        ? `<p><span class="pill ok">Tersimpan</span> Kelas ${esc(labelKelasIni)} ${esc(tanggal)}: ${hitungKelas.hadir} Hadir · ${hitungKelas.terlambat} Terlambat · ${hitungKelas.sakit} Sakit · ${hitungKelas.izin} Izin · ${hitungKelas.alpa} Alpa · ${hitungKelas.belum} Belum absen.</p>`
        : '';
      // Layar absensi kelas (1.13.0): formulir kelas mengambil alih
      // halaman utama di laptop dan menjadi pop-up full layar di
      // HP/iPad (CSS .absen-layar), dengan bar Simpan+Tutup lengket
      // di atas dan di bawah. Tutup kembali ke ringkasan tanggal
      // yang sama; tanda yang belum disimpan diperingatkan dulu.
      kelasTerbuka = true;
      const tombolSimpan = bolehKoreksi && tampil.length ? '<button class="btn">Simpan</button>' : '';
      const tautanTutup = `<a class="btn ghost" href="/absensi?tanggal=${esc(tanggal)}" onclick="return konfirmasiTutup()">Tutup</a>`;
      const totalKelas = hitungKelas ? hitungKelas.total : rows.length;
      const belumKelas = hitungKelas ? hitungKelas.belum : rows.filter((r: any) => r.status === 'BELUM_ABSEN').length;
      const tautanFilter = (f: string, label: string, jumlah: number) =>
        `<a class="${filter === f ? 'on' : ''}" href="/absensi?kelasId=${kelasId}&tanggal=${esc(tanggal)}&filter=${f}" onclick="return konfirmasiTutup()">${label} (${jumlah})</a>`;
      daftar = `<div class="absen-layar" role="dialog" aria-label="Absensi kelas ${esc(labelKelasIni)}">
        <form method="post" action="/absensi/simpan" id="formKelas" onsubmit="return konfirmasiSimpan()">
        <input type="hidden" name="sesiId" value="${sesiId}">
        <div class="absen-bar atas"><div class="judul">Kelas ${esc(labelKelasIni)} · ${esc(tanggal)}</div>${tautanTutup}${tombolSimpan}</div>
        <div class="absen-isi">
        ${tersimpan}
        ${lampau ? `<p class="muted">${sesiId
          ? 'Tanggal lampau: daftar ini roster sesi saat kejadian. Membuka halaman ini tidak menambah baris kehadiran baru; koreksi tetap bisa oleh guru piket bertugas tanggal itu atau admin.'
          : 'Tanggal lampau: kelas ini tidak punya sesi harian pada tanggal itu, jadi tidak ada roster yang ditampilkan. Membuka tanggal lampau tidak membuat sesi atau baris Belum Absen dari roster hari ini.'}</p>`
          : isHanyaLihat(u) && !sesiId
            ? '<p class="muted">Kelas ini belum punya sesi absensi pada tanggal itu (belum ada scan/absensi manual), jadi daftar muridnya belum tampil. Ringkasan semua kelas tetap bisa dilihat sesudah menutup halaman ini.</p>'
            : ''}
        ${hitungKelas ? `<p class="muted">${hitungKelas.belum} belum absen · ${hitungKelas.hadir + hitungKelas.terlambat} hadir · ${hitungKelas.sakit} sakit · ${hitungKelas.izin} izin · ${hitungKelas.alpa} alpa, dari ${hitungKelas.total} ${lampau ? 'murid tercatat di sesi tanggal itu' : 'murid aktif'}.</p>` : ''}
        <nav class="subnav" aria-label="Filter murid">${tautanFilter('semua', 'Semua murid', totalKelas)}${tautanFilter('belum', 'Belum absen', belumKelas)}${tautanFilter('tercatat', 'Sudah tercatat', totalKelas - belumKelas)}</nav>
        ${bolehKoreksi
          ? `<p class="muted">Anda guru piket bertugas tanggal ini (atau admin). Tandai <b>H</b> Hadir / <b>S</b> Sakit / <b>I</b> Izin / <b>A</b> Alpa per murid, lalu Simpan sekali untuk sekelas. Murid yang masih Belum Absen tampil terpilih <b>H</b> sebagai bawaan tampilan — <b>belum tersimpan</b> sampai Anda menekan Simpan; ubah dulu yang Sakit/Izin/Alpa. Hasil scan (QR) tampil apa adanya, Terlambat tetap Terlambat.</p>`
          : isHanyaLihat(u)
            ? `<p style="color:var(--warn)">${esc(PESAN_HANYA_LIHAT)}</p>`
            : '<p style="color:var(--warn)">Anda bukan guru piket bertugas tanggal ini — halaman ini lihat saja. Absensi manual dan status akhir hanya oleh guru piket bertugas atau admin. Memindai kartu tetap boleh dari menu Scan.</p>'}
        <div>${baris || '<p class="muted">Tidak ada murid pada filter ini.</p>'}</div>
        </div>
        <div class="absen-bar bawah">
        ${bolehKoreksi && tampil.length ? `<p id="ringkasanPilihan" class="ringkasan-simpan"><b>Akan disimpan (${tampil.length} murid tampil):</b> ${awal.hadir} Hadir · ${awal.terlambat} Terlambat · ${awal.sakit} Sakit · ${awal.izin} Izin · ${awal.alpa} Alpa${belumTampil ? ` — termasuk ${belumTampil} murid Belum Absen yang dinyatakan Hadir bila tidak diubah` : ''}.</p>` : '<span class="ringkasan-simpan"></span>'}
        <button type="button" class="btn ghost" onclick="window.print()">🖨 Print Rekap</button>${tautanTutup}${tombolSimpan}</div></form>
        <script>
        document.body.classList.add('absen-terbuka');
        var pilihanAwal={};
        document.querySelectorAll('#formKelas input[type=radio]:checked').forEach(function(r){pilihanAwal[r.name]=r.value;});
        function adaPerubahan(){var berubah=false;document.querySelectorAll('#formKelas input[type=radio]:checked').forEach(function(r){if(pilihanAwal[r.name]!==r.value)berubah=true;});return berubah;}
        function konfirmasiTutup(){return !adaPerubahan()||confirm('Perubahan tanda H/S/I/A belum disimpan.\\n\\nTutup tanpa menyimpan?');}
        function hitungPilihan(){var h={HADIR:0,TERLAMBAT:0,SAKIT:0,IZIN:0,ALPA:0,belumJadiHadir:0,total:0};
        document.querySelectorAll('#formKelas .murid-absen').forEach(function(baris){var r=baris.querySelector('input[type=radio]:checked');if(!r)return;h.total++;h[r.value]++;if(baris.dataset.belum==='1'&&r.value==='HADIR')h.belumJadiHadir++;});
        return h;}
        function segarkanRingkasan(){var el=document.getElementById('ringkasanPilihan');if(!el)return;var h=hitungPilihan();
        el.innerHTML='<b>Akan disimpan ('+h.total+' murid tampil):</b> '+h.HADIR+' Hadir · '+h.TERLAMBAT+' Terlambat · '+h.SAKIT+' Sakit · '+h.IZIN+' Izin · '+h.ALPA+' Alpa'+(h.belumJadiHadir?' — termasuk '+h.belumJadiHadir+' murid Belum Absen yang dinyatakan Hadir bila tidak diubah':'')+'.';}
        document.querySelectorAll('#formKelas input[type=radio]').forEach(function(r){r.addEventListener('change',segarkanRingkasan);});
        function konfirmasiSimpan(){var h=hitungPilihan();
        return confirm('Simpan absensi kelas ${esc(labelKelasIni)} tanggal ${esc(tanggal)}?\\n\\n'+h.HADIR+' Hadir, '+h.TERLAMBAT+' Terlambat, '+h.SAKIT+' Sakit, '+h.IZIN+' Izin, '+h.ALPA+' Alpa.'+(h.belumJadiHadir?'\\n\\n'+h.belumJadiHadir+' murid yang masih Belum Absen akan dinyatakan Hadir.':'')+'\\n\\nTekan OK untuk menyimpan.');}
        </script></div>`;
    } catch {
      daftar = '<p style="color:var(--bad)">Kelas tidak ditemukan.</p>';
    }
  }
  const opsiKelas = kelasList
    .map((k: any) => `<option value="${k.id}" ${k.id === kelasId ? 'selected' : ''}>${esc(labelKelas(k))}</option>`)
    .join('');
  // Kelas terbuka: layar absensi kelas saja (1.13.0) — form pilih
  // kelas dan ringkasan semua kelas tidak ikut dirender, guru
  // langsung mengabsen; Tutup kembali ke halaman ringkasan ini.
  const body = kelasTerbuka ? daftar : `<h1>Absensi Siswa</h1>
  <div class="card"><form method="get" action="/absensi"><div class="row">
  <div><label>Kelas</label><select name="kelasId">${opsiKelas}</select></div>
  <div><label>Tanggal</label><input type="date" name="tanggal" value="${esc(tanggal)}"></div>
  <div><label>Tampilkan</label><select name="filter">
    <option value="semua" ${filter === 'semua' ? 'selected' : ''}>Semua murid</option>
    <option value="belum" ${filter === 'belum' ? 'selected' : ''}>Belum absen saja</option>
    <option value="tercatat" ${filter === 'tercatat' ? 'selected' : ''}>Sudah tercatat</option>
  </select></div></div>
  <div style="margin-top:12px"><button class="btn" style="width:100%">Tampilkan</button></div></form>
  <p class="muted">Hari: ${esc(new Date(tanggal + 'T00:00:00').toLocaleDateString('id-ID', { weekday: 'long' }))}
  · Kehadiran harian per kelas. Absensi per jam pelajaran ada di GezyTeach.</p></div>
  ${ringkasanSekolah}
  <div class="card">${daftar || '<p class="muted">Pilih kelas dan tanggal, lalu tekan Tampilkan.</p>'}</div>`;
  return new Response(layout('Absensi Siswa', u, body), { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
});

app.post('/absensi/simpan', async ({ user, body, set }) => {
  const u = needLogin(user);
  const b = body as Record<string, string>;
  const sesiId = Number(b.sesiId);
  const sesi = await sesiDenganKelas(sesiId);
  if (!sesi) return new Response('Sesi tidak ditemukan', { status: 404 });
  if (sesi.status === 'TERKUNCI') return new Response('Sesi sudah terkunci', { status: 422 });
  const tanggalSesi = tanggalStr(sesi.tanggal);
  if (!(await isPiketOnDuty(u, tanggalSesi))) {
    return new Response('Hanya guru piket bertugas hari itu atau admin yang boleh koreksi manual', { status: 403 });
  }
  // Halaman kelas hanya menerima H/S/I/A (+ T untuk mempertahankan
  // Terlambat hasil scan yang tidak diubah). Default H murid
  // BELUM_ABSEN baru menjadi Hadir sungguhan di sini, saat Simpan.
  const items = Object.entries(b)
    .filter(([k]) => k.startsWith('st_'))
    .map(([k, v]) => ({ muridId: Number(k.slice(3)), status: v }))
    .filter((it) => (STATUS_HALAMAN_KELAS as readonly string[]).includes(it.status));
  const ringkasan = hitungStatusManual(items.map((it) => it.status));
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const berubah = await simpanKehadiranManual(conn, u, sesi, items, false);
    await conn.query(
      'INSERT INTO log_aktivitas (user_id, aksi, entitas, entitas_id, sebelum, sesudah) VALUES (?, ?, ?, ?, ?, ?)',
      [u.id, 'absensi_manual_kelas', 'sesi_absensi', sesiId, null,
        JSON.stringify({
          kelasId: Number(sesi.kelas_id), tanggal: tanggalSesi,
          hadir: ringkasan.hadir, terlambat: ringkasan.terlambat,
          sakit: ringkasan.sakit, izin: ringkasan.izin, alpa: ringkasan.alpa,
          total: ringkasan.total, berubah,
        })],
    );
    await conn.commit();
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
  set.headers.location = `/absensi?kelasId=${sesi.kelas_id}&tanggal=${tanggalSesi}&filter=semua&tersimpan=1`;
  set.status = 302;
  return '';
});

app.get('/rekap', async ({ user, query }) => {
  const u = needLogin(user);
  if (u.peran !== 'GURU' && u.peran !== 'ADMIN') {
    return new Response('Hanya guru atau admin', { status: 403 });
  }
  const kelas = await q<Row>('SELECT * FROM kelas ORDER BY nama, tahun_ajaran, semester');
  const kelasId = Number((query as any).kelasId || kelas[0]?.id || 0);
  const dari = tanggalValid((query as any).dari) ? (query as any).dari : todayStr().slice(0, 8) + '01';
  const sampai = tanggalValid((query as any).sampai) ? (query as any).sampai : todayStr();
  let isi = '';
  if (kelasId) {
    const rows = await rekapKelas(kelasId, dari, sampai);
    const tot = rows.reduce(
      (a: any, r: any) => ({
        hadir: a.hadir + Number(r.hadir), terlambat: a.terlambat + Number(r.terlambat),
        sakit: a.sakit + Number(r.sakit), izin: a.izin + Number(r.izin),
        alpa: a.alpa + Number(r.alpa), belum: a.belum + Number(r.belum),
        izinPulang: a.izinPulang + Number(r.izin_pulang),
      }),
      { hadir: 0, terlambat: 0, sakit: 0, izin: 0, alpa: 0, belum: 0, izinPulang: 0 },
    );
    isi = `<p class="muted">Jumlah kelas: ${tot.hadir} hadir · ${tot.terlambat} terlambat · ${tot.sakit} sakit · ${tot.izin} izin · ${tot.alpa} alpa · ${tot.belum} belum absen · ${tot.izinPulang} izin pulang.</p>
    <div class="tabel-gulir"><table><tr><th>Nama</th><th>Hadir</th><th>Terlambat</th><th>Sakit</th><th>Izin</th><th>Alpa</th><th>Belum</th><th>Izin pulang</th></tr>` +
      rows.map((r: any) => `<tr><td>${esc(r.nama)}<br><span class="muted">${esc(r.nis)}</span></td><td>${r.hadir}</td><td>${r.terlambat}</td><td>${r.sakit}</td><td>${r.izin}</td><td>${r.alpa}</td><td>${r.belum}</td><td>${r.izin_pulang}</td></tr>`).join('') +
      `</table></div><p><a class="btn ghost noprint" href="/api/rekap?kelasId=${kelasId}&dari=${dari}&sampai=${sampai}&format=csv">Unduh CSV</a>
      <button class="btn ghost noprint" onclick="window.print()">🖨 Print Rekap Kehadiran</button></p>`;
  }
  const body = `<h1>Rekap</h1><div class="card"><form method="get" action="/rekap"><div class="row">
  <div><label>Kelas</label><select name="kelasId">${kelas.map((k: any) => `<option value="${k.id}" ${k.id === kelasId ? 'selected' : ''}>${esc(labelKelas(k))}</option>`).join('')}</select></div>
  <div><label>Dari</label><input type="date" name="dari" value="${esc(dari)}"></div>
  <div><label>Sampai</label><input type="date" name="sampai" value="${esc(sampai)}"></div></div>
  <div style="margin-top:12px"><button class="btn" style="width:100%">Tampilkan</button></div></form></div>
  <div class="card"><p class="muted">Kehadiran harian per murid dari baris kehadiran sesi kelas itu — rekap kelas lama tetap menampilkan roster saat kejadian walau murid sudah pindah kelas. Belum absen ditampilkan terpisah, tidak dijumlahkan ke Alpa. Rekap per mata pelajaran ada di GezyTeach.</p>${isi}</div>`;
  return new Response(layout('Rekap', u, body), { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
});

app.get('/kartu', async ({ user, query }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN' && u.peran !== 'GURU') return new Response('Hanya admin atau guru', { status: 403 });
  const kelas = await q<Row>('SELECT * FROM kelas ORDER BY nama, tahun_ajaran, semester');
  const kelasId = Number((query as any).kelasId || kelas[0]?.id || 0);
  let isi = '';
  if (kelasId) {
    const rows = await q<Row>(
      `SELECT m.*, k.status AS kartu_status FROM murid m LEFT JOIN kartu_qr k ON k.murid_id = m.id AND k.status = 'AKTIF' WHERE m.kelas_id = ? ORDER BY m.nama`,
      [kelasId],
    );
    // Guru hanya-lihat melihat status kartu saja (1.17.5):
    // terbitkan/cabut/cetak kartu bukan wewenangnya.
    const hanyaLihat = isHanyaLihat(u);
    isi = (hanyaLihat ? `<p class="muted">${esc(PESAN_HANYA_LIHAT)}</p>` : '')
      + `<table><tr><th>Murid</th><th>Kartu</th>${hanyaLihat ? '' : '<th>Aksi</th>'}</tr>` + rows.map((r: any) => `<tr><td>${esc(r.nama)}<br><span class="muted">${esc(r.nis)}</span></td>
    <td>${r.kartu_status ? '<span class="pill ok">AKTIF</span>' : '<span class="pill">Belum diterbitkan</span>'}</td>
    ${hanyaLihat ? '' : `<td><form method="post" action="/kartu/terbitkan" style="display:inline"><input type="hidden" name="muridId" value="${r.id}"><button class="btn ghost" style="min-height:36px;padding:6px 12px">Terbitkan</button></form>
    <form method="post" action="/kartu/cabut" style="display:inline"><input type="hidden" name="muridId" value="${r.id}"><button class="btn danger" style="min-height:36px;padding:6px 12px">Cabut</button></form></td>`}</tr>`).join('') +
    `</table>${hanyaLihat ? '' : `<p><a class="btn" href="/kartu/cetak?kelasId=${kelasId}">Cetak Kartu Kelas Ini (PDF)</a></p>`}`;
  }
  const body = `<h1>Kartu QR</h1><div class="card"><form method="get" action="/kartu"><label>Kelas</label>
  <select name="kelasId" onchange="this.form.submit()">${kelas.map((k: any) => `<option value="${k.id}" ${k.id === kelasId ? 'selected' : ''}>${esc(labelKelas(k))}</option>`).join('')}</select></form></div>
  <div class="card">${isi}</div>`;
  return new Response(layout('Kartu QR', u, body), { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
});

async function terbitkanKartu(u: User, muridId: number) {
  const token = newQrToken();
  await q("UPDATE kartu_qr SET status = 'DICABUT', dicabut_pada = NOW() WHERE murid_id = ? AND status = 'AKTIF'", [muridId]);
  await q('INSERT INTO kartu_qr (murid_id, token_hash, status, diterbitkan_oleh) VALUES (?, ?, ?, ?)', [muridId, tokenHash(token), 'AKTIF', u.id]);
  await logAktivitas(u.id, 'terbitkan_kartu', 'murid', muridId);
  return token;
}

// Kartu QR adalah dokumen cetak: nama di kartu tetap pengaturan
// lokal nama_sekolah, BUKAN nama pusat tampilan (1.10.0).
function kartuHtml(namaSekolah: string, murid: Row, kelasNama: string, qr: string): string {
  return `<div class="kartu"><b>${esc(namaSekolah)}</b><br><b>${esc(murid.nama)}</b><br>NIS ${esc(murid.nis)} · Kelas ${esc(kelasNama)}<br><img src="${qr}" alt="QR ${esc(murid.nama)}"></div>`;
}

app.post('/kartu/terbitkan', async ({ user, body }) => {
  const u = needLogin(user);
  const muridId = Number((body as any).muridId);
  const murid = await q1<Row>('SELECT m.*, k.nama AS kelas_nama FROM murid m JOIN kelas k ON k.id = m.kelas_id WHERE m.id = ?', [muridId]);
  if (!murid) return new Response('Murid tidak ditemukan', { status: 404 });
  const token = await terbitkanKartu(u, muridId);
  const qr = await qrDataUrl(token);
  const namaSekolah = await getSetting('nama_sekolah', 'SMPN 1 Punggur');
  const bodyHtml = `<h1 class="noprint">Kartu diterbitkan — cetak sekarang</h1>
  <p class="muted noprint">Token mentah hanya ditampilkan sekali di halaman ini. Cetak atau simpan sebagai PDF sekarang; bila halaman ini ditutup, kartu harus diterbitkan ulang.</p>
  ${kartuHtml(namaSekolah, murid, murid.kelas_nama, qr)}
  <p class="noprint"><button class="btn" onclick="window.print()">Cetak kartu ini</button> <a class="btn ghost" href="/kartu">Kembali ke Kartu QR</a></p>`;
  return new Response(layout('Kartu diterbitkan', u, bodyHtml), { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
});

app.post('/kartu/cetak-kelas', async ({ user, body }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN' && u.peran !== 'GURU') return new Response('Hanya admin atau guru', { status: 403 });
  const kelasId = Number((body as any).kelasId);
  const kelas = await q1<Row>('SELECT * FROM kelas WHERE id = ?', [kelasId]);
  const murid = await q<Row>('SELECT * FROM murid WHERE kelas_id = ? AND aktif = 1 ORDER BY nama', [kelasId]);
  const namaSekolah = await getSetting('nama_sekolah', 'SMPN 1 Punggur');
  const cards: string[] = [];
  for (const m of murid) {
    const token = await terbitkanKartu(u, m.id);
    cards.push(kartuHtml(namaSekolah, m, kelas?.nama || '', await qrDataUrl(token)));
  }
  const bodyHtml = `<h1 class="noprint">Cetak Kartu — ${esc(kelas?.nama || '')} (angkatan baru, token lama dicabut)</h1>
  <p class="muted noprint">Token mentah hanya tampil sekali di halaman ini. Cetak atau simpan sebagai PDF sekarang.</p>
  ${cards.join('')}<p class="noprint"><button class="btn" onclick="window.print()">Cetak semua kartu</button></p>`;
  return new Response(layout('Cetak Kartu', u, bodyHtml), { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
});

app.post('/kartu/cabut', async ({ user, body, set }) => {
  const u = needLogin(user);
  await q("UPDATE kartu_qr SET status = 'DICABUT', dicabut_pada = NOW() WHERE murid_id = ? AND status = 'AKTIF'", [Number((body as any).muridId)]);
  set.headers.location = '/kartu';
  set.status = 302;
  return '';
});

app.get('/kartu/cetak', async ({ user, query }) => {
  const u = needLogin(user);
  const kelasId = Number((query as any).kelasId || 0);
  const kelas = await q1<Row>('SELECT * FROM kelas WHERE id = ?', [kelasId]);
  const murid = await q<Row>(
    `SELECT m.*, k.status AS kartu_status FROM murid m LEFT JOIN kartu_qr k ON k.murid_id = m.id AND k.status = 'AKTIF' WHERE m.kelas_id = ? ORDER BY m.nama`,
    [kelasId],
  );
  const body = `<h1>Cetak Kartu — ${esc(kelas?.nama || '')}</h1>
  <p class="muted">Token mentah hanya tampil sekali saat kartu diterbitkan, jadi cetak ulang kelas berarti menerbitkan angkatan kartu baru dan mencabut token lama kelas itu sekaligus.</p>
  <form method="post" action="/kartu/cetak-kelas"><input type="hidden" name="kelasId" value="${kelasId}">
  <button class="btn">Terbitkan &amp; Cetak Ulang Kartu Kelas Ini</button></form>
  <table><tr><th>Murid</th><th>Kartu</th></tr>${murid.map((m: any) => `<tr><td>${esc(m.nama)}</td><td>${m.kartu_status || 'Belum diterbitkan'}</td></tr>`).join('')}</table>`;
  return new Response(layout('Cetak Kartu', u, body), { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
});


// ---------- Izin Meninggalkan Sekolah / izin pulang awal (1.6.0) ----------
// Tugas guru piket: murid yang sudah belajar lalu harus meninggalkan
// sekolah (sakit ke RS, dijemput ortu kepentingan keluarga mendadak)
// dicatat guru piket, diketahui wali kelas. Murid TETAP Hadir hari
// itu; izin pulang bukan status Sakit/Izin absensi harian. Izin sah
// dicatat piket walau wali belum mengonfirmasi "sudah mengetahui" —
// kasus darurat tidak boleh menunggu.

// Kelas izin = snapshot kelas_id saat izin dicatat (1.17.0,
// migrasi 011); COALESCE ke kelas murid kini hanya cadangan baris
// lama yang snapshotnya hilang. kelas_id efektif menimpa ip.*.
const PILIH_IZIN = `ip.*, m.nama AS murid_nama, m.nis,
  COALESCE(ip.kelas_id, m.kelas_id) AS kelas_id,
  k.nama AS kelas_nama, k.tahun_ajaran, k.semester,
  k.wali_kelas_id AS kelas_wali_id,
  w.nama AS wali_nama, p.nama AS piket_nama,
  dk.nama AS diketahui_nama, bt.nama AS dibatalkan_nama`;
const GABUNG_IZIN = `FROM izin_pulang ip
  JOIN murid m ON m.id = ip.murid_id
  JOIN kelas k ON k.id = COALESCE(ip.kelas_id, m.kelas_id)
  LEFT JOIN users w ON w.id = ip.wali_kelas_id
  LEFT JOIN users p ON p.id = ip.disetujui_oleh
  LEFT JOIN users dk ON dk.id = ip.wali_diketahui_oleh
  LEFT JOIN users bt ON bt.id = ip.dibatalkan_oleh`;

async function ambilIzin(id: number) {
  return q1<Row>(`SELECT ${PILIH_IZIN} ${GABUNG_IZIN} WHERE ip.id = ?`, [id]);
}

function halamanPesanIzin(u: User, judul: string, pesan: string, status = 422) {
  const body = `<div class="card"><h1>${esc(judul)}</h1><p>${esc(pesan)}</p>
  <p style="margin-top:14px"><a class="btn" href="/izin-pulang">Kembali ke Izin Pulang</a></p></div>`;
  return new Response(layout(judul, u, body), {
    status, headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });
}

/** Status absensi harian murid pada tanggal itu (null = belum ada baris/sesi). */
async function statusAbsensiMurid(muridId: number, kelasId: number, tanggal: string) {
  const row = await q1<Row>(
    `SELECT kh.status FROM sesi_absensi s
     JOIN kehadiran kh ON kh.sesi_id = s.id AND kh.murid_id = ?
     WHERE s.kelas_harian_id = ? AND s.tanggal = ?`,
    [muridId, kelasId, tanggal],
  );
  return row?.status ? String(row.status) : null;
}

interface HasilSimpanIzin {
  izinId: number;
  pesan: string;
}

/**
 * Simpan izin (buat/edit) beserta akibatnya ke absensi harian.
 * Mengembalikan { bentrok: status } bila status absensi Sakit/Izin/
 * Alpa dan piket belum mengonfirmasi sudah memeriksa — tidak ada
 * yang ditulis dalam keadaan itu.
 */
async function simpanIzinPulang(
  u: User,
  form: FormIzin,
  izinLama: Row | null,
  konfirmasiBentrok: boolean,
): Promise<HasilSimpanIzin | { bentrok: string }> {
  const murid = await q1<Row>(
    `SELECT m.*, k.nama AS kelas_nama, k.tahun_ajaran, k.semester,
            k.wali_kelas_id, w.nama AS wali_nama
     FROM murid m JOIN kelas k ON k.id = m.kelas_id
     LEFT JOIN users w ON w.id = k.wali_kelas_id WHERE m.id = ?`,
    [form.muridId],
  );
  if (!murid) throw new Error('MURID_TIDAK_DITEMUKAN');
  const ganda = await q1<Row>(
    `SELECT id FROM izin_pulang WHERE murid_id = ? AND tanggal = ? AND status = 'AKTIF'
     ${izinLama ? 'AND id <> ?' : ''}`,
    izinLama ? [form.muridId, form.tanggal, izinLama.id] : [form.muridId, form.tanggal],
  );
  if (ganda) throw new Error('IZIN_GANDA');
  // Snapshot kelas saat kejadian (1.17.0): izin baru memakai kelas
  // murid sekarang; edit izin lama mempertahankan kelas + wali
  // saat izin itu dicatat, walau murid sudah pindah kelas. Status
  // absensi dan sesi jadi-Hadir mengikuti kelas snapshot itu.
  const kelasSnapshotId = izinLama?.kelas_id
    ? Number(izinLama.kelas_id)
    : Number(murid.kelas_id);
  const labelKelasIzin = izinLama?.kelas_id
    ? labelKelas({
      nama: izinLama.kelas_nama,
      tahun_ajaran: izinLama.tahun_ajaran, semester: izinLama.semester,
    })
    : labelKelas({
      nama: murid.kelas_nama,
      tahun_ajaran: murid.tahun_ajaran, semester: murid.semester,
    });
  const statusDb = await statusAbsensiMurid(form.muridId, kelasSnapshotId, form.tanggal);
  const efek = efekAbsensiIzin(statusDb);
  if (efek === 'bentrok' && !konfirmasiBentrok) return { bentrok: statusDb! };

  const waliId = izinLama
    ? (izinLama.wali_kelas_id ? Number(izinLama.wali_kelas_id) : null)
    : (murid.wali_kelas_id ? Number(murid.wali_kelas_id) : null);
  const waliNama = izinLama ? izinLama.wali_nama : murid.wali_nama;
  const sudahDiketahui = !!(izinLama?.wali_diketahui_at);
  const tandaiDiketahui = form.waliDiketahui && waliId && !sudahDiketahui;
  let izinId: number;
  if (izinLama) {
    izinId = Number(izinLama.id);
    await q(
      `UPDATE izin_pulang SET tanggal = ?, jam_keluar = ?, kategori = ?, alasan = ?,
         tujuan = ?, penjemput_nama = ?, penjemput_hubungan = ?,
         kelas_id = ?, wali_kelas_id = ?
         ${tandaiDiketahui ? ', wali_diketahui_oleh = ?, wali_diketahui_at = NOW()' : ''}
       WHERE id = ?`,
      [
        form.tanggal, form.jamKeluar, form.kategori, form.alasan, form.tujuan,
        form.penjemputNama, form.penjemputHubungan, kelasSnapshotId, waliId,
        ...(tandaiDiketahui ? [waliId] : []), izinId,
      ],
    );
  } else {
    const r: any = await q(
      `INSERT INTO izin_pulang
         (murid_id, kelas_id, tanggal, jam_keluar, kategori, alasan, tujuan,
          penjemput_nama, penjemput_hubungan, disetujui_oleh, wali_kelas_id,
          wali_diketahui_oleh, wali_diketahui_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${tandaiDiketahui ? 'NOW()' : 'NULL'})`,
      [
        form.muridId, kelasSnapshotId, form.tanggal, form.jamKeluar, form.kategori,
        form.alasan, form.tujuan, form.penjemputNama, form.penjemputHubungan,
        u.id, waliId, tandaiDiketahui ? waliId : null,
      ],
    );
    izinId = Number(r.insertId);
  }

  const catatan: string[] = [];
  if (efek === 'jadi_hadir') {
    // Murid terbukti ada di sekolah: catat Hadir (manual piket),
    // dengan peringatan yang ditampilkan ke piket sesudah simpan.
    const { sesiId } = await openDailySession(u, kelasSnapshotId, form.tanggal);
    await q(
      `UPDATE kehadiran SET status = 'HADIR', sumber = 'MANUAL', dicatat_oleh = ?,
         keterangan = ? WHERE sesi_id = ? AND murid_id = ? AND status = 'BELUM_ABSEN'`,
      [u.id, catatanIzinPulang(form.jamKeluar, form.kategori), sesiId, form.muridId],
    );
    catatan.push(
      `Perhatian: ${murid.nama} masih Belum Absen hari itu, jadi sekarang dicatat Hadir (manual piket) karena terbukti ada di sekolah.`,
    );
  } else if (efek === 'bentrok') {
    catatan.push(
      `Status absensi ${murid.nama} hari itu tetap ${statusDb} (tidak ditimpa) sesuai pemeriksaan Anda.`,
    );
  }
  if (!form.penjemputNama) {
    catatan.push('Peringatan: penjemput kosong — murid berangkat sendiri. Pastikan itu memang disetujui.');
  }
  if (!waliId) {
    catatan.push(`Kelas ${labelKelasIzin} belum punya wali kelas, jadi belum ada yang menandai "diketahui wali".`);
  } else if (!sudahDiketahui && !tandaiDiketahui) {
    catatan.push(`Wali kelas (${waliNama}) belum menandai sudah mengetahui; izin tetap sah tercatat.`);
  }
  await logAktivitas(
    u.id, izinLama ? 'edit_izin_pulang' : 'buat_izin_pulang', 'izin_pulang', izinId,
    izinLama ? { tanggal: tanggalStr(izinLama.tanggal), jam_keluar: String(izinLama.jam_keluar).slice(0, 5), kategori: izinLama.kategori } : null,
    {
      muridId: form.muridId, kelasId: kelasSnapshotId, tanggal: form.tanggal, jamKeluar: form.jamKeluar,
      kategori: form.kategori, efekAbsensi: efek, statusAbsensi: statusDb,
      waliDiketahui: sudahDiketahui || tandaiDiketahui,
    },
  );
  return {
    izinId,
    pesan: `Izin pulang ${murid.nama} (${murid.nis}, kelas ${labelKelasIzin}) jam ${form.jamKeluar} tercatat. ${catatan.join(' ')}`.trim(),
  };
}

/** Halaman konfirmasi bentrok: status S/I/A, piket memeriksa dulu. */
function halamanBentrokIzin(
  u: User,
  b: Record<string, string>,
  statusDb: string,
  aksi: string,
  muridNama: string,
) {
  const tersembunyi = Object.entries(b)
    .filter(([k]) => k !== 'konfirmasi_bentrok')
    .map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`)
    .join('');
  const body = `<div class="card"><h1>Periksa dulu — status absensi bentrok</h1>
  <p><span class="pill warn">Bentrok</span> Status absensi <b>${esc(muridNama)}</b> tanggal
  ${esc(b.tanggal || '')} adalah <b>${esc(statusDb)}</b>, tetapi izin pulang berarti murid
  ada di sekolah lalu meninggalkan sekolah. Periksa dulu mana yang benar
  (mungkin status absensinya yang perlu dikoreksi di Absensi Siswa).</p>
  <p class="muted">Bila izin ini tetap dicatat, status absensi <b>tidak ditimpa</b> —
  tetap ${esc(statusDb)}. Izin pulang yang tercatat akan tampil sebagai catatan hari itu.</p>
  <form method="post" action="${esc(aksi)}">${tersembunyi}
  <label class="check"><input type="checkbox" name="konfirmasi_bentrok" value="1" required>
  <span>Saya sudah memeriksa dan izin pulang ini tetap dicatat; status absensi ${esc(statusDb)} tidak diubah.</span></label>
  <div class="row" style="margin-top:12px"><button class="btn">Tetap Catat Izin</button>
  <a class="btn ghost" href="/izin-pulang">Batal, kembali</a></div></form></div>`;
  return new Response(layout('Izin Pulang', u, body), {
    status: 422, headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });
}

function barisIzinHtml(u: User, r: Row, kembali: string, waHtml = ''): string {
  const batal = r.status === 'DIBATALKAN';
  const diketahui = r.wali_diketahui_at
    ? `<span class="pill ok">Diketahui wali</span> <span class="muted">${esc(r.diketahui_nama || r.wali_nama || '')}</span>`
    : r.wali_kelas_id
      ? `<span class="pill warn">Belum diketahui wali</span> <span class="muted">${esc(r.wali_nama || '')}</span>`
      : '<span class="pill">Kelas belum ada wali</span>';
  const bolehDiketahui = !batal && !r.wali_diketahui_at && r.wali_kelas_id &&
    !isHanyaLihat(u) &&
    (u.peran === 'ADMIN' || Number(r.wali_kelas_id) === u.id);
  const tombolDiketahui = bolehDiketahui
    ? `<form method="post" action="/izin-pulang/${r.id}/diketahui" style="display:inline">
       <input type="hidden" name="kembali" value="${esc(kembali)}">
       <button class="btn ok" style="min-height:36px;padding:6px 12px">Sudah mengetahui</button></form>`
    : '';
  // Guru hanya-lihat: cetak surat saja, tanpa Edit/Batalkan (1.17.5).
  const aksi = batal ? '' : isHanyaLihat(u) ? `
    <a class="btn ghost" style="min-height:36px;padding:6px 12px" href="/izin-pulang/${r.id}/cetak">Cetak surat</a>` : `
    <a class="btn ghost" style="min-height:36px;padding:6px 12px" href="/izin-pulang/${r.id}/cetak">Cetak surat</a>
    <a class="btn ghost" style="min-height:36px;padding:6px 12px" href="/izin-pulang/${r.id}/edit">Edit</a>
    <details style="display:inline-block;vertical-align:top"><summary class="btn danger" style="min-height:36px;padding:6px 12px">Batalkan</summary>
    <form method="post" action="/izin-pulang/${r.id}/batal" style="margin-top:8px;min-width:260px">
    <label>Alasan pembatalan (wajib)</label>
    <input name="alasan_batal" required placeholder="mis. murid tidak jadi pulang">
    <button class="btn danger" style="margin-top:8px">Batalkan izin ini</button></form></details>`;
  return `<div class="murid-absen"><div class="identitas">
  <b>${esc(r.murid_nama)}</b> ${batal ? '<span class="pill bad">Dibatalkan</span>' : ''}
  <span class="pill">${esc(LABEL_KATEGORI[r.kategori as keyof typeof LABEL_KATEGORI] || r.kategori)}</span><br>
  <span class="muted">${esc(r.nis)} · Kelas ${esc(labelKelas({ nama: r.kelas_nama, tahun_ajaran: r.tahun_ajaran, semester: r.semester }))} · ${esc(tanggalStr(r.tanggal))}
  jam ${esc(String(r.jam_keluar).slice(0, 5))}${r.tujuan ? ' · tujuan ' + esc(r.tujuan) : ''}</span><br>
  ${esc(r.alasan)}<br>
  <span class="muted">Penjemput: ${r.penjemput_nama
    ? `${esc(r.penjemput_nama)}${r.penjemput_hubungan ? ' (' + esc(r.penjemput_hubungan) + ')' : ''}`
    : '<b>tidak ada — berangkat sendiri</b>'}
  · Dicatat guru piket: ${esc(r.piket_nama || '—')}</span><br>
  ${diketahui}
  ${batal ? `<br><span class="muted">Dibatalkan oleh ${esc(r.dibatalkan_nama || '—')}: ${esc(r.alasan_batal || '')}</span>` : ''}
  ${waHtml}
  </div><div class="row" style="flex:none">${tombolDiketahui}${aksi}</div></div>`;
}

/**
 * Blok WA kabari ortu per izin (1.7.0), hanya untuk yang berwenang
 * menghubungi murid itu: admin, guru piket bertugas tanggal izin,
 * atau wali kelasnya. Izin dibatalkan tidak diberi tombol.
 */
async function waIzinPerIzin(u: User, daftarIzin: Row[]): Promise<Map<number, string>> {
  const hasil = new Map<number, string>();
  // Guru hanya-lihat tidak menghubungi WA (1.17.5): tanpa tombol.
  if (isHanyaLihat(u)) return hasil;
  const aktif = daftarIzin.filter((r: any) => r.status !== 'DIBATALKAN');
  if (!aktif.length) return hasil;
  const kontak = await kontakOrtuPerMurid([...new Set(aktif.map((r: any) => Number(r.murid_id)))]);
  const logs = await q<Row>(
    `SELECT l.*, us.nama AS oleh_nama FROM wa_hubungi_log l
     JOIN users us ON us.id = l.oleh_user_id
     WHERE l.izin_pulang_id IN (${aktif.map(() => '?').join(',')})
     ORDER BY l.created_at, l.id`,
    aktif.map((r: any) => Number(r.id)),
  );
  const logsPerIzin = new Map<number, Row[]>();
  for (const l of logs) {
    const daftar = logsPerIzin.get(Number(l.izin_pulang_id)) ?? [];
    daftar.push(l);
    logsPerIzin.set(Number(l.izin_pulang_id), daftar);
  }
  for (const r of aktif) {
    const boleh = u.peran === 'ADMIN' ||
      (r.wali_kelas_id && Number(r.wali_kelas_id) === u.id) ||
      (await isPiketOnDuty(u, tanggalStr(r.tanggal)));
    if (!boleh) continue;
    hasil.set(Number(r.id),
      `<br><span class="muted">Kabari orang tua:</span>` +
      sudahDihubungiHtml(logsPerIzin.get(Number(r.id)) ?? []) +
      tombolWaHtml({
        muridId: Number(r.murid_id), jenis: 'IZIN_PULANG',
        ortu: kontak.get(Number(r.murid_id)) ?? [],
        tampilkanMurid: false, izinId: Number(r.id),
      }));
  }
  return hasil;
}

app.get('/izin-pulang', async ({ user, query }) => {
  const u = needLogin(user);
  if (u.peran !== 'GURU' && u.peran !== 'ADMIN') {
    return new Response('Hanya guru atau admin', { status: 403 });
  }
  const tanggal = tanggalValid((query as any).tanggal) ? (query as any).tanggal : todayStr();
  const kelasId = Number((query as any).kelasId || 0);
  const kelasForm = Number((query as any).kelasForm || 0);
  const cari = String((query as any).cari || '').trim();
  const pesan = String((query as any).pesan || '');
  const kelasList = await q<Row>(
    `SELECT k.*, w.nama AS wali_nama FROM kelas k
     LEFT JOIN users w ON w.id = k.wali_kelas_id ORDER BY k.nama, k.tahun_ajaran, k.semester`,
  );
  const piketHariIni = await isPiketOnDuty(u, tanggal);

  // Pilihan murid form: dari kelas yang dipilih, atau hasil cari
  // nama/NIS lintas kelas. Label memuat NIS + kelas + status absensi
  // tanggal form supaya tidak salah orang dan bentrok terlihat awal.
  let opsiMurid = '<option value="">— pilih kelas atau cari murid dulu —</option>';
  let waliForm = '';
  if (cari || kelasForm) {
    const muridList = await q<Row>(
      `SELECT m.id, m.nama, m.nis, k.nama AS kelas_nama, k.tahun_ajaran, k.semester, w.nama AS wali_nama,
              kh.status AS status_hari_ini
       FROM murid m JOIN kelas k ON k.id = m.kelas_id
       LEFT JOIN users w ON w.id = k.wali_kelas_id
       LEFT JOIN sesi_absensi s ON s.kelas_harian_id = m.kelas_id AND s.tanggal = ?
       LEFT JOIN kehadiran kh ON kh.sesi_id = s.id AND kh.murid_id = m.id
       WHERE m.aktif = 1
       ${cari ? 'AND (m.nama LIKE ? OR m.nis LIKE ?)' : 'AND m.kelas_id = ?'}
       ORDER BY k.nama, k.tahun_ajaran, k.semester, m.nama LIMIT 60`,
      cari ? [tanggal, `%${cari}%`, `%${cari}%`] : [tanggal, kelasForm],
    );
    opsiMurid = muridList.map((m: any) =>
      `<option value="${m.id}">${esc(m.nama)} — NIS ${esc(m.nis)} · Kelas ${esc(labelKelas({ nama: m.kelas_nama, tahun_ajaran: m.tahun_ajaran, semester: m.semester }))} · status: ${esc(m.status_hari_ini || 'BELUM_ABSEN')}${m.wali_nama ? ' · wali: ' + esc(m.wali_nama) : ''}</option>`,
    ).join('') || '<option value="">Tidak ada murid yang cocok</option>';
    if (kelasForm && !cari) {
      const k = kelasList.find((x: any) => Number(x.id) === kelasForm);
      waliForm = k
        ? `<p class="muted">Wali kelas ${esc(labelKelas(k))}: <b>${esc(k.wali_nama || 'belum ada')}</b> — tampil otomatis, tidak perlu dipilih.</p>`
        : '';
    }
  }
  const sekarang = wibDariDate(new Date());
  const formBuat = `<div class="card"><h2>Buat izin pulang</h2>
  ${piketHariIni
    ? `<p class="muted">Anda guru piket bertugas tanggal ${esc(tanggal)} (atau admin). Izin tetap sah dicatat walau wali kelas belum mengonfirmasi — kasus darurat tidak menunggu.</p>`
    : `<p style="color:var(--warn)">Anda bukan guru piket bertugas tanggal ${esc(tanggal)} — menyimpan izin tanggal itu akan ditolak. Yang mencatat adalah guru piket bertugas atau admin.</p>`}
  <form method="get" action="/izin-pulang"><div class="row">
  <div><label>Pilih kelas murid</label><select name="kelasForm" onchange="this.form.submit()">
    <option value="">— pilih kelas —</option>
    ${kelasList.map((k: any) => `<option value="${k.id}" ${Number(k.id) === kelasForm ? 'selected' : ''}>${esc(labelKelas(k))}</option>`).join('')}
  </select></div>
  <div><label>atau cari nama / NIS</label><input name="cari" value="${esc(cari)}" placeholder="ketik nama atau NIS"></div>
  <input type="hidden" name="tanggal" value="${esc(tanggal)}">
  </div><div style="margin-top:10px"><button class="btn ghost">Cari murid</button></div></form>
  <form method="post" action="/izin-pulang">
  <label>Murid (periksa nama, NIS, dan kelasnya)</label>
  <select name="muridId" required>${opsiMurid}</select>
  ${waliForm}
  <div class="row">
  <div><label>Tanggal</label><input type="date" name="tanggal" value="${esc(tanggal)}" required></div>
  <div><label>Jam keluar</label><input type="time" name="jam_keluar" value="${esc(sekarang.jam.slice(0, 5))}" required></div>
  <div><label>Kategori</label><select name="kategori" required>
    ${KATEGORI_IZIN.map((k) => `<option value="${k}">${LABEL_KATEGORI[k]}</option>`).join('')}
  </select></div></div>
  <label>Alasan rinci</label>
  <input name="alasan" required placeholder="mis. sakit perut, harus diperiksa di RS">
  <div class="row">
  <div><label>Tujuan</label><input name="tujuan" placeholder="mis. RS / rumah"></div>
  <div><label>Dijemput oleh (nama)</label><input name="penjemput_nama" placeholder="kosongkan bila berangkat sendiri"></div>
  <div><label>Hubungan dengan murid</label><input name="penjemput_hubungan" placeholder="mis. Ibu / Ayah / Wali"></div>
  </div>
  <p class="muted">Penjemput boleh kosong bila murid berangkat sendiri — akan ada peringatan saat disimpan.
  Murid yang izin pulang tetap <b>Hadir</b> hari itu. Bila statusnya masih Belum Absen, ia dicatat
  Hadir dengan peringatan; bila Sakit/Izin/Alpa, Anda diminta memeriksa dulu.</p>
  <label class="check"><input type="checkbox" name="wali_diketahui" value="1">
  <span>Wali kelas sudah diberi tahu (diketahui wali kelas)</span></label>
  <div style="margin-top:12px"><button class="btn" style="width:100%">Catat Izin Pulang</button></div>
  </form></div>`;

  // Izin murid kelas yang diwalikan pengguna ini, belum diketahui.
  const belumDiketahui = u.peran === 'GURU'
    ? await q<Row>(
      `SELECT ${PILIH_IZIN} ${GABUNG_IZIN}
       WHERE ip.wali_kelas_id = ? AND ip.wali_diketahui_at IS NULL AND ip.status = 'AKTIF'
       ORDER BY ip.tanggal DESC, ip.jam_keluar DESC LIMIT 50`,
      [u.id],
    )
    : [];
  const waBelumDiketahui = await waIzinPerIzin(u, belumDiketahui);
  const kartuWali = belumDiketahui.length
    ? `<div class="card"><h2>Izin murid kelas Anda — belum Anda ketahui (${belumDiketahui.length})</h2>
      ${belumDiketahui.map((r: any) => barisIzinHtml(u, r, '/izin-pulang', waBelumDiketahui.get(Number(r.id)) ?? '')).join('')}</div>`
    : '';

  const daftar = await q<Row>(
    `SELECT ${PILIH_IZIN} ${GABUNG_IZIN}
     WHERE ip.tanggal = ? ${kelasId ? 'AND COALESCE(ip.kelas_id, m.kelas_id) = ?' : ''}
     ORDER BY ip.jam_keluar, m.nama`,
    kelasId ? [tanggal, kelasId] : [tanggal],
  );
  const waDaftar = await waIzinPerIzin(u, daftar);
  const body = `<h1>Izin Pulang</h1>
  <p class="muted">Izin Meninggalkan Sekolah: murid yang sudah belajar lalu harus pulang lebih awal,
  dicatat guru piket dan diketahui wali kelas.</p>
  ${pesan ? `<div class="card"><p style="color:var(--ok)">${esc(pesan)}</p></div>` : ''}
  ${kartuWali}
  ${isHanyaLihat(u)
    ? `<div class="card"><p class="muted">${esc(PESAN_HANYA_LIHAT)}</p></div>`
    : formBuat}
  <div class="card"><h2>Daftar izin ${esc(tanggalIndonesia(tanggal))}</h2>
  <form method="get" action="/izin-pulang"><div class="row">
  <div><label>Tanggal</label><input type="date" name="tanggal" value="${esc(tanggal)}"></div>
  <div><label>Kelas</label><select name="kelasId"><option value="">Semua kelas</option>
  ${kelasList.map((k: any) => `<option value="${k.id}" ${Number(k.id) === kelasId ? 'selected' : ''}>${esc(labelKelas(k))}</option>`).join('')}
  </select></div></div>
  <div style="margin-top:10px"><button class="btn ghost">Tampilkan riwayat</button></div></form>
  ${daftar.map((r: any) => barisIzinHtml(u, r, `/izin-pulang?tanggal=${tanggal}`, waDaftar.get(Number(r.id)) ?? '')).join('') ||
    '<p class="muted">Tidak ada izin pulang pada tanggal/kelas ini.</p>'}
  </div>`;
  return new Response(layout('Izin Pulang', u, body), {
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });
});

app.post('/izin-pulang', async ({ user, body, set }) => {
  const u = needLogin(user);
  if (u.peran !== 'GURU' && u.peran !== 'ADMIN') {
    return new Response('Hanya guru atau admin', { status: 403 });
  }
  const b = body as Record<string, string>;
  const hasil = validasiFormIzin(b);
  if (!hasil.ok) return halamanPesanIzin(u, 'Izin Pulang', hasil.galat);
  if (!(await isPiketOnDuty(u, hasil.form.tanggal))) {
    return halamanPesanIzin(
      u, 'Izin Pulang',
      `Hanya guru piket bertugas tanggal ${hasil.form.tanggal} atau admin yang boleh mencatat izin pulang.`,
      403,
    );
  }
  try {
    const simpan = await simpanIzinPulang(u, hasil.form, null, b.konfirmasi_bentrok === '1');
    if ('bentrok' in simpan) {
      const murid = await q1<Row>('SELECT nama FROM murid WHERE id = ?', [hasil.form.muridId]);
      return halamanBentrokIzin(u, b, simpan.bentrok, '/izin-pulang', murid?.nama || '');
    }
    set.headers.location = `/izin-pulang?tanggal=${hasil.form.tanggal}&pesan=${encodeURIComponent(simpan.pesan)}`;
    set.status = 302;
    return '';
  } catch (e: any) {
    if (e?.message === 'MURID_TIDAK_DITEMUKAN') return halamanPesanIzin(u, 'Izin Pulang', 'Murid tidak ditemukan.', 404);
    if (e?.message === 'IZIN_GANDA') {
      return halamanPesanIzin(u, 'Izin Pulang', 'Murid itu sudah punya izin pulang aktif pada tanggal tersebut. Edit izin yang sudah ada bila ada yang salah.');
    }
    throw e;
  }
});

app.get('/izin-pulang/:id/edit', async ({ user, params }) => {
  const u = needLogin(user);
  if (u.peran !== 'GURU' && u.peran !== 'ADMIN') {
    return new Response('Hanya guru atau admin', { status: 403 });
  }
  const r = await ambilIzin(Number(params.id));
  if (!r) return halamanPesanIzin(u, 'Izin Pulang', 'Izin tidak ditemukan.', 404);
  if (r.status === 'DIBATALKAN') {
    return halamanPesanIzin(u, 'Izin Pulang', 'Izin yang sudah dibatalkan tidak bisa diedit.');
  }
  const body = `<h1>Edit Izin Pulang</h1><div class="card">
  <p><b>${esc(r.murid_nama)}</b> · NIS ${esc(r.nis)} · Kelas ${esc(labelKelas({ nama: r.kelas_nama, tahun_ajaran: r.tahun_ajaran, semester: r.semester }))}
  · Wali kelas: <b>${esc(r.wali_nama || 'belum ada')}</b>
  ${r.wali_diketahui_at ? '· <span class="pill ok">Sudah diketahui wali</span>' : ''}</p>
  <form method="post" action="/izin-pulang/${r.id}/edit">
  <input type="hidden" name="muridId" value="${r.murid_id}">
  <div class="row">
  <div><label>Tanggal</label><input type="date" name="tanggal" value="${esc(tanggalStr(r.tanggal))}" required></div>
  <div><label>Jam keluar</label><input type="time" name="jam_keluar" value="${esc(String(r.jam_keluar).slice(0, 5))}" required></div>
  <div><label>Kategori</label><select name="kategori" required>
    ${KATEGORI_IZIN.map((k) => `<option value="${k}" ${r.kategori === k ? 'selected' : ''}>${LABEL_KATEGORI[k]}</option>`).join('')}
  </select></div></div>
  <label>Alasan rinci</label><input name="alasan" value="${esc(r.alasan)}" required>
  <div class="row">
  <div><label>Tujuan</label><input name="tujuan" value="${esc(r.tujuan || '')}"></div>
  <div><label>Dijemput oleh (nama)</label><input name="penjemput_nama" value="${esc(r.penjemput_nama || '')}"></div>
  <div><label>Hubungan dengan murid</label><input name="penjemput_hubungan" value="${esc(r.penjemput_hubungan || '')}"></div>
  </div>
  ${r.wali_diketahui_at ? '' : `<label class="check"><input type="checkbox" name="wali_diketahui" value="1">
  <span>Wali kelas sudah diberi tahu (diketahui wali kelas)</span></label>`}
  <div class="row" style="margin-top:12px"><button class="btn">Simpan Perubahan</button>
  <a class="btn ghost" href="/izin-pulang?tanggal=${esc(tanggalStr(r.tanggal))}">Kembali</a></div>
  </form></div>`;
  return new Response(layout('Izin Pulang', u, body), {
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });
});

app.post('/izin-pulang/:id/edit', async ({ user, params, body, set }) => {
  const u = needLogin(user);
  if (u.peran !== 'GURU' && u.peran !== 'ADMIN') {
    return new Response('Hanya guru atau admin', { status: 403 });
  }
  const lama = await ambilIzin(Number(params.id));
  if (!lama) return halamanPesanIzin(u, 'Izin Pulang', 'Izin tidak ditemukan.', 404);
  if (lama.status === 'DIBATALKAN') {
    return halamanPesanIzin(u, 'Izin Pulang', 'Izin yang sudah dibatalkan tidak bisa diedit.');
  }
  const b: Record<string, string> = { ...(body as Record<string, string>), muridId: String(lama.murid_id) };
  const hasil = validasiFormIzin(b);
  if (!hasil.ok) return halamanPesanIzin(u, 'Izin Pulang', hasil.galat);
  if (!(await isPiketOnDuty(u, hasil.form.tanggal))) {
    return halamanPesanIzin(
      u, 'Izin Pulang',
      `Hanya guru piket bertugas tanggal ${hasil.form.tanggal} atau admin yang boleh mengedit izin pulang.`,
      403,
    );
  }
  try {
    const simpan = await simpanIzinPulang(u, hasil.form, lama, b.konfirmasi_bentrok === '1');
    if ('bentrok' in simpan) {
      return halamanBentrokIzin(u, b, simpan.bentrok, `/izin-pulang/${lama.id}/edit`, lama.murid_nama);
    }
    set.headers.location = `/izin-pulang?tanggal=${hasil.form.tanggal}&pesan=${encodeURIComponent(simpan.pesan)}`;
    set.status = 302;
    return '';
  } catch (e: any) {
    if (e?.message === 'IZIN_GANDA') {
      return halamanPesanIzin(u, 'Izin Pulang', 'Murid itu sudah punya izin pulang aktif lain pada tanggal tersebut.');
    }
    throw e;
  }
});

app.post('/izin-pulang/:id/batal', async ({ user, params, body, set }) => {
  const u = needLogin(user);
  if (u.peran !== 'GURU' && u.peran !== 'ADMIN') {
    return new Response('Hanya guru atau admin', { status: 403 });
  }
  const r = await ambilIzin(Number(params.id));
  if (!r) return halamanPesanIzin(u, 'Izin Pulang', 'Izin tidak ditemukan.', 404);
  if (r.status === 'DIBATALKAN') {
    return halamanPesanIzin(u, 'Izin Pulang', 'Izin ini sudah dibatalkan.');
  }
  const tanggal = tanggalStr(r.tanggal);
  if (!(await isPiketOnDuty(u, tanggal))) {
    return halamanPesanIzin(
      u, 'Izin Pulang',
      `Hanya guru piket bertugas tanggal ${tanggal} atau admin yang boleh membatalkan izin pulang.`,
      403,
    );
  }
  const alasanBatal = String((body as any).alasan_batal || '').trim().slice(0, 255);
  if (!alasanBatal) return halamanPesanIzin(u, 'Izin Pulang', 'Alasan pembatalan wajib diisi.');
  await q(
    `UPDATE izin_pulang SET status = 'DIBATALKAN', dibatalkan_oleh = ?,
       dibatalkan_at = NOW(), alasan_batal = ? WHERE id = ?`,
    [u.id, alasanBatal, r.id],
  );
  await logAktivitas(u.id, 'batal_izin_pulang', 'izin_pulang', Number(r.id),
    { status: 'AKTIF' }, { status: 'DIBATALKAN', alasanBatal });
  set.headers.location = `/izin-pulang?tanggal=${tanggal}&pesan=${encodeURIComponent(
    `Izin pulang ${r.murid_nama} dibatalkan: ${alasanBatal}. Status absensinya tidak diubah.`,
  )}`;
  set.status = 302;
  return '';
});

app.post('/izin-pulang/:id/diketahui', async ({ user, params, body, set }) => {
  const u = needLogin(user);
  const r = await ambilIzin(Number(params.id));
  if (!r) return halamanPesanIzin(u, 'Izin Pulang', 'Izin tidak ditemukan.', 404);
  const boleh = u.peran === 'ADMIN' ||
    (u.peran === 'GURU' && r.wali_kelas_id && Number(r.wali_kelas_id) === u.id);
  if (!boleh) {
    return halamanPesanIzin(
      u, 'Izin Pulang',
      'Hanya wali kelas murid itu (atau admin) yang boleh menandai sudah mengetahui.',
      403,
    );
  }
  if (!r.wali_diketahui_at && r.status === 'AKTIF') {
    await q(
      'UPDATE izin_pulang SET wali_diketahui_oleh = ?, wali_diketahui_at = NOW() WHERE id = ?',
      [r.wali_kelas_id || u.id, r.id],
    );
    await logAktivitas(u.id, 'wali_diketahui_izin_pulang', 'izin_pulang', Number(r.id),
      { waliDiketahui: false }, { waliDiketahui: true, oleh: u.nama });
  }
  const kembali = String((body as any).kembali || '');
  set.headers.location = kembali === '/' || kembali.startsWith('/izin-pulang')
    ? kembali
    : `/izin-pulang?tanggal=${tanggalStr(r.tanggal)}`;
  set.status = 302;
  return '';
});

app.get('/izin-pulang/:id/cetak', async ({ user, params }) => {
  const u = needLogin(user);
  if (u.peran !== 'GURU' && u.peran !== 'ADMIN') {
    return new Response('Hanya guru atau admin', { status: 403 });
  }
  const r = await ambilIzin(Number(params.id));
  if (!r) return halamanPesanIzin(u, 'Izin Pulang', 'Izin tidak ditemukan.', 404);
  // Kop cetak resmi: tetap pengaturan lokal teks_kop_cetak +
  // nama_sekolah, tidak mengikuti nama pusat tampilan (1.10.0).
  const kop = await getSetting('teks_kop_cetak', 'SMPN 1 Punggur — Lampung Tengah');
  const namaSekolah = await getSetting('nama_sekolah', 'SMPN 1 Punggur');
  const tanggal = tanggalStr(r.tanggal);
  const waCetak = (await waIzinPerIzin(u, [r])).get(Number(r.id)) ?? '';
  const baris = (label: string, nilai: string) =>
    `<tr><td style="width:190px;color:#444">${esc(label)}</td><td><b>${esc(nilai)}</b></td></tr>`;
  const body = `<div class="card surat-izin" style="background:#fff;color:#111;max-width:760px;margin:0 auto">
  <div style="text-align:center;border-bottom:3px double #111;padding-bottom:10px;margin-bottom:14px">
  <div style="font-size:19px;font-weight:800">${esc(kop)}</div>
  <div style="font-size:15px">Surat Izin Meninggalkan Sekolah</div></div>
  ${r.status === 'DIBATALKAN' ? '<p style="color:#b91c1c"><b>DIBATALKAN</b> — surat ini tidak berlaku.</p>' : ''}
  <p>Murid berikut diizinkan meninggalkan sekolah sebelum jam pulang:</p>
  <table>
  ${baris('Nama murid', r.murid_nama)}
  ${baris('NIS', r.nis)}
  ${baris('Kelas', labelKelas({ nama: r.kelas_nama, tahun_ajaran: r.tahun_ajaran, semester: r.semester }))}
  ${baris('Tanggal', tanggalIndonesia(tanggal))}
  ${baris('Jam keluar', String(r.jam_keluar).slice(0, 5) + ' WIB')}
  ${baris('Kategori', LABEL_KATEGORI[r.kategori as keyof typeof LABEL_KATEGORI] || r.kategori)}
  ${baris('Alasan', r.alasan)}
  ${baris('Tujuan', r.tujuan || '—')}
  ${baris('Dijemput oleh', r.penjemput_nama
    ? `${r.penjemput_nama}${r.penjemput_hubungan ? ' (' + r.penjemput_hubungan + ')' : ''}`
    : '— (berangkat sendiri)')}
  ${baris('Wali kelas', r.wali_nama || '—')}
  ${baris('Diketahui wali kelas', r.wali_diketahui_at ? 'Sudah' : 'Belum')}
  </table>
  <p style="margin-top:12px">Murid tetap tercatat <b>Hadir</b> pada absensi harian tanggal tersebut.</p>
  <div class="row" style="margin-top:28px;align-items:flex-start">
  <div style="text-align:center">Guru piket pencatat,<br><br><br><br><b>${esc(r.piket_nama || '—')}</b></div>
  <div style="text-align:center">Wali kelas,<br><br><br><br><b>${esc(r.wali_nama || '—')}</b></div>
  </div>
  <p class="muted" style="margin-top:18px">${esc(namaSekolah)} · Izin pulang #${r.id} · dicetak dari GezyPiket</p>
  </div>
  ${waCetak ? `<div class="card noprint"><h2>Kabari orang tua lewat WA</h2>${waCetak}</div>` : ''}
  <p class="noprint" style="text-align:center"><button class="btn" onclick="window.print()">🖨 Cetak Surat Izin</button>
  <a class="btn ghost" href="/izin-pulang?tanggal=${esc(tanggal)}">Kembali ke Izin Pulang</a></p>`;
  return new Response(layout('Surat Izin Pulang', u, body), {
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });
});

// ---------- Perlu Dihubungi + endpoint WA (1.7.0) ----------

function halamanPesanWa(u: User, judul: string, pesan: string, status = 422) {
  const body = `<div class="card"><h1>${esc(judul)}</h1><p>${esc(pesan)}</p>
  <p style="margin-top:14px"><a class="btn" href="/perlu-dihubungi">Kembali ke Perlu Dihubungi</a>
  <a class="btn ghost" href="/izin-pulang">Izin Pulang</a></p></div>`;
  return new Response(layout(judul, u, body), {
    status, headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });
}

app.get('/perlu-dihubungi', async ({ user, query }) => {
  const u = needLogin(user);
  if (u.peran !== 'GURU' && u.peran !== 'ADMIN') {
    return halamanPesanWa(u, 'Perlu Dihubungi',
      'Halaman ini hanya untuk guru piket bertugas, wali kelas, dan admin.', 403);
  }
  const sekarang = wibDariDate(new Date());
  const tanggal = sekarang.tanggal;
  const jamBatas = await jamBatasBelumAbsen();
  // Guru hanya-lihat melihat daftar semua kelas (1.17.5) tanpa
  // tombol WA; piket/admin seperti semula.
  const hanyaLihat = isHanyaLihat(u);
  const piket = (await isPiketOnDuty(u, tanggal)) || hanyaLihat;
  const kelasWali = u.peran === 'GURU'
    ? await q<Row>('SELECT id, nama, tahun_ajaran, semester FROM kelas WHERE wali_kelas_id = ? ORDER BY nama, tahun_ajaran, semester', [u.id])
    : [];
  if (!piket && !kelasWali.length) {
    return halamanPesanWa(u, 'Perlu Dihubungi',
      `Anda bukan guru piket bertugas hari ini (${tanggalIndonesia(tanggal)}) dan bukan wali kelas, ` +
      'jadi daftar Perlu Dihubungi tidak ditampilkan. Yang menghubungi orang tua adalah guru piket ' +
      'bertugas, wali kelas murid itu, atau admin.', 403);
  }
  const lingkupWali = !piket;
  const kelasList = piket
    ? await q<Row>('SELECT id, nama, tahun_ajaran, semester FROM kelas ORDER BY nama, tahun_ajaran, semester')
    : kelasWali;
  const kelasId = Number((query as any).kelasId || 0);
  const filterStatus = ['BELUM_ABSEN', 'ALPA', 'TERLAMBAT'].includes((query as any).status)
    ? String((query as any).status)
    : '';
  const sasaran = await sasaranPerluDihubungi(tanggal, sekarang.menit, jamBatas, {
    kelasId: kelasId || undefined,
    status: filterStatus || undefined,
    waliId: lingkupWali ? u.id : undefined,
  });
  const kontak = await kontakOrtuPerMurid(sasaran.map((s) => Number(s.murid_id)));
  const logs = await logHubungiPerMurid(sasaran.map((s) => Number(s.murid_id)), tanggal);
  const hitung = (status: string) => sasaran.filter((s) => s.status === status).length;
  const belumDihubungi = sasaran.filter(
    (s) => !(logs.get(Number(s.murid_id)) ?? []).some((l: any) => l.jenis === s.status),
  ).length;
  // Prasyarat nomor: berapa sasaran yang sama sekali tidak bisa di-WA.
  const tanpaNomor = sasaran.filter((s) => {
    const ortuBisa = (kontak.get(Number(s.murid_id)) ?? [])
      .some((o: any) => normalisasiNomorWa(o.phone).ok);
    return !ortuBisa && !normalisasiNomorWa(s.murid_phone).ok;
  }).length;
  const menitBatas = Number(jamBatas.slice(0, 2)) * 60 + Number(jamBatas.slice(3, 5));
  const { total: ringkasanTotal } = await ringkasanHarian(tanggal);

  const baris = sasaran.map((s: any) => {
    const pill = s.status === 'ALPA'
      ? '<span class="pill bad">Alpa</span>'
      : s.status === 'TERLAMBAT'
        ? '<span class="pill warn">Terlambat</span>'
        : '<span class="pill warn">Belum Absen</span>';
    const logMurid = logs.get(Number(s.murid_id)) ?? [];
    return `<div class="murid-absen"><div class="identitas">
    <b>${esc(s.murid_nama)}</b> ${pill}${sudahDihubungiHtml(logMurid)}<br>
    <span class="muted">NIS ${esc(s.nis)} · Kelas ${esc(labelKelas({ nama: s.kelas_nama, tahun_ajaran: s.tahun_ajaran, semester: s.semester }))}${s.jam_hadir ? ' · tiba ' + esc(String(s.jam_hadir).slice(0, 5)) : ''}</span>
    ${hanyaLihat
      ? '<br><span class="muted">Hanya lihat — menghubungi WA dilakukan guru piket bertugas/wali kelas.</span>'
      : tombolWaHtml({
        muridId: Number(s.murid_id), jenis: s.status as JenisHubungi,
        ortu: kontak.get(Number(s.murid_id)) ?? [],
        muridPhone: s.murid_phone, tampilkanMurid: true,
      })}
    </div></div>`;
  }).join('');

  const body = `<h1>Perlu Dihubungi</h1>
  <p class="muted">${esc(tanggalIndonesia(tanggal))} · ${lingkupWali
    ? 'murid kelas yang Anda walikan'
    : hanyaLihat
      ? 'semua kelas (Anda pengawas/kepala sekolah — hanya lihat)'
      : 'semua kelas (Anda guru piket bertugas hari ini atau admin)'}.
  Kirim WA <b>per murid</b> ke orang tua (atau murid) dengan teks siap kirim — bukan kirim massal.
  Nomor HP berasal dari GezyLogin pusat; bila tertulis "nomor belum ada di pusat", isi nomornya
  di GezyLogin lalu jalankan Admin → Sinkronisasi. Menekan tombol WA mencatat "sudah dihubungi"
  (oleh siapa, jam berapa) supaya tidak dobel antar guru piket; muat ulang halaman ini untuk
  melihat tandanya. Murid yang sudah dihubungi tidak hilang dari daftar, hanya ditandai.</p>
  <div class="card">
  <p><span class="pill warn">${hitung('BELUM_ABSEN')} Belum Absen lewat jam batas ${esc(jamBatas)}</span>
  <span class="pill ${hitung('ALPA') ? 'bad' : ''}">${hitung('ALPA')} Alpa</span>
  <span class="pill warn">${hitung('TERLAMBAT')} Terlambat</span>
  <span class="pill ${belumDihubungi ? 'bad' : 'ok'}">${belumDihubungi} belum dihubungi</span></p>
  ${sekarang.menit < menitBatas
    ? `<p class="muted">Belum jam batas ${esc(jamBatas)}: murid Belum Absen (${ringkasanTotal.belum} murid semua kelas) baru masuk daftar ini sesudah jam batas, supaya orang tua tidak dihubungi sebelum murid selesai scan pagi. Alpa dan Terlambat tampil sejak dicatat. Jam batas diatur di Admin → Pengaturan.</p>`
    : ''}
  ${tanpaNomor
    ? `<p style="color:var(--warn)">${tanpaNomor} dari ${sasaran.length} murid di daftar ini belum bisa di-WA karena nomor ortu/murid belum ada (atau tidak valid) di pusat. Isi nomor HP di GezyLogin, lalu Admin → Sinkronisasi.</p>`
    : ''}
  <form method="get" action="/perlu-dihubungi"><div class="row">
  <div><label>Kelas</label><select name="kelasId"><option value="">${lingkupWali ? 'Semua kelas saya' : 'Semua kelas'}</option>
  ${kelasList.map((k: any) => `<option value="${k.id}" ${Number(k.id) === kelasId ? 'selected' : ''}>${esc(labelKelas(k))}</option>`).join('')}
  </select></div>
  <div><label>Status</label><select name="status">
    <option value="" ${!filterStatus ? 'selected' : ''}>Semua status</option>
    <option value="BELUM_ABSEN" ${filterStatus === 'BELUM_ABSEN' ? 'selected' : ''}>Belum Absen</option>
    <option value="ALPA" ${filterStatus === 'ALPA' ? 'selected' : ''}>Alpa</option>
    <option value="TERLAMBAT" ${filterStatus === 'TERLAMBAT' ? 'selected' : ''}>Terlambat</option>
  </select></div></div>
  <div style="margin-top:10px"><button class="btn ghost">Tampilkan</button></div></form></div>
  <div class="card"><h2>Daftar hari ini (${sasaran.length})</h2>
  ${baris || '<p class="muted">Tidak ada murid yang perlu dihubungi pada filter ini. Belum Absen tampil sesudah jam batas; Alpa/Terlambat tampil sejak dicatat.</p>'}
  </div>`;
  return new Response(layout('Perlu Dihubungi', u, body), {
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });
});

/**
 * Klik tombol WA: catat dulu di server, lalu alihkan ke wa.me.
 * Nomor dan teks SELALU disusun server dari database — parameter
 * peramban hanya pilihan murid/jenis/tujuan. Status diperiksa
 * ulang supaya pesan basi (murid ternyata sudah hadir) tidak
 * terkirim. Klik ganda orang yang sama dalam 2 menit tidak
 * mencatat dobel.
 */
app.get('/wa/hubungi', async ({ user, query, set }) => {
  const u = needLogin(user);
  if (u.peran !== 'GURU' && u.peran !== 'ADMIN') {
    return halamanPesanWa(u, 'Perlu Dihubungi',
      'Hanya guru piket bertugas, wali kelas, dan admin yang boleh menghubungi orang tua lewat WA.', 403);
  }
  const muridId = Number((query as any).muridId || 0);
  const jenis = String((query as any).jenis || '');
  const tujuan = String((query as any).tujuan || '');
  const ortuId = Number((query as any).ortuId || 0);
  const izinId = Number((query as any).izinId || 0);
  if (!muridId || !jenisHubungiValid(jenis) || !['ORTU', 'MURID'].includes(tujuan)) {
    return halamanPesanWa(u, 'Perlu Dihubungi', 'Tautan WA tidak lengkap. Buka lagi dari daftar Perlu Dihubungi atau Izin Pulang.', 422);
  }
  const sekarang = wibDariDate(new Date());
  const tanggal = sekarang.tanggal;
  const murid = await q1<Row>(
    `SELECT m.id, m.nama, m.nis, m.kelas_id, m.user_id, k.nama AS kelas_nama,
            k.wali_kelas_id, mu.phone AS murid_phone
     FROM murid m JOIN kelas k ON k.id = m.kelas_id
     LEFT JOIN users mu ON mu.id = m.user_id WHERE m.id = ? AND m.aktif = 1`,
    [muridId],
  );
  if (!murid) return halamanPesanWa(u, 'Perlu Dihubungi', 'Murid tidak ditemukan.', 404);

  let izin: Row | null = null;
  if (jenis === 'IZIN_PULANG') {
    izin = izinId ? await ambilIzin(izinId) : null;
    if (!izin || Number(izin.murid_id) !== muridId) {
      return halamanPesanWa(u, 'Perlu Dihubungi', 'Izin pulang tidak ditemukan untuk murid itu.', 404);
    }
    if (izin.status === 'DIBATALKAN') {
      return halamanPesanWa(u, 'Perlu Dihubungi',
        'Izin pulang itu sudah dibatalkan, jadi kabar WA-nya tidak dikirim.', 422);
    }
  }

  const boleh = u.peran === 'ADMIN' ||
    (murid.wali_kelas_id && Number(murid.wali_kelas_id) === u.id) ||
    (izin?.wali_kelas_id && Number(izin.wali_kelas_id) === u.id) ||
    (await isPiketOnDuty(u, tanggal)) ||
    (izin ? await isPiketOnDuty(u, tanggalStr(izin.tanggal)) : false);
  if (!boleh) {
    return halamanPesanWa(u, 'Perlu Dihubungi',
      'Anda bukan guru piket bertugas hari ini dan bukan wali kelas murid itu, jadi tidak boleh ' +
      'menghubungi orang tuanya lewat GezyPiket.', 403);
  }

  // Status diperiksa ulang: pesan harus sesuai keadaan sekarang.
  const jamBatas = await jamBatasBelumAbsen();
  let jamHadir: string | null = null;
  if (jenis !== 'IZIN_PULANG') {
    const statusDb = await statusAbsensiMurid(muridId, Number(murid.kelas_id), tanggal);
    const statusEfektif = statusDb ?? 'BELUM_ABSEN';
    if (statusEfektif !== jenis) {
      return halamanPesanWa(u, 'Perlu Dihubungi',
        `Status ${murid.nama} hari ini sudah berubah menjadi ${statusEfektif}, bukan ` +
        `${LABEL_JENIS_HUBUNGI[jenis]}. Pesan WA tidak dikirim supaya orang tua tidak menerima ` +
        'kabar basi. Muat ulang daftar Perlu Dihubungi.', 409);
    }
    if (jenis === 'BELUM_ABSEN' && !perluDihubungi(jenis, sekarang.menit, jamBatas)) {
      return halamanPesanWa(u, 'Perlu Dihubungi',
        `Belum jam batas ${jamBatas}: murid Belum Absen baru dihubungi sesudah jam batas.`, 422);
    }
    const kh = await q1<Row>(
      `SELECT kh.jam_hadir FROM sesi_absensi s
       JOIN kehadiran kh ON kh.sesi_id = s.id AND kh.murid_id = ?
       WHERE s.kelas_harian_id = ? AND s.tanggal = ?`,
      [muridId, murid.kelas_id, tanggal],
    );
    jamHadir = kh?.jam_hadir ? String(kh.jam_hadir) : null;
  }

  // Tujuan + nomor dari database, bukan dari parameter.
  let tujuanUserId: number | null = null;
  let tujuanNama = '';
  let phone: string | null = null;
  if (tujuan === 'ORTU') {
    const ortu = ortuId
      ? await q1<Row>(
        `SELECT u.id, u.nama, u.phone FROM ortu_murid om
         JOIN users u ON u.id = om.ortu_user_id
         WHERE om.murid_id = ? AND om.ortu_user_id = ?`,
        [muridId, ortuId],
      )
      : null;
    if (!ortu) {
      return halamanPesanWa(u, 'Perlu Dihubungi',
        'Orang tua itu tidak terhubung dengan murid ini di pusat.', 404);
    }
    tujuanUserId = Number(ortu.id);
    tujuanNama = ortu.nama;
    phone = ortu.phone;
  } else {
    tujuanUserId = murid.user_id ? Number(murid.user_id) : null;
    tujuanNama = murid.nama;
    phone = murid.murid_phone;
  }
  const hasilNomor = normalisasiNomorWa(phone);
  if (!hasilNomor.ok) {
    return halamanPesanWa(u, 'Perlu Dihubungi',
      `Tidak bisa membuka WA ke ${tujuanNama}: ${hasilNomor.alasan}. ` +
      'Isi/betulkan nomor HP di GezyLogin, lalu jalankan Admin → Sinkronisasi. ' +
      'Klik ini tidak dicatat sebagai sudah dihubungi.', 422);
  }

  const teks = teksPesanWa({
    jenis, tujuan: tujuan as 'ORTU' | 'MURID', namaTujuan: tujuanNama,
    namaMurid: murid.nama,
    kelas: izin ? labelKelas({ nama: izin.kelas_nama, tahun_ajaran: izin.tahun_ajaran, semester: izin.semester }) : murid.kelas_nama,
    tanggal: izin ? tanggalStr(izin.tanggal) : tanggal,
    // Teks WA memakai nama sekolah pusat yang tampil (1.10.0),
    // bukan pengaturan lokal nama_sekolah milik kop cetak.
    namaSekolah: namaSekolahTampil(),
    namaGuruPiket: u.nama,
    jamBatas, jamHadir,
    kategoriIzin: izin?.kategori, jamKeluar: izin ? String(izin.jam_keluar) : undefined,
    penjemputNama: izin?.penjemput_nama ?? null,
    penjemputHubungan: izin?.penjemput_hubungan ?? null,
  });

  // Catat (anti klik-ganda 2 menit untuk orang+murid+jenis+tujuan sama).
  const baruSaja = await q1<Row>(
    `SELECT id FROM wa_hubungi_log
     WHERE murid_id = ? AND tanggal = ? AND jenis = ? AND oleh_user_id = ?
       AND tujuan = ? AND tujuan_user_id <=> ?
       AND created_at >= DATE_SUB(NOW(), INTERVAL 2 MINUTE)
     ORDER BY id DESC LIMIT 1`,
    [muridId, tanggal, jenis, u.id, tujuan, tujuanUserId],
  );
  if (!baruSaja) {
    const r: any = await q(
      `INSERT INTO wa_hubungi_log
         (murid_id, tanggal, jenis, tujuan, tujuan_user_id, tujuan_nama, oleh_user_id, izin_pulang_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [muridId, tanggal, jenis, tujuan, tujuanUserId, tujuanNama, u.id,
        jenis === 'IZIN_PULANG' ? izinId : null],
    );
    await logAktivitas(u.id, 'wa_hubungi', 'murid', muridId, null, {
      jenis, tujuan, tujuanNama, nomorTersamar: samarkanNomor(phone),
      izinPulangId: jenis === 'IZIN_PULANG' ? izinId : null,
      logId: Number(r.insertId),
    });
  }
  set.headers.location = tautanWaMe(hasilNomor.nomor, teks);
  set.status = 302;
  return '';
});

// ---------- Admin: landing + sub-menu ----------
// Tugas admin dipecah jadi sub-menu (perintah Pak Gun 12 Des 2026):
// /admin landing berisi kartu tautan, tiap tugas punya halamannya
// sendiri, dan sub-nav tampil di semua halaman admin supaya pindah
// antar tugas tidak perlu balik ke landing. Sidebar/bottombar cukup
// satu tautan Admin ke landing.

const ADMIN_SUBMENU = [
  { kunci: 'sinkronisasi', label: 'Sinkronisasi', href: '/admin/sinkronisasi', keterangan: 'Tarik data master (kelas, guru, murid, ortu) dari GezyLogin.' },
  { kunci: 'tautan-sso', label: 'Tautan SSO', href: '/admin/tautan-sso', keterangan: 'Tautkan login GezyLogin yang belum dikenal ke pengguna lokal, atau lepas tautan yang salah.' },
  { kunci: 'jadwal-piket', label: 'Jadwal Piket', href: '/admin/jadwal-piket', keterangan: 'Atur guru piket per hari, manual atau impor CSV.' },
  { kunci: 'pengguna', label: 'Pengguna', href: '/admin/pengguna', keterangan: 'Tambah, ubah, hapus pengguna, daftar pengguna, dan impor murid CSV.' },
  { kunci: 'kelas', label: 'Kelas', href: '/admin/kelas', keterangan: 'Tambah, ubah, hapus kelas dan daftar kelas beserta wali kelasnya.' },
  { kunci: 'pengaturan', label: 'Pengaturan', href: '/admin/pengaturan', keterangan: 'Jam masuk sekolah, batas terlambat, dan pengaturan aplikasi.' },
] as const;

function adminSubnav(aktif: string): string {
  return `<nav class="subnav" aria-label="Sub-menu Admin">${ADMIN_SUBMENU.map(
    (m) => `<a href="${m.href}"${m.kunci === aktif ? ' class="on" aria-current="page"' : ''}>${m.label}</a>`,
  ).join('')}</nav>`;
}

function adminHalaman(title: string, u: User, aktif: string, isi: string): Response {
  const body = `<h1>${esc(title)}</h1>${adminSubnav(aktif)}${isi}`;
  return new Response(layout(title, u, body), {
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });
}

// Saklar kelola pengguna & kelas lokal (1.15.0): diatur superadmin
// di Panel Admin GezyLogin > Klien Aplikasi, dibaca GezyPiket dari
// pusat lewat cache src/sekolah.ts. Baca-saja -> menu Pengguna/Kelas
// tetap daftar, form tambah/impor/ubah/hapus disembunyikan dan
// POST-nya ditolak server (1.16.0). Pengecualian tuas darurat:
// reset kata sandi dan nonaktifkan/aktifkan akun lokal tetap boleh
// saat baca-saja. Menu lain (Jadwal Piket, Pengaturan absensi,
// Tautan SSO, Sinkronisasi) tidak disentuh saklar ini. Belum pernah
// tahu dari pusat = Aktif, jadi instalasi mandiri tetap bisa CRUD.
function bannerBacaSajaMaster(): string {
  if (kelolaMasterLokalAktif()) return '';
  const panelPusat = `${ssoConfig().baseUrl}/admin`;
  return `<div class="card"><h2>Baca-saja dari GezyLogin</h2>
  <p class="muted">Kelola pengguna &amp; kelas lokal sedang <b>baca-saja</b>: daftar di bawah hanya untuk dilihat. Tambah, ubah, dan hapus pengguna/kelas serta impor murid manual dimatikan — data master dikelola di <a href="${esc(panelPusat)}">Panel Admin GezyLogin</a> lalu disinkronkan ke sini. Saklarnya diubah superadmin di Panel Admin GezyLogin &gt; Klien Aplikasi. <b>Reset kata sandi dan nonaktifkan/aktifkan akun lokal tetap boleh</b> sebagai tuas darurat, lewat tombol Darurat pada baris pengguna. <b>Lepas tautan SSO juga tetap boleh</b> pada baris pengguna tertaut pusat.</p></div>`;
}

/** Penolakan POST kelola master lokal saat baca-saja; null bila aktif. */
function tolakBacaSajaMaster(u: User): Response | null {
  if (kelolaMasterLokalAktif()) return null;
  const panelPusat = `${ssoConfig().baseUrl}/admin`;
  return new Response(
    layout('Baca-saja', u, `<h1>Baca-saja dari GezyLogin</h1>
    <div class="card"><p>Kelola pengguna &amp; kelas lokal sedang <b>baca-saja</b>, jadi perubahan manual ditolak. Kelola data master di <a href="${esc(panelPusat)}">Panel Admin GezyLogin</a>, lalu sinkronkan ke GezyPiket.</p></div>`),
    { status: 403, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
  );
}

function kartuPesan(pesan: string, galat: string): string {
  return `${pesan ? `<div class="card"><p style="color:var(--ok)">${esc(pesan)}</p></div>` : ''}${galat ? `<div class="card"><p style="color:var(--bad)">${esc(galat)}</p></div>` : ''}`;
}

// Lepas tautan SSO (1.17.2, pola GezyDafnil 1.1.3): pengguna tertaut
// pusat tampil beserta akun pusatnya (gezylogin_sub) di daftar
// Pengguna dan daftar Sudah tertaut Tautan SSO, dengan tombol Lepas
// tautan konfirmasi dua langkah — klik pertama mempersenjatai tombol
// (tetap bisa ditekan, tidak pernah disabled), klik kedua benar-benar
// mengirim form. Melepas tautan membetulkan Baris Gagal sinkronisasi
// "sudah tertaut ke akun GezyLogin lain": sesudah dilepas,
// sinkronisasi berikutnya menautkan baris itu ke akun pusat yang
// benar. Tetap boleh saat saklar master baca-saja (tuas darurat admin,
// seperti reset sandi/nonaktifkan).
function formLepasTautan(x: any, kembali: 'pengguna' | 'tautan-sso'): string {
  if (!x.gezylogin_sub) return '';
  return `<form method="post" action="/admin/pengguna/${x.id}/lepas-tautan"
    onsubmit="return konfirmasiLepasTautan(this.querySelector('button'))">
    <input type="hidden" name="kembali" value="${kembali}">
    <button class="btn ghost" data-username="${esc(x.username)}">Lepas tautan</button></form>`;
}

function skripLepasTautan(): string {
  return `<script>
function konfirmasiLepasTautan(btn) {
  if (btn.dataset.siap !== '1') {
    btn.dataset.siap = '1';
    btn.textContent = 'Yakin lepas tautan ' + btn.dataset.username + '? Klik lagi';
    btn.classList.add('danger');
    btn.classList.remove('ghost');
    setTimeout(function () {
      if (btn.isConnected) {
        btn.dataset.siap = '';
        btn.textContent = 'Lepas tautan';
        btn.classList.remove('danger');
        btn.classList.add('ghost');
      }
    }, 8000);
    return false;
  }
  return true;
}
</script>`;
}

function laporanImporHtml(judul: string, laporan: LaporanImpor): string {
  const barisGagal = laporan.errors.length
    ? `<h2 style="margin-top:14px">Baris Gagal (${laporan.errors.length})</h2>
      <div class="tabel-gulir"><table><tr><th>Baris</th><th>Isi</th><th>Alasan</th></tr>
      ${laporan.errors.map((e) => `<tr><td>${e.baris || '—'}</td><td>${esc(e.isi)}</td><td>${esc(e.alasan)}</td></tr>`).join('')}
      </table></div>`
    : '<p class="muted">Tidak ada baris gagal.</p>';
  const catatan = laporan.catatan.length
    ? `<h2 style="margin-top:14px">Catatan</h2><ul class="muted">${laporan.catatan.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>`
    : '';
  return `<div class="card"><h2>${esc(judul)}</h2>
  <table><tr><th>Dibuat</th><th>Diperbarui</th><th>Dilewati</th><th>Gagal</th><th>Dihapus (ganti total)</th><th>Dipertahankan</th></tr>
  <tr><td>${laporan.dibuat}</td><td>${laporan.diperbarui}</td><td>${laporan.dilewati}</td><td>${laporan.gagal}</td><td>${laporan.dihapus}</td><td>${laporan.dipertahankan}</td></tr></table>
  ${barisGagal}${catatan}</div>`;
}

app.get('/admin', async ({ user }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return new Response('Hanya admin', { status: 403 });
  const hitung = await q1<Row>(
    `SELECT
       (SELECT COUNT(*) FROM kelas) AS kelas,
       (SELECT COUNT(*) FROM jadwal_piket) AS piket,
       (SELECT COUNT(*) FROM users WHERE peran = 'GURU' AND aktif = 1) AS guru,
       (SELECT COUNT(*) FROM murid WHERE aktif = 1) AS murid,
       (SELECT COUNT(*) FROM sso_tautan_pending WHERE status = 'PENDING') AS pending`,
  );
  const ringkasan: Record<string, string> = {
    'jadwal-piket': `${hitung?.piket ?? 0} guru piket terjadwal`,
    pengguna: `${hitung?.guru ?? 0} guru aktif · ${hitung?.murid ?? 0} murid aktif`,
    kelas: `${hitung?.kelas ?? 0} kelas`,
    'tautan-sso': Number(hitung?.pending ?? 0) > 0
      ? `${hitung?.pending} login menunggu ditautkan`
      : 'Tidak ada antrean tautan',
  };
  const body = `<h1>Admin</h1>${adminSubnav('')}
  <div class="kisi-admin">${ADMIN_SUBMENU.map(
    (m) => `<div class="card"><h2>${m.label}</h2><p class="muted">${m.keterangan}${!kelolaMasterLokalAktif() && (m.kunci === 'pengguna' || m.kunci === 'kelas') ? ' <b>Baca-saja dari GezyLogin.</b>' : ''}</p>
    ${ringkasan[m.kunci] ? `<p><span class="pill">${esc(ringkasan[m.kunci])}</span></p>` : ''}
    <a class="btn" href="${m.href}">Buka ${m.label}</a></div>`,
  ).join('')}</div>`;
  return new Response(layout('Admin', u, body), {
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });
});

// Jadwal Pelajaran TIDAK ada di GezyPiket (1.4.0): jadwal pelajaran
// + absensi per jam pelajaran wilayah GezyTeach. Rute lama
// /admin/jadwal-pelajaran, /admin/impor-jadwal, dan POST /admin/jadwal
// dicabut (404). Tabel jadwal lama dipertahankan sebagai legacy.

// ---------- Admin: Jadwal Piket ----------

async function halamanJadwalPiket(
  u: User,
  opts: { pesan?: string; galat?: string; laporan?: LaporanImpor } = {},
): Promise<Response> {
  // Guru hanya-lihat tidak dijadwalkan piket (1.17.5).
  const guru = await q<Row>(
    "SELECT id, username, nama FROM users WHERE peran = 'GURU' AND aktif = 1 AND hanya_lihat = 0 ORDER BY nama",
  );
  const piket = await q<Row>(
    'SELECT jp.*, u.nama AS guru_nama, u.username AS guru_username FROM jadwal_piket jp JOIN users u ON u.id = jp.guru_id ORDER BY jp.hari ASC, u.nama ASC',
  );
  const isi = `${kartuPesan(opts.pesan ?? '', opts.galat ?? '')}
  ${opts.laporan ? laporanImporHtml('Laporan Impor Jadwal Piket', opts.laporan) : ''}
  <div class="card"><h2>Impor jadwal piket (CSV)</h2>
  <p class="muted">Format per baris: <b>hari,guru</b>. Baris header boleh ada. Pemisah koma, titik koma, atau tab.
  Hari nama Senin..Sabtu atau angka 1..6; guru tulis <b>NIP</b> (nama persis hanya bila unik).
  Satu guru hanya satu hari piket per minggu, maksimal 20 guru per hari. Yang sudah ada persis dilewati.</p>
  <p class="muted">Contoh:<br><code>hari,guru<br>Senin,196805121994121001<br>Senin,197203152005011002<br>Selasa,198001012006041003</code></p>
  <p><a class="btn ghost" href="/admin/jadwal-piket/template.csv">Unduh template CSV</a></p>
  <form method="post" action="/admin/impor-piket" enctype="multipart/form-data"
    onsubmit="if(this.ganti_total.checked) return confirm('Hapus semua jadwal piket lama dulu, lalu ganti dengan isi CSV ini?')">
  <label>Unggah berkas CSV piket</label>
  <input type="file" name="berkas" accept=".csv,.txt,text/csv,text/plain">
  <label>atau tempel CSV piket di sini</label>
  <textarea name="csv" rows="8" placeholder="hari,guru&#10;Senin,196805121994121001"></textarea>
  <label class="check"><input type="checkbox" name="ganti_total" value="1">
  <span><b>Hapus jadwal piket lama dulu</b> (ganti total, mis. pergantian semester).</span></label>
  <button class="btn">Impor Jadwal Piket</button></form></div>
  <div class="card"><h2>Tambah jadwal piket manual</h2>
  <p class="muted">Piket diatur per hari (Senin–Sabtu). Satu hari boleh diisi banyak guru piket; satu guru hanya satu hari piket per minggu.</p>
  <form method="post" action="/admin/piket"><div class="row">
  <select name="hari" required>${[1, 2, 3, 4, 5, 6].map((h) => `<option value="${h}" ${h === hariIni() ? 'selected' : ''}>${namaHari(h)}</option>`).join('')}</select>
  <select name="guru_id">${guru.map((g: any) => `<option value="${g.id}">${esc(g.nama)} (${esc(g.username)})</option>`).join('')}</select></div>
  <button class="btn" style="margin-top:10px">Simpan jadwal piket</button></form></div>
  <div class="card"><h2>Jadwal piket (${piket.length})</h2>
  <p class="muted">Guru ganti hari piket? Pilih hari baru pada barisnya lalu tekan <b>Simpan</b>.
  <b>Hapus</b> hanya menghapus jadwal piketnya, bukan penggunanya — guru itu bisa ditambah lagi hari apa pun.</p>
  ${piket.length
    ? `<div class="tabel-gulir"><table><tr><th>Hari</th><th>Guru piket</th><th>NIP</th><th>Aksi</th></tr>
      ${piket.map((p: any) => `<tr><td>${esc(namaHari(Number(p.hari)))}</td><td>${esc(p.guru_nama)}</td><td>${esc(p.guru_username)}</td>
      <td><div class="aksi-baris">
      <form method="post" action="/admin/jadwal-piket/${p.id}/ubah">
      <select name="hari" aria-label="Hari piket baru untuk ${esc(p.guru_nama)}">${[1, 2, 3, 4, 5, 6].map((h) => `<option value="${h}" ${h === Number(p.hari) ? 'selected' : ''}>${namaHari(h)}</option>`).join('')}</select>
      <button class="btn ghost">Simpan</button></form>
      <form method="post" action="/admin/jadwal-piket/${p.id}/hapus"
        data-pesan="Hapus jadwal piket ${esc(p.guru_nama)} hari ${esc(namaHari(Number(p.hari)))}? Penggunanya tidak dihapus dan bisa ditambah lagi hari apa pun."
        onsubmit="return confirm(this.dataset.pesan)">
      <button class="btn danger">Hapus</button></form>
      </div></td></tr>`).join('')}
      </table></div>`
    : '<p class="muted">Belum ada jadwal piket. Impor CSV di atas atau tambah manual.</p>'}
  </div>`;
  return adminHalaman('Jadwal Piket', u, 'jadwal-piket', isi);
}

app.get('/admin/jadwal-piket', async ({ user, query }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return new Response('Hanya admin', { status: 403 });
  return halamanJadwalPiket(u, {
    pesan: String((query as any).pesan || ''),
    galat: String((query as any).galat || ''),
  });
});

app.get('/admin/jadwal-piket/template.csv', async ({ user }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return new Response('Hanya admin', { status: 403 });
  return new Response(TEMPLATE_PIKET_CSV, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="template-jadwal-piket.csv"',
    },
  });
});

app.post('/admin/impor-piket', async ({ user, body }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return new Response('Hanya admin', { status: 403 });
  const ambil = await csvDariForm(body as any);
  if ('galat' in ambil) return halamanJadwalPiket(u, { galat: ambil.galat });
  const laporan = await imporPiket(ambil.csv, {
    gantiTotal: String((body as any).ganti_total || '') === '1',
    userId: u.id,
  });
  if (ambil.catatan) laporan.catatan.unshift(ambil.catatan);
  return halamanJadwalPiket(u, { laporan });
});

// ---------- Admin: Pengguna ----------

async function halamanPengguna(
  u: User,
  opts: { pesan?: string; galat?: string; laporan?: LaporanImpor } = {},
): Promise<Response> {
  const users = await q<Row>('SELECT id, username, nama, peran, aktif, phone, gezylogin_sub, hanya_lihat FROM users ORDER BY peran, nama');
  const perPeran = ['ADMIN', 'GURU', 'MURID', 'ORTU']
    .map((p) => `${p} ${users.filter((x: any) => x.peran === p).length}`)
    .join(' · ');
  const kelolaAktif = kelolaMasterLokalAktif();
  const isi = `${kartuPesan(opts.pesan ?? '', opts.galat ?? '')}
  ${opts.laporan ? laporanImporHtml('Laporan Impor Murid', opts.laporan) : ''}
  ${bannerBacaSajaMaster()}
  ${kelolaAktif ? `<div class="card"><h2>Tambah pengguna</h2><form method="post" action="/admin/pengguna"><div class="row">
  <input name="username" placeholder="Username" required><input name="nama" placeholder="Nama" required>
  <select name="peran"><option>ADMIN</option><option>GURU</option><option>MURID</option><option>ORTU</option></select>
  ${fieldSandi('name="password" placeholder="Kata sandi awal" autocomplete="new-password" required')}</div><button class="btn" style="margin-top:10px">Tambah pengguna</button></form>
  <p class="muted">Akun guru/murid/ortu sebaiknya datang dari Sinkronisasi GezyLogin. Akun murid/ortu juga bisa diterbitkan massal dari impor murid (username murid = NIS).</p></div>
  <div class="card"><h2>Impor murid (CSV)</h2>
  <p class="muted">Format per baris: <b>nis,nama,kelas[,L/P]</b>. Baris header boleh ada.
  Pemisah koma, titik koma, atau tab. Murid dikenali dari NIS; kelas yang belum ada dibuat.
  Laporan impor menampilkan dibuat/diperbarui/dilewati/gagal beserta Baris Gagal-nya.</p>
  <form method="post" action="/admin/import" enctype="multipart/form-data">
  <label>Unggah berkas CSV murid</label>
  <input type="file" name="berkas" accept=".csv,.txt,text/csv,text/plain">
  <label>atau tempel CSV murid di sini</label>
  <textarea name="csv" rows="6" placeholder="nis,nama,kelas,L/P&#10;133843832,ALIF NUR HIDAYAT,VII-6,L"></textarea>
  <button class="btn" style="margin-top:10px">Impor Murid</button></form></div>` : ''}
  <div class="card"><h2>Pengguna (${users.length})</h2><p class="muted">${esc(perPeran)}</p>
  <p class="muted">Nomor HP tampil tersamar dan berasal dari GezyLogin pusat lewat Sinkronisasi (untuk WA Perlu Dihubungi); betulkan nomornya di pusat, bukan di sini. Pengguna bertanda <b>Tertaut pusat</b> datanya ditimpa sinkronisasi berikutnya bila diubah lokal; akun pusatnya tampil sebagai <b>akun pusat #…</b> supaya bisa dicocokkan dengan pesan Baris Gagal sinkronisasi. Tautan yang salah (Baris Gagal &quot;sudah tertaut ke akun GezyLogin lain&quot;) dibetulkan dengan tombol <b>Lepas tautan</b> pada barisnya — sesi pengguna itu dicabut, lalu sinkronkan lagi. Melepas tautan diri sendiri mencabut sesi Anda juga.</p>
  <div class="tabel-gulir"><table><tr><th>Pengguna</th><th>Status</th><th>Aksi</th></tr>${users.map((x: any) => `<tr><td>${esc(x.nama)}${x.gezylogin_sub ? ' <span class="pill">Tertaut pusat</span>' : ''}${Number(x.hanya_lihat ?? 0) ? ' <span class="pill warn">Hanya lihat</span>' : ''}<br><span class="muted">${esc(x.username)} · ${esc(x.peran)}${x.gezylogin_sub ? ` · akun pusat #${esc(x.gezylogin_sub)}` : ''} · ${x.phone ? 'HP ' + esc(samarkanNomor(x.phone)) : 'HP belum ada di pusat'}</span></td><td>${x.aktif ? 'Aktif' : 'Nonaktif'}</td>
  <td><div class="aksi-baris"><a class="btn ghost" href="/admin/pengguna/${x.id}/ubah">${kelolaAktif ? 'Ubah' : 'Darurat'}</a>${formLepasTautan(x, 'pengguna')}</div></td></tr>`).join('')}</table></div></div>${skripLepasTautan()}`;
  return adminHalaman('Pengguna', u, 'pengguna', isi);
}

app.get('/admin/pengguna', async ({ user, query }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return new Response('Hanya admin', { status: 403 });
  segarkanNamaSekolahDiLatar();
  return halamanPengguna(u, {
    pesan: String((query as any).pesan || ''),
    galat: String((query as any).galat || ''),
  });
});

// ---------- Admin: Kelas ----------

app.get('/admin/kelas', async ({ user, query }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return new Response('Hanya admin', { status: 403 });
  segarkanNamaSekolahDiLatar();
  const kelas = await q<Row>(
    `SELECT k.*, u.nama AS wali_nama,
       (SELECT COUNT(*) FROM murid m WHERE m.kelas_id = k.id AND m.aktif = 1) AS jumlah_murid
     FROM kelas k LEFT JOIN users u ON u.id = k.wali_kelas_id
     ORDER BY k.nama, k.tahun_ajaran, k.semester`,
  );
  const kelolaAktif = kelolaMasterLokalAktif();
  const isi = `${kartuPesan(String((query as any).pesan || ''), String((query as any).galat || ''))}
  ${bannerBacaSajaMaster()}
  ${kelolaAktif ? `<div class="card"><h2>Tambah kelas</h2>
  <p class="muted">Kelas sebaiknya datang dari Sinkronisasi GezyLogin; tambah manual hanya untuk kelas lokal khusus.</p>
  <form method="post" action="/admin/kelas"><div class="row"><input name="nama" placeholder="Nama kelas, mis. VII-6" required><input name="tahun_ajaran" value="2026/2027"></div><button class="btn" style="margin-top:10px">Tambah kelas</button></form></div>` : ''}
  <div class="card"><h2>Daftar kelas (${kelas.length})</h2>
  ${kelas.length
    ? `<div class="tabel-gulir"><table><tr><th>Kelas</th><th>Tahun ajaran</th><th>Semester</th><th>Wali kelas</th><th>Murid aktif</th>${kelolaAktif ? '<th>Aksi</th>' : ''}</tr>
      ${kelas.map((k: any) => `<tr><td>${esc(k.nama)}${k.central_id ? ' <span class="pill">Tertaut pusat</span>' : ''}</td><td>${esc(k.tahun_ajaran ?? '—')}</td><td>${esc(k.semester ?? '—')}</td><td>${esc(k.wali_nama ?? '—')}</td><td>${k.jumlah_murid}</td>${kelolaAktif ? `<td><a class="btn ghost" href="/admin/kelas/${k.id}/ubah">Ubah</a></td>` : ''}</tr>`).join('')}
      </table></div>`
    : '<p class="muted">Belum ada kelas. Jalankan Sinkronisasi dulu.</p>'}
  </div>`;
  return adminHalaman('Kelas', u, 'kelas', isi);
});

// ---------- Admin: Pengaturan ----------

app.get('/admin/pengaturan', async ({ user, query }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return new Response('Hanya admin', { status: 403 });
  const { jamMasuk, batas } = await pengaturanAbsensi();
  const jamBatas = await jamBatasBelumAbsen();
  const tanggalLibur = await getSetting('tanggal_libur', '');
  const isi = `${kartuPesan(String((query as any).pesan || ''), String((query as any).galat || ''))}
  <div class="card"><h2>Pengaturan absensi harian</h2>
  <p class="muted">Scan sesudah jam masuk sekolah + batas terlambat tercatat <b>Terlambat</b>;
  sebelum itu <b>Hadir</b>. Perubahan berlaku untuk sesi harian yang dibuka sesudahnya
  (sesi yang sudah terbuka memakai potret pengaturan saat dibuka).</p>
  <form method="post" action="/admin/pengaturan">
  <label>Jam masuk sekolah</label>
  <input name="jam_masuk_sekolah" type="time" value="${esc(jamMasuk)}" required>
  <label>Batas terlambat (menit sesudah jam masuk sekolah)</label>
  <input name="batas_terlambat_menit" type="number" min="0" max="240" value="${esc(batas)}" required>
  <label>Jam batas Belum Absen untuk Perlu Dihubungi (WA orang tua)</label>
  <input name="jam_batas_belum_absen" type="time" value="${esc(jamBatas)}" required>
  <p class="muted">Murid yang masih Belum Absen baru masuk daftar <a href="/perlu-dihubungi">Perlu Dihubungi</a>
  sesudah jam ini (bawaan 08:00), supaya orang tua tidak dihubungi sebelum murid selesai scan pagi.
  Alpa dan Terlambat tampil sejak dicatat, tidak menunggu jam batas.</p>
  <label>Tanggal libur sekolah (notifikasi Belum Absen tidak dikirim pada tanggal ini)</label>
  <textarea name="tanggal_libur" rows="4" placeholder="2026-12-25&#10;2026-12-24 s.d. 2027-01-02">${esc(tanggalLibur)}</textarea>
  <p class="muted">Hari <b>Minggu selalu libur</b> dan tidak perlu ditulis. Isi tanggal merah/libur semester
  satu entri per baris dengan format <b>tahun-bulan-tanggal</b>, contoh <b>2026-12-25</b> untuk satu hari
  atau <b>2026-12-24 s.d. 2027-01-02</b> untuk rentang libur. Pada tanggal-tanggal itu lonceng
  &quot;murid Belum Absen&quot; tidak dikirim ke guru piket dan wali kelas. Kosongkan bila tidak ada
  libur tambahan.</p>
  <button class="btn" style="margin-top:10px">Simpan</button></form></div>`;
  return adminHalaman('Pengaturan', u, 'pengaturan', isi);
});

// ---------- Admin: Sinkronisasi data master GezyLogin ----------
// Satu arah pusat -> GezyPiket. Simulasi tidak menulis data master;
// terapkan berjalan di latar belakang dan laporannya tercatat di
// sync_runs. Halaman ini memuat ulang sendiri selama run berjalan.
// Sinkronisasi otomatis (1.12.0, src/sync-otomatis.ts): ketukan
// webhook pusat + cek berkala 15 menit + paksa harian 01.00 WIB
// memakai jalur terapkan yang sama; kartu di bawah menampilkan
// mode, versi, cek/sinkron terakhir, status + jumlah gagal, dan
// perkiraan cek berikutnya, plus saklar Otomatis/Manual.

const LABEL_GRUP: Record<string, string> = {
  periode: 'Periode', kelas: 'Kelas', guru: 'Guru/Staf',
  murid: 'Murid', ortu: 'Orang Tua', relasi: 'Relasi Ortu-Murid',
};

function tabelHitungan(counts: any): string {
  if (!counts) return '';
  const baris = SYNC_GROUPS.map((g) => {
    const c = counts[g] ?? { dibuat: 0, diperbarui: 0, dilewati: 0, gagal: 0 };
    return `<tr><td>${LABEL_GRUP[g]}</td><td>${c.dibuat}</td><td>${c.diperbarui}</td><td>${c.dilewati}</td><td>${c.gagal}</td></tr>`;
  }).join('');
  return `<table><tr><th>Kelompok</th><th>Dibuat</th><th>Diperbarui</th><th>Dilewati</th><th>Gagal</th></tr>${baris}</table>`;
}

function formatWaktuWib(v: Date | string | null | undefined): string {
  if (!v) return '—';
  const d = v instanceof Date ? v : new Date(String(v));
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    day: '2-digit', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(d).replace(/\./g, ':') + ' WIB';
}

const LABEL_STATUS_OTOMATIS: Record<string, string> = {
  menunggu: 'Menunggu sinkronisasi awal manual',
  berhasil: 'Berhasil',
  sebagian: 'Sebagian (ada Baris Gagal)',
  gagal: 'Gagal',
};

function kartuSyncOtomatis(keadaan: KeadaanSyncOtomatis | null): string {
  if (!keadaan) {
    return `<div class="card"><h2>Sinkronisasi Otomatis</h2>
    <p><span class="pill warn">Belum siap</span> <span class="muted">Keadaan sinkronisasi otomatis tidak bisa dibaca — jalankan <code>bun run migrate</code> (migrasi 010) lalu restart layanan. Sinkronisasi manual di bawah tetap bisa dipakai.</span></p></div>`;
  }
  const dimatikan = autoSyncDimatikan();
  const offset = offsetMenitKlien(directoryConfig().clientId);
  const menitCek = [0, 15, 30, 45].map((m) => `:${String(m + offset).padStart(2, '0')}`).join(', ');
  const cekBerikut = keadaan.mode === 'otomatis' ? perkiraanCekBerikutnya(new Date()) : null;
  const statusPill = keadaan.status === 'berhasil'
    ? '<span class="pill ok">Berhasil</span>'
    : keadaan.status === 'menunggu'
      ? '<span class="pill warn">Menunggu</span>'
      : keadaan.status === 'sebagian'
        ? '<span class="pill warn">Sebagian</span>'
        : '<span class="pill bad">Gagal</span>';
  const modeTampil = dimatikan
    ? 'Dimatikan lewat GEZYLOGIN_AUTO_SYNC=0'
    : keadaan.mode === 'otomatis' ? 'Otomatis' : 'Manual';
  return `<div class="card"><h2>Sinkronisasi Otomatis</h2>
  <p class="muted">Data master ditarik sendiri dari GezyLogin saat pusat mengetuk (webhook), dicek berkala tiap 15 menit (menit ${menitCek}), dan dipaksa sekali sehari 01:00 WIB — jalur terapkan yang sama dengan Sinkronkan Sekarang, termasuk nomor HP untuk WA. Otomatis hanya berjalan sesudah sinkronisasi manual berhasil pernah terjadi${keadaan.gerbangLolos ? ' (sudah lolos)' : ' (<b>belum lolos</b> — jalankan Sinkronkan Sekarang sekali dan pastikan tanpa Baris Gagal)'}. Baris Gagal membuat status Sebagian dan versi tidak maju, putaran berikutnya mencoba lagi.</p>
  <table>
  <tr><th>Mode</th><td><b>${esc(modeTampil)}</b>${dimatikan ? ' <span class="muted">(saklar di bawah tidak berpengaruh sampai env itu dihapus/diubah lalu restart)</span>' : ''}</td></tr>
  <tr><th>Versi data master terakhir</th><td>${keadaan.versiTerakhir === null ? 'belum diketahui (cek otomatis pertama akan menyinkronkan sekali untuk menetapkannya)' : esc(keadaan.versiTerakhir)}</td></tr>
  <tr><th>Cek terakhir</th><td>${esc(formatWaktuWib(keadaan.cekTerakhirAt))}</td></tr>
  <tr><th>Sinkron terakhir</th><td>${esc(formatWaktuWib(keadaan.sinkronTerakhirAt))}</td></tr>
  <tr><th>Status</th><td>${statusPill} ${esc(LABEL_STATUS_OTOMATIS[keadaan.status] ?? keadaan.status)}${keadaan.jumlahGagal > 0 ? ` · <b>${keadaan.jumlahGagal} Baris Gagal</b>` : ''}</td></tr>
  ${keadaan.pesan ? `<tr><th>Pesan</th><td>${esc(keadaan.pesan)}</td></tr>` : ''}
  <tr><th>Perkiraan cek berikutnya</th><td>${dimatikan || keadaan.mode === 'manual'
    ? '— (mode Manual/dimatikan; ketukan dan cek berkala tidak menerapkan apa pun)'
    : `${esc(formatWaktuWib(cekBerikut))} <span class="muted">(berkala; ketukan pusat bisa lebih dulu, paksa harian ${esc(formatWaktuWib(jadwalHarianBerikutnya(new Date())))})</span>`}</td></tr>
  </table>
  <form method="post" action="/admin/sinkronisasi/mode" style="margin-top:12px">
    <label>Mode sinkronisasi
      <select name="mode">
        <option value="otomatis"${keadaan.mode === 'otomatis' ? ' selected' : ''}>Otomatis (ketukan + berkala + harian)</option>
        <option value="manual"${keadaan.mode === 'manual' ? ' selected' : ''}>Manual (hanya Sinkronkan Sekarang)</option>
      </select>
    </label>
    <button class="btn" style="margin-top:10px">Simpan Mode</button>
  </form></div>`;
}

app.get('/admin/sinkronisasi', async ({ user, query }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return new Response('Hanya admin', { status: 403 });
  await failStaleRuns();
  const cfg = directoryConfig();
  const configured = syncConfigured();
  const running = await getRunningRun();
  const runs = await listSyncRuns(10);
  const terakhir = runs[0] ?? null;
  const keadaanOtomatis = await ambilKeadaanSyncOtomatis().catch(() => null);
  const pesan = String((query as any).pesan || '');
  const galat = String((query as any).galat || '');

  const statusKonfig = configured
    ? `<p><span class="pill ok">Terkonfigurasi</span> <span class="muted">Directory: ${esc(cfg.baseUrl)} · klien <b>${esc(cfg.clientId)}</b> · secret terisi di .env (tidak ditampilkan).</span></p>`
    : `<p><span class="pill warn">Belum dikonfigurasi</span></p>
      <p class="muted">Sinkronisasi butuh client secret Directory. Urutannya:</p>
      <ol class="muted">
      <li>Deploy GezyPiket 1.2.0 dulu (kode ini) — jangan dibalik, klien confidential wajib secret juga saat login SSO.</li>
      <li>Panel Admin GezyLogin → Klien Aplikasi → <b>GezyPiket</b>: jadikan klien <b>confidential</b>, lalu buat <b>client_secret</b>.</li>
      <li>Salin secret itu ke <code>.env</code> GezyPiket sebagai <code>GEZYLOGIN_CLIENT_SECRET=…</code></li>
      <li>Restart layanan <code>muse-piket</code>, lalu kembali ke halaman ini.</li>
      </ol>`;

  const tombol = configured && !running
    ? `<div class="row">
      <form method="post" action="/admin/sinkronisasi/simulasi"><button class="btn ghost" style="width:100%">Simulasi (tidak menulis)</button></form>
      <form method="post" action="/admin/sinkronisasi/terapkan" onsubmit="return confirm('Sinkronkan data master dari GezyLogin sekarang? Data master lokal akan ditimpa pusat; jadwal piket, kartu QR, dan kehadiran tidak disentuh.')"><button class="btn" style="width:100%">Sinkronkan Sekarang</button></form>
      </div>
      <p class="muted">Jalankan Simulasi dulu dan periksa laporannya. Sinkronisasi berjalan di latar belakang; halaman ini memuat ulang sendiri sampai selesai.</p>`
    : running
      ? `<p><span class="pill warn">Berjalan</span> <span class="muted">Sinkronisasi ${esc(running.mode)} sejak ${esc(String(running.started_at).slice(0, 16))} sedang berjalan di latar belakang. Halaman dimuat ulang otomatis…</span></p>`
      : `<p class="muted">Tombol sinkronisasi aktif sesudah konfigurasi di atas selesai.</p>`;

  const laporanTerakhir = terakhir
    ? `<div class="card"><h2>Run terakhir — ${esc(terakhir.mode)} · ${esc(terakhir.status)}</h2>
      <p class="muted">Mulai ${esc(String(terakhir.started_at).slice(0, 16))}${terakhir.finished_at ? ` · selesai ${esc(String(terakhir.finished_at).slice(0, 16))}` : ''}</p>
      ${tabelHitungan(terakhir.counts)}
      ${Array.isArray(terakhir.errors) && terakhir.errors.length
        ? `<h2 style="margin-top:14px">Baris Gagal (${terakhir.errors.length})</h2><table><tr><th>Kelompok</th><th>Kunci</th><th>Pesan</th></tr>${terakhir.errors.map((e: any) => `<tr><td>${esc(LABEL_GRUP[e.entitas] ?? e.entitas)}</td><td>${esc(e.kunci)}</td><td>${esc(e.pesan)}</td></tr>`).join('')}</table>`
        : '<p class="muted">Tidak ada baris gagal.</p>'}
      ${Array.isArray(terakhir.catatan) && terakhir.catatan.length
        ? `<h2 style="margin-top:14px">Catatan</h2><ul class="muted">${terakhir.catatan.map((c: string) => `<li>${esc(c)}</li>`).join('')}</ul>`
        : ''}
      </div>`
    : '<div class="card"><p class="muted">Belum pernah sinkronisasi.</p></div>';

  const riwayat = runs.length
    ? `<div class="card"><h2>Riwayat</h2><table><tr><th>Mulai</th><th>Mode</th><th>Status</th><th>Selesai</th></tr>${runs.map((r: any) => `<tr><td>${esc(String(r.started_at).slice(0, 16))}</td><td>${esc(r.mode)}</td><td>${esc(r.status)}</td><td>${r.finished_at ? esc(String(r.finished_at).slice(0, 16)) : '—'}</td></tr>`).join('')}</table></div>`
    : '';

  const body = `<h1>Sinkronisasi</h1>${adminSubnav('sinkronisasi')}
  ${pesan ? `<div class="card"><p style="color:var(--ok)">${esc(pesan)}</p></div>` : ''}
  ${galat ? `<div class="card"><p style="color:var(--bad)">${esc(galat)}</p></div>` : ''}
  <div class="card"><h2>Data master GezyLogin → GezyPiket</h2>
  <p class="muted">Satu arah: periode aktif, kelas + wali, guru/staf, murid enrolmen aktif, dan ortu beserta relasinya ditarik dari pusat, termasuk <b>nomor HP (phone)</b> guru/murid/ortu untuk WA Perlu Dihubungi dan <b>jenis kelamin (L/P)</b> untuk sapaan Beranda Bpk./Ibu — pusat menang termasuk yang dikosongkan. Yang tidak disentuh: jadwal piket, kartu QR, sesi absensi harian, kehadiran, laporan, dan kata sandi lokal. Murid yang hilang dari pusat dinonaktifkan, tidak dihapus. Admin lokal murni tidak dinonaktifkan.</p>
  ${statusKonfig}
  <p>Nama sekolah tampil saat ini: <b>${esc(namaSekolahTampil())}</b> <span class="muted">(dari GezyLogin pusat, disegarkan saat Sinkronkan Sekarang; pusat mati memakai nama terakhir tersimpan. Kop cetak resmi surat izin pulang + kartu QR tetap pengaturan lokal <code>nama_sekolah</code>/<code>teks_kop_cetak</code>.)</span></p>
  <p>Teks footer tampil saat ini: <b>${esc(teksFooterTampil())}</b> <span class="muted">(baris pertama footer dari GezyLogin pusat, cache yang sama; pusat mati/field kosong memakai teks terakhir tersimpan atau bawaan. Baris Versi tetap versi aplikasi GezyPiket.)</span></p>
  ${tombol}
  </div>
  ${kartuSyncOtomatis(keadaanOtomatis)}
  ${laporanTerakhir}
  ${riwayat}`;
  const extra = running
    ? '<script>setTimeout(function(){location.reload()},3000)</script>'
    : '';
  return new Response(layout('Sinkronisasi', u, body, extra), { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
});

async function mulaiSinkronisasi(user: User | null, mode: 'simulasi' | 'terapkan', set: any) {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return new Response('Hanya admin', { status: 403 });
  if (!syncConfigured()) {
    set.headers.location = `/admin/sinkronisasi?galat=${encodeURIComponent('Belum dikonfigurasi: isi GEZYLOGIN_CLIENT_SECRET di .env lalu restart layanan.')}`;
    set.status = 302;
    return '';
  }
  const hasil = await startSync({
    mode,
    triggeredBy: { id: u.id, nama: u.nama },
    // Terapkan manual yang berhasil bersih meloloskan gerbang
    // sinkronisasi otomatis + melaporkan status 'manual' ke pusat
    // (1.12.0). Simulasi tidak dicatat.
    onSelesai: mode === 'terapkan'
      ? (report) => catatHasilSinkronisasiManual(report)
      : undefined,
  });
  const teks = hasil.started
    ? `Sinkronisasi ${mode} dimulai di latar belakang. Laporan muncul di halaman ini begitu selesai.`
    : 'Sinkronisasi lain sedang berjalan; tunggu sampai selesai.';
  set.headers.location = `/admin/sinkronisasi?pesan=${encodeURIComponent(teks)}`;
  set.status = 302;
  return '';
}

app.post('/admin/sinkronisasi/simulasi', async ({ user, set }) => mulaiSinkronisasi(user, 'simulasi', set));
app.post('/admin/sinkronisasi/terapkan', async ({ user, set }) => mulaiSinkronisasi(user, 'terapkan', set));

// Saklar Otomatis/Manual sinkronisasi otomatis (1.12.0). Beralih ke
// Otomatis langsung meminta satu cek (trigger 'mulai'); gerbang awal
// tetap berlaku — sebelum lolos tidak ada yang diterapkan.
app.post('/admin/sinkronisasi/mode', async ({ user, body, set }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return new Response('Hanya admin', { status: 403 });
  const mode = String((body as any)?.mode || '');
  if (mode !== 'otomatis' && mode !== 'manual') {
    set.headers.location = `/admin/sinkronisasi?galat=${encodeURIComponent('Mode sinkronisasi tidak dikenal; pilih Otomatis atau Manual.')}`;
    set.status = 302;
    return '';
  }
  try {
    await aturModeSyncOtomatis(mode);
  } catch {
    set.headers.location = `/admin/sinkronisasi?galat=${encodeURIComponent('Mode gagal disimpan — jalankan bun run migrate (migrasi 010) lalu restart layanan.')}`;
    set.status = 302;
    return '';
  }
  await logAktivitas(u.id, 'sinkronisasi_otomatis_mode', 'sync_otomatis_state', 1, null, { mode });
  if (mode === 'otomatis') void mintaCekSyncOtomatis('mulai').catch(() => {});
  const teks = mode === 'otomatis'
    ? 'Mode sinkronisasi Otomatis disimpan. Cek versi berjalan di latar belakang.'
    : 'Mode sinkronisasi Manual disimpan. Ketukan dan cek berkala tidak akan menerapkan apa pun.';
  set.headers.location = `/admin/sinkronisasi?pesan=${encodeURIComponent(teks)}`;
  set.status = 302;
  return '';
});

// ---------- Admin: Tautan SSO ----------
// Antrean login GezyLogin yang belum dikenal. Admin menautkan ke
// pengguna lokal yang SUDAH ADA lewat dropdown nama+username+peran
// (bukan input ID mentah); tidak ada pembuatan akun dari halaman ini.

function rolesPending(row: Row): string[] {
  try {
    const v = typeof row.roles === 'string' ? JSON.parse(row.roles) : row.roles;
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
}

app.get('/admin/tautan-sso', async ({ user, query }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return new Response('Hanya admin', { status: 403 });
  const pending = await q<Row>(
    "SELECT * FROM sso_tautan_pending WHERE status = 'PENDING' ORDER BY terakhir_terlihat DESC",
  );
  const ditolak = await q<Row>(
    "SELECT * FROM sso_tautan_pending WHERE status = 'DITOLAK' ORDER BY terakhir_terlihat DESC",
  );
  const kandidat = await q<Row>(
    'SELECT id, username, nama, peran FROM users WHERE aktif = 1 AND gezylogin_sub IS NULL ORDER BY peran, nama',
  );
  const tertaut = await q<Row>(
    'SELECT id, username, nama, peran, gezylogin_sub FROM users WHERE gezylogin_sub IS NOT NULL ORDER BY peran, nama',
  );
  const pesan = String((query as any).pesan || '');
  const galat = String((query as any).galat || '');

  const kartuPending = pending.map((row: any) => {
    const roles = rolesPending(row);
    const cocok = kandidat.filter((k: any) => peranCocok(k.peran, roles));
    const opsi = cocok
      .map((k: any) => `<option value="${k.id}">${esc(k.nama)} · ${esc(k.username)} · ${esc(k.peran)}</option>`)
      .join('');
    return `<div class="card"><h2>${esc(row.nama)} <span class="muted">(${esc(row.username)})</span></h2>
    <p class="muted">Peran GezyLogin: ${esc(roles.join(', ') || '—')} · Terakhir terlihat: ${esc(String(row.terakhir_terlihat).slice(0, 16))}</p>
    ${cocok.length
      ? `<form method="post" action="/admin/tautan-sso/tautkan">
      <input type="hidden" name="pendingId" value="${row.id}">
      <label>Tautkan ke pengguna GezyPiket</label>
      <select name="userId" required>${opsi}</select>
      <div class="row" style="margin-top:10px"><button class="btn">Tautkan</button></div></form>`
      : '<p style="color:var(--warn)">Tidak ada pengguna lokal aktif yang belum tertaut dengan peran yang cocok. Buat/betulkan pengguna lokalnya dulu di Admin → Pengguna.</p>'}
    <form method="post" action="/admin/tautan-sso/tolak" style="margin-top:10px">
      <input type="hidden" name="pendingId" value="${row.id}">
      <button class="btn danger">Tolak</button></form></div>`;
  }).join('');

  const barisDitolak = ditolak.map((row: any) => `<tr><td>${esc(row.nama)}<br><span class="muted">${esc(row.username)} · ${esc(rolesPending(row).join(', '))}</span></td>
    <td>${esc(String(row.terakhir_terlihat).slice(0, 16))}</td>
    <td><form method="post" action="/admin/tautan-sso/hapus"><input type="hidden" name="pendingId" value="${row.id}">
    <button class="btn ghost">Hapus (boleh pending lagi)</button></form></td></tr>`).join('');

  const body = `<h1>Tautan SSO</h1>${adminSubnav('tautan-sso')}
  ${pesan ? `<div class="card"><p style="color:var(--ok)">${esc(pesan)}</p></div>` : ''}
  ${galat ? `<div class="card"><p style="color:var(--bad)">${esc(galat)}</p></div>` : ''}
  <p class="muted">Login GezyLogin yang username-nya sama persis dan perannya cocok tertaut otomatis. Yang masuk antrean ini adalah yang belum dikenal — tautkan manual ke pengguna GezyPiket yang sudah ada. Sesudah ditautkan, login SSO berikutnya langsung masuk. Tautan yang salah (Baris Gagal sinkronisasi &quot;sudah tertaut ke akun GezyLogin lain&quot;) dilepas dengan tombol <b>Lepas tautan</b> pada daftar Sudah tertaut di bawah — sesi pengguna itu dicabut, lalu sinkronkan lagi supaya tertaut ke akun pusat yang benar.</p>
  ${kartuPending || '<div class="card"><p class="muted">Tidak ada antrean tautan SSO.</p></div>'}
  ${ditolak.length ? `<div class="card"><h2>Ditolak</h2><table><tr><th>Akun GezyLogin</th><th>Terakhir terlihat</th><th>Aksi</th></tr>${barisDitolak}</table></div>` : ''}
  <div class="card"><h2>Sudah tertaut (${tertaut.length})</h2>
  ${tertaut.length ? `<div class="tabel-gulir"><table><tr><th>Pengguna GezyPiket</th><th>Aksi</th></tr>${tertaut.map((x: any) => `<tr><td>${esc(x.nama)} <span class="pill">Tertaut pusat</span><br><span class="muted">${esc(x.username)} · ${esc(x.peran)} · akun pusat #${esc(x.gezylogin_sub)}</span></td><td>${formLepasTautan(x, 'tautan-sso')}</td></tr>`).join('')}</table></div>` : '<p class="muted">Belum ada pengguna yang tertaut ke GezyLogin.</p>'}</div>${skripLepasTautan()}`;
  return new Response(layout('Tautan SSO', u, body), { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
});

function kembaliTautanSso(set: any, kunci: 'pesan' | 'galat', teks: string) {
  set.headers.location = `/admin/tautan-sso?${kunci}=${encodeURIComponent(teks)}`;
  set.status = 302;
  return '';
}

app.post('/admin/tautan-sso/tautkan', async ({ user, body, set }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return new Response('Hanya admin', { status: 403 });
  const pendingId = Number((body as any).pendingId);
  const userId = Number((body as any).userId);
  const pending = await q1<Row>(
    "SELECT * FROM sso_tautan_pending WHERE id = ? AND status = 'PENDING'",
    [pendingId],
  );
  if (!pending) return kembaliTautanSso(set, 'galat', 'Antrean tautan tidak ditemukan atau sudah diproses.');
  const target = await q1<User>('SELECT * FROM users WHERE id = ?', [userId]);
  if (!target || !target.aktif) return kembaliTautanSso(set, 'galat', 'Pengguna GezyPiket tidak ditemukan atau nonaktif.');
  if (target.gezylogin_sub) {
    return kembaliTautanSso(set, 'galat', `${target.nama} (${target.username}) sudah tertaut ke akun GezyLogin lain (akun pusat #${target.gezylogin_sub}). Lepas dulu tautannya dengan tombol Lepas tautan pada daftar Sudah tertaut di bawah, lalu tautkan lagi.`);
  }
  const sudah = await q1<Row>('SELECT id, nama, username FROM users WHERE gezylogin_sub = ?', [pending.gezylogin_sub]);
  if (sudah) {
    return kembaliTautanSso(set, 'galat', `Akun GezyLogin ${pending.username} sudah tertaut ke ${sudah.nama} (${sudah.username}). Bila tautan itu yang salah, lepas dengan tombol Lepas tautan pada baris ${sudah.username} di daftar Sudah tertaut di bawah, lalu tautkan lagi.`);
  }
  if (!peranCocok(target.peran, rolesPending(pending))) {
    return kembaliTautanSso(set, 'galat', `Peran tidak cocok: GezyLogin ${rolesPending(pending).join(', ') || '—'} vs GezyPiket ${target.peran}.`);
  }
  const r: any = await q(
    'UPDATE users SET gezylogin_sub = ? WHERE id = ? AND gezylogin_sub IS NULL',
    [pending.gezylogin_sub, target.id],
  );
  if (!r || Number(r.affectedRows) !== 1) {
    return kembaliTautanSso(set, 'galat', 'Penautan gagal karena data berubah; muat ulang halaman lalu coba lagi.');
  }
  await q('DELETE FROM sso_tautan_pending WHERE id = ?', [pending.id]);
  await logAktivitas(u.id, 'taut_sso_admin', 'users', target.id, null, { username: pending.username });
  return kembaliTautanSso(set, 'pesan', `${pending.nama} (${pending.username}) tertaut ke ${target.nama} (${target.username} · ${target.peran}). Login SSO berikutnya langsung masuk.`);
});

app.post('/admin/tautan-sso/tolak', async ({ user, body, set }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return new Response('Hanya admin', { status: 403 });
  const pending = await q1<Row>('SELECT * FROM sso_tautan_pending WHERE id = ?', [Number((body as any).pendingId)]);
  if (!pending) return kembaliTautanSso(set, 'galat', 'Antrean tautan tidak ditemukan.');
  await q("UPDATE sso_tautan_pending SET status = 'DITOLAK' WHERE id = ?", [pending.id]);
  await logAktivitas(u.id, 'tolak_sso_pending', 'sso_tautan_pending', pending.id, null, { username: pending.username });
  return kembaliTautanSso(set, 'pesan', `Tautan ${pending.nama} (${pending.username}) ditolak. Hapus barisnya di daftar Ditolak bila kelak boleh mengantre lagi.`);
});

app.post('/admin/tautan-sso/hapus', async ({ user, body, set }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return new Response('Hanya admin', { status: 403 });
  const pending = await q1<Row>('SELECT * FROM sso_tautan_pending WHERE id = ?', [Number((body as any).pendingId)]);
  if (!pending) return kembaliTautanSso(set, 'galat', 'Baris tautan tidak ditemukan.');
  await q('DELETE FROM sso_tautan_pending WHERE id = ?', [pending.id]);
  await logAktivitas(u.id, 'hapus_sso_pending', 'sso_tautan_pending', pending.id, null, { username: pending.username });
  return kembaliTautanSso(set, 'pesan', `Baris ${pending.nama} (${pending.username}) dihapus; login SSO berikutnya akan mengantre lagi bila belum tertaut.`);
});

app.post('/admin/kelas', async ({ user, body, set }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return new Response('Hanya admin', { status: 403 });
  const tolak = tolakBacaSajaMaster(u);
  if (tolak) return tolak;
  await q('INSERT INTO kelas (nama, tahun_ajaran) VALUES (?, ?)', [(body as any).nama, (body as any).tahun_ajaran || '2026/2027']);
  set.headers.location = `/admin/kelas?pesan=${encodeURIComponent(`Kelas ${(body as any).nama} ditambahkan.`)}`;
  set.status = 302;
  return '';
});

app.post('/admin/pengguna', async ({ user, body, set }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return new Response('Hanya admin', { status: 403 });
  const tolak = tolakBacaSajaMaster(u);
  if (tolak) return tolak;
  const b = body as any;
  await q('INSERT INTO users (username, password_hash, nama, peran, harus_ganti_sandi) VALUES (?, ?, ?, ?, 1)', [b.username, await hashPassword(b.password), b.nama, b.peran]);
  set.headers.location = `/admin/pengguna?pesan=${encodeURIComponent(`Pengguna ${b.nama} (${b.username}) ditambahkan.`)}`;
  set.status = 302;
  return '';
});


// ---------- Admin: ubah/hapus pengguna & kelas (1.16.0) ----------
// Melengkapi CRUD lokal supaya GezyPiket utuh dipakai berdiri
// sendiri tanpa GezyLogin. Saklar baca-saja 1.15.0 mengunci
// ubah/hapus ini juga; reset kata sandi dan nonaktifkan/aktifkan
// akun tetap boleh sebagai tuas darurat. Pengguna/kelas tertaut
// pusat boleh diubah lokal saat saklar Aktif, tetapi diberi tanda:
// sinkronisasi berikutnya menimpa dari pusat. Hapus hanya untuk
// baris tanpa riwayat; yang berriwayat ditolak beralasan dan
// disarankan nonaktifkan (pengguna) — riwayat absensi tidak
// pernah ikut terhapus diam-diam.

const PERAN_PENGGUNA = ['ADMIN', 'GURU', 'MURID', 'ORTU'] as const;

function kembaliDaftar(set: any, daftar: 'pengguna' | 'kelas', kunci: 'pesan' | 'galat', teks: string): string {
  set.headers.location = `/admin/${daftar}?${kunci}=${encodeURIComponent(teks)}`;
  set.status = 302;
  return '';
}

function kembaliUbah(set: any, daftar: 'pengguna' | 'kelas', id: number, kunci: 'pesan' | 'galat', teks: string): string {
  set.headers.location = `/admin/${daftar}/${id}/ubah?${kunci}=${encodeURIComponent(teks)}`;
  set.status = 302;
  return '';
}

async function jumlahAdminAktif(): Promise<number> {
  const r = await q1<Row>("SELECT COUNT(*) AS n FROM users WHERE peran = 'ADMIN' AND aktif = 1");
  return Number(r?.n ?? 0);
}

/**
 * Alasan pengguna tidak boleh dihapus (riwayat/jabatan yang masih
 * menempel). Sesi login, log aktivitas, dan riwayat sinkronisasi
 * tidak memblokir: FK-nya CASCADE/SET NULL dan log tetap terbaca
 * tanpa penggunanya.
 */
async function penghalangHapusPengguna(id: number): Promise<string[]> {
  const cek: Array<[string, string]> = [
    ['SELECT COUNT(*) AS n FROM murid WHERE user_id = ?', 'akun murid tertaut ke data murid'],
    ['SELECT COUNT(*) AS n FROM ortu_murid WHERE ortu_user_id = ?', 'relasi orang tua–murid'],
    ['SELECT COUNT(*) AS n FROM kelas WHERE wali_kelas_id = ?', 'masih wali kelas'],
    ['SELECT COUNT(*) AS n FROM jadwal_piket WHERE guru_id = ?', 'jadwal piket'],
    ['SELECT COUNT(*) AS n FROM jadwal WHERE guru_id = ?', 'jadwal pelajaran lama'],
    ['SELECT COUNT(*) AS n FROM sesi_absensi WHERE dibuka_oleh = ?', 'sesi absensi yang dibuka'],
    ['SELECT COUNT(*) AS n FROM kehadiran WHERE dicatat_oleh = ?', 'kehadiran/koreksi yang dicatat'],
    ['SELECT COUNT(*) AS n FROM izin_pulang WHERE disetujui_oleh = ?', 'izin pulang yang disetujui'],
    ['SELECT COUNT(*) AS n FROM laporan_harian WHERE wali_kelas_id = ?', 'laporan harian'],
    ['SELECT COUNT(*) AS n FROM wa_hubungi_log WHERE oleh_user_id = ?', 'catatan WA Perlu Dihubungi'],
  ];
  const alasan: string[] = [];
  for (const [sql, label] of cek) {
    const r = await q1<Row>(sql, [id]);
    const n = Number(r?.n ?? 0);
    if (n > 0) alasan.push(`${label} (${n})`);
  }
  return alasan;
}

/** Alasan kelas tidak boleh dihapus: hanya kelas kosong yang boleh. */
async function penghalangHapusKelas(id: number): Promise<string[]> {
  const cek: Array<[string, string]> = [
    ['SELECT COUNT(*) AS n FROM murid WHERE kelas_id = ?', 'murid'],
    ['SELECT COUNT(*) AS n FROM sesi_absensi WHERE kelas_id = ?', 'sesi absensi'],
    ['SELECT COUNT(*) AS n FROM jadwal WHERE kelas_id = ?', 'jadwal pelajaran lama'],
    ['SELECT COUNT(*) AS n FROM laporan_harian WHERE kelas_id = ?', 'laporan harian'],
    ['SELECT COUNT(*) AS n FROM izin_pulang WHERE kelas_id = ?', 'izin pulang'],
  ];
  const alasan: string[] = [];
  for (const [sql, label] of cek) {
    const r = await q1<Row>(sql, [id]);
    const n = Number(r?.n ?? 0);
    if (n > 0) alasan.push(`${label} (${n})`);
  }
  return alasan;
}

app.get('/admin/pengguna/:id/ubah', async ({ user, params, query }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return new Response('Hanya admin', { status: 403 });
  const id = Number(params.id);
  const target = Number.isInteger(id)
    ? await q1<Row>('SELECT id, username, nama, peran, aktif, phone, jenis_kelamin, gezylogin_sub FROM users WHERE id = ?', [id])
    : null;
  if (!target) return new Response('Pengguna tidak ditemukan', { status: 404 });
  const kelolaAktif = kelolaMasterLokalAktif();
  const penghalang = kelolaAktif ? await penghalangHapusPengguna(id) : [];
  const isi = `${kartuPesan(String((query as any).pesan || ''), String((query as any).galat || ''))}
  ${bannerBacaSajaMaster()}
  <p><a href="/admin/pengguna">← Kembali ke daftar pengguna</a></p>
  ${target.gezylogin_sub ? `<div class="card"><h2>Tautan SSO</h2><p class="muted">Pengguna ini <b>tertaut pusat</b> (GezyLogin, akun pusat #${esc(target.gezylogin_sub)}). Ubahan lokal di bawah akan <b>ditimpa sinkronisasi berikutnya</b> dari pusat; betulkan data resminya di Panel Admin GezyLogin. Bila tautannya salah (Baris Gagal sinkronisasi &quot;sudah tertaut ke akun GezyLogin lain&quot;), lepas tautannya di sini — sesi pengguna ini dicabut, lalu sinkronkan lagi supaya tertaut ke akun pusat yang benar. Tetap boleh saat baca-saja sebagai tuas darurat.</p>${formLepasTautan(target, 'pengguna')}</div>${skripLepasTautan()}` : ''}
  ${kelolaAktif ? `<div class="card"><h2>Ubah pengguna</h2>
  <form method="post" action="/admin/pengguna/${id}/ubah"><div class="row">
  <input name="username" value="${esc(target.username)}" placeholder="Username" required>
  <input name="nama" value="${esc(target.nama)}" placeholder="Nama" required>
  <select name="peran">${PERAN_PENGGUNA.map((p) => `<option${p === target.peran ? ' selected' : ''}>${p}</option>`).join('')}</select>
  <input name="phone" value="${esc(target.phone ?? '')}" placeholder="Nomor HP (boleh kosong)">
  <select name="jenis_kelamin"><option value="">Jenis kelamin: belum diisi</option><option value="L"${target.jenis_kelamin === 'L' ? ' selected' : ''}>Laki-laki</option><option value="P"${target.jenis_kelamin === 'P' ? ' selected' : ''}>Perempuan</option></select>
  </div><button class="btn" style="margin-top:10px">Simpan perubahan</button></form></div>` : ''}
  <div class="card"><h2>Reset kata sandi</h2>
  <p class="muted">Kata sandi baru wajib diganti pengguna saat login berikutnya; sesi login lamanya dicabut.${kelolaAktif ? '' : ' Tetap boleh saat baca-saja sebagai tuas darurat.'}</p>
  <form method="post" action="/admin/pengguna/${id}/reset-sandi"
    data-pesan="Reset kata sandi ${esc(target.nama)} (${esc(target.username)})? Sesi login lamanya dicabut dan ia wajib mengganti kata sandi saat login berikutnya."
    onsubmit="return confirm(this.dataset.pesan)"><div class="row">
  ${fieldSandi('name="password" placeholder="Kata sandi baru (minimal 6 karakter)" autocomplete="new-password" required')}
  </div><button class="btn" style="margin-top:10px">Reset kata sandi</button></form></div>
  <div class="card"><h2>${target.aktif ? 'Nonaktifkan' : 'Aktifkan'} akun</h2>
  <p class="muted">Status sekarang: <b>${target.aktif ? 'Aktif' : 'Nonaktif'}</b>.${target.aktif ? ' Pengguna nonaktif tidak bisa login; riwayatnya tetap utuh.' : ' Pengguna aktif kembali bisa login.'}${kelolaAktif ? '' : ' Tetap boleh saat baca-saja sebagai tuas darurat.'}</p>
  <form method="post" action="/admin/pengguna/${id}/aktif"
    data-pesan="${target.aktif ? 'Nonaktifkan' : 'Aktifkan'} akun ${esc(target.nama)} (${esc(target.username)})?"
    onsubmit="return confirm(this.dataset.pesan)">
  <input type="hidden" name="aktif" value="${target.aktif ? '0' : '1'}">
  <button class="btn ${target.aktif ? 'danger' : ''}">${target.aktif ? 'Nonaktifkan akun' : 'Aktifkan akun'}</button></form></div>
  ${kelolaAktif ? `<div class="card"><h2>Hapus pengguna</h2>
  ${penghalang.length
    ? `<p class="muted">Pengguna ini <b>tidak bisa dihapus</b> karena masih punya: ${esc(penghalang.join(', '))}. Nonaktifkan akunnya saja supaya riwayat tetap utuh.</p>`
    : `<p class="muted">Pengguna ini belum punya riwayat, jadi boleh dihapus permanen. Tindakan ini tidak bisa dibatalkan.</p>
  <form method="post" action="/admin/pengguna/${id}/hapus"
    data-pesan="Hapus permanen pengguna ${esc(target.nama)} (${esc(target.username)})? Tindakan ini tidak bisa dibatalkan."
    onsubmit="return confirm(this.dataset.pesan)">
  <button class="btn danger">Hapus pengguna</button></form>`}
  </div>` : ''}`;
  return adminHalaman(`Ubah Pengguna: ${target.nama}`, u, 'pengguna', isi);
});

app.post('/admin/pengguna/:id/ubah', async ({ user, params, body, set }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return new Response('Hanya admin', { status: 403 });
  const tolak = tolakBacaSajaMaster(u);
  if (tolak) return tolak;
  const id = Number(params.id);
  const target = Number.isInteger(id) ? await q1<Row>('SELECT * FROM users WHERE id = ?', [id]) : null;
  if (!target) return kembaliDaftar(set, 'pengguna', 'galat', 'Pengguna tidak ditemukan.');
  const b = body as any;
  const username = String(b.username || '').trim();
  const nama = String(b.nama || '').trim();
  const peran = String(b.peran || '');
  const phone = String(b.phone || '').trim() || null;
  const jenisKelamin = ['L', 'P'].includes(String(b.jenis_kelamin || '')) ? String(b.jenis_kelamin) : null;
  if (!username || !nama) return kembaliUbah(set, 'pengguna', id, 'galat', 'Username dan nama wajib diisi.');
  if (!(PERAN_PENGGUNA as readonly string[]).includes(peran)) {
    return kembaliUbah(set, 'pengguna', id, 'galat', 'Peran tidak dikenal.');
  }
  const bentrok = await q1<Row>('SELECT id, nama FROM users WHERE username = ? AND id <> ?', [username, id]);
  if (bentrok) {
    return kembaliUbah(set, 'pengguna', id, 'galat', `Username ${username} sudah dipakai ${bentrok.nama}; pilih username lain.`);
  }
  if (target.peran === 'ADMIN' && peran !== 'ADMIN') {
    if (id === u.id) {
      return kembaliUbah(set, 'pengguna', id, 'galat', 'Anda tidak bisa menurunkan peran admin Anda sendiri; minta admin lain yang mengubahnya.');
    }
    if (target.aktif && (await jumlahAdminAktif()) <= 1) {
      return kembaliUbah(set, 'pengguna', id, 'galat', 'Ini admin aktif terakhir; angkat admin lain dulu sebelum menurunkan perannya.');
    }
  }
  await q(
    'UPDATE users SET username = ?, nama = ?, peran = ?, phone = ?, jenis_kelamin = ? WHERE id = ?',
    [username, nama, peran, phone, jenisKelamin, id],
  );
  if (peran !== target.peran) {
    // Peran berubah: sesi lama dicabut supaya hak barunya berlaku
    // bersih sejak login berikutnya.
    await q('DELETE FROM sessions WHERE user_id = ?', [id]);
  }
  await logAktivitas(u.id, 'ubah_pengguna', 'users', id,
    { username: target.username, nama: target.nama, peran: target.peran, phone: target.phone, jenis_kelamin: target.jenis_kelamin },
    { username, nama, peran, phone, jenis_kelamin: jenisKelamin });
  return kembaliDaftar(set, 'pengguna', 'pesan',
    `Pengguna ${nama} (${username}) diperbarui.${target.gezylogin_sub ? ' Catatan: pengguna tertaut pusat, sinkronisasi berikutnya menimpa dari GezyLogin.' : ''}`);
});

app.post('/admin/pengguna/:id/hapus', async ({ user, params, set }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return new Response('Hanya admin', { status: 403 });
  const tolak = tolakBacaSajaMaster(u);
  if (tolak) return tolak;
  const id = Number(params.id);
  const target = Number.isInteger(id) ? await q1<Row>('SELECT * FROM users WHERE id = ?', [id]) : null;
  if (!target) return kembaliDaftar(set, 'pengguna', 'galat', 'Pengguna tidak ditemukan.');
  if (id === u.id) {
    return kembaliUbah(set, 'pengguna', id, 'galat', 'Anda tidak bisa menghapus akun Anda sendiri.');
  }
  if (target.peran === 'ADMIN' && target.aktif && (await jumlahAdminAktif()) <= 1) {
    return kembaliUbah(set, 'pengguna', id, 'galat', 'Ini admin aktif terakhir; angkat admin lain dulu sebelum menghapusnya.');
  }
  const penghalang = await penghalangHapusPengguna(id);
  if (penghalang.length) {
    return kembaliUbah(set, 'pengguna', id, 'galat',
      `Pengguna ${target.nama} tidak bisa dihapus karena masih punya: ${penghalang.join(', ')}. Nonaktifkan akunnya saja supaya riwayat tetap utuh.`);
  }
  await logAktivitas(u.id, 'hapus_pengguna', 'users', id,
    { username: target.username, nama: target.nama, peran: target.peran }, null);
  await q('DELETE FROM users WHERE id = ?', [id]);
  return kembaliDaftar(set, 'pengguna', 'pesan', `Pengguna ${target.nama} (${target.username}) dihapus.`);
});

// Tuas darurat: reset sandi + aktif/nonaktif + lepas tautan SSO
// TIDAK dikunci saklar baca-saja.
app.post('/admin/pengguna/:id/reset-sandi', async ({ user, params, body, set }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return new Response('Hanya admin', { status: 403 });
  const id = Number(params.id);
  const target = Number.isInteger(id) ? await q1<Row>('SELECT * FROM users WHERE id = ?', [id]) : null;
  if (!target) return kembaliDaftar(set, 'pengguna', 'galat', 'Pengguna tidak ditemukan.');
  const pw = String((body as any).password || '');
  if (pw.length < 6) {
    return kembaliUbah(set, 'pengguna', id, 'galat', 'Kata sandi baru minimal 6 karakter.');
  }
  await q('UPDATE users SET password_hash = ?, harus_ganti_sandi = 1 WHERE id = ?', [await hashPassword(pw), id]);
  await q('DELETE FROM sessions WHERE user_id = ?', [id]);
  await logAktivitas(u.id, 'reset_sandi_pengguna', 'users', id, null, { username: target.username });
  return kembaliDaftar(set, 'pengguna', 'pesan',
    `Kata sandi ${target.nama} (${target.username}) direset; ia wajib menggantinya saat login berikutnya.`);
});

app.post('/admin/pengguna/:id/aktif', async ({ user, params, body, set }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return new Response('Hanya admin', { status: 403 });
  const id = Number(params.id);
  const target = Number.isInteger(id) ? await q1<Row>('SELECT * FROM users WHERE id = ?', [id]) : null;
  if (!target) return kembaliDaftar(set, 'pengguna', 'galat', 'Pengguna tidak ditemukan.');
  const aktif = String((body as any).aktif || '') === '1' ? 1 : 0;
  if (!aktif) {
    if (id === u.id) {
      return kembaliUbah(set, 'pengguna', id, 'galat', 'Anda tidak bisa menonaktifkan akun Anda sendiri.');
    }
    if (target.peran === 'ADMIN' && target.aktif && (await jumlahAdminAktif()) <= 1) {
      return kembaliUbah(set, 'pengguna', id, 'galat', 'Ini admin aktif terakhir; angkat admin lain dulu sebelum menonaktifkannya.');
    }
  }
  await q('UPDATE users SET aktif = ? WHERE id = ?', [aktif, id]);
  if (!aktif) await q('DELETE FROM sessions WHERE user_id = ?', [id]);
  await logAktivitas(u.id, aktif ? 'aktifkan_pengguna' : 'nonaktifkan_pengguna', 'users', id,
    { aktif: Number(target.aktif) }, { aktif, username: target.username });
  return kembaliDaftar(set, 'pengguna', 'pesan',
    `Akun ${target.nama} (${target.username}) ${aktif ? 'diaktifkan kembali' : 'dinonaktifkan'}.`);
});

// Lepas tautan SSO pengguna lokal (1.17.2, khusus admin): membetulkan
// Baris Gagal sinkronisasi "sudah tertaut ke akun GezyLogin lain" —
// gezylogin_sub dikosongkan, sesi pengguna itu dicabut, tercatat di
// log aktivitas; peran lokal tidak diubah. Sesudah dilepas,
// sinkronisasi berikutnya menautkan baris itu ke akun pusat yang
// benar (atau login SSO berikutnya menautkan ulang/pending).
app.post('/admin/pengguna/:id/lepas-tautan', async ({ user, params, body, set }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return new Response('Hanya admin', { status: 403 });
  const kembali = String((body as any).kembali || '') === 'tautan-sso'
    ? (kunci: 'pesan' | 'galat', teks: string) => kembaliTautanSso(set, kunci, teks)
    : (kunci: 'pesan' | 'galat', teks: string) => kembaliDaftar(set, 'pengguna', kunci, teks);
  const id = Number(params.id);
  const target = Number.isInteger(id) ? await q1<Row>('SELECT * FROM users WHERE id = ?', [id]) : null;
  if (!target) return kembali('galat', 'Pengguna tidak ditemukan.');
  if (!target.gezylogin_sub) {
    return kembali('galat', `${target.nama} (${target.username}) tidak tertaut ke GezyLogin, jadi tidak ada tautan yang dilepas.`);
  }
  const subLama = String(target.gezylogin_sub);
  const r: any = await q(
    'UPDATE users SET gezylogin_sub = NULL WHERE id = ? AND gezylogin_sub = ?',
    [id, subLama],
  );
  if (!r || Number(r.affectedRows) !== 1) {
    return kembali('galat', `Tautan ${target.nama} (${target.username}) baru saja berubah; muat ulang daftar lalu coba lagi.`);
  }
  await q('DELETE FROM sessions WHERE user_id = ?', [id]);
  await logAktivitas(u.id, 'lepas_tautan_sso', 'users', id,
    { username: target.username, nama: target.nama, gezylogin_sub: subLama },
    { gezylogin_sub: null });
  return kembali('pesan',
    `Tautan GezyLogin ${target.nama} (${target.username}, akun pusat #${subLama}) dilepas dan sesinya dicabut. Jalankan Sinkronkan Sekarang di Admin > Sinkronisasi untuk menautkannya ke akun pusat yang benar.`);
});

app.get('/admin/kelas/:id/ubah', async ({ user, params, query }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return new Response('Hanya admin', { status: 403 });
  const id = Number(params.id);
  const target = Number.isInteger(id)
    ? await q1<Row>(
        `SELECT k.*, (SELECT COUNT(*) FROM murid m WHERE m.kelas_id = k.id AND m.aktif = 1) AS jumlah_murid
         FROM kelas k WHERE k.id = ?`, [id])
    : null;
  if (!target) return new Response('Kelas tidak ditemukan', { status: 404 });
  const kelolaAktif = kelolaMasterLokalAktif();
  const guru = await q<Row>(
    "SELECT id, username, nama FROM users WHERE peran = 'GURU' AND (aktif = 1 OR id = ?) ORDER BY nama",
    [target.wali_kelas_id ?? 0],
  );
  const penghalang = kelolaAktif ? await penghalangHapusKelas(id) : [];
  const isi = `${kartuPesan(String((query as any).pesan || ''), String((query as any).galat || ''))}
  ${bannerBacaSajaMaster()}
  <p><a href="/admin/kelas">← Kembali ke daftar kelas</a></p>
  ${target.central_id ? `<div class="card"><p class="muted">Kelas ini <b>tertaut pusat</b> (GezyLogin). Ubahan lokal di bawah akan <b>ditimpa sinkronisasi berikutnya</b> dari pusat; betulkan data resminya di Panel Admin GezyLogin.</p></div>` : ''}
  ${kelolaAktif ? `<div class="card"><h2>Ubah kelas</h2>
  <p class="muted">${target.jumlah_murid} murid aktif di kelas ini.</p>
  <form method="post" action="/admin/kelas/${id}/ubah"><div class="row">
  <input name="nama" value="${esc(target.nama)}" placeholder="Nama kelas, mis. VII-6" required>
  <input name="tahun_ajaran" value="${esc(target.tahun_ajaran ?? '')}" placeholder="Tahun ajaran, mis. 2026/2027">
  <input name="semester" value="${esc(target.semester ?? '')}" placeholder="Semester (boleh kosong)">
  <select name="wali_kelas_id"><option value="">Wali kelas: belum ada</option>${guru.map((g: any) => `<option value="${g.id}"${Number(target.wali_kelas_id) === Number(g.id) ? ' selected' : ''}>${esc(g.nama)} (${esc(g.username)})</option>`).join('')}</select>
  </div><button class="btn" style="margin-top:10px">Simpan perubahan</button></form></div>
  <div class="card"><h2>Hapus kelas</h2>
  ${penghalang.length
    ? `<p class="muted">Kelas ini <b>tidak bisa dihapus</b> karena masih berisi: ${esc(penghalang.join(', '))}. Hanya kelas kosong tanpa murid dan tanpa sesi absensi yang boleh dihapus.</p>`
    : `<p class="muted">Kelas ini kosong (tanpa murid dan tanpa sesi absensi), jadi boleh dihapus permanen. Tindakan ini tidak bisa dibatalkan.</p>
  <form method="post" action="/admin/kelas/${id}/hapus"
    data-pesan="Hapus permanen kelas ${esc(target.nama)}? Tindakan ini tidak bisa dibatalkan."
    onsubmit="return confirm(this.dataset.pesan)">
  <button class="btn danger">Hapus kelas</button></form>`}
  </div>` : ''}`;
  return adminHalaman(`Ubah Kelas: ${target.nama}`, u, 'kelas', isi);
});

app.post('/admin/kelas/:id/ubah', async ({ user, params, body, set }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return new Response('Hanya admin', { status: 403 });
  const tolak = tolakBacaSajaMaster(u);
  if (tolak) return tolak;
  const id = Number(params.id);
  const target = Number.isInteger(id) ? await q1<Row>('SELECT * FROM kelas WHERE id = ?', [id]) : null;
  if (!target) return kembaliDaftar(set, 'kelas', 'galat', 'Kelas tidak ditemukan.');
  const b = body as any;
  const nama = String(b.nama || '').trim();
  const tahunAjaran = String(b.tahun_ajaran || '').trim() || target.tahun_ajaran;
  const semester = String(b.semester || '').trim() || null;
  const waliId = Number(b.wali_kelas_id) || null;
  if (!nama) return kembaliUbah(set, 'kelas', id, 'galat', 'Nama kelas wajib diisi.');
  if (waliId !== null) {
    const wali = await q1<Row>("SELECT id, nama FROM users WHERE id = ? AND peran = 'GURU'", [waliId]);
    if (!wali) return kembaliUbah(set, 'kelas', id, 'galat', 'Wali kelas harus guru yang terdaftar; pilih dari daftar nama.');
  }
  await q(
    'UPDATE kelas SET nama = ?, tahun_ajaran = ?, semester = ?, wali_kelas_id = ? WHERE id = ?',
    [nama, tahunAjaran, semester, waliId, id],
  );
  await logAktivitas(u.id, 'ubah_kelas', 'kelas', id,
    { nama: target.nama, tahun_ajaran: target.tahun_ajaran, semester: target.semester, wali_kelas_id: target.wali_kelas_id },
    { nama, tahun_ajaran: tahunAjaran, semester, wali_kelas_id: waliId });
  return kembaliDaftar(set, 'kelas', 'pesan',
    `Kelas ${nama} diperbarui.${target.central_id ? ' Catatan: kelas tertaut pusat, sinkronisasi berikutnya menimpa dari GezyLogin.' : ''}`);
});

app.post('/admin/kelas/:id/hapus', async ({ user, params, set }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return new Response('Hanya admin', { status: 403 });
  const tolak = tolakBacaSajaMaster(u);
  if (tolak) return tolak;
  const id = Number(params.id);
  const target = Number.isInteger(id) ? await q1<Row>('SELECT * FROM kelas WHERE id = ?', [id]) : null;
  if (!target) return kembaliDaftar(set, 'kelas', 'galat', 'Kelas tidak ditemukan.');
  const penghalang = await penghalangHapusKelas(id);
  if (penghalang.length) {
    return kembaliUbah(set, 'kelas', id, 'galat',
      `Kelas ${target.nama} tidak bisa dihapus karena masih berisi: ${penghalang.join(', ')}. Hanya kelas kosong yang boleh dihapus.`);
  }
  await logAktivitas(u.id, 'hapus_kelas', 'kelas', id,
    { nama: target.nama, tahun_ajaran: target.tahun_ajaran }, null);
  await q('DELETE FROM kelas WHERE id = ?', [id]);
  return kembaliDaftar(set, 'kelas', 'pesan', `Kelas ${target.nama} dihapus.`);
});

app.post('/admin/piket', async ({ user, body, set }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return new Response('Hanya admin', { status: 403 });
  const b = body as any;
  const kembaliPiket = (kunci: 'pesan' | 'galat', teks: string) => {
    set.headers.location = `/admin/jadwal-piket?${kunci}=${encodeURIComponent(teks)}`;
    set.status = 302;
    return '';
  };
  const hari = Number(b.hari);
  if (!Number.isInteger(hari) || hari < 1 || hari > 6) {
    return kembaliPiket('galat', 'Hari piket harus Senin–Sabtu.');
  }
  const guru = await q1<Row>('SELECT id, nama, peran FROM users WHERE id = ?', [b.guru_id]);
  if (!guru || guru.peran !== 'GURU') {
    return kembaliPiket('galat', 'Guru piket tidak ditemukan atau bukan guru.');
  }
  const sudahHari = await q1('SELECT id FROM jadwal_piket WHERE hari = ? AND guru_id = ?', [hari, guru.id]);
  if (sudahHari) {
    return kembaliPiket('galat', `Guru ${guru.nama} sudah terjadwal piket hari ${namaHari(hari)}.`);
  }
  const hariLain = await q1<Row>('SELECT hari FROM jadwal_piket WHERE guru_id = ?', [guru.id]);
  if (hariLain) {
    return kembaliPiket('galat', `Guru ${guru.nama} sudah piket hari ${namaHari(hariLain.hari)} — satu guru hanya satu hari piket per minggu.`);
  }
  const jumlahHari = await q1<Row>('SELECT COUNT(*) AS n FROM jadwal_piket WHERE hari = ?', [hari]);
  if (Number(jumlahHari?.n || 0) >= MAKS_PIKET_PER_HARI) {
    return kembaliPiket('galat', `Hari ${namaHari(hari)} sudah berisi ${MAKS_PIKET_PER_HARI} guru piket (batas maksimal per hari).`);
  }
  try {
    await q('INSERT INTO jadwal_piket (hari, guru_id) VALUES (?, ?)', [hari, guru.id]);
  } catch (e: any) {
    if (e?.errno === 1062) {
      return kembaliPiket('galat', 'Jadwal piket bentrok: guru atau hari itu sudah terdaftar.');
    }
    throw e;
  }
  return kembaliPiket('pesan', `Guru ${guru.nama} terjadwal piket hari ${namaHari(hari)}.`);
});

// Ubah hari / hapus jadwal piket per baris (1.7.2): guru kadang ganti
// hari piket. Khusus ADMIN. Update baris yang sama (guru tetap satu
// baris, UNIQUE(guru_id) utuh), batas 20 guru/hari tujuan ditegakkan;
// tukar hari dua guru bisa berurutan tanpa bentrok. Hapus hanya
// jadwalnya, bukan penggunanya; data absensi/izin yang sudah tercatat
// tidak disentuh.
async function barisJadwalPiket(id: number) {
  return q1<Row>(
    `SELECT jp.id, jp.hari, jp.guru_id, u.nama AS guru_nama, u.username AS guru_username
     FROM jadwal_piket jp JOIN users u ON u.id = jp.guru_id WHERE jp.id = ?`,
    [id],
  );
}

app.post('/admin/jadwal-piket/:id/ubah', async ({ user, params, body, set }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return new Response('Hanya admin', { status: 403 });
  const kembali = (kunci: 'pesan' | 'galat', teks: string) => {
    set.headers.location = `/admin/jadwal-piket?${kunci}=${encodeURIComponent(teks)}`;
    set.status = 302;
    return '';
  };
  const id = Number(params.id);
  const hariBaru = Number((body as any).hari);
  if (!Number.isInteger(id) || id <= 0) {
    return kembali('galat', 'Jadwal piket tidak ditemukan.');
  }
  if (!Number.isInteger(hariBaru) || hariBaru < 1 || hariBaru > 6) {
    return kembali('galat', 'Hari piket harus Senin–Sabtu.');
  }
  const baris = await barisJadwalPiket(id);
  if (!baris) return kembali('galat', 'Jadwal piket tidak ditemukan (mungkin sudah dihapus).');
  const hariLama = Number(baris.hari);
  if (hariBaru === hariLama) {
    return kembali('pesan', `Guru ${baris.guru_nama} tetap piket hari ${namaHari(hariLama)} — tidak ada perubahan.`);
  }
  const jumlahTujuan = await q1<Row>(
    'SELECT COUNT(*) AS n FROM jadwal_piket WHERE hari = ? AND id <> ?',
    [hariBaru, id],
  );
  if (Number(jumlahTujuan?.n || 0) >= MAKS_PIKET_PER_HARI) {
    return kembali('galat', `Hari ${namaHari(hariBaru)} sudah berisi ${MAKS_PIKET_PER_HARI} guru piket (batas maksimal per hari) — jadwal ${baris.guru_nama} tidak diubah.`);
  }
  try {
    await q('UPDATE jadwal_piket SET hari = ? WHERE id = ?', [hariBaru, id]);
  } catch (e: any) {
    if (e?.errno === 1062) {
      return kembali('galat', 'Jadwal piket bentrok: guru atau hari itu sudah terdaftar.');
    }
    throw e;
  }
  await logAktivitas(u.id, 'ubah_jadwal_piket', 'jadwal_piket', id,
    { guruId: Number(baris.guru_id), guruNama: baris.guru_nama, username: baris.guru_username, hari: hariLama, hariNama: namaHari(hariLama) },
    { guruId: Number(baris.guru_id), guruNama: baris.guru_nama, username: baris.guru_username, hari: hariBaru, hariNama: namaHari(hariBaru) });
  return kembali('pesan', `Jadwal piket ${baris.guru_nama} diubah dari ${namaHari(hariLama)} menjadi ${namaHari(hariBaru)}.`);
});

app.post('/admin/jadwal-piket/:id/hapus', async ({ user, params, set }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return new Response('Hanya admin', { status: 403 });
  const kembali = (kunci: 'pesan' | 'galat', teks: string) => {
    set.headers.location = `/admin/jadwal-piket?${kunci}=${encodeURIComponent(teks)}`;
    set.status = 302;
    return '';
  };
  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return kembali('galat', 'Jadwal piket tidak ditemukan.');
  }
  const baris = await barisJadwalPiket(id);
  if (!baris) return kembali('galat', 'Jadwal piket tidak ditemukan (mungkin sudah dihapus).');
  await q('DELETE FROM jadwal_piket WHERE id = ?', [id]);
  await logAktivitas(u.id, 'hapus_jadwal_piket', 'jadwal_piket', id,
    { guruId: Number(baris.guru_id), guruNama: baris.guru_nama, username: baris.guru_username, hari: Number(baris.hari), hariNama: namaHari(Number(baris.hari)) },
    null);
  return kembali('pesan', `Jadwal piket ${baris.guru_nama} hari ${namaHari(Number(baris.hari))} dihapus. Penggunanya tetap ada dan bisa ditambah lagi hari apa pun.`);
});

app.post('/admin/pengaturan', async ({ user, body, set }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return new Response('Hanya admin', { status: 403 });
  const b = body as any;
  const jamMasuk = parseJam(String(b.jam_masuk_sekolah || ''));
  const batas = Number(b.batas_terlambat_menit);
  // Field jam batas boleh tidak ada (form lama): nilai tersimpan dipertahankan.
  const jamBatas = b.jam_batas_belum_absen === undefined
    ? await jamBatasBelumAbsen()
    : parseJam(String(b.jam_batas_belum_absen || ''));
  // Tanggal libur (1.18.1): field boleh tidak ada (form lama) —
  // nilai tersimpan dipertahankan. Format salah ditolak dengan
  // pesan bahasa manusia dan TIDAK ada pengaturan apa pun yang
  // disimpan, supaya nilai lama tidak tertimpa diam-diam.
  const libur = b.tanggal_libur === undefined
    ? parseTanggalLibur(await getSetting('tanggal_libur', ''))
    : parseTanggalLibur(String(b.tanggal_libur || ''));
  if (!jamMasuk || !jamBatas || !Number.isInteger(batas) || batas < 0 || batas > 240) {
    set.headers.location = `/admin/pengaturan?galat=${encodeURIComponent('Jam masuk sekolah, batas terlambat, atau jam batas Belum Absen tidak valid. Jam tulis HH:MM, batas 0–240 menit.')}`;
    set.status = 302;
    return '';
  }
  if (!libur.ok) {
    set.headers.location = `/admin/pengaturan?galat=${encodeURIComponent(libur.galat + ' Pengaturan tidak disimpan.')}`;
    set.status = 302;
    return '';
  }
  await q(
    'INSERT INTO pengaturan (kunci, nilai) VALUES (?, ?), (?, ?), (?, ?), (?, ?) ON DUPLICATE KEY UPDATE nilai = VALUES(nilai)',
    ['jam_masuk_sekolah', jamMasuk, 'batas_terlambat_menit', String(batas),
      'jam_batas_belum_absen', jamBatas, 'tanggal_libur', libur.nilai],
  );
  await logAktivitas(u.id, 'pengaturan', 'pengaturan', null, null,
    { jamMasuk, batasTerlambatMenit: batas, jamBatasBelumAbsen: jamBatas, tanggalLibur: libur.nilai });
  set.headers.location = `/admin/pengaturan?pesan=${encodeURIComponent(`Pengaturan disimpan: jam masuk sekolah ${jamMasuk}, batas terlambat ${batas} menit, jam batas Belum Absen ${jamBatas}, tanggal libur ${libur.rentang.length ? `${libur.rentang.length} entri` : 'tidak ada (Minggu tetap libur)'}.`)}`;
  set.status = 302;
  return '';
});

app.post('/admin/import', async ({ user, body }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return new Response('Hanya admin', { status: 403 });
  const tolak = tolakBacaSajaMaster(u);
  if (tolak) return tolak;
  const ambil = await csvDariForm(body as any);
  if ('galat' in ambil) return halamanPengguna(u, { galat: ambil.galat });
  const laporan = await imporMurid(ambil.csv, { userId: u.id });
  if (ambil.catatan) laporan.catatan.unshift(ambil.catatan);
  return halamanPengguna(u, { laporan });
});

app.get('/saya', async ({ user }) => {
  const u = needLogin(user);
  if (u.peran !== 'MURID') return new Response('Hanya murid', { status: 403 });
  const murid = await q1<Row>('SELECT m.*, k.nama AS kelas FROM murid m JOIN kelas k ON k.id = m.kelas_id WHERE m.user_id = ?', [u.id]);
  if (!murid) return new Response(layout('Kehadiran Saya', u, '<div class="card"><p>Akun Anda belum terhubung ke data murid. Minta admin menghubungkannya.</p></div>'), { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  const bulan = todayStr().slice(0, 7);
  const rows = await q<Row>(
    `SELECT s.tanggal, kh.status, kh.jam_hadir,
           ip.jam_keluar AS izin_jam, ip.kategori AS izin_kategori
     FROM kehadiran kh
     JOIN sesi_absensi s ON s.id = kh.sesi_id
     LEFT JOIN izin_pulang ip ON ip.murid_id = kh.murid_id
       AND ip.tanggal = s.tanggal AND ip.status = 'AKTIF'
     WHERE kh.murid_id = ? AND DATE_FORMAT(s.tanggal, '%Y-%m') = ?
     ORDER BY s.tanggal DESC, s.jadwal_id IS NOT NULL`,
    [murid.id, bulan],
  );
  const kartu = await q1<Row>("SELECT status FROM kartu_qr WHERE murid_id = ? ORDER BY id DESC LIMIT 1", [murid.id]);
  const body = `<h1>Kehadiran Saya</h1><div class="card"><p><b>${esc(murid.nama)}</b> · ${esc(murid.nis)} · Kelas ${esc(murid.kelas)}</p>
  <p>Kartu QR: ${kartu ? `<span class="pill ${kartu.status === 'AKTIF' ? 'ok' : 'bad'}">${esc(kartu.status)}</span>` : 'Belum diterbitkan'}</p></div>
  <div class="card"><h2>Kehadiran harian bulan ${esc(bulan)}</h2>
  <table><tr><th>Tanggal</th><th>Status</th><th>Jam hadir</th></tr>${rows.map((r: any) => `<tr><td>${esc(String(r.tanggal).slice(0, 10))}</td><td>${esc(r.status)}${r.izin_jam ? `<br><span class="pill warn">${esc(catatanIzinPulang(String(r.izin_jam), r.izin_kategori))}</span>` : ''}</td><td>${r.jam_hadir ? esc(String(r.jam_hadir).slice(0, 5)) : '—'}</td></tr>`).join('') || '<tr><td colspan="3">Belum ada data bulan ini.</td></tr>'}</table>
  <p class="muted">Kehadiran per jam pelajaran dapat dilihat di GezyTeach.</p></div>`;
  return new Response(layout('Kehadiran Saya', u, body), { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
});

app.get('/anak', async ({ user }) => {
  const u = needLogin(user);
  if (u.peran !== 'ORTU') return new Response('Hanya orang tua', { status: 403 });
  const anak = await q<Row>(
    `SELECT m.*, k.nama AS kelas FROM ortu_murid om JOIN murid m ON m.id = om.murid_id JOIN kelas k ON k.id = m.kelas_id WHERE om.ortu_user_id = ?`,
    [u.id],
  );
  const bulan = todayStr().slice(0, 7);
  let isi = '';
  for (const a of anak) {
    const rows = await q<Row>(
      `SELECT s.tanggal, kh.status, kh.jam_hadir,
             ip.jam_keluar AS izin_jam, ip.kategori AS izin_kategori
       FROM kehadiran kh
       JOIN sesi_absensi s ON s.id = kh.sesi_id
       LEFT JOIN izin_pulang ip ON ip.murid_id = kh.murid_id
         AND ip.tanggal = s.tanggal AND ip.status = 'AKTIF'
       WHERE kh.murid_id = ? AND DATE_FORMAT(s.tanggal, '%Y-%m') = ?
       ORDER BY s.tanggal DESC, s.jadwal_id IS NOT NULL`,
      [a.id, bulan],
    );
    isi += `<div class="card"><h2>${esc(a.nama)} · ${esc(a.kelas)}</h2>
    <table><tr><th>Tanggal</th><th>Status</th><th>Jam hadir</th></tr>${rows.map((r: any) => `<tr><td>${esc(String(r.tanggal).slice(0, 10))}</td><td>${esc(r.status)}${r.izin_jam ? `<br><span class="pill warn">${esc(catatanIzinPulang(String(r.izin_jam), r.izin_kategori))}</span>` : ''}</td><td>${r.jam_hadir ? esc(String(r.jam_hadir).slice(0, 5)) : '—'}</td></tr>`).join('') || '<tr><td colspan="3">Belum ada data bulan ini.</td></tr>'}</table>
    <p class="muted">Kehadiran harian sekolah. Kehadiran per jam pelajaran ada di GezyTeach.</p></div>`;
  }
  return new Response(layout('Anak Saya', u, `<h1>Anak Saya</h1>${isi || '<div class="card"><p>Belum ada anak yang terhubung dengan akun ini.</p></div>'}`), { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
});

if (import.meta.main) {
  // Nama sekolah + teks footer terakhir tersimpan dulu (halaman pertama sesudah
  // restart langsung benar walau pusat mati), baru listen +
  // penyegaran latar belakang + berkala 6 jam.
  await muatNamaSekolahTersimpan();
  app.listen(PORT, () => console.log(`GezyPiket jalan di http://127.0.0.1:${PORT}`));
  segarkanNamaSekolahDiLatar();
  const timerSekolah = setInterval(segarkanNamaSekolahDiLatar, SEGAR_BERHASIL_MS);
  (timerSekolah as any).unref?.();
  // Sinkronisasi otomatis (1.12.0): cek saat mulai berjeda singkat,
  // berkala 15 menit geseran menit khas klien, paksa harian 01.00
  // WIB. GEZYLOGIN_AUTO_SYNC=0 mematikan. Semua di latar belakang.
  mulaiPenjadwalSyncOtomatis();
  // Lonceng Belum Absen lewat jam batas (1.18.0): pemeriksaan
  // berkala 15 menit supaya notifikasi lahir walau tidak ada yang
  // membuka dasbor sesudah jam batas; dedup per kelas per hari
  // membuat pemeriksaan berulang tidak menumpuk spam.
  void picuPeriksaBelumAbsenDiLatar();
  const timerNotifikasi = setInterval(
    () => void picuPeriksaBelumAbsenDiLatar(),
    15 * 60 * 1000,
  );
  (timerNotifikasi as any).unref?.();
}
export { app };
