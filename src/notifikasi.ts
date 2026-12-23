// Notifikasi lonceng header per pengguna (1.18.0, perintah Pak Gun
// 23 Des 2026). Tersimpan di database aplikasi ini (migrasi 013),
// jadi mode mandiri tanpa GezyLogin tetap jalan penuh.
//
// Peristiwa yang melahirkan notifikasi:
// 1. Murid Belum Absen lewat jam batas (pengaturan
//    jam_batas_belum_absen, bawaan 08:00 — jam batas yang sama
//    dengan Perlu Dihubungi) -> guru piket bertugas hari itu +
//    wali kelasnya. Dilahirkan saat pemeriksaan berkala / akses
//    dasbor sesudah jam batas (periksaBelumAbsenLewatBatas),
//    satu notifikasi per kelas per hari per penerima: kunci
//    dedup `belum-absen:<tanggal>:<kelasId>` + UNIQUE di database
//    membuat pemeriksaan berulang tidak pernah menumpuk spam.
// 2. Sinkronisasi GezyLogin selesai terapkan dengan Baris Gagal
//    -> admin (src/sync.ts memanggil notifikasiBarisGagalSync).
//    Kunci dedup `sync-baris-gagal:<runId>`: satu run satu
//    notifikasi per admin.
//
// Aturan anti spam: satu peristiwa satu notifikasi per penerima,
// dan pelaku sendiri tidak dinotifikasi (mis. admin yang menekan
// Sinkronkan Sekarang tidak menerima lonceng untuk run-nya
// sendiri; admin lain tetap menerima, sinkronisasi otomatis
// menotifikasi semua admin).

import { q, q1, getSetting, hariDariTanggal, type Row } from './db';
import { parseJam, menitDariJam, wibDariDate, labelKelas, tanggalValid } from './absensi';

// ---------- Penjaga hari libur (1.18.1) ----------
// Pemeriksaan berkala sesudah jam batas tidak boleh melahirkan
// notifikasi Belum Absen pada hari Minggu dan hari libur
// semester/tanggal merah: tidak ada sesi absensi hari itu, jadi
// semua kelas periode berjalan tampak Belum Absen dan wali kelas
// (penerima tetap, walau jadwal piket hanya Senin–Sabtu) kena
// spam tiap hari libur. Hari Minggu selalu dilewati; tanggal
// libur lain diatur admin di Admin -> Pengaturan (pengaturan
// `tanggal_libur` di tabel pengaturan yang ada, tanpa migrasi)
// supaya sekolah mandiri bisa mengisinya tanpa ubah kode.
//
// Format isian admin, satu entri per baris (koma/titik koma juga
// boleh sebagai pemisah):
//   2026-12-25
//   2026-12-24 s.d. 2027-01-02
// Kosong = tidak ada tanggal libur tambahan (Minggu tetap libur).

export interface RentangLibur { mulai: string; selesai: string }

export type HasilParseTanggalLibur =
  | { ok: true; rentang: RentangLibur[]; nilai: string }
  | { ok: false; galat: string };

const CONTOH_LIBUR = '2026-12-25 atau rentang 2026-12-24 s.d. 2027-01-02';

/**
 * Uraikan isian tanggal libur admin. Format salah ditolak dengan
 * pesan bahasa manusia yang menyebut entri bermasalahnya — tidak
 * pernah disimpan diam-diam. Nilai ternormalisasi: satu entri
 * per baris, rentang ditulis `mulai s.d. selesai`.
 */
