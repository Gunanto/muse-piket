import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  NAMA_SEKOLAH_BAWAAN,
  TEKS_FOOTER_BAWAAN,
  parseNamaSekolahPusat,
  parseTeksFooterPusat,
  parseKelolaMasterLokalPusat,
  kelolaMasterLokalAktif,
  namaSekolahTampil,
  teksFooterTampil,
  muatNamaSekolahTersimpan,
  terapkanNamaSekolahPusat,
  segarkanNamaSekolahPusat,
  resetNamaSekolahUntukTes,
  type PenyimpanNamaSekolah,
} from '../src/sekolah';
import { layout, loginPage, APP_VERSION } from '../src/views';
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

describe('parseTeksFooterPusat', () => {
  test('bentuk kontrak school {footer_text} dan apps {school:{footer_text}}', () => {
    expect(parseTeksFooterPusat({ name: 'SMPN 1 Punggur', footer_text: '© 2026 Uji' }))
      .toBe('© 2026 Uji');
    expect(parseTeksFooterPusat({ apps: [], school: { name: 'SMP Pusat', footer_text: '© 2027 Apps' } }))
      .toBe('© 2027 Apps');
  });

  test('kosong/bukan teks -> null, spasi dirapikan', () => {
    for (const data of [null, undefined, {}, { footer_text: '' }, { footer_text: '   ' },
      { footer_text: 42 }, { school: {} }, { school: { footer_text: null } }, 'teks']) {
      expect(parseTeksFooterPusat(data)).toBeNull();
    }
    expect(parseTeksFooterPusat({ footer_text: '  © 2026   GezyTech\nApp ' }))
      .toBe('© 2026 GezyTech App');
  });
});

