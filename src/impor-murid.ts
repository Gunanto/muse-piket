// Impor CSV murid (Admin -> Pengguna, API /api/murid/import, dan
// CLI scripts/import-murid.ts berbagi logika yang sama di sini).
//
// Format per baris: nis,nama,kelas[,L/P] — baris header boleh ada.
// Pemisah koma, titik koma, atau tab (sama seperti impor piket).
// Unggah berkas CSV adalah cara utama di web (src/impor-berkas.ts),
// tempel teks pilihan kedua; CLI menerima path berkas.
//
// Perilaku data sama seperti impor murid lama: kelas yang belum ada
// dibuat, murid dikenali dari NIS, nama + kelas diperbarui mengikuti
// CSV (jenis kelamin hanya saat murid dibuat). Yang baru sejak 1.7.1:
// laporannya lengkap pola impor piket — dibuat/diperbarui/dilewati/
// gagal + daftar Baris Gagal beralasan, tidak ada yang diam-diam hilang.

import { q, q1, type Row } from './db';
import { logAktivitas } from './auth';
import {
  barisData, laporanKosong, type BarisGagal, type LaporanImpor,
} from './impor-piket';

export interface BarisMurid {
  baris: number;
  isi: string;
  nis: string;
  nama: string;
  kelas: string;
  jk: 'L' | 'P';
}

export interface HasilParseMurid {
  rows: BarisMurid[];
  errors: BarisGagal[];
}

function parseJk(s: string): 'L' | 'P' | null {
  const v = s.trim().toLowerCase();
  if (!v || v === 'l' || v === 'laki-laki' || v === 'laki') return 'L';
  if (v === 'p' || v === 'perempuan') return 'P';
  return null;
}

export function parseMuridCsv(csv: string): HasilParseMurid {
  const hasil: HasilParseMurid = { rows: [], errors: [] };
  const semua = barisData(csv);
  if (!semua.length) {
    hasil.errors.push({
      baris: 0, isi: '',
      alasan: 'CSV kosong. Unggah berkas CSV murid atau tempel barisnya dulu.',
    });
    return hasil;
  }
  for (const b of semua) {
    const [nis = '', nama = '', kelas = '', jkTeks = ''] = b.kolom;
    if (nis.trim().toLowerCase() === 'nis') continue; // baris header
    if (!nis.trim() || !nama.trim() || !kelas.trim()) {
      hasil.errors.push({
        baris: b.baris, isi: b.isi,
        alasan: 'Kolom tidak lengkap. Format: nis,nama,kelas[,L/P] (nis, nama, kelas wajib).',
      });
      continue;
    }
    const jk = parseJk(jkTeks);
    if (!jk) {
      hasil.errors.push({
        baris: b.baris, isi: b.isi,
        alasan: `Jenis kelamin "${jkTeks.trim()}" tidak dikenal. Tulis L atau P (boleh kosong).`,
      });
      continue;
    }
    hasil.rows.push({
      baris: b.baris, isi: b.isi,
      nis: nis.trim(), nama: nama.trim(), kelas: kelas.trim(), jk,
    });
  }
  return hasil;
}

export async function imporMurid(
  csv: string,
  opts: { userId?: number } = {},
): Promise<LaporanImpor> {
  const parse = parseMuridCsv(csv);
  const laporan = laporanKosong();
  laporan.errors.push(...parse.errors);
  laporan.gagal += parse.errors.length;

  const kelasBaru: string[] = [];
  const terlihat = new Map<string, number>();
  for (const row of parse.rows) {
    const duplikat = terlihat.get(row.nis);
    if (duplikat) {
      laporan.catatan.push(
        `Baris ${row.baris}: NIS ${row.nis} juga ada di baris ${duplikat} berkas yang sama; baris terakhir yang berlaku.`,
      );
    }
    terlihat.set(row.nis, row.baris);
    try {
      let k: any = await q1('SELECT id FROM kelas WHERE nama = ?', [row.kelas]);
      if (!k) {
        const r: any = await q('INSERT INTO kelas (nama) VALUES (?)', [row.kelas]);
        k = { id: Number(r.insertId) };
        kelasBaru.push(row.kelas);
      }
      const lama = await q1<Row>('SELECT id, nama, kelas_id FROM murid WHERE nis = ?', [row.nis]);
      if (!lama) {
        await q(
          'INSERT INTO murid (nis, nama, kelas_id, jenis_kelamin) VALUES (?, ?, ?, ?)',
          [row.nis, row.nama, k.id, row.jk],
        );
        laporan.dibuat++;
      } else if (String(lama.nama) !== row.nama || Number(lama.kelas_id) !== Number(k.id)) {
        await q('UPDATE murid SET nama = ?, kelas_id = ? WHERE id = ?', [row.nama, k.id, lama.id]);
        laporan.diperbarui++;
      } else {
        laporan.dilewati++;
      }
    } catch (e: any) {
      laporan.gagal++;
      laporan.errors.push({
        baris: row.baris, isi: row.isi,
        alasan: `Gagal menyimpan ke database (${e?.code || 'galat database'}). Baris lain tetap diproses.`,
      });
    }
  }
  if (kelasBaru.length) {
    laporan.catatan.push(`Kelas baru dibuat dari CSV: ${[...new Set(kelasBaru)].join(', ')}.`);
  }
  laporan.errors.sort((a, b) => a.baris - b.baris);
  if (opts.userId) {
    await logAktivitas(opts.userId, 'import_murid', 'murid', null, null, {
      dibuat: laporan.dibuat, diperbarui: laporan.diperbarui,
      dilewati: laporan.dilewati, gagal: laporan.gagal,
      jumlah: laporan.dibuat + laporan.diperbarui + laporan.dilewati,
    });
  }
  return laporan;
}
