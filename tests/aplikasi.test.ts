import { describe, expect, test, beforeEach } from 'bun:test';
import {
  parseDaftarAplikasi, ambilDaftarAplikasi, resetCacheAplikasi,
} from '../src/aplikasi';
import { layout, APP_VERSION } from '../src/views';

const contoh = [
  { client_id: 'gezyteach', name: 'GezyTeach', icon: '📚', sort_order: 2, href: 'https://teach.pakgun.web.id/auth/sso/start', sso_ready: true },
  { client_id: 'muse-piket', name: 'GezyPiket', icon: null, sort_order: 1, href: 'https://piket.pakgun.web.id/auth/sso/start', sso_ready: true },
  { client_id: 'gezycbt', name: 'GezyCBT', icon: 'https://cbt.pakgun.web.id/icon.png', sort_order: 3, href: 'https://cbt.pakgun.web.id/api/v1/auth/sso/start', sso_ready: true },
];

describe('parseDaftarAplikasi', () => {
  test('array langsung: terurut sort_order, GezyPiket diSini', () => {
    const apps = parseDaftarAplikasi(contoh, 'muse-piket');
    expect(apps.map((a) => a.nama)).toEqual(['GezyPiket', 'GezyTeach', 'GezyCBT']);
    expect(apps[0].diSini).toBe(true);
    expect(apps[1].diSini).toBe(false);
    expect(apps[1].ikon).toBe('📚');
    expect(apps[2].ikon).toBe('https://cbt.pakgun.web.id/icon.png');
  });

  test('bentuk {apps:[...]} dan {data:[...]} diterima', () => {
    expect(parseDaftarAplikasi({ apps: contoh }, 'muse-piket')).toHaveLength(3);
    expect(parseDaftarAplikasi({ data: contoh }, 'muse-piket')).toHaveLength(3);
  });

  test('field alternatif nama/url/urutan/ikon diterima', () => {
    const apps = parseDaftarAplikasi(
      [{ clientId: 'x', nama: 'Aplikasi X', url: 'https://x.example/', urutan: 5, ikon: '⭐' }],
      'muse-piket',
    );
    const x = apps.find((a) => a.nama === 'Aplikasi X');
    expect(x?.href).toBe('https://x.example/');
    expect(x?.urutan).toBe(5);
    expect(x?.ikon).toBe('⭐');
  });

  test('GezyPiket disisipkan bila pusat tidak mencantumkannya', () => {
    const apps = parseDaftarAplikasi([contoh[0]], 'muse-piket');
    expect(apps).toHaveLength(2);
    expect(apps.find((a) => a.diSini)?.nama).toBe('GezyPiket');
  });

  test('baris rusak dibuang: tanpa nama, href javascript:, duplikat', () => {
    const apps = parseDaftarAplikasi([
      { client_id: 'a', name: '', href: 'https://a.example/' },
      { client_id: 'b', name: 'Jahat', href: 'javascript:alert(1)' },
      { client_id: 'c', name: 'Baik', href: 'https://c.example/' },
      { client_id: 'c', name: 'Baik Lagi', href: 'https://c.example/' },
      'bukan objek',
      null,
    ], 'muse-piket');
    expect(apps.map((a) => a.nama)).toEqual(['Baik', 'GezyPiket']);
  });

  test('ikon nama panjang tidak dikenal -> null (huruf awal di panel)', () => {
    const apps = parseDaftarAplikasi(
      [{ client_id: 'x', name: 'X', icon: 'clipboard-check', href: 'https://x.example/' }],
      'muse-piket',
    );
    expect(apps.find((a) => a.nama === 'X')?.ikon).toBeNull();
  });

  test('respons bukan daftar -> hanya GezyPiket diSini', () => {
    for (const data of [null, undefined, {}, 'teks', 42]) {
      const apps = parseDaftarAplikasi(data, 'muse-piket');
      expect(apps).toHaveLength(1);
      expect(apps[0].diSini).toBe(true);
    }
  });
});

// ---------- Pengambilan server-side ----------

const env = {
  GEZYLOGIN_BASE_URL: 'https://sso.pakgun.web.id',
  GEZYLOGIN_CLIENT_ID: 'muse-piket',
  GEZYLOGIN_CLIENT_SECRET: 'rahasia-uji',
};