describe('nama sekolah tampil + cache persisten', () => {
  beforeEach(() => { resetNamaSekolahUntukTes(); resetCacheAplikasi(); });
  afterEach(() => { resetNamaSekolahUntukTes(); resetCacheAplikasi(); });

  test('belum pernah berhasil -> bawaan, tidak pernah kosong', () => {
    expect(namaSekolahTampil()).toBe(NAMA_SEKOLAH_BAWAAN);
    expect(namaSekolahTampil()).toBe('SMPN 1 Punggur');
    expect(teksFooterTampil()).toBe(TEKS_FOOTER_BAWAAN);
    expect(teksFooterTampil()).toBe('© 2026 GezyTech App · Dikembangkan oleh PakGun');
    const guru = { nama: 'Siti Guru', peran: 'GURU' };
    expect(layout('Beranda', guru, '')).toContain(
      `<footer class="footer"><div>© 2026 GezyTech App · Dikembangkan oleh PakGun</div><div>Versi ${APP_VERSION}</div></footer>`,
    );
    expect(APP_VERSION).toBe('1.17.2');
  });

  test('nama + footer pusat tampil di sidebar/header/login/footer (ter-escape)', async () => {
    const { penyimpan } = penyimpanPalsu();
    await terapkanNamaSekolahPusat(
      { name: 'SMP <Pusat> Uji', footer_text: '© 2027 <Gezy> Uji' },
      { penyimpan, sekarang: 1_000 },
    );
    const guru = { nama: 'Siti Guru', peran: 'GURU' };
    const html = layout('Beranda', guru, '<p>isi</p>');
    expect(html).toContain('class="side-sekolah">SMP &lt;Pusat&gt; Uji</div>');
    expect(html).toContain('class="top-sekolah">· SMP &lt;Pusat&gt; Uji</span>');
    expect(loginPage()).toContain('SMP &lt;Pusat&gt; Uji — masuk dengan akun GezyLogin');
    // Baris pertama footer dari pusat; baris Versi tetap versi aplikasi.
    expect(html).toContain(
      '<footer class="footer"><div>© 2027 &lt;Gezy&gt; Uji</div><div>Versi 1.17.2</div></footer>',
    );
    expect(loginPage()).toContain('<div>© 2027 &lt;Gezy&gt; Uji</div><div>Versi 1.17.2</div>');
    expect(html).not.toContain('SMP <Pusat>');
    expect(html).not.toContain('<Gezy>');
  });

  test('tersimpan persisten lalu termuat lagi sesudah restart (reset memori)', async () => {
    const { penyimpan, nilai } = penyimpanPalsu();
    const hasil = await terapkanNamaSekolahPusat(
      { name: 'SMP Pusat Uji', footer_text: '© 2026 Footer Uji' },
      { penyimpan, sekarang: 123_456 },
    );
    expect(hasil).toEqual({
      nama: 'SMP Pusat Uji', footer: '© 2026 Footer Uji',
      kelolaMasterLokal: true,
      diperbarui: true, footerDiperbarui: true, kelolaDiperbarui: false,
      tersimpan: true,
    });
    expect(JSON.parse(nilai()!)).toEqual({
      name: 'SMP Pusat Uji', footer_text: '© 2026 Footer Uji', fetched_at: 123_456,
    });

    resetNamaSekolahUntukTes(); // seolah proses restart
    expect(namaSekolahTampil()).toBe(NAMA_SEKOLAH_BAWAAN);
    expect(teksFooterTampil()).toBe(TEKS_FOOTER_BAWAAN);
    expect(await muatNamaSekolahTersimpan(penyimpan)).toBe('SMP Pusat Uji');
    expect(namaSekolahTampil()).toBe('SMP Pusat Uji');
    expect(teksFooterTampil()).toBe('© 2026 Footer Uji');
  });

  test('cache rusak/kosong/gagal baca -> bawaan, tidak melempar', async () => {
    expect(await muatNamaSekolahTersimpan(penyimpanPalsu(null).penyimpan))
      .toBe(NAMA_SEKOLAH_BAWAAN);
    expect(await muatNamaSekolahTersimpan(penyimpanPalsu('{"name":"","footer_text":""}').penyimpan))
      .toBe(NAMA_SEKOLAH_BAWAAN);
    expect(teksFooterTampil()).toBe(TEKS_FOOTER_BAWAAN);
    // Cache lama 1.10.0 tanpa footer_text: nama termuat, footer bawaan.
    expect(await muatNamaSekolahTersimpan(
      penyimpanPalsu('{"name":"SMP Cache Lama","fetched_at":1000}').penyimpan,
    )).toBe('SMP Cache Lama');
    expect(teksFooterTampil()).toBe(TEKS_FOOTER_BAWAAN);
    resetNamaSekolahUntukTes();
    const gagal: PenyimpanNamaSekolah = {
      async baca() { throw new Error('DB mati'); },
      async simpan() { throw new Error('DB mati'); },
    };
    expect(await muatNamaSekolahTersimpan(gagal)).toBe(NAMA_SEKOLAH_BAWAAN);
    // Simpan gagal: nama baru tetap tampil dari memori.
    const hasil = await terapkanNamaSekolahPusat(
      { name: 'SMP Memori', footer_text: '© Footer Memori' }, { penyimpan: gagal },
    );
    expect(hasil).toEqual({
      nama: 'SMP Memori', footer: '© Footer Memori',
      kelolaMasterLokal: true,
      diperbarui: true, footerDiperbarui: true, kelolaDiperbarui: false,
      tersimpan: false,
    });
    expect(namaSekolahTampil()).toBe('SMP Memori');
    expect(teksFooterTampil()).toBe('© Footer Memori');
  });

  test('field kosong tidak menimpa nilai terakhir (nama maupun footer)', async () => {
    const { penyimpan, nilai } = penyimpanPalsu();
    await terapkanNamaSekolahPusat(
      { name: 'SMP Terakhir', footer_text: '© Footer Terakhir' }, { penyimpan },
    );
    for (const data of [{}, { name: '', footer_text: '' }, { name: null, footer_text: null }, null]) {
      const hasil = await terapkanNamaSekolahPusat(data, { penyimpan });
      expect(hasil.diperbarui).toBe(false);
      expect(hasil.footerDiperbarui).toBe(false);
      expect(namaSekolahTampil()).toBe('SMP Terakhir');
      expect(teksFooterTampil()).toBe('© Footer Terakhir');
    }
    // Respons lama hanya nama: footer terakhir dipertahankan di cache.
    await terapkanNamaSekolahPusat({ name: 'SMP Baru' }, { penyimpan, sekarang: 2_000 });
    expect(teksFooterTampil()).toBe('© Footer Terakhir');
    expect(JSON.parse(nilai()!)).toEqual({
      name: 'SMP Baru', footer_text: '© Footer Terakhir', fetched_at: 2_000,
    });
    // Respons hanya footer: nama terakhir dipertahankan di cache.
    await terapkanNamaSekolahPusat({ footer_text: '© Footer Baru' }, { penyimpan, sekarang: 3_000 });
    expect(namaSekolahTampil()).toBe('SMP Baru');
    expect(JSON.parse(nilai()!)).toEqual({
      name: 'SMP Baru', footer_text: '© Footer Baru', fetched_at: 3_000,
    });
  });
});

