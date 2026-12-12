// Kirim WA per murid "Perlu Dihubungi" (1.7.0) — logika murni.
//
// Keputusan Pak Gun 12 Des 2026: nomor HP dari database GezyLogin
// pusat, klien sinkronisasi; guru piket mengirim WA per murid lewat
// tautan wa.me dengan teks siap kirim — BUKAN kirim massal otomatis,
// BUKAN gateway tidak resmi. Sasaran: Belum Absen lewat jam batas,
// Alpa, Terlambat (plus kabar izin pulang ke ortu). Setiap klik
// tercatat supaya tidak dobel antar guru piket.
//
// Nomor disimpan apa adanya dari pusat (users.phone); normalisasi
// ke bentuk wa.me (628...) terjadi di sini, di klien.

import { menitDariJam, parseJam } from './absensi';
import { LABEL_KATEGORI, tanggalIndonesia, type KategoriIzin } from './izin-pulang';

export type HasilNomorWa =
  | { ok: true; nomor: string } // bentuk wa.me: 628xxxxxxxxxx
  | { ok: false; kosong: boolean; alasan: string };

/**
 * Normalisasi nomor HP Indonesia ke bentuk wa.me.
 * Diterima: 08..., +62..., 62...; spasi, strip, titik, dan kurung
 * dibuang. Selain itu tidak valid dengan alasan yang bisa
 * ditampilkan apa adanya ke guru piket.
 */
export function normalisasiNomorWa(phone: string | null | undefined): HasilNomorWa {
  const mentah = String(phone ?? '').trim();
  if (!mentah) {
    return { ok: false, kosong: true, alasan: 'nomor belum ada di pusat' };
  }
  const bersih = mentah.replace(/[\s.\-()]/g, '');
  if (!/^\+?\d+$/.test(bersih)) {
    return {
      ok: false, kosong: false,
      alasan: 'nomor di pusat mengandung huruf/tanda yang tidak dikenal',
    };
  }
  let nomor: string;
  if (bersih.startsWith('+62')) nomor = bersih.slice(1);
  else if (bersih.startsWith('62')) nomor = bersih;
  else if (bersih.startsWith('08')) nomor = `62${bersih.slice(1)}`;
  else if (bersih.startsWith('0')) {
    return {
      ok: false, kosong: false,
      alasan: 'nomor di pusat bukan nomor HP (tidak diawali 08)',
    };
  } else {
    return {
      ok: false, kosong: false,
      alasan: 'nomor di pusat tidak diawali 08, 62, atau +62',
    };
  }
  if (!/^628\d{7,11}$/.test(nomor)) {
    return {
      ok: false, kosong: false,
      alasan: 'panjang nomor HP di pusat tidak wajar (periksa lagi di GezyLogin)',
    };
  }
  return { ok: true, nomor };
}

/**
 * Nomor tampil tersamar sebagian, mis. 0812••••789 — cukup untuk
 * mengenali nomornya, tidak cukup untuk menyalinnya dari layar.
 * Tombol WA tetap menuju nomor yang benar.
 */
export function samarkanNomor(phone: string | null | undefined): string {
  const hasil = normalisasiNomorWa(phone);
  const digit = hasil.ok
    ? `0${hasil.nomor.slice(2)}`
    : String(phone ?? '').replace(/\D/g, '');
  if (digit.length < 7) return '•••';
  return `${digit.slice(0, 4)}••••${digit.slice(-3)}`;
}

export type JenisHubungi = 'BELUM_ABSEN' | 'ALPA' | 'TERLAMBAT' | 'IZIN_PULANG';

export const LABEL_JENIS_HUBUNGI: Record<JenisHubungi, string> = {
  BELUM_ABSEN: 'Belum Absen',
  ALPA: 'Alpa',
  TERLAMBAT: 'Terlambat',
  IZIN_PULANG: 'Izin Pulang',
};

export function jenisHubungiValid(s: string | null | undefined): s is JenisHubungi {
  return (Object.keys(LABEL_JENIS_HUBUNGI) as string[]).includes(String(s ?? ''));
}

/**
 * Apakah murid berstatus ini masuk daftar Perlu Dihubungi sekarang.
 * Alpa dan Terlambat selalu; Belum Absen hanya sesudah jam batas
 * tercapai (bawaan 08:00, diatur admin) — pagi-pagi murid memang
 * belum semua scan, menghubungi ortu jam 06.30 hanya membuat panik.
 */
export function perluDihubungi(
  status: string,
  menitSekarang: number,
  jamBatasBelumAbsen: string,
): boolean {
  if (status === 'ALPA' || status === 'TERLAMBAT') return true;
  if (status === 'BELUM_ABSEN') {
    return menitSekarang >= menitDariJam(parseJam(jamBatasBelumAbsen) ?? '08:00');
  }
  return false;
}

