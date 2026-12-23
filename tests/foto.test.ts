// Foto profil pusat GezyLogin (1.19.0): penanda Directory/klaim
// SSO, keputusan salinan lokal, validasi bytes, avatar header.
import { describe, expect, test } from 'bun:test';
import {
  keputusanFoto,
  mimeFotoDariBytes,
  penandaFotoDariBaris,
  urlFotoSaya,
} from '../src/foto';
import { parseUserinfo } from '../src/sso';
import { avatarPengguna, layout } from '../src/views';

describe('penandaFotoDariBaris', () => {
  test('has_photo + photo_updated_at dari baris Directory', () => {
    expect(
      penandaFotoDariBaris({
        has_photo: true,
        photo_updated_at: '2026-12-23T10:00:00.000Z',
      }),
    ).toEqual({
      ada: true,
      pada: String(Date.parse('2026-12-23T10:00:00.000Z')),
    });
    expect(penandaFotoDariBaris({ has_photo: false, photo_updated_at: null }))
      .toEqual({ ada: false, pada: null });
  });

  test('klaim picture kontrak 1.51.0: URL berarti ada, null berarti hapus salinan', () => {
    expect(penandaFotoDariBaris({
      picture: 'https://sso.example/api/directory/users/7/photo?v=1798000000',
      picture_updated_at: '2026-12-23T10:00:00.000Z',
    })).toEqual({
      ada: true,
      pada: String(Date.parse('2026-12-23T10:00:00.000Z')),
    });
    expect(penandaFotoDariBaris({ picture: null, picture_updated_at: null }))
      .toEqual({ ada: false, pada: null });
  });

  test('tanpa field foto sama sekali = tidak dikenal (null)', () => {
    expect(penandaFotoDariBaris({ sub: '1', name: 'Guru' })).toBeNull();
    expect(penandaFotoDariBaris(null)).toBeNull();
    expect(penandaFotoDariBaris({ picture: '  ' }))
      .toEqual({ ada: false, pada: null });
  });
});

describe('keputusanFoto', () => {
  test('penanda tidak dikenal tidak menyentuh salinan lokal', () => {
    expect(keputusanFoto(null, true, '2026-01-01')).toBe('biarkan');
    expect(keputusanFoto(null, false, null)).toBe('biarkan');
  });

  test('belum mengatur foto di pusat: tidak ada yang diunduh/dihapus', () => {
    expect(keputusanFoto({ ada: false, pada: null }, false, null)).toBe('biarkan');
  });

  test('foto pusat dihapus pengguna: salinan lokal ikut dihapus', () => {
    expect(keputusanFoto({ ada: false, pada: null }, true, '2026-01-01'))
      .toBe('hapus');
  });

  test('foto baru di pusat diunduh; yang sama tidak diunduh ulang', () => {
    expect(keputusanFoto({ ada: true, pada: '2026-12-23' }, false, null))
      .toBe('unduh');
    expect(keputusanFoto({ ada: true, pada: '2026-12-23' }, true, '2026-12-23'))
      .toBe('biarkan');
    expect(keputusanFoto({ ada: true, pada: '2026-12-24' }, true, '2026-12-23'))
      .toBe('unduh');
  });

  test('klaim picture tanpa penanda versi tidak mengunduh ulang', () => {
    expect(keputusanFoto({ ada: true, pada: null }, true, '2026-12-23'))
      .toBe('biarkan');
    expect(keputusanFoto({ ada: true, pada: null }, false, null)).toBe('unduh');
  });
});

describe('mimeFotoDariBytes', () => {
  test('WebP/JPEG/PNG dikenali, selain itu ditolak', () => {
    const webp = new Uint8Array([
      ...new TextEncoder().encode('RIFF'),
      0, 0, 0, 0,
      ...new TextEncoder().encode('WEBP'),
    ]);
    expect(mimeFotoDariBytes(webp)).toBe('image/webp');
    expect(mimeFotoDariBytes(new Uint8Array([0xff, 0xd8, 0xff, 0, 0, 0, 0, 0, 0, 0, 0, 0])))
      .toBe('image/jpeg');
    expect(mimeFotoDariBytes(new TextEncoder().encode('<html>halo</html>')))
      .toBeNull();
    expect(mimeFotoDariBytes(new Uint8Array([1, 2, 3]))).toBeNull();
  });
});

describe('klaim foto userinfo SSO', () => {
  test('picture + has_photo terbaca; tanpa klaim foto null', () => {
    const dengan = parseUserinfo({
      sub: '7', username: 'guru1', name: 'Guru Satu', roles: ['guru'],
      picture: 'https://sso.example/api/directory/users/7/photo',
      has_photo: true, photo_updated_at: '2026-12-23T10:00:00.000Z',
    });
    expect(dengan?.foto).toEqual({
      ada: true,
      pada: String(Date.parse('2026-12-23T10:00:00.000Z')),
    });
    const tanpa = parseUserinfo({
      sub: '7', username: 'guru1', name: 'Guru Satu', roles: ['guru'],
    });
    expect(tanpa?.foto).toBeNull();
  });
});

describe('avatar header', () => {
  test('ada salinan foto: img /foto-saya berpenanda versi', () => {
    const html = avatarPengguna({
      nama: 'Gunanto', foto_ada: 3, foto_pusat_pada: '2026-12-23T10:00:00.000Z',
    });
    expect(html).toContain('<img src="/foto-saya?v=2026-12-23T10%3A00%3A00.000Z"');
    expect(urlFotoSaya(false, null)).toBeNull();
  });

  test('belum ada foto: inisial seperti sebelumnya', () => {
    expect(avatarPengguna({ nama: 'Gunanto' })).toContain('>G</span>');
    expect(avatarPengguna({ nama: '  sari', foto_ada: null })).toContain('>S</span>');
  });

  test('layout: bulatan foto header kanan + menu akun berisi Keluar', () => {
    const html = layout('Beranda', {
      nama: 'Gunanto', username: 'pakgun', peran: 'ADMIN',
      foto_ada: 3, foto_pusat_pada: '2026-12-23',
    }, '<p>isi</p>');
    expect(html).toContain('id="akunBtn"');
    expect(html).toContain('id="akunPanel"');
    expect(html).toContain('/foto-saya?v=2026-12-23');
    expect(html).toContain('Menu akun Gunanto');
    // Menu akun + sidebar sama-sama punya Keluar.
    expect(html.match(/href="\/logout"/g)?.length).toBeGreaterThanOrEqual(2);
  });

  test('layout tanpa foto: inisial di tombol menu akun', () => {
    const html = layout('Beranda', {
      nama: 'Sari', username: 'sari', peran: 'GURU',
    }, '<p>isi</p>');
    expect(html).toContain('id="akunBtn"');
    expect(html).not.toContain('/foto-saya');
  });
});