describe('segarkanNamaSekolahPusat', () => {
  beforeEach(() => resetNamaSekolahUntukTes());
  afterEach(() => resetNamaSekolahUntukTes());

  test('berhasil mengambil + menyimpan; throttle 6 jam sesudahnya', async () => {
    const { penyimpan, nilai } = penyimpanPalsu();
    let panggilan = 0;
    const ambil = async () => { panggilan++; return { name: 'SMP Segar', footer_text: '© Footer Segar' }; };
    const t0 = 10_000_000;
    expect(await segarkanNamaSekolahPusat(ambil, { penyimpan, sekarang: t0 }))
      .toBe('SMP Segar');
    expect(JSON.parse(nilai()!).name).toBe('SMP Segar');
    expect(JSON.parse(nilai()!).footer_text).toBe('© Footer Segar');
    expect(teksFooterTampil()).toBe('© Footer Segar');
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
    expect(teksFooterTampil()).toBe(TEKS_FOOTER_BAWAAN);
    await segarkanNamaSekolahPusat(gagal, { penyimpan, sekarang: t0 + 60_000 });
    expect(panggilan).toBe(1); // masih dalam jeda gagal
    await segarkanNamaSekolahPusat(gagal, { penyimpan, sekarang: t0 + 16 * 60_000 });
    expect(panggilan).toBe(2);

    // Sudah ada cache: kegagalan berikutnya mempertahankannya.
    await terapkanNamaSekolahPusat(
      { name: 'SMP Cache', footer_text: '© Footer Cache' }, { penyimpan, sekarang: t0 },
    );
    expect(await segarkanNamaSekolahPusat(gagal, {
      penyimpan, sekarang: t0 + 7 * 60 * 60_000,
    })).toBe('SMP Cache');
    expect(namaSekolahTampil()).toBe('SMP Cache');
    expect(teksFooterTampil()).toBe('© Footer Cache');
  });
});

