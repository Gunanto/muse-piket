import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  NAMA_SEKOLAH_BAWAAN,
  parseNamaSekolahPusat,
  namaSekolahTampil,
  muatNamaSekolahTersimpan,
  terapkanNamaSekolahPusat,
  segarkanNamaSekolahPusat,
  resetNamaSekolahUntukTes,
  type PenyimpanNamaSekolah,
} from '../src/sekolah';
import { layout, loginPage } from '../src/views';
import { ambilDaftarAplikasi, resetCacheAplikasi } from '../src/aplikasi';

function penyimpanPalsu(awal: string | null = null) {
  let nilai = awal;
  const penyimpan: PenyimpanNamaSekolah = {
    async baca() { return nilai; },
    async simpan(v: string) { nilai = v; },
  };
  return { penyimpan, nilai: () => nilai };
}

describe('parseNamaSekolahPusat', () => {
  test('bentuk kontrak school {name} dan apps {school:{name}}', () => {
    expect(parseNamaSekolahPusat({ name: 'SMPN 1 Punggur' })).toBe('SMPN 1 Punggur');
    expect(parseNamaSekolahPusat({ apps: [], school: { name: 'SMP Pusat' } }))
      .toBe('SMP Pusat');
    expect(parseNamaSekolahPusat({ school: 'SMP String' })).toBe('SMP String');
  });

  test('kosong/bukan teks -> null, spasi dirapikan', () => {
    for (const data of [null, undefined, {}, { name: '' }, { name: '   ' },
      { name: 42 }, { school: {} }, 'teks']) {
      expect(parseNamaSekolahPusat(data)).toBeNull();
    }
    expect(parseNamaSekolahPusat({ name: '  SMPN   1\nPunggur ' }))
      .toBe('SMPN 1 Punggur');
  });
});

describe('nama sekolah tampil + cache persisten', () => {
  beforeEach(() => { resetNamaSekolahUntukTes(); resetCacheAplikasi(); });
  afterEach(() => { resetNamaSekolahUntukTes(); resetCacheAplikasi(); });

  test('belum pernah berhasil -> bawaan, tidak pernah kosong', () => {
    expect(namaSekolahTampil()).toBe(NAMA_SEKOLAH_BAWAAN);
    expect(namaSekolahTampil()).toBe('SMPN 1 Punggur');
  });

  test('nama pusat tampil di sidebar/header/login (ter-escape)', async () => {
    const { penyimpan } = penyimpanPalsu();
    await terapkanNamaSekolahPusat(
      { name: 'SMP <Pusat> Uji' }, { penyimpan, sekarang: 1_000 },
    );
    const guru = { nama: 'Siti Guru', peran: 'GURU' };
    const html = layout('Beranda', guru, '<p>isi</p>');
    expect(html).toContain('class="side-sekolah">SMP &lt;Pusat&gt; Uji</div>');
    expect(html).toContain('class="top-sekolah">· SMP &lt;Pusat&gt; Uji</span>');
    expect(loginPage()).toContain('SMP &lt;Pusat&gt; Uji — masuk dengan akun GezyLogin');
    expect(html).not.toContain('SMP <Pusat>');
  });

  test('tersimpan persisten lalu termuat lagi sesudah restart (reset memori)', async () => {
    const { penyimpan, nilai } = penyimpanPalsu();
    const hasil = await terapkanNamaSekolahPusat(
      { name: 'SMP Pusat Uji' }, { penyimpan, sekarang: 123_456 },
    );
    expect(hasil).toEqual({ nama: 'SMP Pusat Uji', diperbarui: true, tersimpan: true });
    expect(JSON.parse(nilai()!)).toEqual({ name: 'SMP Pusat Uji', fetched_at: 123_456 });

    resetNamaSekolahUntukTes(); // seolah proses restart
    expect(namaSekolahTampil()).toBe(NAMA_SEKOLAH_BAWAAN);
    expect(await muatNamaSekolahTersimpan(penyimpan)).toBe('SMP Pusat Uji');
    expect(namaSekolahTampil()).toBe('SMP Pusat Uji');
  });

  test('cache rusak/kosong/gagal baca -> bawaan, tidak melempar', async () => {
    expect(await muatNamaSekolahTersimpan(penyimpanPalsu(null).penyimpan))
      .toBe(NAMA_SEKOLAH_BAWAAN);
    expect(await muatNamaSekolahTersimpan(penyimpanPalsu('{"name":""}').penyimpan))
      .toBe(NAMA_SEKOLAH_BAWAAN);
    const gagal: PenyimpanNamaSekolah = {
      async baca() { throw new Error('DB mati'); },
      async simpan() { throw new Error('DB mati'); },
    };
    expect(await muatNamaSekolahTersimpan(gagal)).toBe(NAMA_SEKOLAH_BAWAAN);
    // Simpan gagal: nama baru tetap tampil dari memori.
    const hasil = await terapkanNamaSekolahPusat({ name: 'SMP Memori' }, { penyimpan: gagal });
    expect(hasil).toEqual({ nama: 'SMP Memori', diperbarui: true, tersimpan: false });
    expect(namaSekolahTampil()).toBe('SMP Memori');
  });

  test('respons tanpa nama valid tidak menimpa nama terakhir', async () => {
    const { penyimpan } = penyimpanPalsu();
    await terapkanNamaSekolahPusat({ name: 'SMP Terakhir' }, { penyimpan });
    for (const data of [{}, { name: '' }, null]) {
      const hasil = await terapkanNamaSekolahPusat(data, { penyimpan });
      expect(hasil.diperbarui).toBe(false);
      expect(namaSekolahTampil()).toBe('SMP Terakhir');
    }
  });
});