export interface KonteksPesanWa {
  jenis: JenisHubungi;
  tujuan: 'ORTU' | 'MURID';
  namaTujuan: string;
  namaMurid: string;
  kelas: string;
  tanggal: string; // YYYY-MM-DD
  namaSekolah: string;
  namaGuruPiket: string;
  jamBatas?: string; // BELUM_ABSEN: "sampai pukul ..."
  jamHadir?: string | null; // TERLAMBAT
  kategoriIzin?: string; // IZIN_PULANG
  jamKeluar?: string; // IZIN_PULANG
  penjemputNama?: string | null; // IZIN_PULANG
  penjemputHubungan?: string | null; // IZIN_PULANG
}

/**
 * Teks pesan WA siap kirim, sopan, per status. Menyebut nama murid,
 * kelas, tanggal, status, nama sekolah, dan guru piket pengirim.
 * Guru piket masih bisa menyuntingnya di WhatsApp sebelum mengirim.
 */
export function teksPesanWa(k: KonteksPesanWa): string {
  const tanggal = tanggalIndonesia(k.tanggal);
  const jamBatas = parseJam(k.jamBatas) ?? '08:00';
  const jamHadir = parseJam(k.jamHadir) ?? '';
  const jamKeluar = parseJam(k.jamKeluar) ?? '';
  const kategori = LABEL_KATEGORI[k.kategoriIzin as KategoriIzin] ?? k.kategoriIzin ?? '';
  const penjemput = k.penjemputNama
    ? `Dijemput oleh ${k.penjemputNama}${k.penjemputHubungan ? ` (${k.penjemputHubungan})` : ''}.`
    : 'Murid berangkat sendiri sesuai izin yang tercatat.';

  if (k.tujuan === 'MURID') {
    const pembuka = `Halo ${k.namaMurid}, saya ${k.namaGuruPiket}, guru piket ${k.namaSekolah}.`;
    const isi: Record<JenisHubungi, string> = {
      BELUM_ABSEN:
        `Sampai pukul ${jamBatas} hari ini, ${tanggal}, kamu (kelas ${k.kelas}) belum tercatat hadir di sekolah dan belum ada keterangan yang kami terima. Mohon kabar mengenai keadaanmu. Terima kasih.`,
      ALPA:
        `Hari ini, ${tanggal}, kamu (kelas ${k.kelas}) tercatat Alpa (tanpa keterangan) pada absensi harian sekolah. Mohon konfirmasi mengenai keadaanmu. Terima kasih.`,
      TERLAMBAT:
        `Hari ini, ${tanggal}, kamu (kelas ${k.kelas}) tercatat Terlambat${jamHadir ? `, tiba di sekolah pukul ${jamHadir}` : ''}. Mohon berangkat lebih awal besok supaya tidak terlambat lagi. Terima kasih.`,
      IZIN_PULANG:
        `Mengabarkan izin pulangmu hari ini, ${tanggal}: kamu (kelas ${k.kelas}) meninggalkan sekolah pukul ${jamKeluar} karena ${kategori}. ${penjemput} Semoga lekas membaik/urusanmu lancar. Terima kasih.`,
    };
    return `${pembuka} ${isi[k.jenis]}`;
  }

  const pembuka =
    `Assalamualaikum warahmatullahi wabarakatuh, Bapak/Ibu ${k.namaTujuan}. ` +
    `Saya ${k.namaGuruPiket}, guru piket ${k.namaSekolah}.`;
  const isi: Record<JenisHubungi, string> = {
    BELUM_ABSEN:
      `Mengabarkan bahwa ananda ${k.namaMurid} (kelas ${k.kelas}) sampai pukul ${jamBatas} hari ini, ${tanggal}, belum tercatat hadir di sekolah dan belum ada keterangan yang kami terima. Mohon kabar dari Bapak/Ibu mengenai keadaan ananda. Terima kasih.`,
    ALPA:
      `Mengabarkan bahwa ananda ${k.namaMurid} (kelas ${k.kelas}) hari ini, ${tanggal}, tercatat Alpa (tanpa keterangan) pada absensi harian sekolah. Mohon konfirmasi dari Bapak/Ibu mengenai keadaan ananda. Terima kasih.`,
    TERLAMBAT:
      `Mengabarkan bahwa ananda ${k.namaMurid} (kelas ${k.kelas}) hari ini, ${tanggal}, tercatat Terlambat${jamHadir ? `, tiba di sekolah pukul ${jamHadir}` : ''}. Mohon perhatian Bapak/Ibu agar ananda berangkat lebih awal. Terima kasih.`,
    IZIN_PULANG:
      `Mengabarkan bahwa ananda ${k.namaMurid} (kelas ${k.kelas}) hari ini, ${tanggal}, izin meninggalkan sekolah pukul ${jamKeluar} karena ${kategori}. ${penjemput} Terima kasih.`,
  };
  return `${pembuka} ${isi[k.jenis]}`;
}

/** Tautan wa.me dengan teks ter-encode benar. */
export function tautanWaMe(nomor: string, teks: string): string {
  return `https://wa.me/${nomor}?text=${encodeURIComponent(teks)}`;
}