describe('sumber nama sekolah per permukaan', () => {
  beforeEach(() => { resetNamaSekolahUntukTes(); resetCacheAplikasi(); });
  afterEach(() => { resetNamaSekolahUntukTes(); resetCacheAplikasi(); });

  test('respons apps school:{name,footer_text} diterapkan tanpa request tambahan', async () => {
    const { penyimpan, nilai } = penyimpanPalsu();
    const panggilan: string[] = [];
    const fetchFn = (async (url: any) => {
      panggilan.push(String(url));
      if (String(url).endsWith('/oauth/token')) {
        return new Response(JSON.stringify({ access_token: 'token-uji' }), { status: 200 });
      }
      return new Response(JSON.stringify({
        apps: [{ client_id: 'muse-piket', name: 'GezyPiket', href: 'https://piket.example/' }],
        school: { name: 'SMP Dari Apps', footer_text: '© Footer Dari Apps' },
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
    expect(teksFooterTampil()).toBe('© Footer Dari Apps');
    expect(JSON.parse(nilai()!).name).toBe('SMP Dari Apps');
    expect(JSON.parse(nilai()!).footer_text).toBe('© Footer Dari Apps');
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
    // Footer baris pertama dari pusat (bukan hardcode), Versi lokal.
    const views = readFileSync(new URL('../src/views.ts', import.meta.url), 'utf8');
    expect(views).toContain('${esc(teksFooterTampil())}</div><div>Versi ${APP_VERSION}');
    expect(views).not.toContain('Dikembangkan oleh <b>PakGun</b>');
  });
});

// Saklar kelola pengguna & kelas lokal (1.15.0): diatur superadmin
// di GezyLogin, dibaca dari respons school/apps yang sama.
describe('saklar kelola master lokal (1.15.0)', () => {
  beforeEach(() => { resetNamaSekolahUntukTes(); resetCacheAplikasi(); });
  afterEach(() => { resetNamaSekolahUntukTes(); resetCacheAplikasi(); });

  test('parse kedua bentuk kontrak; field hilang -> null', () => {
    expect(parseKelolaMasterLokalPusat({ name: 'SMP', local_master_management: false })).toBe(false);
    expect(parseKelolaMasterLokalPusat({ school: { name: 'SMP', local_master_management: true } })).toBe(true);
    expect(parseKelolaMasterLokalPusat({ local_master_management: 0 })).toBe(false);
    expect(parseKelolaMasterLokalPusat({ local_master_management: 1 })).toBe(true);
    for (const data of [null, undefined, {}, { name: 'SMP' }, { school: {} },
      { local_master_management: 'ya' }, 'teks']) {
      expect(parseKelolaMasterLokalPusat(data)).toBeNull();
    }
  });

  test('belum pernah tahu -> Aktif; pusat bilang false -> Baca-saja + tersimpan', async () => {
    expect(kelolaMasterLokalAktif()).toBe(true);
    const { penyimpan, nilai } = penyimpanPalsu();
    const hasil = await terapkanNamaSekolahPusat(
      { name: 'SMP Pusat Uji', local_master_management: false },
      { penyimpan, sekarang: 123456 },
    );
    expect(hasil.kelolaMasterLokal).toBe(false);
    expect(hasil.kelolaDiperbarui).toBe(true);
    expect(kelolaMasterLokalAktif()).toBe(false);
    expect(JSON.parse(nilai()!).local_master_management).toBe(false);
    // Restart: cache persisten memulihkan keadaan baca-saja.
    resetNamaSekolahUntukTes();
    expect(kelolaMasterLokalAktif()).toBe(true);
    await muatNamaSekolahTersimpan(penyimpan);
    expect(kelolaMasterLokalAktif()).toBe(false);
  });

  test('respons tanpa field saklar tidak menimpa keadaan terakhir', async () => {
    const { penyimpan } = penyimpanPalsu();
    await terapkanNamaSekolahPusat(
      { name: 'SMP Pusat Uji', local_master_management: false },
      { penyimpan, sekarang: 1000 },
    );
    expect(kelolaMasterLokalAktif()).toBe(false);
    // GezyLogin lama / respons parsial: nama berubah, saklar tetap.
    const hasil = await terapkanNamaSekolahPusat(
      { name: 'SMP Nama Baru' },
      { penyimpan, sekarang: 2000 },
    );
    expect(hasil.kelolaDiperbarui).toBe(false);
    expect(kelolaMasterLokalAktif()).toBe(false);
    // Dinyalakan lagi dari pusat -> Aktif lagi.
    await terapkanNamaSekolahPusat(
      { name: 'SMP Nama Baru', local_master_management: true },
      { penyimpan, sekarang: 3000 },
    );
    expect(kelolaMasterLokalAktif()).toBe(true);
  });

  test('penjaga POST baca-saja terpasang di rute kelola manual', () => {
    const index = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
    // Rute form admin memakai penjaga yang sama: tambah kelas,
    // tambah pengguna, impor murid, ubah/hapus pengguna, ubah/hapus
    // kelas (1.16.0). Reset sandi + aktif/nonaktif sengaja tanpa
    // penjaga (tuas darurat).
    expect(index.match(/const tolak = tolakBacaSajaMaster\(u\);/g)).toHaveLength(7);
    // Impor API murid juga ditolak saat baca-saja.
    expect(index).toContain("app.post('/api/murid/import'");
    expect(index).toContain('impor murid manual ditolak');
    // Form tambah/impor hanya dirender saat saklar aktif.
    expect(index).toContain('bannerBacaSajaMaster()');
  });
});
