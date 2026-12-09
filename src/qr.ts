import { randomBytes, createHash } from 'node:crypto';
import QRCode from 'qrcode';

/** Token QR: 'gza_' + 28 karakter acak URL-safe = 32 karakter total. */
export function newQrToken(): string {
  const raw = randomBytes(21).toString('base64url');
  return 'gza_' + raw.slice(0, 28);
}

export function tokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export async function qrDataUrl(token: string): Promise<string> {
  return QRCode.toDataURL(token, { margin: 1, width: 220 });
}
