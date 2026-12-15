import { describe, expect, test } from 'bun:test';
import { createHmac } from 'node:crypto';
import {
  autoSyncDimatikan,
  offsetMenitKlien,
  jadwalBerkalaBerikutnya,
  jadwalHarianBerikutnya,
  perluSinkron,
  jumlahBarisGagal,
  statusDariLaporan,
  parseVersiPusat,
  buatPayloadLaporanStatus,
  tandaTanganKetukanValid,
  terimaKetukanSync,
  sisaJedaSinkronMs,
  buatAntreanCek,
  JEDA_MINIMUM_SINKRON_MS,
} from '../src/sync-otomatis';
import type { SyncReport } from '../src/sync';

function laporan(ubah: Partial<SyncReport> = {}): SyncReport {
  return {
    mode: 'terapkan',
    status: 'selesai',
    counts: {
      periode: { dibuat: 0, diperbarui: 0, dilewati: 1, gagal: 0 },
      murid: { dibuat: 0, diperbarui: 0, dilewati: 0, gagal: 0 },
    },
    errors: [],
    catatan: [],
    runId: 1,
    durasiMs: 100,
    ...ubah,
  };
}

describe('autoSyncDimatikan', () => {
  test('kosong menyala, 0 mematikan', () => {
    expect(autoSyncDimatikan({})).toBe(false);
    expect(autoSyncDimatikan({ GEZYLOGIN_AUTO_SYNC: '' })).toBe(false);
    expect(autoSyncDimatikan({ GEZYLOGIN_AUTO_SYNC: '1' })).toBe(false);
    expect(autoSyncDimatikan({ GEZYLOGIN_AUTO_SYNC: '0' })).toBe(true);
    expect(autoSyncDimatikan({ GEZYLOGIN_AUTO_SYNC: ' false ' })).toBe(true);
  });
});

describe('offsetMenitKlien + jadwalBerkalaBerikutnya', () => {
  test('muse-piket geseran menit 3, deterministik', () => {
    expect(offsetMenitKlien('muse-piket')).toBe(3);
    expect(offsetMenitKlien('muse-piket')).toBe(offsetMenitKlien('muse-piket'));
    expect(offsetMenitKlien('klien-lain')).toBeGreaterThanOrEqual(0);
    expect(offsetMenitKlien('klien-lain')).toBeLessThan(15);
  });

  test('cek berikutnya pada menit :03/:18/:33/:48 detik 0', () => {
    const dari = new Date(2026, 11, 15, 20, 46, 34);
    const berikut = jadwalBerkalaBerikutnya(dari, 3);
    expect(berikut.getMinutes()).toBe(48);
    expect(berikut.getSeconds()).toBe(0);
    // Tepat pada jadwal -> jadwal berikutnya, bukan sekarang.
    const tepat = new Date(2026, 11, 15, 20, 48, 0);
    expect(jadwalBerkalaBerikutnya(tepat, 3).getMinutes()).toBe(3);
    expect(jadwalBerkalaBerikutnya(tepat, 3).getHours()).toBe(21);
  });
});

describe('jadwalHarianBerikutnya', () => {
  test('01.00 WIB berikutnya', () => {
    // 2026-12-15 20:46 WIB = 13:46 UTC -> 01.00 WIB besok = 18:00 UTC hari ini.
    const dari = new Date('2026-12-15T13:46:00.000Z');
    expect(jadwalHarianBerikutnya(dari).toISOString()).toBe('2026-12-15T18:00:00.000Z');
    // 00:30 WIB (17:30 UTC) -> 01.00 WIB hari yang sama.
    const dini = new Date('2026-12-15T17:30:00.000Z');
    expect(jadwalHarianBerikutnya(dini).toISOString()).toBe('2026-12-15T18:00:00.000Z');
    // Tepat 01.00 WIB -> besoknya.
    const tepat = new Date('2026-12-15T18:00:00.000Z');
    expect(jadwalHarianBerikutnya(tepat).toISOString()).toBe('2026-12-16T18:00:00.000Z');
  });
});

