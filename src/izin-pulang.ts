// Izin Meninggalkan Sekolah / izin pulang awal (1.6.0) — logika
// murni yang diuji unit.
//
// Tugas guru piket (kasus Pak Gun 12 Des 2026): murid sudah belajar
// sampai jam 10 lalu sakit perut harus ke RS; murid dijemput ortu
// karena kepentingan keluarga mendadak. Dicatat guru piket,
// diketahui wali kelas.
//
// Hubungan dengan absensi harian: murid yang izin pulang TETAP
// Hadir/Terlambat hari itu — ia sudah belajar di sekolah. Izin
// pulang bukan status Sakit/Izin pada absensi harian. Bila status
// hari itu masih Belum Absen, murid terbukti ada di sekolah jadi
// dicatat Hadir (manual piket) dengan peringatan. Bila statusnya
// Sakit/Izin/Alpa, itu bentrok: piket diminta memeriksa dulu dan
// status absensinya tidak ditimpa diam-diam.

import { parseJam, tanggalValid } from './absensi';

export const KATEGORI_IZIN = ['SAKIT', 'KEPENTINGAN_KELUARGA', 'LAINNYA'] as const;
export type KategoriIzin = (typeof KATEGORI_IZIN)[number];

export const LABEL_KATEGORI: Record<KategoriIzin, string> = {
  SAKIT: 'Sakit',
  KEPENTINGAN_KELUARGA: 'Kepentingan keluarga',
  LAINNYA: 'Lainnya',
};

export function kategoriValid(s: string | null | undefined): s is KategoriIzin {
  return (KATEGORI_IZIN as readonly string[]).includes(String(s ?? ''));
}

export interface FormIzin {
  muridId: number;
  tanggal: string;
  jamKeluar: string; // HH:MM
  kategori: KategoriIzin;
  alasan: string;
  tujuan: string | null;
  penjemputNama: string | null;
  penjemputHubungan: string | null;
  waliDiketahui: boolean;
}

export type HasilValidasiForm =
  | { ok: true; form: FormIzin }
  | { ok: false; galat: string };

function teksBersih(s: unknown, maks: number): string {
  return String(s ?? '').trim().slice(0, maks);
}

/** Validasi isian form izin pulang (buat + edit memakai jalur sama). */
export function validasiFormIzin(b: Record<string, unknown>): HasilValidasiForm {
  const muridId = Number(b.muridId);
  if (!Number.isInteger(muridId) || muridId <= 0) {
    return { ok: false, galat: 'Murid belum dipilih. Pilih kelas lalu muridnya, atau cari nama/NIS.' };
  }
  const tanggal = String(b.tanggal ?? '');
  if (!tanggalValid(tanggal)) return { ok: false, galat: 'Tanggal izin tidak valid.' };
  const jamKeluar = parseJam(String(b.jam_keluar ?? ''));
  if (!jamKeluar) return { ok: false, galat: 'Jam keluar tidak valid. Isi jam:menit, misalnya 10:00.' };
  const kategori = String(b.kategori ?? '');
  if (!kategoriValid(kategori)) return { ok: false, galat: 'Kategori izin belum dipilih.' };
  const alasan = teksBersih(b.alasan, 255);
  if (!alasan) return { ok: false, galat: 'Alasan rinci wajib diisi.' };
  const penjemputNama = teksBersih(b.penjemput_nama, 128) || null;
  const penjemputHubungan = teksBersih(b.penjemput_hubungan, 64) || null;
  if (penjemputHubungan && !penjemputNama) {
    return { ok: false, galat: 'Hubungan penjemput diisi tetapi nama penjemput kosong. Isi nama penjemputnya, atau kosongkan keduanya bila murid berangkat sendiri.' };
  }
  return {
    ok: true,
    form: {
      muridId,
      tanggal,
      jamKeluar,
      kategori,
      alasan,
      tujuan: teksBersih(b.tujuan, 128) || null,
      penjemputNama,
      penjemputHubungan,
      waliDiketahui: b.wali_diketahui === '1' || b.wali_diketahui === 'on' || b.wali_diketahui === true,
    },
  };
}

export type EfekAbsensiIzin = 'tetap' | 'jadi_hadir' | 'bentrok';

/**
 * Akibat izin pulang terhadap status absensi harian murid hari itu:
 * - HADIR/TERLAMBAT: tetap (sudah belajar).
 * - BELUM_ABSEN / belum ada baris: jadi HADIR (terbukti di sekolah),
 *   dengan peringatan ke piket.
 * - SAKIT/IZIN/ALPA: bentrok — periksa dulu, jangan timpa.
 */
export function efekAbsensiIzin(statusDb: string | null | undefined): EfekAbsensiIzin {
  if (statusDb === 'HADIR' || statusDb === 'TERLAMBAT') return 'tetap';
  if (!statusDb || statusDb === 'BELUM_ABSEN') return 'jadi_hadir';
  return 'bentrok';
}

/** Catatan ringkas izin untuk Absensi Siswa / rekap / portal. */
export function catatanIzinPulang(jamKeluar: string, kategori: string): string {
  const jam = parseJam(jamKeluar) ?? String(jamKeluar).slice(0, 5);
  const label = kategoriValid(kategori) ? LABEL_KATEGORI[kategori] : kategori;
  return `izin pulang jam ${jam} (${label})`;
}

/** Tanggal Indonesia panjang, mis. "Sabtu, 12 Desember 2026". */
export function tanggalIndonesia(tanggal: string): string {
  const d = new Date(`${tanggal}T00:00:00`);
  if (Number.isNaN(d.getTime())) return tanggal;
  return d.toLocaleDateString('id-ID', {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
  });
}
