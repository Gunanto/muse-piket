// Orang pusat nonaktif yang belum ada lokal dilewati + dicatat
// satu-satu (1.17.3, pola GezyRaport 1.1.3): murid nonaktif baru
// memang sudah dilewati sebelumnya, tetapi guru/ortu nonaktif baru
// dilewati senyap, ortu murid yang dilewati lahir yatim, dan akun
// login murid nonaktif yang barisnya sudah ada lokal masih
// dibuatkan. Perilaku sinkronisasi Simulasi/Terapkan dibuktikan
// scripts/verify-sync.ts; di sini helper catatan, penjaga sumber,
// dan versi. Tanpa DB.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { catatanNonaktifBaru, sebutanGrupSync } from '../src/sync';
import { APP_VERSION } from '../src/views';

const root = join(import.meta.dir, '..');
const syncTs = readFileSync(join(root, 'src', 'sync.ts'), 'utf8');

describe('catatan nonaktif baru', () => {
  test('menyebut orangnya satu-satu + dilewati tidak ditambah', () => {
    expect(catatanNonaktifBaru('Murid', 'Murid Keluar', '2026003')).toBe(
      'Murid pusat Murid Keluar (2026003) berstatus nonaktif di GezyLogin dan belum ada di GezyPiket; dilewati, tidak ditambah.',
    );
    expect(catatanNonaktifBaru('Guru', 'Guru Keluar', '19750101')).toContain('Guru pusat Guru Keluar (19750101)');
    expect(catatanNonaktifBaru('Orang tua', 'Ortu Keluar', 'ortu9')).toContain('Orang tua pusat Ortu Keluar (ortu9)');
  });

  test('sebutan per grup sinkronisasi', () => {
    expect(sebutanGrupSync('guru')).toBe('Guru');
    expect(sebutanGrupSync('ortu')).toBe('Orang tua');
    expect(sebutanGrupSync('murid')).toBe('Murid');
  });
});

describe('penjaga sumber sinkronisasi nonaktif', () => {
  test('guru/ortu nonaktif baru dicatat, bukan senyap', () => {
    expect(syncTs).toContain('catatanNonaktifBaru(sebutanGrupSync(grup), profile.name, profile.username)');
    expect(syncTs).toContain("catatan.push(catatanNonaktifBaru('Murid', profile.name, nis))");
  });

  test('akun login murid nonaktif tidak dibuatkan', () => {
    expect(syncTs).toContain('if (!userRow && !aktifPusat)');
    expect(syncTs).toContain('Akun login murid ${profile.name} (${profile.username}) tidak dibuat');
  });

  test('ortu murid yang dilewati tidak dibuat yatim', () => {
    expect(syncTs).toContain('if (!anakLokal && !akunAda)');
    expect(syncTs).toContain('jadi akun ortu tidak dibuat yatim');
  });

  test('versi 1.18.0 sinkron APP_VERSION + package.json', () => {
    expect(APP_VERSION).toBe('1.18.0');
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    expect(pkg.version).toBe('1.18.0');
  });
});