describe('perluSinkron', () => {
  test('versi lebih baru / belum diketahui / paksa', () => {
    expect(perluSinkron(5, 4, false)).toBe(true);
    expect(perluSinkron(5, 5, false)).toBe(false);
    expect(perluSinkron(5, 6, false)).toBe(false);
    expect(perluSinkron(5, null, false)).toBe(true);
    expect(perluSinkron(5, 5, true)).toBe(true);
    expect(perluSinkron(0, null, false)).toBe(true);
  });
});

describe('jumlahBarisGagal + statusDariLaporan', () => {
  test('bersih -> berhasil', () => {
    expect(jumlahBarisGagal(laporan())).toBe(0);
    expect(statusDariLaporan(laporan())).toBe('berhasil');
  });

  test('gagal dari hitungan maupun daftar errors -> sebagian', () => {
    const dariHitungan = laporan({
      counts: { murid: { dibuat: 0, diperbarui: 0, dilewati: 0, gagal: 2 } },
    });
    expect(jumlahBarisGagal(dariHitungan)).toBe(2);
    expect(statusDariLaporan(dariHitungan)).toBe('sebagian');

    const dariErrors = laporan({
      errors: [{ entitas: 'guru', kunci: 'x', pesan: 'profil gagal diambil' }],
    });
    expect(jumlahBarisGagal(dariErrors)).toBe(1);
    expect(statusDariLaporan(dariErrors)).toBe('sebagian');
  });

  test('run gagal -> gagal', () => {
    expect(statusDariLaporan(laporan({ status: 'gagal' }))).toBe('gagal');
  });
});

describe('parseVersiPusat', () => {
  test('bentuk kontrak {version, changed_at}', () => {
    expect(parseVersiPusat({ version: 42, changed_at: '2026-12-15T20:00:00Z' }))
      .toEqual({ version: 42, changedAt: '2026-12-15T20:00:00Z' });
    expect(parseVersiPusat({ version: '7' })).toEqual({ version: 7, changedAt: null });
    expect(parseVersiPusat({ version: 0 })).toEqual({ version: 0, changedAt: null });
  });

  test('bentuk tidak dikenal -> null', () => {
    expect(parseVersiPusat(null)).toBeNull();
    expect(parseVersiPusat({})).toBeNull();
    expect(parseVersiPusat({ version: -1 })).toBeNull();
    expect(parseVersiPusat({ version: 1.5 })).toBeNull();
    expect(parseVersiPusat({ version: 'abc' })).toBeNull();
  });
});

describe('buatPayloadLaporanStatus', () => {
  test('bentuk kontrak sync-status', () => {
    expect(buatPayloadLaporanStatus({
      version: 9, status: 'sebagian', failedRows: 3,
      message: 'sebagian', durationMs: 1234.6, trigger: 'ketukan',
    })).toEqual({
      version: 9, status: 'sebagian', failed_rows: 3,
      message: 'sebagian', duration_ms: 1235, trigger: 'ketukan',
    });
  });
});