describe('segarkanNamaSekolahPusat', () => {
  beforeEach(() => resetNamaSekolahUntukTes());
  afterEach(() => resetNamaSekolahUntukTes());

  test('berhasil mengambil + menyimpan; throttle 6 jam sesudahnya', async () => {
    const { penyimpan, nilai } = penyimpanPalsu();
    let panggilan = 0;
    const ambil = async () => { panggilan++; return { name: 'SMP Segar' }; };
    const t0 = 10_000_000;
    expect(await segarkanNamaSekolahPusat(ambil, { penyimpan, sekarang: t0 }))
      .toBe('SMP Segar');
    expect(JSON.parse(nilai()!).name).toBe('SMP Segar');
    // Login berikutnya dalam 6 jam tidak menghantam pusat lagi.
    expect(await segarkanNamaSekolahPusat(ambil, { penyimpan, sekarang: t0 + 60_000 }))
      .toBe('SMP Segar');
    expect(panggilan).toBe(1);
    // Paksa (Sinkronisasi) selalu mengambil.
    await segarkanNamaSekolahPusat(ambil, { penyimpan, sekarang: t0 + 60_000, paksa: true });
    expect(panggilan).toBe(2);
  });

  test('pusat gagal -> cache terakhir; tanpa cache -> bawaan; throttle gagal 15 menit', async () => {
    const { penyimpan } = penyimpanPalsu();
    const t0 = 20_000_000;
    let panggilan = 0;
    const gagal = async () => { panggilan++; throw new Error('pusat mati'); };
    expect(await segarkanNamaSekolahPusat(gagal, { penyimpan, sekarang: t0 }))
      .toBe(NAMA_SEKOLAH_BAWAAN);
    await segarkanNamaSekolahPusat(gagal, { penyimpan, sekarang: t0 + 60_000 });
    expect(panggilan).toBe(1); // masih dalam jeda gagal
    await segarkanNamaSekolahPusat(gagal, { penyimpan, sekarang: t0 + 16 * 60_000 });
    expect(panggilan).toBe(2);

    // Sudah ada cache: kegagalan berikutnya mempertahankannya.
    await terapkanNamaSekolahPusat({ name: 'SMP Cache' }, { penyimpan, sekarang: t0 });
    expect(await segarkanNamaSekolahPusat(gagal, {
      penyimpan, sekarang: t0 + 7 * 60 * 60_000,
    })).toBe('SMP Cache');
    expect(namaSekolahTampil()).toBe('SMP Cache');
  });
});

describe('sumber nama sekolah per permukaan', () => {
  beforeEach(() => { resetNamaSekolahUntukTes(); resetCacheAplikasi(); });
  afterEach(() => { resetNamaSekolahUntukTes(); resetCacheAplikasi(); });

  test('respons apps school:{name} diterapkan tanpa request tambahan', async () => {
    const { penyimpan, nilai } = penyimpanPalsu();
    const panggilan: string[] = [];
    const fetchFn = (async (url: any) => {
      panggilan.push(String(url));
      if (String(url).endsWith('/oauth/token')) {
        return new Response(JSON.stringify({ access_token: 'token-uji' }), { status: 200 });
      }
      return new Response(JSON.stringify({
        apps: [{ client_id: 'muse-piket', name: 'GezyPiket', href: 'https://piket.example/' }],
        school: { name: 'SMP Dari Apps' },
      }), { status: 200 });
    }) as typeof fetch;
    const d = await ambilDaftarAplikasi(
      { gezylogin_sub: 'sub-1' },
      {
        env: {
          GEZYLOGIN_BASE_URL: 'https://sso.pakgun.web.id',
          GEZYLOGIN_CLIENT_ID: 'muse-piket',
          GEZYLOGIN_CLIENT_SECRET: 'rahasia-uji',
        },
        fetchFn,
        penyimpanSekolah: penyimpan,
      },
    );
    expect(d.sumber).toBe('pusat');
    expect(panggilan).toHaveLength(2); // token + apps saja
    expect(namaSekolahTampil()).toBe('SMP Dari Apps');
    expect(JSON.parse(nilai()!).name).toBe('SMP Dari Apps');
  });

  test('kop cetak tetap pengaturan lokal; WA + tampilan memakai pusat', () => {
    const index = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
    // Surat izin pulang (kop + kaki) dan kartu QR: sumber lokal lama.
    expect(index).toContain("getSetting('teks_kop_cetak'");
    expect(index.match(/getSetting\('nama_sekolah'/g)).toHaveLength(3); // 2 kartu + 1 surat
    // Teks WA memakai nama pusat yang tampil.
    expect(index).toContain('namaSekolah: namaSekolahTampil()');
    // Modul sekolah tidak pernah menulis kunci cetak lokal.
    const sekolah = readFileSync(new URL('../src/sekolah.ts', import.meta.url), 'utf8');
    // Satu-satunya kunci pengaturan yang ditulis modul ini:
    expect(sekolah).toContain('KUNCI_NAMA_SEKOLAH_PUSAT = \'nama_sekolah_pusat\'');
    expect(sekolah.match(/INSERT INTO pengaturan/g)).toHaveLength(1);
  });
});
