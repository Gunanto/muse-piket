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

// ---------- Absensi manual halaman kelas (1.5.0) ----------
// Halaman kelas ala GezyTeach: tombol H/S/I/A per murid, simpan
// sekali sekelas. Aturan keras Pak Gun tetap berlaku: status awal
// Belum Absen, tidak pernah auto-Alpa — dan default H di halaman
// ini HANYA tampilan. Murid BELUM_ABSEN tampil terpilih H supaya
// guru piket tinggal mengubah yang Sakit/Izin/Alpa, tetapi database
// tetap BELUM_ABSEN sampai tombol Simpan ditekan dan ringkasannya
// dikonfirmasi. Murid hasil scan (Hadir/Terlambat + jam_hadir)
// tampil apa adanya, tidak ditimpa default H.

export type StatusKehadiran =
  | 'BELUM_ABSEN' | 'HADIR' | 'TERLAMBAT' | 'SAKIT' | 'IZIN' | 'ALPA';

/** Status yang boleh dipilih di halaman kelas (H/S/I/A; T hanya untuk mempertahankan hasil scan Terlambat). */
export const STATUS_HALAMAN_KELAS = ['HADIR', 'SAKIT', 'IZIN', 'ALPA', 'TERLAMBAT'] as const;

/**
 * Pilihan yang terpilih saat halaman kelas dibuka: BELUM_ABSEN
 * tampil H (default tampilan saja), status tercatat tampil apa
 * adanya — Terlambat tetap Terlambat.
 */
export function statusTampilManual(statusDb: string): StatusKehadiran {
  if (statusDb === 'BELUM_ABSEN') return 'HADIR';
  return (STATUS_HALAMAN_KELAS as readonly string[]).includes(statusDb)
    ? (statusDb as StatusKehadiran)
    : 'HADIR';
}

export interface HitunganManual {
  hadir: number;
  terlambat: number;
  sakit: number;
  izin: number;
  alpa: number;
  belum: number;
  total: number;
}

/** Hitungan status untuk ringkasan/konfirmasi simpan halaman kelas. */
export function hitungStatusManual(statuses: Iterable<string>): HitunganManual {
  const h: HitunganManual = {
    hadir: 0, terlambat: 0, sakit: 0, izin: 0, alpa: 0, belum: 0, total: 0,
  };
  for (const s of statuses) {
    h.total++;
    if (s === 'HADIR') h.hadir++;
    else if (s === 'TERLAMBAT') h.terlambat++;
    else if (s === 'SAKIT') h.sakit++;
    else if (s === 'IZIN') h.izin++;
    else if (s === 'ALPA') h.alpa++;
    else h.belum++;
  }
  return h;
}

// ---------- Label kelas ber-tahun/semester (1.17.0) ----------
// Sesudah ganti semester/tahun ajaran ada kelas kembar bernama sama
// (mis. 7.1 Ganjil dan 7.1 Genap sebagai baris kelas berbeda).
// Dropdown dan judul yang hanya menampilkan nama membuat keduanya
// tak terbedakan, jadi label selalu menyertakan semester/tahun
// ajaran kelas itu. Kolom semester hasil sinkronisasi GezyLogin
// sudah berbentuk "Ganjil 2026/2027"; isian manual bisa hanya
// "Ganjil" — keduanya dinormalkan di sini supaya tahun tidak dobel.

export interface KelasBerlabel {
  nama?: string | null;
  tahun_ajaran?: string | null;
  semester?: string | null;
}

/** "7.1 · Ganjil 2026/2027" — nama kelas + semester/tahun ajarannya. */
export function labelKelas(k: KelasBerlabel): string {
  const nama = String(k.nama ?? '').trim();
  const semester = String(k.semester ?? '').trim();
  const tahun = String(k.tahun_ajaran ?? '').trim();
  if (semester && tahun && !semester.includes(tahun)) {
    return `${nama} · ${semester} ${tahun}`;
  }
  if (semester) return `${nama} · ${semester}`;
  if (tahun) return `${nama} · ${tahun}`;
  return nama;
}

/** Tanggal 'YYYY-MM-DD' yang benar-benar ada di kalender. */
export function tanggalValid(s: string | null | undefined): boolean {
  const m = String(s ?? '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(y, mo - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === mo - 1 && dt.getDate() === d;
}