describe('tanda tangan ketukan', () => {
  const secret = 'secret-uji';
  const body = '{"version":9}';
  const tanda = createHmac('sha256', secret).update(body, 'utf8').digest('hex');

  test('HMAC-SHA256 hex body mentah, boleh berawalan sha256=', () => {
    expect(tandaTanganKetukanValid(body, tanda, secret)).toBe(true);
    expect(tandaTanganKetukanValid(body, `sha256=${tanda}`, secret)).toBe(true);
    expect(tandaTanganKetukanValid(body, tanda.toUpperCase(), secret)).toBe(true);
  });

  test('salah/kosong/body beda ditolak', () => {
    expect(tandaTanganKetukanValid(body, '0'.repeat(64), secret)).toBe(false);
    expect(tandaTanganKetukanValid(body, null, secret)).toBe(false);
    expect(tandaTanganKetukanValid(body, '', secret)).toBe(false);
    expect(tandaTanganKetukanValid('{"version":10}', tanda, secret)).toBe(false);
  });

  test('secret kosong menerima sebagai sinyal', () => {
    expect(tandaTanganKetukanValid(body, null, '')).toBe(true);
    expect(tandaTanganKetukanValid('', 'apa pun', '')).toBe(true);
  });

  test('terimaKetukanSync: 202 + minta cek, 401 tanpa minta', () => {
    const diminta: string[] = [];
    const minta = async (trigger: string) => { diminta.push(trigger); };
    const ok = terimaKetukanSync(body, tanda, { GEZYLOGIN_WEBHOOK_SECRET: secret }, minta as any);
    expect(ok.status).toBe(202);
    expect(ok.diterima).toBe(true);
    expect(diminta).toEqual(['ketukan']);

    const ditolak = terimaKetukanSync(body, 'salah', { GEZYLOGIN_WEBHOOK_SECRET: secret }, minta as any);
    expect(ditolak.status).toBe(401);
    expect(ditolak.diterima).toBe(false);
    expect(diminta).toEqual(['ketukan']);

    const tanpaSecret = terimaKetukanSync(body, null, {}, minta as any);
    expect(tanpaSecret.status).toBe(202);
    expect(diminta).toEqual(['ketukan', 'ketukan']);
  });
});

describe('sisaJedaSinkronMs', () => {
  test('jeda minimum 30 detik antar sinkronisasi otomatis', () => {
    expect(sisaJedaSinkronMs(null, 100_000)).toBe(0);
    expect(sisaJedaSinkronMs(100_000, 100_000)).toBe(JEDA_MINIMUM_SINKRON_MS);
    expect(sisaJedaSinkronMs(100_000, 115_000)).toBe(15_000);
    expect(sisaJedaSinkronMs(100_000, 130_000)).toBe(0);
    expect(sisaJedaSinkronMs(100_000, 999_000)).toBe(0);
  });
});

describe('buatAntreanCek (coalesce)', () => {
  test('ketukan saat berjalan digabung jadi satu cek ulang, paksa terbawa', async () => {
    const panggilan: { trigger: string; paksa: boolean }[] = [];
    let lepasPertama: (() => void) | null = null;
    const antrean = buatAntreanCek(async (trigger, paksa) => {
      panggilan.push({ trigger, paksa });
      if (panggilan.length === 1) {
        await new Promise<void>((resolve) => { lepasPertama = resolve; });
      }
      return 'selesai';
    });
    const selesai = antrean.minta('ketukan');
    void antrean.minta('ketukan');
    void antrean.minta('ketukan');
    void antrean.minta('harian', true);
    lepasPertama!();
    await selesai;
    expect(panggilan).toEqual([
      { trigger: 'ketukan', paksa: false },
      { trigger: 'harian', paksa: true },
    ]);
  });

  test('sibuk menjadwalkan cek ulang, tidak berputar', async () => {
    const panggilan: string[] = [];
    const terjadwal: { fn: () => void; ms: number }[] = [];
    let sibuk = true;
    const antrean = buatAntreanCek(
      async (trigger) => {
        panggilan.push(trigger);
        return sibuk ? 'sibuk' : 'selesai';
      },
      (fn, ms) => { terjadwal.push({ fn, ms }); },
    );
    await antrean.minta('berkala');
    expect(panggilan).toEqual(['berkala']);
    expect(terjadwal.length).toBe(1);
    expect(terjadwal[0].ms).toBe(JEDA_MINIMUM_SINKRON_MS);
    sibuk = false;
    terjadwal[0].fn();
    // Beri kesempatan putaran terjadwal selesai.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(panggilan).toEqual(['berkala', 'berkala']);
  });
});
