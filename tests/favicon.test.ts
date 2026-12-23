// Favicon keluarga GezyTech (1.17.1): kotak hijau simbol centang dalam
// lingkaran jam absensi garis putih, pola favicon GezyCBT (viewBox 24,
// rect rx5, stroke putih 1.6). Layout bersama (semua halaman termasuk
// login) merujuk /public/favicon.svg; manifest ikut menunjuknya.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { app } from '../src/index';
import { APP_VERSION, layout, loginPage } from '../src/views';

const root = join(import.meta.dir, '..');
const LINK = '<link rel="icon" type="image/svg+xml" href="/public/favicon.svg">';

describe('favicon GezyPiket', () => {
  test('berkas public/favicon.svg pola keluarga: hijau + centang jam', () => {
    const svg = readFileSync(join(root, 'public', 'favicon.svg'), 'utf8');
    expect(svg).toContain('viewBox="0 0 24 24"');
    expect(svg).toContain(
      '<rect x="1" y="1" width="22" height="22" rx="5" fill="#16a34a" />',
    );
    expect(svg).toContain('stroke="#ffffff" stroke-width="1.6"');
    expect(svg).toContain('<circle cx="12" cy="12" r="7.5"');
    expect(svg).toContain('d="M8.3 12.6 L10.9 15.2 L15.7 9.6"');
    expect(APP_VERSION).toBe('1.17.5');
  });

  test('layout + halaman login merujuk favicon', () => {
    expect(layout('Beranda', null, '<p>x</p>')).toContain(LINK);
    expect(loginPage()).toContain(LINK);
  });

  test('terlayani di /public/favicon.svg + manifest menunjuknya', async () => {
    const res = await app.handle(new Request('http://localhost/public/favicon.svg'));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('image/svg+xml');
    expect(await res.text()).toContain('fill="#16a34a"');
    const manifest = await (
      await app.handle(new Request('http://localhost/public/manifest.json'))
    ).json();
    expect(manifest.icons).toEqual([
      { src: '/public/favicon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
    ]);
  });
});