function fetchPalsu(daftar: unknown, opts: { tokenStatus?: number; appsStatus?: number } = {}) {
  const panggilan: { url: string; init?: any }[] = [];
  const fn = (async (url: any, init?: any) => {
    panggilan.push({ url: String(url), init });
    if (String(url).endsWith('/oauth/token')) {
      return new Response(
        JSON.stringify(opts.tokenStatus ? { error: 'invalid_client' } : { access_token: 'token-uji', expires_in: 900 }),
        { status: opts.tokenStatus ?? 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return new Response(JSON.stringify(daftar), {
      status: opts.appsStatus ?? 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  return { fn, panggilan };
}

describe('ambilDaftarAplikasi', () => {
  beforeEach(() => resetCacheAplikasi());

  test('pengguna lokal tanpa sub -> cadangan portal saja, tanpa fetch', async () => {
    const { fn, panggilan } = fetchPalsu(contoh);
    for (const user of [null, {}, { gezylogin_sub: null }, { gezylogin_sub: '  ' }]) {
      const d = await ambilDaftarAplikasi(user, { env, fetchFn: fn });
      expect(d.sumber).toBe('cadangan');
      expect(d.apps).toEqual([]);
      expect(d.portal).toBe('https://sso.pakgun.web.id/portal');
    }
    expect(panggilan).toHaveLength(0);
  });

  test('secret kosong -> cadangan, tanpa fetch', async () => {
    const { fn, panggilan } = fetchPalsu(contoh);
    const d = await ambilDaftarAplikasi(
      { gezylogin_sub: 'sub-1' },
      { env: { ...env, GEZYLOGIN_CLIENT_SECRET: '' }, fetchFn: fn },
    );
    expect(d.sumber).toBe('cadangan');
    expect(panggilan).toHaveLength(0);
  });

  test('berhasil: token client_credentials directory:read lalu GET apps per sub', async () => {
    const { fn, panggilan } = fetchPalsu({ apps: contoh });
    const d = await ambilDaftarAplikasi({ gezylogin_sub: 'sub 1/x' }, { env, fetchFn: fn });
    expect(d.sumber).toBe('pusat');
    expect(d.apps.map((a) => a.nama)).toEqual(['GezyPiket', 'GezyTeach', 'GezyCBT']);
    expect(panggilan).toHaveLength(2);
    expect(panggilan[0].url).toBe('https://sso.pakgun.web.id/oauth/token');
    const body = JSON.parse(panggilan[0].init.body);
    expect(body.grant_type).toBe('client_credentials');
    expect(body.scope).toBe('directory:read');
    expect(body.client_id).toBe('muse-piket');
    expect(panggilan[1].url).toBe(
      'https://sso.pakgun.web.id/api/directory/users/sub%201%2Fx/apps',
    );
    expect(panggilan[1].init.headers.Authorization).toBe('Bearer token-uji');
    // Secret/token tidak ikut di hasil yang dikirim ke peramban.
    expect(JSON.stringify(d)).not.toContain('rahasia-uji');
    expect(JSON.stringify(d)).not.toContain('token-uji');
  });

  test('cache 5 menit per pengguna; pengguna lain ambil sendiri', async () => {
    const { fn, panggilan } = fetchPalsu(contoh);
    const t0 = 1_000_000;
    await ambilDaftarAplikasi({ gezylogin_sub: 'sub-1' }, { env, fetchFn: fn, sekarang: t0 });
    await ambilDaftarAplikasi({ gezylogin_sub: 'sub-1' }, { env, fetchFn: fn, sekarang: t0 + 4 * 60 * 1000 });
    expect(panggilan).toHaveLength(2); // token + apps, sekali saja
    await ambilDaftarAplikasi({ gezylogin_sub: 'sub-2' }, { env, fetchFn: fn, sekarang: t0 + 4 * 60 * 1000 });
    expect(panggilan).toHaveLength(3); // token dipakai ulang, apps baru
    await ambilDaftarAplikasi({ gezylogin_sub: 'sub-1' }, { env, fetchFn: fn, sekarang: t0 + 6 * 60 * 1000 });
    expect(panggilan).toHaveLength(4); // cache sub-1 kedaluwarsa
  });

  test('endpoint pusat 404 (belum terpasang) -> cadangan, di-cache 1 menit', async () => {
    const { fn, panggilan } = fetchPalsu({ error: 'not_found' }, { appsStatus: 404 });
    const t0 = 2_000_000;
    const d = await ambilDaftarAplikasi({ gezylogin_sub: 'sub-1' }, { env, fetchFn: fn, sekarang: t0 });
    expect(d.sumber).toBe('cadangan');
    expect(d.apps).toEqual([]);
    expect(d.portal).toBe('https://sso.pakgun.web.id/portal');
    await ambilDaftarAplikasi({ gezylogin_sub: 'sub-1' }, { env, fetchFn: fn, sekarang: t0 + 30 * 1000 });
    expect(panggilan).toHaveLength(2); // tidak menghantam pusat lagi
  });

  test('token ditolak -> cadangan, tidak melempar', async () => {
    const { fn } = fetchPalsu(contoh, { tokenStatus: 401 });
    const d = await ambilDaftarAplikasi({ gezylogin_sub: 'sub-1' }, { env, fetchFn: fn });
    expect(d.sumber).toBe('cadangan');
  });

  test('fetch melempar (pusat mati) -> cadangan, tidak melempar', async () => {
    const fn = (async () => { throw new Error('ECONNREFUSED'); }) as unknown as typeof fetch;
    const d = await ambilDaftarAplikasi({ gezylogin_sub: 'sub-1' }, { env, fetchFn: fn });
    expect(d.sumber).toBe('cadangan');
    expect(d.portal).toBe('https://sso.pakgun.web.id/portal');
  });
});

// ---------- Header ----------

describe('header pengalih aplikasi', () => {
  const guru = { nama: 'Siti Guru', peran: 'GURU' };

  test('halaman login punya tombol Aplikasi + panel + tautan portal', () => {
    const html = layout('Beranda', guru, '<p>isi</p>');
    expect(html).toContain('id="aplikasiBtn"');
    expect(html).toContain('aria-label="Aplikasi"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('id="aplikasiPanel"');
    expect(html).toContain('href="https://sso.pakgun.web.id/portal"');
    expect(html).toContain('Portal GezyLogin');
    expect(html).toContain("fetch('/api/aplikasi'");
    expect(html).toContain('Di sini');
  });

  test('panel mengikuti model GezyCBT (1.17.6): nama sekolah, kisi 3, Di sini, Portal berikon', () => {
    const html = layout('Beranda', guru, '', '', 'SMPN 1 Punggur');
    expect(html).toContain('class="aplikasi-sekolah">SMPN 1 Punggur</p>');
    expect(html).not.toContain('aplikasi-judul');
    expect(html).toContain('role="menu" aria-label="Aplikasi Gezy"');
    expect(html).toContain('title="Aplikasi"');
    expect(html).toContain('aria-controls="aplikasiPanel"');
    expect(html).toContain('.aplikasi-panel{position:absolute;right:0;top:calc(100% + 8px);width:min(320px,calc(100vw - 24px))');
    expect(html).toContain('.aplikasi-kisi{display:grid;grid-template-columns:repeat(3,1fr);gap:6px}');
    expect(html).toContain('min-height:76px');
    expect(html).toContain('.aplikasi-ubin.di-sini{background:var(--accent-soft)}');
    expect(html).toContain('.aplikasi-ikon{width:40px;height:40px;border-radius:10px;background:var(--card2)');
    expect(html).toContain('.aplikasi-ikon img{width:28px;height:28px;object-fit:contain}');
    expect(html).toContain("el.setAttribute('aria-current','page')");
    expect(html).toContain("el.title='Sedang dibuka'");
    expect(html).toContain('<span>Portal GezyLogin</span>');
    expect(html).not.toContain('Daftar aplikasi belum tersedia.');
  });

  test('target sentuh tombol header >= 44px', () => {
    const html = layout('Beranda', guru, '');
    expect(html).toContain('.top-btn{');
    expect(html).toContain('width:44px;height:44px');
  });

  test('tanpa login tidak ada tombol aplikasi', () => {
    const html = layout('Masuk', null, '<p>login</p>');
    expect(html).not.toContain('id="aplikasiBtn"');
  });

  test('versi 1.18.1 di footer', () => {
    expect(APP_VERSION).toBe('1.18.1');
    expect(layout('Beranda', guru, '')).toContain('Versi 1.18.1');
  });
});
