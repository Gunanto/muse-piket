// Sapaan Beranda guru/admin + status piket hari ini (1.8.0).
//
// Permintaan Pak Gun 12 Des 2026: Beranda guru menampilkan apakah
// ia piket hari ini, mis. "Selamat pagi, Bpk. Agus Mahardika —
// Anda piket hari ini (Sabtu)." Sebutan Bpk./Ibu otomatis dari
// users.jenis_kelamin (L/P dari GezyLogin pusat lewat Sinkronisasi,
// migrasi 009); kosong = tanpa sebutan, tidak ditebak dari nama.
//
// Logika murni di sini supaya gampang diuji unit; pemanggil
// (src/index.ts) yang membaca jadwal_piket + jam WIB server.

import { namaHari } from './db';

export type JenisKelamin = 'L' | 'P';

/** Sebutan sopan dari jenis kelamin; null bila belum diketahui. */
export function sebutanDariJenisKelamin(
  jk: string | null | undefined,
): 'Bpk.' | 'Ibu' | null {
  if (jk === 'L') return 'Bpk.';
  if (jk === 'P') return 'Ibu';
  return null;
}

/**
 * Salam menurut jam WIB (menit sejak tengah malam):
 * pagi < 11.00, siang 11.00–14.59, sore 15.00–17.59, malam >= 18.00.
 */
export function salamWaktu(menitWib: number): string {
  if (menitWib < 11 * 60) return 'Selamat pagi';
  if (menitWib < 15 * 60) return 'Selamat siang';
  if (menitWib < 18 * 60) return 'Selamat sore';
  return 'Selamat malam';
}

export interface SapaanBeranda {
  judul: string;
  /** Kalimat status piket; null bila tidak ditampilkan. */
  statusPiket: string | null;
  piketHariIni: boolean;
}

/**
 * Sapaan + status piket untuk Beranda.
 *
 * - GURU: status piket selalu tampil (piket hari ini / tidak piket
 *   + hari jadwalnya / belum terjadwal sama sekali).
 * - ADMIN: status piket hanya tampil bila ia memang punya jadwal
 *   piket; admin tanpa jadwal tampil sapaan biasa tanpa kalimat
 *   piket (kartu "piket cadangan" admin tetap ada seperti semula).
 * - MURID/ORTU: sapaan lama "Halo, <nama>", tanpa status piket.
 *
 * hariPiket = hari jadwal piket pengguna (1=Senin..6=Sabtu) atau
 * null bila belum terjadwal. hariIni 1=Senin..7=Minggu (WIB);
 * Minggu tidak pernah piket karena jadwal hanya Senin–Sabtu.
 * Nama ditampilkan apa adanya dari database.
 */
export function sapaanBeranda(opts: {
  nama: string;
  peran: string;
  jenisKelamin?: string | null;
  hariPiket: number | null;
  hariIni: number;
  menitWib: number;
}): SapaanBeranda {
  const { nama, peran, hariPiket, hariIni, menitWib } = opts;
  if (peran !== 'GURU' && peran !== 'ADMIN') {
    return { judul: `Halo, ${nama}`, statusPiket: null, piketHariIni: false };
  }
  const sebutan = sebutanDariJenisKelamin(opts.jenisKelamin);
  const judul = `${salamWaktu(menitWib)}, ${sebutan ? `${sebutan} ` : ''}${nama}`;
  const piketHariIni = hariPiket !== null && hariPiket === hariIni;
  let statusPiket: string | null = null;
  if (piketHariIni) {
    statusPiket = `Anda piket hari ini (${namaHari(hariIni)}).`;
  } else if (hariPiket !== null) {
    statusPiket = `Anda tidak piket hari ini. Jadwal piket Anda: ${namaHari(hariPiket)}.`;
  } else if (peran === 'GURU') {
    statusPiket =
      'Anda tidak piket hari ini. Anda belum terjadwal piket — hubungi admin bila ini keliru.';
  }
  return { judul, statusPiket, piketHariIni };
}
