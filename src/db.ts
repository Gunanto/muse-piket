import mysql from 'mysql2/promise';

export const pool = mysql.createPool({
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'muse_piket',
  waitForConnections: true,
  connectionLimit: 10,
  timezone: '+07:00',
});

export type Row = Record<string, any>;

export async function q<T = Row>(sql: string, params: any[] = []): Promise<T[]> {
  const [rows] = await pool.query(sql, params);
  return rows as T[];
}

export async function q1<T = Row>(sql: string, params: any[] = []): Promise<T | null> {
  const rows = await q<T>(sql, params);
  return rows[0] ?? null;
}

export async function getSetting(key: string, fallback: string): Promise<string> {
  const row = await q1<{ nilai: string }>('SELECT nilai FROM pengaturan WHERE kunci = ?', [key]);
  return row ? row.nilai : fallback;
}

/** Nama hari 1=Senin..7=Minggu (sesuai kolom `hari` di jadwal/jadwal_piket). */
export const NAMA_HARI = ['', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu', 'Minggu'];
export function namaHari(hari: number): string {
  return NAMA_HARI[hari] || `Hari ${hari}`;
}

/**
 * Tanggal 'YYYY-MM-DD' dari string atau objek Date. Date yang dibaca
 * dari database (kolom DATE) adalah tengah malam WIB, jadi digeser
 * +7 jam dulu baru diambil komponen UTC-nya — tanpa itu, proses yang
 * berjalan di zona UTC akan membaca tanggalnya mundur sehari.
 */
export function tanggalStr(t: string | Date): string {
  if (typeof t === 'string') return t.slice(0, 10);
  const wib = new Date(t.getTime() + 7 * 3600 * 1000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${wib.getUTCFullYear()}-${p(wib.getUTCMonth() + 1)}-${p(wib.getUTCDate())}`;
}

/** Hari-dalam-minggu (1=Senin..7=Minggu) dari tanggal 'YYYY-MM-DD' atau objek Date. */
export function hariDariTanggal(tanggal: string | Date): number {
  const [y, m, d] = tanggalStr(tanggal).split('-').map(Number);
  // Konstruktor lokal (tahun, bulan-1, tanggal) — hari dalam minggu
  // sebuah tanggal kalender sama di zona waktu mana pun.
  const dow = new Date(y, (m || 1) - 1, d || 1).getDay(); // 0=Minggu..6=Sabtu
  return ((dow + 6) % 7) + 1;
}

/** Hari-dalam-minggu hari ini (1=Senin..7=Minggu). */
export function hariIni(d = new Date()): number {
  return ((d.getDay() + 6) % 7) + 1;
}

/** WIB hari ini sebagai YYYY-MM-DD (server berjalan di zona WIB). */
export function todayStr(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Menit sejak tengah malam WIB dari Date. */
export function minutesOf(d = new Date()): number {
  return d.getHours() * 60 + d.getMinutes();
}

/** "HH:MM:SS" -> menit. */
export function timeToMinutes(t: string): number {
  const [h, m] = t.split(':').map(Number);
  return h * 60 + (m || 0);
}

export function hhmm(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
