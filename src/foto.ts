// Foto profil pusat GezyLogin -> salinan lokal GezyPiket (1.19.0).
//
// Kata Pak Gun 23 Des 2026: foto yang diatur pengguna di GezyLogin
// tampil sebagai bulatan di header kanan; belum ada foto tampil
// inisial; klik membuka menu akun. Kontrak pusat yang sudah ada
// (GezyLogin 1.45.0): baris Directory membawa penanda
// has_photo + photo_updated_at, berkasnya diambil dari
// GET /api/directory/users/:sub/photo (WebP privat, token
// client_credentials directory:read — pola sinkronisasi).
// Klaim foto token SSO/userinfo (OIDC 'picture' dan/atau
// has_photo + photo_updated_at) dibaca toleran di src/sso.ts:
// begitu pusat mengirimnya, login SSO menyegarkan foto sendiri
// tanpa menunggu sinkronisasi berikutnya.
//
// Aturan yang dijaga:
// - Salinan lokal HANYA lahir/berubah sesudah pengguna mengatur
//   foto di pusat (has_photo true). Penanda tidak dikenal (field
//   tidak ada sama sekali — GezyLogin lama / baris tanpa penanda)
//   tidak menyentuh apa pun.
// - Foto pusat dihapus pengguna (has_photo false padahal salinan
//   lokal ada) -> salinan lokal ikut dihapus, header kembali
//   inisial. GezyPiket tidak punya unggah foto lokal sendiri,
//   jadi salinan di tabel foto_pengguna selalu berasal dari pusat.
// - Unduh ulang hanya bila photo_updated_at pusat berubah dari
//   penanda tersimpan; sinkronisasi rutin tidak mengunduh ratusan
//   foto yang sama berulang-ulang.
// - Kegagalan unduh tidak menggagalkan sinkronisasi/login; foto
//   lama (atau inisial) tetap tampil, dicatat di laporan sync.
// - Mode mandiri utuh: tanpa GezyLogin tidak ada penanda, tidak
//   ada unduhan, header inisial seperti sebelumnya.

import { q, q1, type Row } from './db';

/** Penanda foto pusat satu pengguna, dari baris Directory/klaim SSO. */
export interface PenandaFoto {
  ada: boolean;
  /** photo_updated_at pusat (ISO) bila diketahui. */
  pada: string | null;
}

/**
 * Baca penanda foto dari baris Directory atau klaim userinfo.
 * null = penanda tidak dikenal (tidak ada field foto sama sekali)
 * — pemanggil wajib membiarkan salinan lokal apa adanya.
 * 'picture' (klaim standar OIDC) berisi URL foto; isinya tidak
 * dipakai sebagai alamat unduh (berkas selalu diambil dari
 * endpoint Directory berizin), hanya sebagai tanda foto ada.
 */
export function penandaFotoDariBaris(row: any): PenandaFoto | null {
  if (!row || typeof row !== 'object') return null;
  // Kontrak GezyLogin 1.51.0 (docs/integrasi-klien.md §7i): klaim
  // picture = URL absolut .../users/{sub}/photo?v={epoch} atau
  // null, picture_updated_at ISO; baris Directory membawa
  // has_photo/photo_updated_at/picture/picture_updated_at.
  // picture BUKAN URL publik untuk <img> — berkas disalin
  // server-ke-server dari endpoint Directory berizin, diperbarui
  // hanya bila penanda waktunya berubah, salinan dihapus saat
  // picture null / has_photo false.
  const mentah =
    (typeof row.photo_updated_at === 'string' && row.photo_updated_at) ||
    (typeof row.picture_updated_at === 'string' && row.picture_updated_at) ||
    null;
  // Normalisasi ke epoch ms: photo_updated_at (Directory) dan
  // picture_updated_at (klaim) menunjuk saat yang sama walau
  // format ISO-nya beda tipis, supaya perbandingan penanda
  // tersimpan tidak berosilasi antar sumber.
  const epoch = mentah ? Date.parse(mentah) : NaN;
  const pada = mentah ? (Number.isNaN(epoch) ? mentah : String(epoch)) : null;
  if (Object.prototype.hasOwnProperty.call(row, 'has_photo')) {
    return { ada: Boolean(row.has_photo), pada };
  }
  if (Object.prototype.hasOwnProperty.call(row, 'picture')) {
    return {
      ada: typeof row.picture === 'string' && row.picture.trim().length > 0,
      pada,
    };
  }
  return null;
}

export type KeputusanFoto = 'unduh' | 'hapus' | 'biarkan';

/**
 * Keputusan salinan lokal dari penanda pusat + keadaan lokal.
 * lokalPada = pusat_pada tersimpan (null bila belum ada salinan).
 */
export function keputusanFoto(
  penanda: PenandaFoto | null,
  lokalAda: boolean,
  lokalPada: string | null,
): KeputusanFoto {
  if (!penanda) return 'biarkan';
  if (!penanda.ada) return lokalAda ? 'hapus' : 'biarkan';
  if (!lokalAda) return 'unduh';
  // Sudah ada salinan: unduh ulang hanya bila penanda versi pusat
  // diketahui DAN berubah. Tanpa penanda versi (mis. klaim picture
  // saja) salinan yang ada dipertahankan — sinkronisasi Directory
  // yang membawa photo_updated_at yang akan menyegarkannya.
  if (penanda.pada && penanda.pada !== lokalPada) return 'unduh';
  return 'biarkan';
}

