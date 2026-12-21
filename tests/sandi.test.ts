import { describe, expect, test } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { APP_VERSION, fieldSandi, layout, loginPage } from '../src/views';

// Tombol mata lihat/sembunyikan kata sandi (1.11.1): semua field kata
// sandi (login, ganti sandi, tambah pengguna) memakai fieldSandi().

describe('fieldSandi', () => {
  test('input password + tombol mata type=button ber-aria-label', () => {
    const html = fieldSandi('name="password" autocomplete="current-password" required');
    expect(html).toContain('<span class="sandi-wrap">');
    expect(html).toContain('<input name="password" autocomplete="current-password" required type="password">');
    expect(html).toContain(
      '<button type="button" class="sandi-mata" aria-label="Tampilkan kata sandi" aria-pressed="false"',
    );
    // Kedua ikon SVG ada; yang tampil diatur CSS dari aria-pressed.
    expect(html).toContain('class="ikon-lihat"');
    expect(html).toContain('class="ikon-sembunyi"');
    expect(html.match(/class="sandi-mata"/g)).toHaveLength(1);
  });
});

describe('halaman login', () => {
  test('tepat satu field kata sandi dan satu tombol mata', () => {
    const html = loginPage();
    expect(html.match(/type="password"/g)).toHaveLength(1);
    expect(html.match(/class="sandi-mata"/g)).toHaveLength(1);
    expect(html).toContain('autocomplete="current-password"');
    expect(html).toContain(`Versi ${APP_VERSION}`);
  });
});

describe('semua field kata sandi di src memakai fieldSandi', () => {
  test('tidak ada <input name="password"> mentah di luar helper', () => {
    const berkas = readdirSync(new URL('../src', import.meta.url))
      .filter((f) => f.endsWith('.ts'));
    for (const f of berkas) {
      const isi = readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8');
      expect(isi, f).not.toMatch(/<input[^>]*name="password"/);
      // Satu-satunya <input ... type="password"> adalah di dalam
      // helper fieldSandi() sendiri (views.ts).
      const mentah = isi.match(/<input[^>]*type="password"/g) || [];
      expect(mentah, f).toHaveLength(f === 'views.ts' ? 1 : 0);
    }
  });

  test('ganti sandi + tambah pengguna + reset sandi memakai fieldSandi (4 field total)', () => {
    const index = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
    const views = readFileSync(new URL('../src/views.ts', import.meta.url), 'utf8');
    // Login (views) + ganti sandi + tambah pengguna + reset sandi (index).
    expect(views.match(/fieldSandi\('/g)).toHaveLength(1);
    expect(index.match(/fieldSandi\('/g)).toHaveLength(3);
    expect(index).toContain(
      `fieldSandi('name="password" autocomplete="new-password" required minlength="6"')`,
    );
    expect(index).toContain(
      `fieldSandi('name="password" placeholder="Kata sandi awal" autocomplete="new-password" required')`,
    );
  });
});

describe('CSS + JS toggle di layout', () => {
  const html = layout('Masuk', null, '<p>isi</p>');

  test('target sentuh 44x44, padding field, ikon mengikuti aria-pressed', () => {
    expect(html).toContain('.sandi-mata{');
    expect(html).toContain('width:44px;height:44px;min-width:44px;min-height:44px');
    expect(html).toContain('.sandi-wrap input{padding-right:52px;min-height:48px}');
    expect(html).toContain('.sandi-mata[aria-pressed="true"] .ikon-lihat{display:none}');
    expect(html).toContain('.sandi-mata[aria-pressed="true"] .ikon-sembunyi{display:block}');
    // Warna dari variabel tema (gelap/terang), bukan hardcode.
    expect(html).toContain('color:var(--muted)');
  });

  test('toggle hanya mengganti type, aria-label berganti, fokus kembali', () => {
    expect(html).toContain("inp.type=tampil?'text':'password'");
    expect(html).toContain("tampil?'Sembunyikan kata sandi':'Tampilkan kata sandi'");
    expect(html).toContain("btn.setAttribute('aria-pressed',String(tampil))");
    expect(html).toContain('inp.focus({preventScroll:true})');
    expect(html).toContain('inp.setSelectionRange(awal,akhir)');
    // Tidak menyentuh nilai field.
    expect(html).not.toContain('inp.value=');
  });

  test('auto-enhance field password belum terbungkus, yang sudah dilewati', () => {
    expect(html).toContain(`document.querySelectorAll('input[type=password]')`);
    expect(html).toContain("if(inp.closest('.sandi-wrap'))return;");
    expect(html).toContain("b.type='button'");
  });

  test('versi 1.17.2', () => {
    expect(APP_VERSION).toBe('1.17.2');
  });
});
