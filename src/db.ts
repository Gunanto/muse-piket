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
