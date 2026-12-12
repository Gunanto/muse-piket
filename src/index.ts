import { Elysia, t } from 'elysia';
import { pool, q, q1, getSetting, todayStr, minutesOf, timeToMinutes, hhmm, esc, namaHari, hariIni, type Row } from './db';
import {
  hashPassword, verifyPassword, createSession, destroySession, userFromToken,
  logAktivitas, isPiketOnDuty, sha256, type User,
} from './auth';
import { newQrToken, tokenHash, qrDataUrl } from './qr';
import { layout, loginPage, dashboardPage } from './views';
import {
  ssoConfig, authorizeUrl, newSsoState, newCodeVerifier, pkceChallenge,
  stateCocok, parseUserinfo, decideSsoLink, peranCocok,
} from './sso';
import {
  directoryConfig, syncConfigured, startSync, listSyncRuns, getRunningRun,
  failStaleRuns, SYNC_GROUPS,
} from './sync';
import {
  imporJadwal, imporPiket, TEMPLATE_JADWAL_CSV, TEMPLATE_PIKET_CSV,
  type LaporanImpor,
} from './impor-jadwal';

const PORT = Number(process.env.PORT || 3106);
const loginAttempts = new Map<string, { n: number; until: number }>();

function ipOf(request: Request): string {
  return request.headers.get('x-forwarded-for')?.split(',')[0].trim() || 'local';
}

function needLogin(user: User | null) {
  if (!user) throw new Error('LOGIN');
  return user;
}

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function errJson(message: string, status = 400) {
  return json({ ok: false, error: message }, status);
}

async function jadwalFor(user: User, jadwalId: number) {
  const j = await q1<Row>('SELECT j.*, k.nama AS kelas_nama FROM jadwal j JOIN kelas k ON k.id = j.kelas_id WHERE j.id = ?', [jadwalId]);
  if (!j) return null;
  if (user.peran !== 'ADMIN' && j.guru_id !== user.id) return null;
  return j;
}

/** Buka (atau ambil) sesi untuk jadwal+tanggal; buat baris BELUM_ABSEN untuk semua murid kelas. */
async function openSession(user: User, jadwalId: number, tanggal: string) {
  const j = await jadwalFor(user, jadwalId);
  if (!j) throw new Error('JADWAL_TIDAK_DITEMUKAN');
  const batas = Number(await getSetting('batas_terlambat_menit', '10'));
  const existing = await q1<Row>('SELECT * FROM sesi_absensi WHERE jadwal_id = ? AND tanggal = ?', [jadwalId, tanggal]);
  let sesiId: number;
  if (existing) {
    sesiId = existing.id;
  } else {
    const r: any = await q(
      'INSERT INTO sesi_absensi (jadwal_id, tanggal, dibuka_oleh, batas_terlambat_menit) VALUES (?, ?, ?, ?)',
      [jadwalId, tanggal, user.id, batas],
    );
    sesiId = Number(r.insertId);
  }
  await q(
    `INSERT INTO kehadiran (sesi_id, murid_id, status) SELECT ?, m.id, 'BELUM_ABSEN' FROM murid m WHERE m.kelas_id = ? AND m.aktif = 1
     ON DUPLICATE KEY UPDATE status = status`,
    [sesiId, j.kelas_id],
  );
  return { sesiId, jadwal: j };
}

interface ScanInput { sesiId: number; token: string; clientScanId?: string; scannedAt?: string }

async function doScan(user: User, input: ScanInput) {
  const { sesiId, token, clientScanId } = input;
  // Idempotensi: clientScanId yang sama menjawab hasil yang sama tanpa baris ganda.
  if (clientScanId) {
    const prev = await q1<Row>(
      'SELECT k.*, m.nama, m.nis, kl.nama AS kelas FROM kehadiran k JOIN murid m ON m.id = k.murid_id JOIN kelas kl ON kl.id = m.kelas_id WHERE k.client_scan_id = ?',
      [clientScanId],
    );
    if (prev) {
      const counts = await q1<Row>(
        "SELECT COUNT(*) total, SUM(status IN ('HADIR','TERLAMBAT')) sudah FROM kehadiran WHERE sesi_id = ?",
        [sesiId],
      );
      return { hasil: 'SUDAH_TERCATAT', nama: prev.nama, nis: prev.nis, kelas: prev.kelas, jamHadir: prev.jam_hadir, sudah: Number(counts?.sudah || 0), total: Number(counts?.total || 0) };
    }
  }
  const sesi = await q1<Row>('SELECT s.*, j.kelas_id, j.guru_id, j.jam_mulai FROM sesi_absensi s JOIN jadwal j ON j.id = s.jadwal_id WHERE s.id = ?', [sesiId]);
  if (!sesi) return { hasil: 'TIDAK_DIKENAL' };
  if (sesi.status === 'TERKUNCI') return { hasil: 'SESI_TERKUNCI' };
  if (user.peran !== 'ADMIN' && sesi.guru_id !== user.id) return { hasil: 'BUKAN_JADWAL_ANDA' };
  const kartu = await q1<Row>(
    'SELECT k.*, m.id AS murid_id, m.nama, m.nis, m.kelas_id FROM kartu_qr k JOIN murid m ON m.id = k.murid_id WHERE k.token_hash = ?',
    [tokenHash(token)],
  );
  if (!kartu) return { hasil: 'TIDAK_DIKENAL' };
  if (kartu.status !== 'AKTIF') return { hasil: 'TOKEN_MATI', nama: kartu.nama, nis: kartu.nis };
  if (kartu.kelas_id !== sesi.kelas_id) {
    const asal = await q1<Row>('SELECT nama FROM kelas WHERE id = ?', [kartu.kelas_id]);
    return { hasil: 'KELAS_LAIN', nama: kartu.nama, nis: kartu.nis, kelas: asal?.nama };
  }
  const row = await q1<Row>('SELECT * FROM kehadiran WHERE sesi_id = ? AND murid_id = ?', [sesiId, kartu.murid_id]);
  if (!row) return { hasil: 'TIDAK_DIKENAL' };
  if (row.status === 'HADIR' || row.status === 'TERLAMBAT') {
    const counts = await q1<Row>(
      "SELECT COUNT(*) total, SUM(status IN ('HADIR','TERLAMBAT')) sudah FROM kehadiran WHERE sesi_id = ?",
      [sesiId],
    );
    return { hasil: 'SUDAH_TERCATAT', nama: kartu.nama, nis: kartu.nis, jamHadir: row.jam_hadir, sudah: Number(counts?.sudah || 0), total: Number(counts?.total || 0) };
  }
  const now = new Date();
  const terlambat = minutesOf(now) > timeToMinutes(String(sesi.jam_mulai)) + Number(sesi.batas_terlambat_menit);
  const status = terlambat ? 'TERLAMBAT' : 'HADIR';
  const jam = hhmm(now) + ':' + String(now.getSeconds()).padStart(2, '0');
  await q(
    "UPDATE kehadiran SET status = ?, jam_hadir = ?, sumber = 'SCAN', dicatat_oleh = ?, client_scan_id = ? WHERE sesi_id = ? AND murid_id = ?",
    [status, jam, user.id, clientScanId || null, sesiId, kartu.murid_id],
  );
  await logAktivitas(user.id, 'scan', 'kehadiran', row.id, { status: row.status }, { status });
  const counts = await q1<Row>(
    "SELECT COUNT(*) total, SUM(status IN ('HADIR','TERLAMBAT')) sudah FROM kehadiran WHERE sesi_id = ?",
    [sesiId],
  );
  const kelas = await q1<Row>('SELECT nama FROM kelas WHERE id = ?', [sesi.kelas_id]);
  return { hasil: status, nama: kartu.nama, nis: kartu.nis, kelas: kelas?.nama, jamHadir: jam.slice(0, 5), sudah: Number(counts?.sudah || 0), total: Number(counts?.total || 0) };
}

const app = new Elysia()
  .derive(async ({ cookie }) => {
    const token = (cookie as any)?.sesi?.value as string | undefined;
    return { user: await userFromToken(token) };
  })
  .onError(({ error, set }) => {
    if ((error as Error).message === 'LOGIN') {
      set.status = 401;
      return { ok: false, error: 'Harus login dulu' };
    }
    console.error(error);
    set.status = 500;
    return { ok: false, error: 'Kesalahan server' };
  });

app.get('/public/manifest.json', () => ({
  name: 'GezyPiket', short_name: 'GezyPiket', display: 'standalone',
  start_url: '/', background_color: '#0b0f1a', theme_color: '#7c5cff',
}));
app.get('/public/app.js', async () => {
  const fs = await import('node:fs');
  return new Response(fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8'), {
    headers: { 'Content-Type': 'application/javascript' },
  });
});

// ---------- Auth ----------
app.post('/api/auth/login', async ({ body, cookie, request }) => {
  const ip = ipOf(request);
  const att = loginAttempts.get(ip);
  if (att && att.n >= 5 && Date.now() < att.until) return errJson('Terlalu banyak percobaan. Coba lagi 15 menit.', 429);
  const { username, password } = body as { username: string; password: string };
  const user = await q1<User>('SELECT * FROM users WHERE username = ? AND aktif = 1', [username]);
  const ok = user ? await verifyPassword(password, user.password_hash) : false;
  if (!ok || !user) {
    const cur = loginAttempts.get(ip) || { n: 0, until: 0 };
    cur.n += 1;
    if (cur.n >= 5) cur.until = Date.now() + 15 * 60 * 1000;
    loginAttempts.set(ip, cur);
    return errJson('Username atau kata sandi salah', 401);
  }
  loginAttempts.delete(ip);
  const token = await createSession(user.id);
  await q('UPDATE users SET terakhir_login = NOW() WHERE id = ?', [user.id]);
  await logAktivitas(user.id, 'login', 'users', user.id);
  (cookie as any).sesi.set({ value: token, httpOnly: true, path: '/', maxAge: 7 * 24 * 3600 });
  return json({ ok: true, peran: user.peran, nama: user.nama, harus_ganti_sandi: !!user.harus_ganti_sandi });
}, { body: t.Object({ username: t.String(), password: t.String() }) });

app.post('/api/auth/logout', async ({ cookie }) => {
  const token = (cookie as any)?.sesi?.value as string | undefined;
  if (token) await destroySession(token);
  (cookie as any).sesi.remove();
  return json({ ok: true });
});

app.get('/logout', async ({ cookie, set }) => {
  const token = (cookie as any)?.sesi?.value as string | undefined;
  if (token) await destroySession(token);
  (cookie as any).sesi.remove();
  set.headers.location = '/login';
  set.status = 302;
  return '';
});


// ---------- SSO GezyLogin (1.1.0) ----------
// OAuth2 authorization code + PKCE S256 + state sekali pakai,
// server-side. Klien publik: tanpa client_secret. Token GezyLogin
// dibuang sesudah userinfo; sesi yang dibuat adalah sesi lokal biasa.
// Pengguna SSO tidak diarahkan ke /ganti-sandi: sandi lokalnya tidak
// dipakai untuk masuk lewat GezyLogin.

function ssoErrorPage(judul: string, pesan: string, status = 403) {
  const cfg = ssoConfig();
  const body = `<div class="card" style="max-width:480px;margin:40px auto"><h1>${esc(judul)}</h1>
  <p>${esc(pesan)}</p>
  <p style="margin-top:16px"><a class="btn" href="${esc(cfg.baseUrl)}/portal">Kembali ke Portal GezyLogin</a>
  <a class="btn ghost" href="/login">Masuk dengan username lokal</a></p></div>`;
  return new Response(layout(judul, null, body), {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });
}

app.get('/auth/sso/start', ({ user, cookie, set }) => {
  if (user) {
    set.headers.location = '/';
    set.status = 302;
    return '';
  }
  // Query dari portal (mis. audience) diterima dan diabaikan: peran
  // ditentukan userinfo GezyLogin, bukan parameter dari peramban.
  const state = newSsoState();
  const verifier = newCodeVerifier();
  const opsi = { httpOnly: true, path: '/auth', maxAge: 600, sameSite: 'lax' as const };
  (cookie as any).mp_sso_state.set({ value: state, ...opsi });
  (cookie as any).mp_sso_verifier.set({ value: verifier, ...opsi });
  set.headers.location = authorizeUrl(ssoConfig(), state, pkceChallenge(verifier));
  set.status = 302;
  return '';
});