export function parseTanggalLibur(teks: string): HasilParseTanggalLibur {
  const entri = String(teks ?? '')
    .split(/[\n\r,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (entri.length > 200) {
    return { ok: false, galat: 'Tanggal libur terlalu banyak (maksimal 200 entri). Pakai rentang untuk libur panjang, mis. 2026-12-24 s.d. 2027-01-02.' };
  }
  const rentang: RentangLibur[] = [];
  for (const e of entri) {
    const m = e.match(/^(\d{4}-\d{2}-\d{2})(?:\s+s\.d\.\s+(\d{4}-\d{2}-\d{2}))?$/);
    if (!m || !tanggalValid(m[1]) || (m[2] && !tanggalValid(m[2]))) {
      return {
        ok: false,
        galat: `Tanggal libur "${e}" tidak dikenal. Tulis satu entri per baris dengan format tahun-bulan-tanggal, contoh ${CONTOH_LIBUR}.`,
      };
    }
    const mulai = m[1];
    const selesai = m[2] ?? m[1];
    if (selesai < mulai) {
      return {
        ok: false,
        galat: `Rentang libur "${e}" terbalik: tanggal selesai sebelum tanggal mulai. Contoh yang benar: 2026-12-24 s.d. 2027-01-02.`,
      };
    }
    rentang.push({ mulai, selesai });
  }
  const nilai = rentang
    .map((r) => (r.mulai === r.selesai ? r.mulai : `${r.mulai} s.d. ${r.selesai}`))
    .join('\n');
  return { ok: true, rentang, nilai };
}

/** Apakah tanggal 'YYYY-MM-DD' termasuk daftar libur admin itu. */
export function tanggalTermasukLibur(tanggal: string, teksLibur: string): boolean {
  const hasil = parseTanggalLibur(teksLibur);
  // Isian tersimpan selalu lolos validasi saat disimpan; bila
  // tabel diubah manual sampai rusak, jangan menelan hari
  // sekolah — perlakukan sebagai tidak ada libur tambahan.
  if (!hasil.ok) return false;
  return hasil.rentang.some((r) => tanggal >= r.mulai && tanggal <= r.selesai);
}

export interface NotifikasiBaru {
  userIds: number[];
  jenis: string;
  judul: string;
  isi?: string;
  tautan?: string | null;
  kunciDedup: string;
  /** Pelaku peristiwa: tidak ikut dinotifikasi. */
  kecualiUserId?: number | null;
}

/**
 * Tulis notifikasi ke penerima-penerima itu. INSERT IGNORE +
 * UNIQUE(user_id, kunci_dedup): peristiwa yang sudah pernah
 * dinotifikasi ke penerima yang sama dilewati senyap. Mengembalikan
 * jumlah baris yang benar-benar baru.
 */
export async function buatNotifikasi(n: NotifikasiBaru): Promise<number> {
  const penerima = [...new Set(n.userIds.map(Number))]
    .filter((id) => id > 0 && id !== Number(n.kecualiUserId ?? 0));
  let baru = 0;
  for (const userId of penerima) {
    const r: any = await q(
      `INSERT IGNORE INTO notifikasi
         (user_id, jenis, judul, isi, tautan, kunci_dedup)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [userId, n.jenis, n.judul.slice(0, 191), (n.isi ?? '').slice(0, 512),
        n.tautan ?? null, n.kunciDedup.slice(0, 191)],
    );
    baru += Number(r?.affectedRows ?? 0);
  }
  return baru;
}

/** Daftar notifikasi pengguna, terbaru dulu. */
export async function daftarNotifikasi(userId: number, limit = 20): Promise<Row[]> {
  return q<Row>(
    `SELECT id, jenis, judul, isi, tautan, dibaca_pada, created_at
     FROM notifikasi WHERE user_id = ?
     ORDER BY created_at DESC, id DESC LIMIT ?`,
    [userId, Math.min(Math.max(limit, 1), 50)],
  );
}

/** Angka lonceng: notifikasi yang belum dibaca. */
export async function jumlahBelumDibaca(userId: number): Promise<number> {
  const row = await q1<Row>(
    'SELECT COUNT(*) AS n FROM notifikasi WHERE user_id = ? AND dibaca_pada IS NULL',
    [userId],
  );
  return Number(row?.n ?? 0);
}

/** Tandai satu notifikasi milik pengguna itu sudah dibaca. */
export async function tandaiDibaca(userId: number, id: number): Promise<boolean> {
  const r: any = await q(
    'UPDATE notifikasi SET dibaca_pada = NOW() WHERE id = ? AND user_id = ? AND dibaca_pada IS NULL',
    [id, userId],
  );
  return Number(r?.affectedRows ?? 0) > 0;
}

/** Tandai semua notifikasi pengguna itu sudah dibaca. */
export async function tandaiSemuaDibaca(userId: number): Promise<number> {
  const r: any = await q(
    'UPDATE notifikasi SET dibaca_pada = NOW() WHERE user_id = ? AND dibaca_pada IS NULL',
    [userId],
  );
  return Number(r?.affectedRows ?? 0);
}

// ---------- Peristiwa 1: Belum Absen lewat jam batas ----------

/**
 * Pemeriksaan Belum Absen lewat jam batas untuk satu tanggal.
 * Hari Minggu dan tanggal libur admin (pengaturan tanggal_libur)
 * dilewati sepenuhnya (1.18.1). Sebelum jam batas tidak
 * melahirkan apa-apa. Sesudahnya, tiap
 * kelas periode berjalan yang masih punya murid aktif Belum Absen
 * melahirkan satu notifikasi ke guru piket bertugas hari itu +
 * wali kelasnya (dedup per kelas per hari per penerima, jadi
 * pemeriksaan berikutnya hari yang sama tidak menambah apa-apa
 * walau jumlah muridnya berubah). Guru hanya-lihat (pengawas/
 * kepsek murni) tidak dinotifikasi: bukan wewenangnya menindak.
 * Mengembalikan jumlah notifikasi baru.
 */
export async function periksaBelumAbsenLewatBatas(opts: {
  tanggal?: string;
  menitSekarang?: number;
  jamBatas?: string;
  /** Khusus tes: ganti isian pengaturan tanggal_libur. */
  tanggalLibur?: string;
} = {}): Promise<number> {
  const sekarang = wibDariDate(new Date());
  const tanggal = opts.tanggal ?? sekarang.tanggal;
  // Penjaga hari libur (1.18.1) sebelum apa pun: hari Minggu dan
  // tanggal libur admin tidak pernah melahirkan notifikasi,
  // walau sudah lewat jam batas dan semua murid Belum Absen.
  if (hariDariTanggal(tanggal) === 7) return 0;
  const teksLibur = opts.tanggalLibur ?? await getSetting('tanggal_libur', '');
  if (teksLibur.trim() && tanggalTermasukLibur(tanggal, teksLibur)) return 0;
  const menitSekarang = opts.menitSekarang ?? sekarang.menit;
  const jamBatas = opts.jamBatas
    ?? parseJam(await getSetting('jam_batas_belum_absen', '08:00'))
    ?? '08:00';
  if (menitSekarang < menitDariJam(jamBatas)) return 0;

  // Kelas periode berjalan yang masih punya murid Belum Absen.
  // Saringan periode sama seperti ringkasanHarian (1.17.4): kelas
  // ber-rentang lama/mendatang dilewati, kelas manual tanpa
  // rentang (sekolah mandiri) tetap dihitung, dan bila tidak ada
  // kelas ber-rentang yang mencakup tanggal ini semua kelas
  // dihitung seperti semula.
  const kelasRows = await q<Row>(
    `SELECT k.id AS kelas_id, k.nama AS kelas_nama, k.tahun_ajaran,
            k.semester, k.wali_kelas_id,
            SUM(m.id IS NOT NULL AND (kh.id IS NULL OR kh.status = 'BELUM_ABSEN')) AS belum
     FROM kelas k
     LEFT JOIN murid m ON m.kelas_id = k.id AND m.aktif = 1
     LEFT JOIN sesi_absensi s ON s.kelas_harian_id = k.id AND s.tanggal = ?
     LEFT JOIN kehadiran kh ON kh.sesi_id = s.id AND kh.murid_id = m.id
     WHERE (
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
     GROUP BY k.id, k.nama, k.tahun_ajaran, k.semester, k.wali_kelas_id
     HAVING belum > 0
     ORDER BY k.nama, k.tahun_ajaran, k.semester`,
    [tanggal, tanggal, tanggal, tanggal, tanggal],
  );
  if (!kelasRows.length) return 0;

  // Guru piket bertugas hari itu (jadwal_piket per hari, 1 guru
  // 1 hari piket; banyak guru per hari boleh). Hanya guru aktif
  // penuh — hanya-lihat bukan piket (1.17.5).
  const piketRows = await q<Row>(
    `SELECT jp.guru_id FROM jadwal_piket jp
     JOIN users u ON u.id = jp.guru_id
     WHERE jp.hari = ? AND u.peran = 'GURU' AND u.aktif = 1
       AND COALESCE(u.hanya_lihat, 0) = 0`,
    [hariDariTanggal(tanggal)],
  );
  const piketIds = piketRows.map((r) => Number(r.guru_id));

  let baru = 0;
  for (const k of kelasRows) {
    const penerima = [...piketIds];
    // Wali kelasnya, bila akunnya aktif dan bukan hanya-lihat.
    if (k.wali_kelas_id) {
      const wali = await q1<Row>(
        `SELECT id FROM users WHERE id = ? AND aktif = 1
           AND peran IN ('GURU', 'ADMIN') AND COALESCE(hanya_lihat, 0) = 0`,
        [k.wali_kelas_id],
      );
      if (wali) penerima.push(Number(wali.id));
    }
    if (!penerima.length) continue;
    const label = labelKelas({
      nama: k.kelas_nama, tahun_ajaran: k.tahun_ajaran, semester: k.semester,
    });
    baru += await buatNotifikasi({
      userIds: penerima,
      jenis: 'belum_absen',
      judul: `${Number(k.belum)} murid kelas ${label} Belum Absen`,
      isi: `Sudah lewat jam batas ${jamBatas} dan murid kelas ${label} belum berstatus akhir hari ini. Periksa dan putuskan statusnya, atau hubungi orang tua lewat Perlu Dihubungi.`,
      tautan: `/absensi?kelasId=${Number(k.kelas_id)}&filter=belum`,
      kunciDedup: `belum-absen:${tanggal}:${Number(k.kelas_id)}`,
    });
  }
  return baru;
}

// Pemeriksaan berkala di latar belakang: throttled supaya akses
// dasbor yang ramai tidak memicu query berulang — dedup database
// tetap penjaga utamanya, throttle ini hanya penghemat.
let pemeriksaanTerakhirMs = 0;
const JARAK_PERIKSA_MS = 5 * 60 * 1000;

/**
 * Picu pemeriksaan Belum Absen lewat jam batas (dipanggil saat
 * akses dasbor + berkala dari server). Throttled 5 menit; akses
 * dasbor menunggunya supaya lonceng yang baru lahir langsung
 * terlihat, pemanggil berkala boleh tidak menunggu. Tidak pernah
 * melempar: kegagalan (mis. migrasi 013 belum dijalankan di VPS)
 * hanya dicatat log, halaman tidak pernah gagal karenanya.
 */
export async function picuPeriksaBelumAbsenDiLatar(nowMs = Date.now()): Promise<void> {
  if (nowMs - pemeriksaanTerakhirMs < JARAK_PERIKSA_MS) return;
  pemeriksaanTerakhirMs = nowMs;
  try {
    await periksaBelumAbsenLewatBatas();
  } catch (e) {
    console.error('Pemeriksaan notifikasi Belum Absen gagal:', e);
  }
}

/** Khusus tes: lupakan throttle pemeriksaan latar belakang. */
export function resetThrottlePeriksaUntukTes(): void {
  pemeriksaanTerakhirMs = 0;
}

// ---------- Peristiwa 2: sinkronisasi Baris Gagal ----------

/**
 * Sinkronisasi terapkan selesai dengan Baris Gagal -> semua admin
 * aktif, kecuali admin yang menjalankannya sendiri. Simulasi
 * tidak dinotifikasi (admin yang menjalankan melihat laporannya
 * langsung; menotifikasi simulasi hanya jadi spam). Best effort:
 * kegagalan menulis notifikasi tidak menggagalkan sinkronisasi.
 */
export async function notifikasiBarisGagalSync(opts: {
  runId: number | null;
  mode: 'simulasi' | 'terapkan';
  jumlahGagal: number;
  pelakuUserId?: number | null;
}): Promise<number> {
  if (opts.mode !== 'terapkan' || opts.jumlahGagal <= 0 || !opts.runId) return 0;
  try {
    const adminRows = await q<Row>(
      "SELECT id FROM users WHERE peran = 'ADMIN' AND aktif = 1",
    );
    return await buatNotifikasi({
      userIds: adminRows.map((r) => Number(r.id)),
      jenis: 'sync_baris_gagal',
      judul: `Sinkronisasi GezyLogin: ${opts.jumlahGagal} Baris Gagal`,
      isi: 'Data master dari GezyLogin selesai diterapkan tetapi ada baris yang gagal. Buka halaman Sinkronisasi untuk melihat kelompok, kunci, dan pesan tiap baris gagal.',
      tautan: '/admin/sinkronisasi',
      kunciDedup: `sync-baris-gagal:${opts.runId}`,
      kecualiUserId: opts.pelakuUserId ?? null,
    });
  } catch (e) {
    console.error('Notifikasi Baris Gagal sinkronisasi gagal ditulis:', e);
    return 0;
  }
}
