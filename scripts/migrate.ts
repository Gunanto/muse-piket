import { readFileSync, readdirSync } from 'node:fs';
import mysql from 'mysql2/promise';

const cfg = {
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  multipleStatements: true,
};

const dbName = process.env.DB_NAME || 'muse_piket';
const admin = await mysql.createConnection(cfg);
await admin.query(`CREATE DATABASE IF NOT EXISTS \`${dbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
await admin.end();

const conn = await mysql.createConnection({ ...cfg, database: dbName });
const files = readdirSync(new URL('../migrations', import.meta.url).pathname)
  .filter((f) => f.endsWith('.sql'))
  .sort();
for (const f of files) {
  console.log('migrasi:', f);
  await conn.query(readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
}
await conn.end();
console.log('migrasi selesai:', dbName);
