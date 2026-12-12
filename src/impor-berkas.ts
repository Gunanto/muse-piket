// Ambil isi CSV dari form impor: unggah berkas (cara utama) atau
// tempel teks di textarea (pilihan kedua).
//
// Aturan Pak Gun (12 Des 2026): semua fitur impor CSV harus mendukung
// unggah berkas CSV, bukan hanya tempel teks. Helper ini dipakai
// bersama semua permukaan impor web GezyPiket supaya validasinya sama:
// - Berkas kosong / bukan teks / terlalu besar ditolak dengan pesan
//   jelas, bukan error 500.
// - BOM UTF-8 dari Excel dibuang.
// - Nama berkas hanya untuk tampilan laporan, tidak dipercaya untuk
//   apa pun (tidak dipakai sebagai path).
// - Bila berkas dan textarea sama-sama terisi, berkas yang dipakai
//   dan hal itu dicatat di laporan.

export const MAKS_BERKAS_CSV = 2 * 1024 * 1024; // 2 MB

export interface HasilCsvForm {
  csv: string;
  sumber: 'berkas' | 'tempel';
  namaBerkas?: string;
  catatan?: string;
}

export type HasilAmbilCsv = HasilCsvForm | { galat: string };

function berkasDariBody(body: any): any | null {
  const calon = body?.berkas ?? body?.file ?? null;
  if (calon && typeof calon === 'object' && typeof calon.arrayBuffer === 'function') {
    return calon;
  }
  return null;
}

function ukuranMb(byte: number): string {
  return `${(byte / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`;
}

/** Dekode byte berkas sebagai teks UTF-8; null bila bukan teks. */
export function dekodeTeksCsv(byte: Uint8Array): string | null {
  let teks: string;
  try {
    teks = new TextDecoder('utf-8', { fatal: true }).decode(byte);
  } catch {
    return null;
  }
  // Karakter kontrol selain tab/CR/LF menandakan berkas biner
  // (mis. .xlsx/.zip yang salah pilih), bukan CSV teks.
  let kontrol = 0;
  for (const c of teks) {
    const kode = c.codePointAt(0) ?? 0;
    if (kode === 0) return null;
    if (kode < 32 && c !== '\t' && c !== '\r' && c !== '\n') kontrol++;
  }
  if (teks.length && kontrol / teks.length > 0.01) return null;
  return teks.replace(/^\uFEFF/, '');
}

export async function csvDariForm(body: any): Promise<HasilAmbilCsv> {
  const berkas = berkasDariBody(body);
  const tempel = typeof body?.csv === 'string' ? body.csv : '';

  // Browser mengirim part berkas kosong bila tidak ada berkas dipilih;
  // itu bukan unggahan, jadi jatuh ke textarea.
  if (berkas && Number(berkas.size ?? 0) > 0) {
    const namaBerkas = String(berkas.name || 'berkas.csv').slice(0, 120);
    if (Number(berkas.size) > MAKS_BERKAS_CSV) {
      return {
        galat: `Berkas "${namaBerkas}" terlalu besar (${ukuranMb(Number(berkas.size))}). ` +
          `Batas unggahan CSV ${ukuranMb(MAKS_BERKAS_CSV)}. Periksa berkasnya, lalu coba lagi.`,
      };
    }
    const byte = new Uint8Array(await berkas.arrayBuffer());
    if (!byte.length) {
      return { galat: `Berkas "${namaBerkas}" kosong. Pilih berkas CSV yang berisi data.` };
    }
    const teks = dekodeTeksCsv(byte);
    if (teks === null) {
      return {
        galat: `Berkas "${namaBerkas}" bukan berkas teks CSV. ` +
          'Simpan dulu sebagai CSV (di Excel: Save As → CSV UTF-8), lalu unggah berkas .csv-nya.',
      };
    }
    if (!teks.trim()) {
      return { galat: `Berkas "${namaBerkas}" tidak berisi baris data.` };
    }
    return {
      csv: teks,
      sumber: 'berkas',
      namaBerkas,
      catatan: tempel.trim()
        ? `Diimpor dari berkas "${namaBerkas}" (isi textarea tempel diabaikan karena berkas dipilih).`
        : `Diimpor dari berkas "${namaBerkas}".`,
    };
  }

  if (berkas && Number(berkas.size ?? 0) === 0 && berkas.name && !tempel.trim()) {
    return { galat: `Berkas "${String(berkas.name).slice(0, 120)}" kosong. Pilih berkas CSV yang berisi data.` };
  }

  if (!tempel.trim()) {
    return { galat: 'Pilih berkas CSV untuk diunggah, atau tempel isi CSV di kotak teks.' };
  }
  const byteTempel = new TextEncoder().encode(tempel).length;
  if (byteTempel > MAKS_BERKAS_CSV) {
    return {
      galat: `Isi CSV yang ditempel terlalu besar (${ukuranMb(byteTempel)}). ` +
        `Batasnya ${ukuranMb(MAKS_BERKAS_CSV)}; unggah sebagai berkas per bagian.`,
    };
  }
  return { csv: tempel.replace(/^\uFEFF/, ''), sumber: 'tempel' };
}
