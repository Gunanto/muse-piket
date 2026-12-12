// Absensi harian per kelas (1.4.0) — logika murni yang diuji unit.
//
// Pembagian wilayah (keputusan Pak Gun 12 Des 2026): jadwal
// pelajaran + absensi per jam pelajaran milik GezyTeach (tiap guru
// mengabsensi kelasnya sesuai jam pelajaran, data per guru);
// GezyPiket menjawab kehadiran harian sekolah — sesi per kelas per
// tanggal, scan kartu tanpa memilih jadwal, status akhir diputuskan
// guru piket.

/** Jam "HH:MM" / "HH.MM" / "H:MM" (detik opsional dibuang) -> "HH:MM"; null bila tidak valid. */
export function parseJam(s: string | null | undefined): string | null {
  const m = String(s ?? '').trim().match(/^(\d{1,2})[:.](\d{2})(?::\d{2})?$/);
  if (!m) return null;
  const jam = Number(m[1]);
  const menit = Number(m[2]);
  if (jam > 23 || menit > 59) return null;
  return `${String(jam).padStart(2, '0')}:${m[2]}`;
}

/** "HH:MM[:SS]" -> menit sejak tengah malam. */
export function menitDariJam(jam: string): number {
  const [h, m] = String(jam).split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

/**
 * Terlambat bila scan lewat jam masuk sekolah + batas toleransi.
 * Tepat pada batas masih Hadir.
 */
export function isTerlambat(
  menitScan: number,
  jamMasukSekolah: string,
  batasTerlambatMenit: number,
): boolean {
  return menitScan > menitDariJam(jamMasukSekolah) + batasTerlambatMenit;
}

export interface WaktuWib {
  tanggal: string; // YYYY-MM-DD di Asia/Jakarta
  menit: number; // menit sejak tengah malam WIB
  jam: string; // HH:MM:SS WIB
}

/**
 * Komponen tanggal/jam Asia/Jakarta dari sebuah Date. Scan luring
 * membawa scannedAt ISO (UTC dari peramban); tanggal sesi dan
 * penentuan terlambat harus memakai jam dinding WIB, bukan zona
 * proses server.
 */
export function wibDariDate(d: Date): WaktuWib {
  const bagian = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(d);
  const ambil = (jenis: string) =>
    bagian.find((b) => b.type === jenis)?.value ?? '00';
  const jam = ambil('hour') === '24' ? '00' : ambil('hour');
  return {
    tanggal: `${ambil('year')}-${ambil('month')}-${ambil('day')}`,
    menit: Number(jam) * 60 + Number(ambil('minute')),
    jam: `${jam}:${ambil('minute')}:${ambil('second')}`,
  };
}

/**
 * Waktu scan yang dipakai: scannedAt dari antrean luring bila masuk
 * akal (tidak lebih dari 5 menit di masa depan, tidak lebih tua dari
 * 7 hari), selain itu waktu server sekarang. Scan pagi yang baru
 * terkirim siang karena sinyal buruk tidak berubah jadi Terlambat.
 */
export function waktuScan(scannedAt: string | undefined, sekarang = new Date()): WaktuWib {
  if (scannedAt) {
    const t = new Date(scannedAt);
    const selisih = sekarang.getTime() - t.getTime();
    if (!Number.isNaN(t.getTime()) && selisih >= -5 * 60 * 1000 && selisih <= 7 * 24 * 3600 * 1000) {
      return wibDariDate(t);
    }
  }
  return wibDariDate(sekarang);
}

/** Tanggal 'YYYY-MM-DD' yang benar-benar ada di kalender. */
export function tanggalValid(s: string | null | undefined): boolean {
  const m = String(s ?? '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(y, mo - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === mo - 1 && dt.getDate() === d;
}