app.get('/auth/callback', async ({ query, cookie, set }) => {
  const cfg = ssoConfig();
  const stateCookie = (cookie as any)?.mp_sso_state?.value as string | undefined;
  const verifier = (cookie as any)?.mp_sso_verifier?.value as string | undefined;
  // State + verifier sekali pakai: hapus apa pun hasil callback ini.
  (cookie as any).mp_sso_state.remove();
  (cookie as any).mp_sso_verifier.remove();

  const code = String((query as any).code || '');
  const state = String((query as any).state || '');
  if ((query as any).error) {
    return ssoErrorPage('Masuk dibatalkan', 'GezyLogin mengembalikan galat atau persetujuan dibatalkan. Silakan coba lagi dari portal atau tombol Masuk dengan GezyLogin.', 400);
  }
  if (!code || !verifier || !stateCocok(stateCookie, state)) {
    return ssoErrorPage('Tautan masuk tidak valid', 'State SSO tidak cocok atau sudah kedaluwarsa. Mulai lagi dari tombol Masuk dengan GezyLogin.', 400);
  }

  let identitas = null as ReturnType<typeof parseUserinfo>;
  try {
    const tokenRes = await fetch(`${cfg.baseUrl}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        client_id: cfg.clientId,
        redirect_uri: cfg.redirectUri,
        code_verifier: verifier,
        // Klien confidential (untuk sinkronisasi Directory) wajib
        // membuktikan client_secret juga di grant ini; klien public
        // cukup PKCE. Secret hanya dikirim bila env terisi, pola
        // GezyTeach — deploy kode ini dulu, baru jadikan confidential.
        ...(process.env.GEZYLOGIN_CLIENT_SECRET
          ? { client_secret: process.env.GEZYLOGIN_CLIENT_SECRET }
          : {}),
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (!tokenRes.ok) {
      console.error('SSO: tukar code gagal, status', tokenRes.status);
      return ssoErrorPage('Masuk gagal', 'Kode otorisasi ditolak GezyLogin. Silakan coba lagi; bila berulang, hubungi admin.', 502);
    }
    const token = (await tokenRes.json()) as { access_token?: string };
    if (!token.access_token) {
      return ssoErrorPage('Masuk gagal', 'GezyLogin tidak mengembalikan token akses. Silakan coba lagi; bila berulang, hubungi admin.', 502);
    }
    const infoRes = await fetch(`${cfg.baseUrl}/oauth/userinfo`, {
      headers: { Authorization: `Bearer ${token.access_token}` },
      signal: AbortSignal.timeout(10000),
    });
    if (!infoRes.ok) {
      console.error('SSO: userinfo gagal, status', infoRes.status);
      return ssoErrorPage('Masuk gagal', 'Identitas tidak bisa diambil dari GezyLogin. Silakan coba lagi; bila berulang, hubungi admin.', 502);
    }
    identitas = parseUserinfo(await infoRes.json());
    // Token GezyLogin berhenti di sini: tidak disimpan, tidak diteruskan.
  } catch (e) {
    console.error('SSO: GezyLogin tidak terjangkau', e);
    return ssoErrorPage('GezyLogin tidak terjangkau', 'GezyPiket tidak bisa menghubungi GezyLogin saat ini. Coba lagi sebentar lagi, atau masuk dengan username lokal.', 502);
  }
  if (!identitas) {
    return ssoErrorPage('Masuk gagal', 'Identitas dari GezyLogin tidak lengkap. Hubungi admin.', 502);
  }

  const linkedUser = await q1<User>('SELECT * FROM users WHERE gezylogin_sub = ?', [identitas.sub]);
  const usernameUser = linkedUser
    ? null
    : await q1<User>('SELECT * FROM users WHERE username = ?', [identitas.username]);
  const keputusan = decideSsoLink({
    sub: identitas.sub,
    roles: identitas.roles,
    linkedUser,
    usernameUser,
  });

  if (keputusan.jenis === 'pending') {
    // Catat/segarkan antrean; status DITOLAK tidak dihidupkan lagi.
    await q(
      `INSERT INTO sso_tautan_pending (gezylogin_sub, username, nama, roles)
       VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE username = VALUES(username), nama = VALUES(nama),
         roles = VALUES(roles), terakhir_terlihat = NOW()`,
      [identitas.sub, identitas.username, identitas.name, JSON.stringify(identitas.roles)],
    );
    await logAktivitas(null, 'sso_pending', 'sso_tautan_pending', null, null, {
      username: identitas.username, roles: identitas.roles,
    });
    return ssoErrorPage(
      'Akun belum terhubung',
      `Akun GezyLogin ${identitas.name} (${identitas.username}) belum terhubung ke pengguna GezyPiket. Hubungi admin untuk menautkannya di Admin > Tautan SSO, lalu masuk lagi.`,
      403,
    );
  }
  if (keputusan.jenis === 'konflik') {
    await logAktivitas(null, 'sso_konflik', 'users', keputusan.user.id, null, {
      username: identitas.username, roles: identitas.roles, alasan: keputusan.alasan,
    });
    return ssoErrorPage('Akun bentrok', `${keputusan.alasan} Hubungi admin untuk membetulkannya; Anda belum masuk ke GezyPiket.`, 409);
  }
  if (keputusan.jenis === 'nonaktif') {
    return ssoErrorPage('Akun nonaktif', 'Pengguna GezyPiket yang tertaut ke akun GezyLogin ini sedang nonaktif. Hubungi admin.', 403);
  }

  const u = keputusan.user;
  if (keputusan.jenis === 'tautkan') {
    const r: any = await q(
      'UPDATE users SET gezylogin_sub = ? WHERE id = ? AND gezylogin_sub IS NULL',
      [identitas.sub, u.id],
    );
    if (!r || Number(r.affectedRows) !== 1) {
      return ssoErrorPage('Akun bentrok', 'Pengguna lokal ini baru saja tertaut ke akun GezyLogin lain. Hubungi admin.', 409);
    }
    await logAktivitas(u.id, 'taut_sso', 'users', u.id, null, { username: identitas.username });
  }
  await q('DELETE FROM sso_tautan_pending WHERE gezylogin_sub = ?', [identitas.sub]);
  const token = await createSession(u.id);
  await q('UPDATE users SET terakhir_login = NOW() WHERE id = ?', [u.id]);
  await logAktivitas(u.id, 'login_sso', 'users', u.id, null, { username: identitas.username });
  (cookie as any).sesi.set({ value: token, httpOnly: true, path: '/', maxAge: 7 * 24 * 3600, sameSite: 'lax' });
  set.headers.location = '/';
  set.status = 302;
  return '';
});

// ---------- Jadwal & sesi ----------
app.get('/api/jadwal/hari-ini', async ({ user }) => {
  const u = needLogin(user);
  const hari = ((new Date().getDay() + 6) % 7) + 1;
  const rows = await q<Row>(
    `SELECT j.*, k.nama AS kelas_nama FROM jadwal j JOIN kelas k ON k.id = j.kelas_id
     WHERE j.hari = ? ${u.peran === 'ADMIN' ? '' : 'AND j.guru_id = ?'} ORDER BY j.jam_mulai`,
    u.peran === 'ADMIN' ? [hari] : [hari, u.id],
  );
  return json({ ok: true, tanggal: todayStr(), jadwal: rows });
});

app.post('/api/sesi', async ({ user, body }) => {
  const u = needLogin(user);
  if (u.peran !== 'GURU' && u.peran !== 'ADMIN') return errJson('Hanya guru atau admin', 403);
  const { jadwalId, tanggal } = body as { jadwalId: number; tanggal: string };
  try {
    const { sesiId } = await openSession(u, Number(jadwalId), tanggal || todayStr());
    return json({ ok: true, sesiId });
  } catch {
    return errJson('Jadwal tidak ditemukan atau bukan jadwal Anda', 404);
  }
}, { body: t.Object({ jadwalId: t.Number(), tanggal: t.Optional(t.String()) }) });

app.post('/api/sesi/:id/selesai', async ({ user, params }) => {
  const u = needLogin(user);
  const sesi = await q1<Row>('SELECT s.*, j.guru_id FROM sesi_absensi s JOIN jadwal j ON j.id = s.jadwal_id WHERE s.id = ?', [params.id]);
  if (!sesi) return errJson('Sesi tidak ditemukan', 404);
  if (u.peran !== 'ADMIN' && sesi.guru_id !== u.id) return errJson('Bukan sesi Anda', 403);
  await q("UPDATE sesi_absensi SET status = 'SELESAI' WHERE id = ?", [params.id]);
  return json({ ok: true });
});

// ---------- Scan ----------
app.post('/api/scan', async ({ user, body }) => {
  const u = needLogin(user);
  if (u.peran !== 'GURU' && u.peran !== 'ADMIN') return errJson('Hanya guru yang memindai', 403);
  const input = body as ScanInput;
  if (!input?.sesiId || !input?.token) return errJson('sesiId dan token wajib diisi', 422);
  const r = await doScan(u, input);
  if (r.hasil === 'SESI_TERKUNCI') return errJson('Sesi sudah terkunci', 422);
  if (r.hasil === 'BUKAN_JADWAL_ANDA') return errJson('Bukan jadwal Anda', 403);
  return json({ ok: true, ...r });
}, { body: t.Object({ sesiId: t.Number(), token: t.String(), clientScanId: t.Optional(t.String()), scannedAt: t.Optional(t.String()) }) });

app.post('/api/scan/batch', async ({ user, body }) => {
  const u = needLogin(user);
  if (u.peran !== 'GURU' && u.peran !== 'ADMIN') return errJson('Hanya guru yang memindai', 403);
  const items = (body as { items: ScanInput[] }).items || [];
  const hasil = [];
  for (const it of items.slice(0, 200)) {
    try {
      hasil.push(await doScan(u, it));
    } catch (e) {
      hasil.push({ hasil: 'GAGAL', error: String(e) });
    }
  }
  return json({ ok: true, hasil });
}, { body: t.Object({ items: t.Array(t.Object({ sesiId: t.Number(), token: t.String(), clientScanId: t.Optional(t.String()), scannedAt: t.Optional(t.String()) })) }) });

// ---------- Kehadiran / manual / belum absen ----------
app.get('/api/sesi/:id/kehadiran', async ({ user, params }) => {
  const u = needLogin(user);
  const sesi = await q1<Row>('SELECT s.*, j.kelas_id, j.guru_id, j.mapel, k.nama AS kelas_nama FROM sesi_absensi s JOIN jadwal j ON j.id = s.jadwal_id JOIN kelas k ON k.id = j.kelas_id WHERE s.id = ?', [params.id]);
  if (!sesi) return errJson('Sesi tidak ditemukan', 404);
  const rows = await q<Row>(
    `SELECT kh.*, m.nama, m.nis FROM kehadiran kh JOIN murid m ON m.id = kh.murid_id WHERE kh.sesi_id = ? ORDER BY m.nama`,
    [params.id],
  );
  return json({ ok: true, sesi, kehadiran: rows });
});

app.get('/api/belum-absen', async ({ user, query }) => {
  const u = needLogin(user);
  const tanggal = (query as any).tanggal || todayStr();
  if (!(await isPiketOnDuty(u, tanggal))) return errJson('Hanya guru piket bertugas atau admin', 403);
  const rows = await q<Row>(
    `SELECT m.nama, m.nis, k.nama AS kelas, s.tanggal, j.mapel FROM kehadiran kh
     JOIN sesi_absensi s ON s.id = kh.sesi_id JOIN jadwal j ON j.id = s.jadwal_id
     JOIN murid m ON m.id = kh.murid_id JOIN kelas k ON k.id = m.kelas_id
     WHERE s.tanggal = ? AND kh.status = 'BELUM_ABSEN' ORDER BY k.nama, m.nama`,
    [tanggal],
  );
  return json({ ok: true, tanggal, belumAbsen: rows });
});

const STATUS_MANUAL = ['HADIR', 'TERLAMBAT', 'SAKIT', 'IZIN', 'ALPA'] as const;
app.put('/api/sesi/:id/kehadiran', async ({ user, params, body }) => {
  const u = needLogin(user);
  const sesi = await q1<Row>('SELECT * FROM sesi_absensi WHERE id = ?', [params.id]);
  if (!sesi) return errJson('Sesi tidak ditemukan', 404);
  if (sesi.status === 'TERKUNCI') return errJson('Sesi sudah terkunci', 422);
  if (!(await isPiketOnDuty(u, sesi.tanggal))) return errJson('Hanya guru piket bertugas hari itu atau admin yang boleh koreksi manual', 403);
  const items = (body as { items: { muridId: number; status: string; keterangan?: string }[] }).items || [];
  for (const it of items) {
    if (!STATUS_MANUAL.includes(it.status as any)) return errJson(`Status tidak valid: ${it.status}`, 422);
  }
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    for (const it of items) {
      const [rows]: any = await conn.query('SELECT status FROM kehadiran WHERE sesi_id = ? AND murid_id = ?', [params.id, it.muridId]);
      const lama = rows[0]?.status;
      if (lama === it.status) continue;
      await conn.query(
        "UPDATE kehadiran SET status = ?, keterangan = ?, sumber = 'MANUAL', dicatat_oleh = ? WHERE sesi_id = ? AND murid_id = ?",
        [it.status, it.keterangan || null, u.id, params.id, it.muridId],
      );
      await conn.query(
        'INSERT INTO log_aktivitas (user_id, aksi, entitas, entitas_id, sebelum, sesudah) VALUES (?, ?, ?, ?, ?, ?)',
        [u.id, 'koreksi_manual', 'kehadiran', params.id, JSON.stringify({ muridId: it.muridId, status: lama }), JSON.stringify({ muridId: it.muridId, status: it.status })],
      );
    }
    await conn.commit();
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
  return json({ ok: true });
}, { body: t.Object({ items: t.Array(t.Object({ muridId: t.Number(), status: t.String(), keterangan: t.Optional(t.String()) })) }) });

// ---------- Kartu QR ----------
app.post('/api/kartu/terbitkan', async ({ user, body }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN' && u.peran !== 'GURU') return errJson('Hanya admin atau guru', 403);
  const { muridId } = body as { muridId: number };
  const murid = await q1<Row>('SELECT * FROM murid WHERE id = ?', [muridId]);
  if (!murid) return errJson('Murid tidak ditemukan', 404);
  const token = newQrToken();
  await q("UPDATE kartu_qr SET status = 'DICABUT', dicabut_pada = NOW() WHERE murid_id = ? AND status = 'AKTIF'", [muridId]);
  await q('INSERT INTO kartu_qr (murid_id, token_hash, status, diterbitkan_oleh) VALUES (?, ?, ?, ?)', [muridId, tokenHash(token), 'AKTIF', u.id]);
  await logAktivitas(u.id, 'terbitkan_kartu', 'murid', muridId);
  return json({ ok: true, token });
}, { body: t.Object({ muridId: t.Number() }) });

app.post('/api/kartu/cabut', async ({ user, body }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN' && u.peran !== 'GURU') return errJson('Hanya admin atau guru', 403);
  const { muridId } = body as { muridId: number };
  await q("UPDATE kartu_qr SET status = 'DICABUT', dicabut_pada = NOW() WHERE murid_id = ? AND status = 'AKTIF'", [muridId]);
  await logAktivitas(u.id, 'cabut_kartu', 'murid', muridId);
  return json({ ok: true });
}, { body: t.Object({ muridId: t.Number() }) });

// ---------- Rekap ----------
app.get('/api/rekap', async ({ user, query }) => {
  const u = needLogin(user);
  const { kelasId, dari, sampai, format } = query as any;
  if (!kelasId || !dari || !sampai) return errJson('kelasId, dari, dan sampai wajib diisi', 422);
  const rows = await q<Row>(
    `SELECT m.id AS murid_id, m.nama, m.nis,
       SUM(kh.status='HADIR') hadir, SUM(kh.status='TERLAMBAT') terlambat,
       SUM(kh.status='SAKIT') sakit, SUM(kh.status='IZIN') izin, SUM(kh.status='ALPA') alpa,
       SUM(kh.status='BELUM_ABSEN') belum
     FROM kehadiran kh JOIN sesi_absensi s ON s.id = kh.sesi_id JOIN jadwal j ON j.id = s.jadwal_id
     JOIN murid m ON m.id = kh.murid_id
     WHERE j.kelas_id = ? AND s.tanggal BETWEEN ? AND ? GROUP BY m.id ORDER BY m.nama`,
    [kelasId, dari, sampai],
  );
  if (format === 'csv') {
    const head = 'NIS,Nama,Hadir,Terlambat,Sakit,Izin,Alpa,Belum absen\n';
    const lines = rows.map((r: any) => [r.nis, `"${r.nama}"`, r.hadir, r.terlambat, r.sakit, r.izin, r.alpa, r.belum].join(',')).join('\n');
    return new Response(head + lines, { headers: { 'Content-Type': 'text/csv' } });
  }
  return json({ ok: true, rekap: rows });
});

// ---------- Portal murid / ortu ----------
app.get('/api/saya/kehadiran', async ({ user, query }) => {
  const u = needLogin(user);
  if (u.peran !== 'MURID') return errJson('Hanya murid', 403);
  const murid = await q1<Row>('SELECT * FROM murid WHERE user_id = ?', [u.id]);
  if (!murid) return errJson('Akun belum terhubung ke data murid', 404);
  const bulan = (query as any).bulan || todayStr().slice(0, 7);
  const rows = await q<Row>(
    `SELECT s.tanggal, j.mapel, kh.status, kh.jam_hadir FROM kehadiran kh JOIN sesi_absensi s ON s.id = kh.sesi_id
     JOIN jadwal j ON j.id = s.jadwal_id WHERE kh.murid_id = ? AND DATE_FORMAT(s.tanggal, '%Y-%m') = ? ORDER BY s.tanggal DESC, j.jam_mulai`,
    [murid.id, bulan],
  );
  return json({ ok: true, murid, kehadiran: rows });
});

app.get('/api/saya/kartu', async ({ user }) => {
  const u = needLogin(user);
  if (u.peran !== 'MURID') return errJson('Hanya murid', 403);
  const murid = await q1<Row>('SELECT * FROM murid WHERE user_id = ?', [u.id]);
  if (!murid) return errJson('Akun belum terhubung ke data murid', 404);
  const kartu = await q1<Row>('SELECT status, diterbitkan_pada FROM kartu_qr WHERE murid_id = ? ORDER BY id DESC LIMIT 1', [murid.id]);
  return json({ ok: true, kartu: kartu || { status: 'BELUM_DITERBITKAN' } });
});

app.get('/api/anak', async ({ user }) => {
  const u = needLogin(user);
  if (u.peran !== 'ORTU') return errJson('Hanya orang tua', 403);
  const rows = await q<Row>(
    `SELECT m.*, k.nama AS kelas FROM ortu_murid om JOIN murid m ON m.id = om.murid_id JOIN kelas k ON k.id = m.kelas_id WHERE om.ortu_user_id = ?`,
    [u.id],
  );
  return json({ ok: true, anak: rows });
});

app.get('/api/anak/:muridId/kehadiran', async ({ user, params, query }) => {
  const u = needLogin(user);
  if (u.peran !== 'ORTU') return errJson('Hanya orang tua', 403);
  const link = await q1('SELECT id FROM ortu_murid WHERE ortu_user_id = ? AND murid_id = ?', [u.id, params.muridId]);
  if (!link) return errJson('Bukan anak Anda', 403);
  const bulan = (query as any).bulan || todayStr().slice(0, 7);
  const rows = await q<Row>(
    `SELECT s.tanggal, j.mapel, kh.status, kh.jam_hadir FROM kehadiran kh JOIN sesi_absensi s ON s.id = kh.sesi_id
     JOIN jadwal j ON j.id = s.jadwal_id WHERE kh.murid_id = ? AND DATE_FORMAT(s.tanggal, '%Y-%m') = ? ORDER BY s.tanggal DESC`,
    [params.muridId, bulan],
  );
  return json({ ok: true, kehadiran: rows });
});

// ---------- Impor CSV (admin) ----------
app.post('/api/murid/import', async ({ user, body }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return errJson('Hanya admin', 403);
  const csv = (body as { csv: string }).csv || '';
  const lines = csv.split(/\r?\n/).filter((l) => l.trim());
  const errors: string[] = [];
  const parsed: { nis: string; nama: string; kelas: string; jk: string }[] = [];
  lines.forEach((line, i) => {
    const [nis, nama, kelas, jk] = line.split(',').map((s) => (s || '').trim());
    if (nis.toLowerCase() === 'nis') return;
    if (!nis || !nama || !kelas) {
      errors.push(`Baris ${i + 1}: nis, nama, dan kelas wajib diisi`);
      return;
    }
    parsed.push({ nis, nama, kelas, jk: jk === 'P' ? 'P' : 'L' });
  });
  if (errors.length) return json({ ok: false, errors }, 422);
  let masuk = 0;
  for (const p of parsed) {
    let k: any = await q1('SELECT id FROM kelas WHERE nama = ?', [p.kelas]);
    if (!k) {
      const r: any = await q('INSERT INTO kelas (nama) VALUES (?)', [p.kelas]);
      k = { id: Number(r.insertId) };
    }
    await q(
      'INSERT INTO murid (nis, nama, kelas_id, jenis_kelamin) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE nama = VALUES(nama), kelas_id = VALUES(kelas_id)',
      [p.nis, p.nama, k.id, p.jk],
    );
    masuk++;
  }
  await logAktivitas(u.id, 'import_murid', 'murid', null, null, { jumlah: masuk });
  return json({ ok: true, masuk });
}, { body: t.Object({ csv: t.String() }) });

// ---------- Admin ----------
app.get('/api/log', async ({ user }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return errJson('Hanya admin', 403);
  const rows = await q<Row>(
    'SELECT l.*, us.nama FROM log_aktivitas l LEFT JOIN users us ON us.id = l.user_id ORDER BY l.id DESC LIMIT 100',
  );
  return json({ ok: true, log: rows });
});

// ================= HALAMAN HTML =================
app.get('/login', ({ user }) => {
  if (user) return Response.redirect('/', 302);
  return new Response(loginPage(), { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
});

app.post('/login', async ({ body, cookie, request, set }) => {
  const { username, password } = body as { username: string; password: string };
  const user = await q1<User>('SELECT * FROM users WHERE username = ? AND aktif = 1', [username]);
  const ok = user ? await verifyPassword(password, user.password_hash) : false;
  if (!ok || !user) {
    return new Response(loginPage('Username atau kata sandi salah'), { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  }
  const token = await createSession(user.id);
  await q('UPDATE users SET terakhir_login = NOW() WHERE id = ?', [user.id]);
  (cookie as any).sesi.set({ value: token, httpOnly: true, path: '/', maxAge: 7 * 24 * 3600 });
  if (user.harus_ganti_sandi) {
    set.headers.location = '/ganti-sandi';
  } else {
    set.headers.location = '/';
  }
  set.status = 302;
  return '';
});

app.get('/ganti-sandi', async ({ user }) => {
  const u = needLogin(user);
  return new Response(
    layout('Ganti kata sandi', u, `<div class="card" style="max-width:420px;margin:20px auto"><h1>Ganti kata sandi</h1>
    <p class="muted">Kata sandi awal wajib diganti saat login pertama.</p>
    <form method="post" action="/ganti-sandi">
    <label>Kata sandi baru (min. 6 karakter)</label><input name="password" type="password" required minlength="6">
    <div style="margin-top:14px"><button class="btn" style="width:100%">Simpan kata sandi baru</button></div></form></div>`),
    { headers: { 'Content-Type': 'text/html; charset=utf-8' } },
  );
});

app.post('/ganti-sandi', async ({ user, body, set }) => {
  const u = needLogin(user);
  const pw = (body as { password: string }).password || '';
  if (pw.length < 6) return new Response('Kata sandi minimal 6 karakter', { status: 422 });
  await q('UPDATE users SET password_hash = ?, harus_ganti_sandi = 0 WHERE id = ?', [await hashPassword(pw), u.id]);
  set.headers.location = '/';
  set.status = 302;
  return '';
});

app.get('/', async ({ user, set }) => {
  if (!user) {
    set.headers.location = '/login';
    set.status = 302;
    return '';
  }
  const u = user;
  const data: any = {};
  const tanggal = todayStr();
  if (u.peran === 'GURU' || u.peran === 'ADMIN') {
    const piket = await isPiketOnDuty(u, tanggal);
    data.piketHariIni = piket;
    if (piket) {
      const r = await q1<Row>(
        "SELECT COUNT(*) n FROM kehadiran kh JOIN sesi_absensi s ON s.id = kh.sesi_id WHERE s.tanggal = ? AND kh.status = 'BELUM_ABSEN'",
        [tanggal],
      );
      data.belumAbsen = Number(r?.n || 0);
    }
  }
  if (u.peran === 'MURID') {
    const m = await q1<Row>('SELECT * FROM murid WHERE user_id = ?', [u.id]);
    if (m) {
      const rows = await q<Row>(
        `SELECT kh.status, COUNT(*) n FROM kehadiran kh JOIN sesi_absensi s ON s.id = kh.sesi_id WHERE kh.murid_id = ? AND s.tanggal = ? GROUP BY kh.status`,
        [m.id, tanggal],
      );
      data.hariIni = rows.length ? rows.map((r: any) => `${r.status}: ${r.n}`).join(' · ') : 'Belum ada sesi hari ini.';
    }
  }
  return new Response(layout('Beranda', u, dashboardPage(u, data)), { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
});

app.get('/scan', async ({ user, set }) => {
  const u = needLogin(user);
  if (u.peran !== 'GURU' && u.peran !== 'ADMIN') {
    set.status = 403;
    return 'Hanya guru yang memindai';
  }
  const hari = ((new Date().getDay() + 6) % 7) + 1;
  const jadwal = await q<Row>(
    `SELECT j.*, k.nama AS kelas_nama FROM jadwal j JOIN kelas k ON k.id = j.kelas_id WHERE j.hari = ? ${u.peran === 'ADMIN' ? '' : 'AND j.guru_id = ?'} ORDER BY j.jam_mulai`,
    u.peran === 'ADMIN' ? [hari] : [hari, u.id],
  );
  const opsi = jadwal.map((j: any) => `<option value="${j.id}">${esc(j.kelas_nama)} · ${esc(j.mapel)} · ${esc(String(j.jam_mulai).slice(0, 5))}–${esc(String(j.jam_selesai).slice(0, 5))}</option>`).join('');
  const body = `<div class="card"><h1>Scan QR</h1>
    <p class="muted">Pilih jadwal, lalu arahkan kamera ke kartu murid. Satu scan = satu konfirmasi. Tanpa sinyal, scan masuk antrean dan terkirim otomatis.</p>
    <div class="row"><div><label>Jadwal hari ini (${esc(todayStr())})</label><select id="jadwal">${opsi || '<option value="">Tidak ada jadwal hari ini</option>'}</select></div>
    <div><label>Tanggal</label><input id="tanggal" type="date" value="${todayStr()}"></div></div>
    <div style="margin-top:12px"><button class="btn" id="btnMulai" style="width:100%">Mulai Scan</button></div></div>
    <div id="areaScan" style="display:none">
      <div class="card"><div class="row" style="align-items:center"><div><span class="muted">Sudah hadir</span><div class="big" id="hitung">0 / 0</div></div>
      <div><button class="btn ghost" id="btnSelesai">Selesai</button> <a class="btn ghost" href="/absensi">Absensi Siswa</a></div></div>
      <div id="flash"></div>
      <div class="scanbox"><div id="reader"></div></div>
      <p class="muted" id="antrean">Antrean luring: 0 menunggu terkirim</p>
      <label>Atau ketik/tempel token kartu secara manual</label>
      <div class="row"><input id="tokenManual" placeholder="gza_..." autocomplete="off"><button class="btn" id="btnToken">Kirim</button></div>
      <h2>Belum terpindai</h2><div id="daftarBelum" class="muted">—</div></div>
    </div>
    <script src="https://unpkg.com/html5-qrcode@2.3.8/html5-qrcode.min.js"></script>
    <script src="/public/app.js"></script>`;
  return new Response(layout('Scan QR', u, body), { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
});

app.get('/absensi', async ({ user, query, set }) => {
  const u = needLogin(user);
  const tanggal = (query as any).tanggal || todayStr();
  const jadwalId = Number((query as any).jadwalId || 0);
  const jadwal = await q<Row>(
    `SELECT j.*, k.nama AS kelas_nama FROM jadwal j JOIN kelas k ON k.id = j.kelas_id ORDER BY k.nama, j.jam_mulai`,
  );
  const opsi = jadwal.map((j: any) => `<option value="${j.id}" ${j.id === jadwalId ? 'selected' : ''}>${esc(j.kelas_nama)} · ${esc(j.mapel)}</option>`).join('');
  let daftar = '';
  if (jadwalId) {
    const boleh = await isPiketOnDuty(u, tanggal);
    // Membuka sesi (idempoten, membuat baris BELUM_ABSEN) dilakukan atas nama guru
    // pengampu jadwal itu; koreksi manual tetap hanya piket (ditegakkan di PUT / simpan).
    let sesiId = 0;
    try {
      const jrow = await q1<Row>('SELECT guru_id FROM jadwal WHERE id = ?', [jadwalId]);
      const opener = await q1<User>('SELECT * FROM users WHERE id = ?', [jrow?.guru_id]);
      if (opener) ({ sesiId } = await openSession(opener, jadwalId, tanggal));
    } catch {
      sesiId = 0;
    }
    if (!sesiId) {
      daftar = '<p style="color:var(--bad)">Jadwal tidak ditemukan atau bukan jadwal Anda.</p>';
    } else {
      const rows = await q<Row>(
        `SELECT kh.*, m.nama, m.nis FROM kehadiran kh JOIN murid m ON m.id = kh.murid_id WHERE kh.sesi_id = ? ORDER BY m.nama`,
        [sesiId],
      );
      const baris = rows.map((r: any) => {
        const opts = ['HADIR', 'TERLAMBAT', 'SAKIT', 'IZIN', 'ALPA'].map((s) => `<option ${r.status === s ? 'selected' : ''}>${s}</option>`).join('');
        const qr = r.sumber === 'SCAN' ? ' <span class="pill">QR</span>' : '';
        return `<tr><td>${esc(r.nama)}${qr}<br><span class="muted">${esc(r.nis)}${r.jam_hadir ? ' · ' + esc(String(r.jam_hadir).slice(0, 5)) : ''}</span></td>
        <td><select name="st_${r.murid_id}">${opts}</select></td></tr>`;
      }).join('');
      daftar = `<form method="post" action="/absensi/simpan">
        <input type="hidden" name="sesiId" value="${sesiId}">
        ${boleh ? '' : '<p style="color:var(--warn)">Anda bukan guru piket bertugas hari ini — tombol Simpan akan ditolak server. Koreksi manual hanya oleh guru piket.</p>'}
        <table><tr><th>Murid</th><th>Status</th></tr>${baris}</table>
        <div class="row" style="margin-top:12px"><button type="button" class="btn ghost" onclick="semuaHadir()">Semua Hadir</button>
        <button class="btn">Simpan</button><button type="button" class="btn ghost" onclick="window.print()">🖨 Print Rekap Kehadiran</button></div></form>
        <script>function semuaHadir(){document.querySelectorAll('select[name^="st_"]').forEach(s=>s.value='HADIR')}</script>`;
    }
  }
  const body = `<h1>Absensi Siswa</h1>
  <div class="card"><form method="get" action="/absensi"><div class="row">
  <div><label>Kelas · Mata pelajaran</label><select name="jadwalId">${opsi}</select></div>
  <div><label>Tanggal</label><input type="date" name="tanggal" value="${esc(tanggal)}"></div></div>
  <div style="margin-top:12px"><button class="btn" style="width:100%">Tampilkan</button></div></form>
  <p class="muted">Hari: ${esc(new Date(tanggal + 'T00:00:00').toLocaleDateString('id-ID', { weekday: 'long' }))} · Input manual oleh guru piket bertugas, untuk koreksi Sakit/Izin/Alpa.</p></div>
  <div class="card">${daftar || '<p class="muted">Pilih kelas dan tanggal, lalu tekan Tampilkan.</p>'}</div>`;
  return new Response(layout('Absensi Siswa', u, body), { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
});

app.post('/absensi/simpan', async ({ user, body, set }) => {
  const u = needLogin(user);
  const b = body as Record<string, string>;
  const sesiId = Number(b.sesiId);
  const sesi = await q1<Row>('SELECT * FROM sesi_absensi WHERE id = ?', [sesiId]);
  if (!sesi) return new Response('Sesi tidak ditemukan', { status: 404 });
  if (sesi.status === 'TERKUNCI') return new Response('Sesi sudah terkunci', { status: 422 });
  if (!(await isPiketOnDuty(u, sesi.tanggal))) {
    return new Response('Hanya guru piket bertugas hari itu atau admin yang boleh koreksi manual', { status: 403 });
  }
  const items = Object.entries(b)
    .filter(([k]) => k.startsWith('st_'))
    .map(([k, v]) => ({ muridId: Number(k.slice(3)), status: v }));
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    for (const it of items) {
      const [rows]: any = await conn.query('SELECT status FROM kehadiran WHERE sesi_id = ? AND murid_id = ?', [sesiId, it.muridId]);
      const lama = rows[0]?.status;
      if (lama === it.status) continue;
      await conn.query("UPDATE kehadiran SET status = ?, sumber = 'MANUAL', dicatat_oleh = ? WHERE sesi_id = ? AND murid_id = ?", [it.status, u.id, sesiId, it.muridId]);
      await conn.query('INSERT INTO log_aktivitas (user_id, aksi, entitas, entitas_id, sebelum, sesudah) VALUES (?, ?, ?, ?, ?, ?)', [u.id, 'koreksi_manual', 'kehadiran', sesiId, JSON.stringify({ muridId: it.muridId, status: lama }), JSON.stringify({ muridId: it.muridId, status: it.status })]);
    }
    await conn.commit();
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
  set.headers.location = `/absensi?jadwalId=${sesi.jadwal_id}&tanggal=${sesi.tanggal}`;
  set.status = 302;
  return '';
});

app.get('/rekap', async ({ user, query }) => {
  const u = needLogin(user);
  const kelas = await q<Row>('SELECT * FROM kelas ORDER BY nama');
  const kelasId = Number((query as any).kelasId || kelas[0]?.id || 0);
  const dari = (query as any).dari || todayStr().slice(0, 8) + '01';
  const sampai = (query as any).sampai || todayStr();
  let isi = '';
  if (kelasId) {
    const rows = await q<Row>(
      `SELECT m.nama, m.nis, SUM(kh.status='HADIR') hadir, SUM(kh.status='TERLAMBAT') terlambat, SUM(kh.status='SAKIT') sakit,
       SUM(kh.status='IZIN') izin, SUM(kh.status='ALPA') alpa, SUM(kh.status='BELUM_ABSEN') belum
       FROM kehadiran kh JOIN sesi_absensi s ON s.id = kh.sesi_id JOIN jadwal j ON j.id = s.jadwal_id JOIN murid m ON m.id = kh.murid_id
       WHERE j.kelas_id = ? AND s.tanggal BETWEEN ? AND ? GROUP BY m.id ORDER BY m.nama`,
      [kelasId, dari, sampai],
    );
    isi = `<table><tr><th>Nama</th><th>H</th><th>T</th><th>S</th><th>I</th><th>A</th><th>Belum</th></tr>` +
      rows.map((r: any) => `<tr><td>${esc(r.nama)}<br><span class="muted">${esc(r.nis)}</span></td><td>${r.hadir}</td><td>${r.terlambat}</td><td>${r.sakit}</td><td>${r.izin}</td><td>${r.alpa}</td><td>${r.belum}</td></tr>`).join('') +
      `</table><p><a class="btn ghost noprint" href="/api/rekap?kelasId=${kelasId}&dari=${dari}&sampai=${sampai}&format=csv">Unduh CSV</a>
      <button class="btn ghost noprint" onclick="window.print()">🖨 Print Rekap Kehadiran</button></p>`;
  }
  const body = `<h1>Rekap</h1><div class="card"><form method="get" action="/rekap"><div class="row">
  <div><label>Kelas</label><select name="kelasId">${kelas.map((k: any) => `<option value="${k.id}" ${k.id === kelasId ? 'selected' : ''}>${esc(k.nama)}</option>`).join('')}</select></div>
  <div><label>Dari</label><input type="date" name="dari" value="${esc(dari)}"></div>
  <div><label>Sampai</label><input type="date" name="sampai" value="${esc(sampai)}"></div></div>
  <div style="margin-top:12px"><button class="btn" style="width:100%">Tampilkan</button></div></form></div>
  <div class="card"><p class="muted">Belum absen ditampilkan terpisah, tidak dijumlahkan ke Alpa.</p>${isi}</div>`;
  return new Response(layout('Rekap', u, body), { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
});

app.get('/kartu', async ({ user, query }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN' && u.peran !== 'GURU') return new Response('Hanya admin atau guru', { status: 403 });
  const kelas = await q<Row>('SELECT * FROM kelas ORDER BY nama');
  const kelasId = Number((query as any).kelasId || kelas[0]?.id || 0);
  let isi = '';
  if (kelasId) {
    const rows = await q<Row>(
      `SELECT m.*, k.status AS kartu_status FROM murid m LEFT JOIN kartu_qr k ON k.murid_id = m.id AND k.status = 'AKTIF' WHERE m.kelas_id = ? ORDER BY m.nama`,
      [kelasId],
    );
    isi = `<table><tr><th>Murid</th><th>Kartu</th><th>Aksi</th></tr>` + rows.map((r: any) => `<tr><td>${esc(r.nama)}<br><span class="muted">${esc(r.nis)}</span></td>
    <td>${r.kartu_status ? '<span class="pill ok">AKTIF</span>' : '<span class="pill">Belum diterbitkan</span>'}</td>
    <td><form method="post" action="/kartu/terbitkan" style="display:inline"><input type="hidden" name="muridId" value="${r.id}"><button class="btn ghost" style="min-height:36px;padding:6px 12px">Terbitkan</button></form>
    <form method="post" action="/kartu/cabut" style="display:inline"><input type="hidden" name="muridId" value="${r.id}"><button class="btn danger" style="min-height:36px;padding:6px 12px">Cabut</button></form></td></tr>`).join('') +
    `</table><p><a class="btn" href="/kartu/cetak?kelasId=${kelasId}">Cetak Kartu Kelas Ini (PDF)</a></p>`;
  }
  const body = `<h1>Kartu QR</h1><div class="card"><form method="get" action="/kartu"><label>Kelas</label>
  <select name="kelasId" onchange="this.form.submit()">${kelas.map((k: any) => `<option value="${k.id}" ${k.id === kelasId ? 'selected' : ''}>${esc(k.nama)}</option>`).join('')}</select></form></div>
  <div class="card">${isi}</div>`;
  return new Response(layout('Kartu QR', u, body), { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
});

async function terbitkanKartu(u: User, muridId: number) {
  const token = newQrToken();
  await q("UPDATE kartu_qr SET status = 'DICABUT', dicabut_pada = NOW() WHERE murid_id = ? AND status = 'AKTIF'", [muridId]);
  await q('INSERT INTO kartu_qr (murid_id, token_hash, status, diterbitkan_oleh) VALUES (?, ?, ?, ?)', [muridId, tokenHash(token), 'AKTIF', u.id]);
  await logAktivitas(u.id, 'terbitkan_kartu', 'murid', muridId);
  return token;
}

function kartuHtml(namaSekolah: string, murid: Row, kelasNama: string, qr: string): string {
  return `<div class="kartu"><b>${esc(namaSekolah)}</b><br><b>${esc(murid.nama)}</b><br>NIS ${esc(murid.nis)} · Kelas ${esc(kelasNama)}<br><img src="${qr}" alt="QR ${esc(murid.nama)}"></div>`;
}

app.post('/kartu/terbitkan', async ({ user, body }) => {
  const u = needLogin(user);
  const muridId = Number((body as any).muridId);
  const murid = await q1<Row>('SELECT m.*, k.nama AS kelas_nama FROM murid m JOIN kelas k ON k.id = m.kelas_id WHERE m.id = ?', [muridId]);
  if (!murid) return new Response('Murid tidak ditemukan', { status: 404 });
  const token = await terbitkanKartu(u, muridId);
  const qr = await qrDataUrl(token);
  const namaSekolah = await getSetting('nama_sekolah', 'SMPN 1 Punggur');
  const bodyHtml = `<h1 class="noprint">Kartu diterbitkan — cetak sekarang</h1>
  <p class="muted noprint">Token mentah hanya ditampilkan sekali di halaman ini. Cetak atau simpan sebagai PDF sekarang; bila halaman ini ditutup, kartu harus diterbitkan ulang.</p>
  ${kartuHtml(namaSekolah, murid, murid.kelas_nama, qr)}
  <p class="noprint"><button class="btn" onclick="window.print()">Cetak kartu ini</button> <a class="btn ghost" href="/kartu">Kembali ke Kartu QR</a></p>`;
  return new Response(layout('Kartu diterbitkan', u, bodyHtml), { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
});

app.post('/kartu/cetak-kelas', async ({ user, body }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN' && u.peran !== 'GURU') return new Response('Hanya admin atau guru', { status: 403 });
  const kelasId = Number((body as any).kelasId);
  const kelas = await q1<Row>('SELECT * FROM kelas WHERE id = ?', [kelasId]);
  const murid = await q<Row>('SELECT * FROM murid WHERE kelas_id = ? AND aktif = 1 ORDER BY nama', [kelasId]);
  const namaSekolah = await getSetting('nama_sekolah', 'SMPN 1 Punggur');
  const cards: string[] = [];
  for (const m of murid) {
    const token = await terbitkanKartu(u, m.id);
    cards.push(kartuHtml(namaSekolah, m, kelas?.nama || '', await qrDataUrl(token)));
  }
  const bodyHtml = `<h1 class="noprint">Cetak Kartu — ${esc(kelas?.nama || '')} (angkatan baru, token lama dicabut)</h1>
  <p class="muted noprint">Token mentah hanya tampil sekali di halaman ini. Cetak atau simpan sebagai PDF sekarang.</p>
  ${cards.join('')}<p class="noprint"><button class="btn" onclick="window.print()">Cetak semua kartu</button></p>`;
  return new Response(layout('Cetak Kartu', u, bodyHtml), { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
});

app.post('/kartu/cabut', async ({ user, body, set }) => {
  const u = needLogin(user);
  await q("UPDATE kartu_qr SET status = 'DICABUT', dicabut_pada = NOW() WHERE murid_id = ? AND status = 'AKTIF'", [Number((body as any).muridId)]);
  set.headers.location = '/kartu';
  set.status = 302;
  return '';
});

app.get('/kartu/cetak', async ({ user, query }) => {
  const u = needLogin(user);
  const kelasId = Number((query as any).kelasId || 0);
  const kelas = await q1<Row>('SELECT * FROM kelas WHERE id = ?', [kelasId]);
  const murid = await q<Row>(
    `SELECT m.*, k.status AS kartu_status FROM murid m LEFT JOIN kartu_qr k ON k.murid_id = m.id AND k.status = 'AKTIF' WHERE m.kelas_id = ? ORDER BY m.nama`,
    [kelasId],
  );
  const body = `<h1>Cetak Kartu — ${esc(kelas?.nama || '')}</h1>
  <p class="muted">Token mentah hanya tampil sekali saat kartu diterbitkan, jadi cetak ulang kelas berarti menerbitkan angkatan kartu baru dan mencabut token lama kelas itu sekaligus.</p>
  <form method="post" action="/kartu/cetak-kelas"><input type="hidden" name="kelasId" value="${kelasId}">
  <button class="btn">Terbitkan &amp; Cetak Ulang Kartu Kelas Ini</button></form>
  <table><tr><th>Murid</th><th>Kartu</th></tr>${murid.map((m: any) => `<tr><td>${esc(m.nama)}</td><td>${m.kartu_status || 'Belum diterbitkan'}</td></tr>`).join('')}</table>`;
  return new Response(layout('Cetak Kartu', u, body), { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
});

// ---------- Admin: landing + sub-menu ----------
// Tugas admin dipecah jadi sub-menu (perintah Pak Gun 12 Des 2026):
// /admin landing berisi kartu tautan, tiap tugas punya halamannya
// sendiri, dan sub-nav tampil di semua halaman admin supaya pindah
// antar tugas tidak perlu balik ke landing. Sidebar/bottombar cukup
// satu tautan Admin ke landing.

const ADMIN_SUBMENU = [
  { kunci: 'sinkronisasi', label: 'Sinkronisasi', href: '/admin/sinkronisasi', keterangan: 'Tarik data master (kelas, guru, murid, ortu) dari GezyLogin.' },
  { kunci: 'tautan-sso', label: 'Tautan SSO', href: '/admin/tautan-sso', keterangan: 'Tautkan login GezyLogin yang belum dikenal ke pengguna lokal.' },
  { kunci: 'jadwal-pelajaran', label: 'Jadwal Pelajaran', href: '/admin/jadwal-pelajaran', keterangan: 'Tambah jadwal manual, impor CSV jadwal, dan daftar jadwal.' },
  { kunci: 'jadwal-piket', label: 'Jadwal Piket', href: '/admin/jadwal-piket', keterangan: 'Atur guru piket per hari, manual atau impor CSV.' },
  { kunci: 'pengguna', label: 'Pengguna', href: '/admin/pengguna', keterangan: 'Tambah pengguna, daftar pengguna, dan impor murid CSV.' },
  { kunci: 'kelas', label: 'Kelas', href: '/admin/kelas', keterangan: 'Tambah kelas dan daftar kelas beserta wali kelasnya.' },
  { kunci: 'pengaturan', label: 'Pengaturan', href: '/admin/pengaturan', keterangan: 'Batas terlambat dan pengaturan aplikasi.' },
] as const;

function adminSubnav(aktif: string): string {
  return `<nav class="subnav" aria-label="Sub-menu Admin">${ADMIN_SUBMENU.map(
    (m) => `<a href="${m.href}"${m.kunci === aktif ? ' class="on" aria-current="page"' : ''}>${m.label}</a>`,
  ).join('')}</nav>`;
}

function adminHalaman(title: string, u: User, aktif: string, isi: string): Response {
  const body = `<h1>${esc(title)}</h1>${adminSubnav(aktif)}${isi}`;
  return new Response(layout(title, u, body), {
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });
}

function kartuPesan(pesan: string, galat: string): string {
  return `${pesan ? `<div class="card"><p style="color:var(--ok)">${esc(pesan)}</p></div>` : ''}${galat ? `<div class="card"><p style="color:var(--bad)">${esc(galat)}</p></div>` : ''}`;
}

function laporanImporHtml(judul: string, laporan: LaporanImpor): string {
  const barisGagal = laporan.errors.length
    ? `<h2 style="margin-top:14px">Baris Gagal (${laporan.errors.length})</h2>
      <div class="tabel-gulir"><table><tr><th>Baris</th><th>Isi</th><th>Alasan</th></tr>
      ${laporan.errors.map((e) => `<tr><td>${e.baris || '—'}</td><td>${esc(e.isi)}</td><td>${esc(e.alasan)}</td></tr>`).join('')}
      </table></div>`
    : '<p class="muted">Tidak ada baris gagal.</p>';
  const catatan = laporan.catatan.length
    ? `<h2 style="margin-top:14px">Catatan</h2><ul class="muted">${laporan.catatan.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>`
    : '';
  return `<div class="card"><h2>${esc(judul)}</h2>
  <table><tr><th>Dibuat</th><th>Diperbarui</th><th>Dilewati</th><th>Gagal</th><th>Dihapus (ganti total)</th><th>Dipertahankan</th></tr>
  <tr><td>${laporan.dibuat}</td><td>${laporan.diperbarui}</td><td>${laporan.dilewati}</td><td>${laporan.gagal}</td><td>${laporan.dihapus}</td><td>${laporan.dipertahankan}</td></tr></table>
  ${barisGagal}${catatan}</div>`;
}

app.get('/admin', async ({ user }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return new Response('Hanya admin', { status: 403 });
  const hitung = await q1<Row>(
    `SELECT
       (SELECT COUNT(*) FROM kelas) AS kelas,
       (SELECT COUNT(*) FROM jadwal) AS jadwal,
       (SELECT COUNT(*) FROM jadwal_piket) AS piket,
       (SELECT COUNT(*) FROM users WHERE peran = 'GURU' AND aktif = 1) AS guru,
       (SELECT COUNT(*) FROM murid WHERE aktif = 1) AS murid,
       (SELECT COUNT(*) FROM sso_tautan_pending WHERE status = 'PENDING') AS pending`,
  );
  const ringkasan: Record<string, string> = {
    'jadwal-pelajaran': `${hitung?.jadwal ?? 0} jadwal tersimpan`,
    'jadwal-piket': `${hitung?.piket ?? 0} guru piket terjadwal`,
    pengguna: `${hitung?.guru ?? 0} guru aktif · ${hitung?.murid ?? 0} murid aktif`,
    kelas: `${hitung?.kelas ?? 0} kelas`,
    'tautan-sso': Number(hitung?.pending ?? 0) > 0
      ? `${hitung?.pending} login menunggu ditautkan`
      : 'Tidak ada antrean tautan',
  };
  const body = `<h1>Admin</h1>${adminSubnav('')}
  <div class="kisi-admin">${ADMIN_SUBMENU.map(
    (m) => `<div class="card"><h2>${m.label}</h2><p class="muted">${m.keterangan}</p>
    ${ringkasan[m.kunci] ? `<p><span class="pill">${esc(ringkasan[m.kunci])}</span></p>` : ''}
    <a class="btn" href="${m.href}">Buka ${m.label}</a></div>`,
  ).join('')}</div>`;
  return new Response(layout('Admin', u, body), {
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });
});

// ---------- Admin: Jadwal Pelajaran ----------

async function halamanJadwalPelajaran(
  u: User,
  opts: { pesan?: string; galat?: string; laporan?: LaporanImpor } = {},
): Promise<Response> {
  const kelas = await q<Row>('SELECT * FROM kelas ORDER BY nama');
  const guru = await q<Row>(
    "SELECT id, username, nama FROM users WHERE peran = 'GURU' AND aktif = 1 ORDER BY nama",
  );
  const jadwal = await q<Row>(
    `SELECT j.*, k.nama AS kelas_nama, u.nama AS guru_nama
     FROM jadwal j JOIN kelas k ON k.id = j.kelas_id JOIN users u ON u.id = j.guru_id
     ORDER BY j.hari, j.jam_mulai, k.nama, j.mapel`,
  );
  const isi = `${kartuPesan(opts.pesan ?? '', opts.galat ?? '')}
  ${opts.laporan ? laporanImporHtml('Laporan Impor Jadwal Pelajaran', opts.laporan) : ''}
  <div class="card"><h2>Impor jadwal pelajaran (CSV)</h2>
  <p class="muted">Format per baris: <b>kelas,guru,mapel,hari,jam_mulai,jam_selesai</b>. Baris header boleh ada.
  Pemisah koma, titik koma, atau tab. Kelas boleh <b>7.1</b>, <b>7-1</b>, atau <b>VII-1</b>; guru tulis <b>NIP</b>
  (nama persis hanya bila unik); hari nama Senin..Minggu atau angka 1..7; jam <b>07:00</b> atau <b>07.00</b>.
  Kelas dan guru harus sudah ada (dari Sinkronisasi) — impor tidak membuat kelas/guru baru.
  Jadwal yang sama persis dilewati, jam selesai yang beda diperbarui, bentrok kelas/guru dilaporkan sebagai baris gagal.</p>
  <p class="muted">Contoh:<br><code>kelas,guru,mapel,hari,jam_mulai,jam_selesai<br>
  7.1,196805121994121001,Matematika,Senin,07:00,08:20<br>
  VII-2,196805121994121001,Matematika,Selasa,07.00,08.20</code></p>
  <p><a class="btn ghost" href="/admin/jadwal-pelajaran/template.csv">Unduh template CSV</a></p>
  <form method="post" action="/admin/impor-jadwal"
    onsubmit="if(this.ganti_total.checked) return confirm('Hapus jadwal lama dulu? Jadwal yang sudah punya sesi absensi dipertahankan, sisanya dihapus lalu diganti isi CSV ini.')">
  <label>Tempel CSV jadwal di sini</label>
  <textarea name="csv" rows="8" placeholder="kelas,guru,mapel,hari,jam_mulai,jam_selesai&#10;7.1,196805121994121001,Matematika,Senin,07:00,08:20"></textarea>
  <label class="check"><input type="checkbox" name="ganti_total" value="1">
  <span><b>Hapus jadwal lama dulu</b> (ganti total, mis. pergantian semester). Jadwal yang sudah punya sesi absensi tidak dihapus.</span></label>
  <button class="btn">Impor Jadwal</button></form></div>
  <div class="card"><h2>Tambah jadwal manual</h2><form method="post" action="/admin/jadwal"><div class="row">
  <select name="kelas_id">${kelas.map((k: any) => `<option value="${k.id}">${esc(k.nama)}</option>`).join('')}</select>
  <select name="guru_id">${guru.map((g: any) => `<option value="${g.id}">${esc(g.nama)} (${esc(g.username)})</option>`).join('')}</select>
  <input name="mapel" placeholder="Mapel" required>
  <select name="hari">${[1, 2, 3, 4, 5, 6, 7].map((h) => `<option value="${h}">${namaHari(h)}</option>`).join('')}</select>
  <input name="jam_mulai" type="time" value="07:00" required><input name="jam_selesai" type="time" value="08:20" required></div>
  <button class="btn" style="margin-top:10px">Tambah jadwal</button></form></div>
  <div class="card"><h2>Daftar jadwal (${jadwal.length})</h2>
  ${jadwal.length
    ? `<div class="tabel-gulir"><table><tr><th>Kelas</th><th>Mapel</th><th>Guru</th><th>Hari</th><th>Jam</th></tr>
      ${jadwal.map((j: any) => `<tr><td>${esc(j.kelas_nama)}</td><td>${esc(j.mapel)}</td><td>${esc(j.guru_nama)}</td><td>${esc(namaHari(Number(j.hari)))}</td><td>${esc(String(j.jam_mulai).slice(0, 5))}–${esc(String(j.jam_selesai).slice(0, 5))}</td></tr>`).join('')}
      </table></div>`
    : '<p class="muted">Belum ada jadwal pelajaran. Impor CSV di atas atau tambah manual.</p>'}
  </div>`;
  return adminHalaman('Jadwal Pelajaran', u, 'jadwal-pelajaran', isi);
}

app.get('/admin/jadwal-pelajaran', async ({ user, query }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return new Response('Hanya admin', { status: 403 });
  return halamanJadwalPelajaran(u, {
    pesan: String((query as any).pesan || ''),
    galat: String((query as any).galat || ''),
  });
});

app.get('/admin/jadwal-pelajaran/template.csv', async ({ user }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return new Response('Hanya admin', { status: 403 });
  return new Response(TEMPLATE_JADWAL_CSV, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="template-jadwal-pelajaran.csv"',
    },
  });
});

app.post('/admin/impor-jadwal', async ({ user, body }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return new Response('Hanya admin', { status: 403 });
  const laporan = await imporJadwal(String((body as any).csv || ''), {
    gantiTotal: String((body as any).ganti_total || '') === '1',
    userId: u.id,
  });
  return halamanJadwalPelajaran(u, { laporan });
});

// ---------- Admin: Jadwal Piket ----------

async function halamanJadwalPiket(
  u: User,
  opts: { pesan?: string; galat?: string; laporan?: LaporanImpor } = {},
): Promise<Response> {
  const guru = await q<Row>(
    "SELECT id, username, nama FROM users WHERE peran = 'GURU' AND aktif = 1 ORDER BY nama",
  );
  const piket = await q<Row>(
    'SELECT jp.*, u.nama AS guru_nama, u.username AS guru_username FROM jadwal_piket jp JOIN users u ON u.id = jp.guru_id ORDER BY jp.hari ASC, u.nama ASC',
  );
  const isi = `${kartuPesan(opts.pesan ?? '', opts.galat ?? '')}
  ${opts.laporan ? laporanImporHtml('Laporan Impor Jadwal Piket', opts.laporan) : ''}
  <div class="card"><h2>Impor jadwal piket (CSV)</h2>
  <p class="muted">Format per baris: <b>hari,guru</b>. Baris header boleh ada. Pemisah koma, titik koma, atau tab.
  Hari nama Senin..Sabtu atau angka 1..6; guru tulis <b>NIP</b> (nama persis hanya bila unik).
  Satu guru hanya satu hari piket per minggu, maksimal 20 guru per hari. Yang sudah ada persis dilewati.</p>
  <p class="muted">Contoh:<br><code>hari,guru<br>Senin,196805121994121001<br>Senin,197203152005011002<br>Selasa,198001012006041003</code></p>
  <p><a class="btn ghost" href="/admin/jadwal-piket/template.csv">Unduh template CSV</a></p>
  <form method="post" action="/admin/impor-piket"
    onsubmit="if(this.ganti_total.checked) return confirm('Hapus semua jadwal piket lama dulu, lalu ganti dengan isi CSV ini?')">
  <label>Tempel CSV piket di sini</label>
  <textarea name="csv" rows="8" placeholder="hari,guru&#10;Senin,196805121994121001"></textarea>
  <label class="check"><input type="checkbox" name="ganti_total" value="1">
  <span><b>Hapus jadwal piket lama dulu</b> (ganti total, mis. pergantian semester).</span></label>
  <button class="btn">Impor Jadwal Piket</button></form></div>
  <div class="card"><h2>Tambah jadwal piket manual</h2>
  <p class="muted">Piket diatur per hari (Senin–Sabtu). Satu hari boleh diisi banyak guru piket; satu guru hanya satu hari piket per minggu.</p>
  <form method="post" action="/admin/piket"><div class="row">
  <select name="hari" required>${[1, 2, 3, 4, 5, 6].map((h) => `<option value="${h}" ${h === hariIni() ? 'selected' : ''}>${namaHari(h)}</option>`).join('')}</select>
  <select name="guru_id">${guru.map((g: any) => `<option value="${g.id}">${esc(g.nama)} (${esc(g.username)})</option>`).join('')}</select></div>
  <button class="btn" style="margin-top:10px">Simpan jadwal piket</button></form></div>
  <div class="card"><h2>Jadwal piket (${piket.length})</h2>
  ${piket.length
    ? `<div class="tabel-gulir"><table><tr><th>Hari</th><th>Guru piket</th><th>NIP</th></tr>
      ${piket.map((p: any) => `<tr><td>${esc(namaHari(Number(p.hari)))}</td><td>${esc(p.guru_nama)}</td><td>${esc(p.guru_username)}</td></tr>`).join('')}
      </table></div>`
    : '<p class="muted">Belum ada jadwal piket. Impor CSV di atas atau tambah manual.</p>'}
  </div>`;
  return adminHalaman('Jadwal Piket', u, 'jadwal-piket', isi);
}

app.get('/admin/jadwal-piket', async ({ user, query }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return new Response('Hanya admin', { status: 403 });
  return halamanJadwalPiket(u, {
    pesan: String((query as any).pesan || ''),
    galat: String((query as any).galat || ''),
  });
});

app.get('/admin/jadwal-piket/template.csv', async ({ user }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return new Response('Hanya admin', { status: 403 });
  return new Response(TEMPLATE_PIKET_CSV, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="template-jadwal-piket.csv"',
    },
  });
});

app.post('/admin/impor-piket', async ({ user, body }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return new Response('Hanya admin', { status: 403 });
  const laporan = await imporPiket(String((body as any).csv || ''), {
    gantiTotal: String((body as any).ganti_total || '') === '1',
    userId: u.id,
  });
  return halamanJadwalPiket(u, { laporan });
});

// ---------- Admin: Pengguna ----------

app.get('/admin/pengguna', async ({ user, query }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return new Response('Hanya admin', { status: 403 });
  const users = await q<Row>('SELECT id, username, nama, peran, aktif FROM users ORDER BY peran, nama');
  const perPeran = ['ADMIN', 'GURU', 'MURID', 'ORTU']
    .map((p) => `${p} ${users.filter((x: any) => x.peran === p).length}`)
    .join(' · ');
  const isi = `${kartuPesan(String((query as any).pesan || ''), String((query as any).galat || ''))}
  <div class="card"><h2>Tambah pengguna</h2><form method="post" action="/admin/pengguna"><div class="row">
  <input name="username" placeholder="Username" required><input name="nama" placeholder="Nama" required>
  <select name="peran"><option>ADMIN</option><option>GURU</option><option>MURID</option><option>ORTU</option></select>
  <input name="password" placeholder="Kata sandi awal" required></div><button class="btn" style="margin-top:10px">Tambah pengguna</button></form>
  <p class="muted">Akun guru/murid/ortu sebaiknya datang dari Sinkronisasi GezyLogin. Akun murid/ortu juga bisa diterbitkan massal dari impor murid (username murid = NIS).</p></div>
  <div class="card"><h2>Impor murid (CSV)</h2><form method="post" action="/admin/import"><label>Format per baris: nis,nama,kelas[,L/P]</label>
  <textarea name="csv" rows="6" placeholder="133843832,ALIF NUR HIDAYAT,VII-6,L"></textarea>
  <button class="btn" style="margin-top:10px">Impor</button></form></div>
  <div class="card"><h2>Pengguna (${users.length})</h2><p class="muted">${esc(perPeran)}</p>
  <div class="tabel-gulir"><table>${users.map((x: any) => `<tr><td>${esc(x.nama)}<br><span class="muted">${esc(x.username)} · ${esc(x.peran)}</span></td><td>${x.aktif ? 'Aktif' : 'Nonaktif'}</td></tr>`).join('')}</table></div></div>`;
  return adminHalaman('Pengguna', u, 'pengguna', isi);
});

// ---------- Admin: Kelas ----------

app.get('/admin/kelas', async ({ user, query }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return new Response('Hanya admin', { status: 403 });
  const kelas = await q<Row>(
    `SELECT k.*, u.nama AS wali_nama,
       (SELECT COUNT(*) FROM murid m WHERE m.kelas_id = k.id AND m.aktif = 1) AS jumlah_murid
     FROM kelas k LEFT JOIN users u ON u.id = k.wali_kelas_id
     ORDER BY k.nama`,
  );
  const isi = `${kartuPesan(String((query as any).pesan || ''), String((query as any).galat || ''))}
  <div class="card"><h2>Tambah kelas</h2>
  <p class="muted">Kelas sebaiknya datang dari Sinkronisasi GezyLogin; tambah manual hanya untuk kelas lokal khusus.</p>
  <form method="post" action="/admin/kelas"><div class="row"><input name="nama" placeholder="Nama kelas, mis. VII-6" required><input name="tahun_ajaran" value="2026/2027"></div><button class="btn" style="margin-top:10px">Tambah kelas</button></form></div>
  <div class="card"><h2>Daftar kelas (${kelas.length})</h2>
  ${kelas.length
    ? `<div class="tabel-gulir"><table><tr><th>Kelas</th><th>Tahun ajaran</th><th>Semester</th><th>Wali kelas</th><th>Murid aktif</th></tr>
      ${kelas.map((k: any) => `<tr><td>${esc(k.nama)}</td><td>${esc(k.tahun_ajaran ?? '—')}</td><td>${esc(k.semester ?? '—')}</td><td>${esc(k.wali_nama ?? '—')}</td><td>${k.jumlah_murid}</td></tr>`).join('')}
      </table></div>`
    : '<p class="muted">Belum ada kelas. Jalankan Sinkronisasi dulu.</p>'}
  </div>`;
  return adminHalaman('Kelas', u, 'kelas', isi);
});

// ---------- Admin: Pengaturan ----------

app.get('/admin/pengaturan', async ({ user, query }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return new Response('Hanya admin', { status: 403 });
  const batas = await getSetting('batas_terlambat_menit', '10');
  const isi = `${kartuPesan(String((query as any).pesan || ''), String((query as any).galat || ''))}
  <div class="card"><h2>Pengaturan</h2><form method="post" action="/admin/pengaturan">
  <label>Batas terlambat (menit sesudah jam mulai jadwal)</label>
  <input name="batas_terlambat_menit" type="number" min="0" value="${esc(batas)}">
  <button class="btn" style="margin-top:10px">Simpan</button></form></div>`;
  return adminHalaman('Pengaturan', u, 'pengaturan', isi);
});


// ---------- Admin: Sinkronisasi data master GezyLogin ----------
// Satu arah pusat -> GezyPiket. Simulasi tidak menulis data master;
// terapkan berjalan di latar belakang dan laporannya tercatat di
// sync_runs. Halaman ini memuat ulang sendiri selama run berjalan.

const LABEL_GRUP: Record<string, string> = {
  periode: 'Periode', kelas: 'Kelas', guru: 'Guru/Staf',
  murid: 'Murid', ortu: 'Orang Tua', relasi: 'Relasi Ortu-Murid',
};

function tabelHitungan(counts: any): string {
  if (!counts) return '';
  const baris = SYNC_GROUPS.map((g) => {
    const c = counts[g] ?? { dibuat: 0, diperbarui: 0, dilewati: 0, gagal: 0 };
    return `<tr><td>${LABEL_GRUP[g]}</td><td>${c.dibuat}</td><td>${c.diperbarui}</td><td>${c.dilewati}</td><td>${c.gagal}</td></tr>`;
  }).join('');
  return `<table><tr><th>Kelompok</th><th>Dibuat</th><th>Diperbarui</th><th>Dilewati</th><th>Gagal</th></tr>${baris}</table>`;
}

app.get('/admin/sinkronisasi', async ({ user, query }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return new Response('Hanya admin', { status: 403 });
  await failStaleRuns();
  const cfg = directoryConfig();
  const configured = syncConfigured();
  const running = await getRunningRun();
  const runs = await listSyncRuns(10);
  const terakhir = runs[0] ?? null;
  const pesan = String((query as any).pesan || '');
  const galat = String((query as any).galat || '');

  const statusKonfig = configured
    ? `<p><span class="pill ok">Terkonfigurasi</span> <span class="muted">Directory: ${esc(cfg.baseUrl)} · klien <b>${esc(cfg.clientId)}</b> · secret terisi di .env (tidak ditampilkan).</span></p>`
    : `<p><span class="pill warn">Belum dikonfigurasi</span></p>
      <p class="muted">Sinkronisasi butuh client secret Directory. Urutannya:</p>
      <ol class="muted">
      <li>Deploy GezyPiket 1.2.0 dulu (kode ini) — jangan dibalik, klien confidential wajib secret juga saat login SSO.</li>
      <li>Panel Admin GezyLogin → Klien Aplikasi → <b>GezyPiket</b>: jadikan klien <b>confidential</b>, lalu buat <b>client_secret</b>.</li>
      <li>Salin secret itu ke <code>.env</code> GezyPiket sebagai <code>GEZYLOGIN_CLIENT_SECRET=…</code></li>
      <li>Restart layanan <code>muse-piket</code>, lalu kembali ke halaman ini.</li>
      </ol>`;

  const tombol = configured && !running
    ? `<div class="row">
      <form method="post" action="/admin/sinkronisasi/simulasi"><button class="btn ghost" style="width:100%">Simulasi (tidak menulis)</button></form>
      <form method="post" action="/admin/sinkronisasi/terapkan" onsubmit="return confirm('Sinkronkan data master dari GezyLogin sekarang? Data master lokal akan ditimpa pusat; jadwal, kartu QR, dan kehadiran tidak disentuh.')"><button class="btn" style="width:100%">Sinkronkan Sekarang</button></form>
      </div>
      <p class="muted">Jalankan Simulasi dulu dan periksa laporannya. Sinkronisasi berjalan di latar belakang; halaman ini memuat ulang sendiri sampai selesai.</p>`
    : running
      ? `<p><span class="pill warn">Berjalan</span> <span class="muted">Sinkronisasi ${esc(running.mode)} sejak ${esc(String(running.started_at).slice(0, 16))} sedang berjalan di latar belakang. Halaman dimuat ulang otomatis…</span></p>`
      : `<p class="muted">Tombol sinkronisasi aktif sesudah konfigurasi di atas selesai.</p>`;

  const laporanTerakhir = terakhir
    ? `<div class="card"><h2>Run terakhir — ${esc(terakhir.mode)} · ${esc(terakhir.status)}</h2>
      <p class="muted">Mulai ${esc(String(terakhir.started_at).slice(0, 16))}${terakhir.finished_at ? ` · selesai ${esc(String(terakhir.finished_at).slice(0, 16))}` : ''}</p>
      ${tabelHitungan(terakhir.counts)}
      ${Array.isArray(terakhir.errors) && terakhir.errors.length
        ? `<h2 style="margin-top:14px">Baris Gagal (${terakhir.errors.length})</h2><table><tr><th>Kelompok</th><th>Kunci</th><th>Pesan</th></tr>${terakhir.errors.map((e: any) => `<tr><td>${esc(LABEL_GRUP[e.entitas] ?? e.entitas)}</td><td>${esc(e.kunci)}</td><td>${esc(e.pesan)}</td></tr>`).join('')}</table>`
        : '<p class="muted">Tidak ada baris gagal.</p>'}
      ${Array.isArray(terakhir.catatan) && terakhir.catatan.length
        ? `<h2 style="margin-top:14px">Catatan</h2><ul class="muted">${terakhir.catatan.map((c: string) => `<li>${esc(c)}</li>`).join('')}</ul>`
        : ''}
      </div>`
    : '<div class="card"><p class="muted">Belum pernah sinkronisasi.</p></div>';

  const riwayat = runs.length
    ? `<div class="card"><h2>Riwayat</h2><table><tr><th>Mulai</th><th>Mode</th><th>Status</th><th>Selesai</th></tr>${runs.map((r: any) => `<tr><td>${esc(String(r.started_at).slice(0, 16))}</td><td>${esc(r.mode)}</td><td>${esc(r.status)}</td><td>${r.finished_at ? esc(String(r.finished_at).slice(0, 16)) : '—'}</td></tr>`).join('')}</table></div>`
    : '';

  const body = `<h1>Sinkronisasi</h1>${adminSubnav('sinkronisasi')}
  ${pesan ? `<div class="card"><p style="color:var(--ok)">${esc(pesan)}</p></div>` : ''}
  ${galat ? `<div class="card"><p style="color:var(--bad)">${esc(galat)}</p></div>` : ''}
  <div class="card"><h2>Data master GezyLogin → GezyPiket</h2>
  <p class="muted">Satu arah: periode aktif, kelas + wali, guru/staf, murid enrolmen aktif, dan ortu beserta relasinya ditarik dari pusat. Pusat menang untuk data master itu. Yang tidak disentuh: jadwal, jadwal piket, kartu QR, sesi, kehadiran, laporan, dan kata sandi lokal. Murid yang hilang dari pusat dinonaktifkan, tidak dihapus. Admin lokal murni tidak dinonaktifkan.</p>
  ${statusKonfig}
  ${tombol}
  </div>
  ${laporanTerakhir}
  ${riwayat}`;
  const extra = running
    ? '<script>setTimeout(function(){location.reload()},3000)</script>'
    : '';
  return new Response(layout('Sinkronisasi', u, body, extra), { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
});

async function mulaiSinkronisasi(user: User | null, mode: 'simulasi' | 'terapkan', set: any) {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return new Response('Hanya admin', { status: 403 });
  if (!syncConfigured()) {
    set.headers.location = `/admin/sinkronisasi?galat=${encodeURIComponent('Belum dikonfigurasi: isi GEZYLOGIN_CLIENT_SECRET di .env lalu restart layanan.')}`;
    set.status = 302;
    return '';
  }
  const hasil = await startSync({ mode, triggeredBy: { id: u.id, nama: u.nama } });
  const teks = hasil.started
    ? `Sinkronisasi ${mode} dimulai di latar belakang. Laporan muncul di halaman ini begitu selesai.`
    : 'Sinkronisasi lain sedang berjalan; tunggu sampai selesai.';
  set.headers.location = `/admin/sinkronisasi?pesan=${encodeURIComponent(teks)}`;
  set.status = 302;
  return '';
}

app.post('/admin/sinkronisasi/simulasi', async ({ user, set }) => mulaiSinkronisasi(user, 'simulasi', set));
app.post('/admin/sinkronisasi/terapkan', async ({ user, set }) => mulaiSinkronisasi(user, 'terapkan', set));

// ---------- Admin: Tautan SSO ----------
// Antrean login GezyLogin yang belum dikenal. Admin menautkan ke
// pengguna lokal yang SUDAH ADA lewat dropdown nama+username+peran
// (bukan input ID mentah); tidak ada pembuatan akun dari halaman ini.

function rolesPending(row: Row): string[] {
  try {
    const v = typeof row.roles === 'string' ? JSON.parse(row.roles) : row.roles;
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
}

app.get('/admin/tautan-sso', async ({ user, query }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return new Response('Hanya admin', { status: 403 });
  const pending = await q<Row>(
    "SELECT * FROM sso_tautan_pending WHERE status = 'PENDING' ORDER BY terakhir_terlihat DESC",
  );
  const ditolak = await q<Row>(
    "SELECT * FROM sso_tautan_pending WHERE status = 'DITOLAK' ORDER BY terakhir_terlihat DESC",
  );
  const kandidat = await q<Row>(
    'SELECT id, username, nama, peran FROM users WHERE aktif = 1 AND gezylogin_sub IS NULL ORDER BY peran, nama',
  );
  const tertaut = await q<Row>(
    'SELECT username, nama, peran FROM users WHERE gezylogin_sub IS NOT NULL ORDER BY peran, nama',
  );
  const pesan = String((query as any).pesan || '');
  const galat = String((query as any).galat || '');

  const kartuPending = pending.map((row: any) => {
    const roles = rolesPending(row);
    const cocok = kandidat.filter((k: any) => peranCocok(k.peran, roles));
    const opsi = cocok
      .map((k: any) => `<option value="${k.id}">${esc(k.nama)} · ${esc(k.username)} · ${esc(k.peran)}</option>`)
      .join('');
    return `<div class="card"><h2>${esc(row.nama)} <span class="muted">(${esc(row.username)})</span></h2>
    <p class="muted">Peran GezyLogin: ${esc(roles.join(', ') || '—')} · Terakhir terlihat: ${esc(String(row.terakhir_terlihat).slice(0, 16))}</p>
    ${cocok.length
      ? `<form method="post" action="/admin/tautan-sso/tautkan">
      <input type="hidden" name="pendingId" value="${row.id}">
      <label>Tautkan ke pengguna GezyPiket</label>
      <select name="userId" required>${opsi}</select>
      <div class="row" style="margin-top:10px"><button class="btn">Tautkan</button></div></form>`
      : '<p style="color:var(--warn)">Tidak ada pengguna lokal aktif yang belum tertaut dengan peran yang cocok. Buat/betulkan pengguna lokalnya dulu di Admin → Pengguna.</p>'}
    <form method="post" action="/admin/tautan-sso/tolak" style="margin-top:10px">
      <input type="hidden" name="pendingId" value="${row.id}">
      <button class="btn danger">Tolak</button></form></div>`;
  }).join('');

  const barisDitolak = ditolak.map((row: any) => `<tr><td>${esc(row.nama)}<br><span class="muted">${esc(row.username)} · ${esc(rolesPending(row).join(', '))}</span></td>
    <td>${esc(String(row.terakhir_terlihat).slice(0, 16))}</td>
    <td><form method="post" action="/admin/tautan-sso/hapus"><input type="hidden" name="pendingId" value="${row.id}">
    <button class="btn ghost">Hapus (boleh pending lagi)</button></form></td></tr>`).join('');

  const body = `<h1>Tautan SSO</h1>${adminSubnav('tautan-sso')}
  ${pesan ? `<div class="card"><p style="color:var(--ok)">${esc(pesan)}</p></div>` : ''}
  ${galat ? `<div class="card"><p style="color:var(--bad)">${esc(galat)}</p></div>` : ''}
  <p class="muted">Login GezyLogin yang username-nya sama persis dan perannya cocok tertaut otomatis. Yang masuk antrean ini adalah yang belum dikenal — tautkan manual ke pengguna GezyPiket yang sudah ada. Sesudah ditautkan, login SSO berikutnya langsung masuk.</p>
  ${kartuPending || '<div class="card"><p class="muted">Tidak ada antrean tautan SSO.</p></div>'}
  ${ditolak.length ? `<div class="card"><h2>Ditolak</h2><table><tr><th>Akun GezyLogin</th><th>Terakhir terlihat</th><th>Aksi</th></tr>${barisDitolak}</table></div>` : ''}
  <div class="card"><h2>Sudah tertaut (${tertaut.length})</h2>
  ${tertaut.length ? `<table>${tertaut.map((x: any) => `<tr><td>${esc(x.nama)}<br><span class="muted">${esc(x.username)} · ${esc(x.peran)}</span></td></tr>`).join('')}</table>` : '<p class="muted">Belum ada pengguna yang tertaut ke GezyLogin.</p>'}</div>`;
  return new Response(layout('Tautan SSO', u, body), { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
});

function kembaliTautanSso(set: any, kunci: 'pesan' | 'galat', teks: string) {
  set.headers.location = `/admin/tautan-sso?${kunci}=${encodeURIComponent(teks)}`;
  set.status = 302;
  return '';
}

app.post('/admin/tautan-sso/tautkan', async ({ user, body, set }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return new Response('Hanya admin', { status: 403 });
  const pendingId = Number((body as any).pendingId);
  const userId = Number((body as any).userId);
  const pending = await q1<Row>(
    "SELECT * FROM sso_tautan_pending WHERE id = ? AND status = 'PENDING'",
    [pendingId],
  );
  if (!pending) return kembaliTautanSso(set, 'galat', 'Antrean tautan tidak ditemukan atau sudah diproses.');
  const target = await q1<User>('SELECT * FROM users WHERE id = ?', [userId]);
  if (!target || !target.aktif) return kembaliTautanSso(set, 'galat', 'Pengguna GezyPiket tidak ditemukan atau nonaktif.');
  if (target.gezylogin_sub) {
    return kembaliTautanSso(set, 'galat', `${target.nama} (${target.username}) sudah tertaut ke akun GezyLogin lain.`);
  }
  const sudah = await q1<Row>('SELECT id, nama, username FROM users WHERE gezylogin_sub = ?', [pending.gezylogin_sub]);
  if (sudah) {
    return kembaliTautanSso(set, 'galat', `Akun GezyLogin ${pending.username} sudah tertaut ke ${sudah.nama} (${sudah.username}).`);
  }
  if (!peranCocok(target.peran, rolesPending(pending))) {
    return kembaliTautanSso(set, 'galat', `Peran tidak cocok: GezyLogin ${rolesPending(pending).join(', ') || '—'} vs GezyPiket ${target.peran}.`);
  }
  const r: any = await q(
    'UPDATE users SET gezylogin_sub = ? WHERE id = ? AND gezylogin_sub IS NULL',
    [pending.gezylogin_sub, target.id],
  );
  if (!r || Number(r.affectedRows) !== 1) {
    return kembaliTautanSso(set, 'galat', 'Penautan gagal karena data berubah; muat ulang halaman lalu coba lagi.');
  }
  await q('DELETE FROM sso_tautan_pending WHERE id = ?', [pending.id]);
  await logAktivitas(u.id, 'taut_sso_admin', 'users', target.id, null, { username: pending.username });
  return kembaliTautanSso(set, 'pesan', `${pending.nama} (${pending.username}) tertaut ke ${target.nama} (${target.username} · ${target.peran}). Login SSO berikutnya langsung masuk.`);
});

app.post('/admin/tautan-sso/tolak', async ({ user, body, set }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return new Response('Hanya admin', { status: 403 });
  const pending = await q1<Row>('SELECT * FROM sso_tautan_pending WHERE id = ?', [Number((body as any).pendingId)]);
  if (!pending) return kembaliTautanSso(set, 'galat', 'Antrean tautan tidak ditemukan.');
  await q("UPDATE sso_tautan_pending SET status = 'DITOLAK' WHERE id = ?", [pending.id]);
  await logAktivitas(u.id, 'tolak_sso_pending', 'sso_tautan_pending', pending.id, null, { username: pending.username });
  return kembaliTautanSso(set, 'pesan', `Tautan ${pending.nama} (${pending.username}) ditolak. Hapus barisnya di daftar Ditolak bila kelak boleh mengantre lagi.`);
});

app.post('/admin/tautan-sso/hapus', async ({ user, body, set }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return new Response('Hanya admin', { status: 403 });
  const pending = await q1<Row>('SELECT * FROM sso_tautan_pending WHERE id = ?', [Number((body as any).pendingId)]);
  if (!pending) return kembaliTautanSso(set, 'galat', 'Baris tautan tidak ditemukan.');
  await q('DELETE FROM sso_tautan_pending WHERE id = ?', [pending.id]);
  await logAktivitas(u.id, 'hapus_sso_pending', 'sso_tautan_pending', pending.id, null, { username: pending.username });
  return kembaliTautanSso(set, 'pesan', `Baris ${pending.nama} (${pending.username}) dihapus; login SSO berikutnya akan mengantre lagi bila belum tertaut.`);
});

app.post('/admin/kelas', async ({ user, body, set }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return new Response('Hanya admin', { status: 403 });
  await q('INSERT INTO kelas (nama, tahun_ajaran) VALUES (?, ?)', [(body as any).nama, (body as any).tahun_ajaran || '2026/2027']);
  set.headers.location = `/admin/kelas?pesan=${encodeURIComponent(`Kelas ${(body as any).nama} ditambahkan.`)}`;
  set.status = 302;
  return '';
});

app.post('/admin/jadwal', async ({ user, body, set }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return new Response('Hanya admin', { status: 403 });
  const b = body as any;
  await q('INSERT INTO jadwal (kelas_id, guru_id, mapel, hari, jam_mulai, jam_selesai) VALUES (?, ?, ?, ?, ?, ?)', [b.kelas_id, b.guru_id, b.mapel, b.hari, b.jam_mulai, b.jam_selesai]);
  set.headers.location = `/admin/jadwal-pelajaran?pesan=${encodeURIComponent(`Jadwal ${b.mapel} hari ${namaHari(Number(b.hari))} ditambahkan.`)}`;
  set.status = 302;
  return '';
});

app.post('/admin/pengguna', async ({ user, body, set }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return new Response('Hanya admin', { status: 403 });
  const b = body as any;
  await q('INSERT INTO users (username, password_hash, nama, peran, harus_ganti_sandi) VALUES (?, ?, ?, ?, 1)', [b.username, await hashPassword(b.password), b.nama, b.peran]);
  set.headers.location = `/admin/pengguna?pesan=${encodeURIComponent(`Pengguna ${b.nama} (${b.username}) ditambahkan.`)}`;
  set.status = 302;
  return '';
});

app.post('/admin/piket', async ({ user, body, set }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return new Response('Hanya admin', { status: 403 });
  const b = body as any;
  const kembaliPiket = (kunci: 'pesan' | 'galat', teks: string) => {
    set.headers.location = `/admin/jadwal-piket?${kunci}=${encodeURIComponent(teks)}`;
    set.status = 302;
    return '';
  };
  const hari = Number(b.hari);
  if (!Number.isInteger(hari) || hari < 1 || hari > 6) {
    return kembaliPiket('galat', 'Hari piket harus Senin–Sabtu.');
  }
  const guru = await q1<Row>('SELECT id, nama, peran FROM users WHERE id = ?', [b.guru_id]);
  if (!guru || guru.peran !== 'GURU') {
    return kembaliPiket('galat', 'Guru piket tidak ditemukan atau bukan guru.');
  }
  const sudahHari = await q1('SELECT id FROM jadwal_piket WHERE hari = ? AND guru_id = ?', [hari, guru.id]);
  if (sudahHari) {
    return kembaliPiket('galat', `Guru ${guru.nama} sudah terjadwal piket hari ${namaHari(hari)}.`);
  }
  const hariLain = await q1<Row>('SELECT hari FROM jadwal_piket WHERE guru_id = ?', [guru.id]);
  if (hariLain) {
    return kembaliPiket('galat', `Guru ${guru.nama} sudah piket hari ${namaHari(hariLain.hari)} — satu guru hanya satu hari piket per minggu.`);
  }
  try {
    await q('INSERT INTO jadwal_piket (hari, guru_id) VALUES (?, ?)', [hari, guru.id]);
  } catch (e: any) {
    if (e?.errno === 1062) {
      return kembaliPiket('galat', 'Jadwal piket bentrok: guru atau hari itu sudah terdaftar.');
    }
    throw e;
  }
  return kembaliPiket('pesan', `Guru ${guru.nama} terjadwal piket hari ${namaHari(hari)}.`);
});

app.post('/admin/pengaturan', async ({ user, body, set }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return new Response('Hanya admin', { status: 403 });
  await q('INSERT INTO pengaturan (kunci, nilai) VALUES (?, ?) ON DUPLICATE KEY UPDATE nilai = VALUES(nilai)', ['batas_terlambat_menit', String((body as any).batas_terlambat_menit || 10)]);
  set.headers.location = `/admin/pengaturan?pesan=${encodeURIComponent('Pengaturan disimpan.')}`;
  set.status = 302;
  return '';
});

app.post('/admin/import', async ({ user, body, set }) => {
  const u = needLogin(user);
  if (u.peran !== 'ADMIN') return new Response('Hanya admin', { status: 403 });
  const csv = (body as any).csv || '';
  const lines = csv.split(/\r?\n/).filter((l: string) => l.trim());
  for (const line of lines) {
    const [nis, nama, kelasNama, jk] = line.split(',').map((s: string) => (s || '').trim());
    if (!nis || !nama || !kelasNama || nis.toLowerCase() === 'nis') continue;
    let k: any = await q1('SELECT id FROM kelas WHERE nama = ?', [kelasNama]);
    if (!k) {
      const r: any = await q('INSERT INTO kelas (nama) VALUES (?)', [kelasNama]);
      k = { id: Number(r.insertId) };
    }
    await q('INSERT INTO murid (nis, nama, kelas_id, jenis_kelamin) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE nama = VALUES(nama), kelas_id = VALUES(kelas_id)', [nis, nama, k.id, jk === 'P' ? 'P' : 'L']);
  }
  set.headers.location = `/admin/pengguna?pesan=${encodeURIComponent('Impor murid selesai.')}`;
  set.status = 302;
  return '';
});

app.get('/saya', async ({ user }) => {
  const u = needLogin(user);
  if (u.peran !== 'MURID') return new Response('Hanya murid', { status: 403 });
  const murid = await q1<Row>('SELECT m.*, k.nama AS kelas FROM murid m JOIN kelas k ON k.id = m.kelas_id WHERE m.user_id = ?', [u.id]);
  if (!murid) return new Response(layout('Kehadiran Saya', u, '<div class="card"><p>Akun Anda belum terhubung ke data murid. Minta admin menghubungkannya.</p></div>'), { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  const bulan = todayStr().slice(0, 7);
  const rows = await q<Row>(
    `SELECT s.tanggal, j.mapel, kh.status, kh.jam_hadir FROM kehadiran kh JOIN sesi_absensi s ON s.id = kh.sesi_id JOIN jadwal j ON j.id = s.jadwal_id WHERE kh.murid_id = ? AND DATE_FORMAT(s.tanggal, '%Y-%m') = ? ORDER BY s.tanggal DESC`,
    [murid.id, bulan],
  );
  const kartu = await q1<Row>("SELECT status FROM kartu_qr WHERE murid_id = ? ORDER BY id DESC LIMIT 1", [murid.id]);
  const body = `<h1>Kehadiran Saya</h1><div class="card"><p><b>${esc(murid.nama)}</b> · ${esc(murid.nis)} · Kelas ${esc(murid.kelas)}</p>
  <p>Kartu QR: ${kartu ? `<span class="pill ${kartu.status === 'AKTIF' ? 'ok' : 'bad'}">${esc(kartu.status)}</span>` : 'Belum diterbitkan'}</p></div>
  <div class="card"><h2>Bulan ${esc(bulan)}</h2><table>${rows.map((r: any) => `<tr><td>${esc(String(r.tanggal).slice(0, 10))}</td><td>${esc(r.mapel)}</td><td>${esc(r.status)}</td><td>${r.jam_hadir ? esc(String(r.jam_hadir).slice(0, 5)) : '—'}</td></tr>`).join('') || '<tr><td>Belum ada data bulan ini.</td></tr>'}</table></div>`;
  return new Response(layout('Kehadiran Saya', u, body), { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
});

app.get('/anak', async ({ user }) => {
  const u = needLogin(user);
  if (u.peran !== 'ORTU') return new Response('Hanya orang tua', { status: 403 });
  const anak = await q<Row>(
    `SELECT m.*, k.nama AS kelas FROM ortu_murid om JOIN murid m ON m.id = om.murid_id JOIN kelas k ON k.id = m.kelas_id WHERE om.ortu_user_id = ?`,
    [u.id],
  );
  const bulan = todayStr().slice(0, 7);
  let isi = '';
  for (const a of anak) {
    const rows = await q<Row>(
      `SELECT s.tanggal, j.mapel, kh.status FROM kehadiran kh JOIN sesi_absensi s ON s.id = kh.sesi_id JOIN jadwal j ON j.id = s.jadwal_id WHERE kh.murid_id = ? AND DATE_FORMAT(s.tanggal, '%Y-%m') = ? ORDER BY s.tanggal DESC`,
      [a.id, bulan],
    );
    isi += `<div class="card"><h2>${esc(a.nama)} · ${esc(a.kelas)}</h2><table>${rows.map((r: any) => `<tr><td>${esc(String(r.tanggal).slice(0, 10))}</td><td>${esc(r.mapel)}</td><td>${esc(r.status)}</td></tr>`).join('') || '<tr><td>Belum ada data bulan ini.</td></tr>'}</table></div>`;
  }
  return new Response(layout('Anak Saya', u, `<h1>Anak Saya</h1>${isi || '<div class="card"><p>Belum ada anak yang terhubung dengan akun ini.</p></div>'}`), { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
});

if (import.meta.main) {
  app.listen(PORT, () => console.log(`GezyPiket jalan di http://127.0.0.1:${PORT}`));
}
export { app };