/** Batas salinan: pusat maks 200 KB; beri ruang, tolak yang janggal. */
export const FOTO_MAKS_BYTE = 512 * 1024;

/** Kenali mime dari magic bytes; null = bukan gambar yang diterima. */
export function mimeFotoDariBytes(bytes: Uint8Array): string | null {
  if (bytes.byteLength < 12) return null;
  const ascii = (mulai: number, panjang: number) =>
    String.fromCharCode(...bytes.slice(mulai, mulai + panjang));
  if (ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP') return 'image/webp';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes[0] === 0x89 && ascii(1, 3) === 'PNG' &&
    bytes[4] === 0x0d && bytes[5] === 0x0a
  ) {
    return 'image/png';
  }
  return null;
}

export interface FotoLokal {
  foto: Uint8Array;
  mime: string;
  pusatPada: string | null;
}

/** Salinan foto pengguna lokal (untuk disajikan ke header-nya). */
export async function bacaFotoPengguna(userId: number): Promise<FotoLokal | null> {
  const row = await q1<Row>(
    'SELECT foto, mime, pusat_pada FROM foto_pengguna WHERE user_id = ?',
    [userId],
  );
  if (!row?.foto) return null;
  return {
    foto: new Uint8Array(row.foto as Buffer),
    mime: String(row.mime || 'image/webp'),
    pusatPada: row.pusat_pada ? String(row.pusat_pada) : null,
  };
}

/** Peta user_id -> pusat_pada salinan yang ada (snapshot sinkronisasi). */
export async function petaFotoLokal(): Promise<Map<number, string | null>> {
  const rows = await q<Row>('SELECT user_id, pusat_pada FROM foto_pengguna');
  const peta = new Map<number, string | null>();
  for (const r of rows) {
    peta.set(Number(r.user_id), r.pusat_pada ? String(r.pusat_pada) : null);
  }
  return peta;
}

async function simpanFoto(
  userId: number,
  bytes: Uint8Array,
  mime: string,
  pusatPada: string | null,
): Promise<void> {
  await q(
    `INSERT INTO foto_pengguna (user_id, foto, mime, pusat_pada)
     VALUES (?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE foto = VALUES(foto), mime = VALUES(mime),
       pusat_pada = VALUES(pusat_pada)`,
    [userId, Buffer.from(bytes), mime, pusatPada],
  );
}

async function hapusFoto(userId: number): Promise<void> {
  await q('DELETE FROM foto_pengguna WHERE user_id = ?', [userId]);
}

export type HasilSegarkanFoto = 'diunduh' | 'dihapus' | 'tetap' | 'gagal';

/**
 * Segarkan salinan foto satu pengguna menurut penanda pusat.
 * Berkas diambil dari endpoint Directory berizin dengan token
 * client_credentials yang sama seperti sinkronisasi. Tidak pernah
 * melempar: kegagalan dilaporkan sebagai 'gagal' supaya pemanggil
 * (sinkronisasi/login) tetap jalan.
 */
export async function segarkanFotoPengguna(input: {
  baseUrl: string;
  token: string;
  fetchFn: typeof fetch;
  fetchTimeoutMs: number;
  userId: number;
  sub: string;
  penanda: PenandaFoto | null;
  lokalAda: boolean;
  lokalPada: string | null;
}): Promise<HasilSegarkanFoto> {
  const keputusan = keputusanFoto(input.penanda, input.lokalAda, input.lokalPada);
  if (keputusan === 'biarkan') return 'tetap';
  try {
    if (keputusan === 'hapus') {
      await hapusFoto(input.userId);
      return 'dihapus';
    }
    const res = await input.fetchFn(
      `${input.baseUrl}/api/directory/users/${encodeURIComponent(input.sub)}/photo`,
      {
        headers: { Authorization: `Bearer ${input.token}` },
        signal: AbortSignal.timeout(input.fetchTimeoutMs),
      },
    );
    if (!res.ok) return 'gagal';
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (!bytes.byteLength || bytes.byteLength > FOTO_MAKS_BYTE) return 'gagal';
    const mime = mimeFotoDariBytes(bytes);
    if (!mime) return 'gagal';
    const headerPada = res.headers.get('x-photo-updated-at');
    const headerEpoch = headerPada ? Date.parse(headerPada) : NaN;
    const pada =
      input.penanda?.pada ??
      (headerPada
        ? Number.isNaN(headerEpoch)
          ? headerPada
          : String(headerEpoch)
        : null);
    await simpanFoto(input.userId, bytes, mime, pada);
    return 'diunduh';
  } catch {
    return 'gagal';
  }
}

/**
 * URL foto sendiri untuk header, berpenanda versi supaya peramban
 * mengambil yang baru sesudah foto pusat diganti. null = belum ada
 * salinan, header menampilkan inisial.
 */
export function urlFotoSaya(
  ada: boolean,
  pusatPada: string | null | undefined,
): string | null {
  if (!ada) return null;
  return `/foto-saya?v=${encodeURIComponent(pusatPada || '1')}`;
}
