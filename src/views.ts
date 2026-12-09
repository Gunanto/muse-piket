import { esc, type Row } from './db';

export const CSS = `
:root{--bg:#0b0f1a;--card:#161c2e;--card2:#1d2540;--text:#f1f3f9;--muted:#9aa3b8;--line:#2a3352;--accent:#7c5cff;--accent2:#9d8cff;--ok:#22c55e;--warn:#f59e0b;--bad:#ef4444;--input:#0f1526}
[data-theme="light"]{--bg:#f4f6fb;--card:#ffffff;--card2:#eef1f8;--text:#171c2b;--muted:#5b6478;--line:#dbe1ee;--accent:#6a4dff;--accent2:#7c5cff;--ok:#16a34a;--warn:#b45309;--bad:#dc2626;--input:#ffffff}
*{box-sizing:border-box}body{margin:0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:var(--bg);color:var(--text);min-height:100vh}
a{color:var(--accent2)}button,input,select,textarea{font:inherit;color:var(--text)}
.topbar{position:sticky;top:0;z-index:10;display:flex;gap:12px;align-items:center;padding:12px 16px;background:var(--card);border-bottom:1px solid var(--line)}
.topbar b{font-size:18px}.topbar .sp{flex:1}.topbar .user{color:var(--muted);font-size:14px}
.wrap{max-width:960px;margin:0 auto;padding:16px}.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:16px;margin-bottom:14px}
h1{font-size:22px;margin:4px 0 12px}h2{font-size:17px;margin:0 0 10px}.muted{color:var(--muted);font-size:14px}
.row{display:flex;gap:10px;flex-wrap:wrap;align-items:center}.row>*{flex:1;min-width:140px}
input,select,textarea{background:var(--input);border:1px solid var(--line);border-radius:10px;padding:10px 12px;width:100%}
label{display:block;font-size:13px;color:var(--muted);margin:10px 0 4px}
.btn{display:inline-block;background:var(--accent);color:#fff;border:0;border-radius:10px;padding:11px 18px;cursor:pointer;text-decoration:none;text-align:center;min-height:44px}
.btn.ghost{background:var(--card2);color:var(--text);border:1px solid var(--line)}
.btn.danger{background:var(--bad)}.btn.ok{background:var(--ok)}
.tabs{display:flex;gap:8px;margin-bottom:14px;flex-wrap:wrap}
.tab{padding:9px 16px;border-radius:999px;background:var(--card2);color:var(--text);text-decoration:none;border:1px solid var(--line)}
.tab.on{background:var(--accent);color:#fff;border-color:var(--accent)}
table{width:100%;border-collapse:collapse}td,th{padding:9px 6px;border-bottom:1px solid var(--line);text-align:left;font-size:15px}
th{color:var(--muted);font-size:13px}
.pill{display:inline-block;padding:3px 10px;border-radius:999px;font-size:13px;background:var(--card2);border:1px solid var(--line)}
.pill.ok{background:var(--ok);color:#fff;border-color:var(--ok)}.pill.warn{background:var(--warn);color:#fff;border-color:var(--warn)}
.pill.bad{background:var(--bad);color:#fff;border-color:var(--bad)}
.big{font-size:44px;font-weight:800;text-align:center;margin:8px 0}
.scanbox{border:3px solid var(--accent);border-radius:16px;overflow:hidden;background:#000;min-height:280px}
.scanbox video{width:100%;display:block}
.flash-ok{background:var(--ok)!important}.flash-warn{background:var(--warn)!important}.flash-bad{background:var(--bad)!important}
#flash{border-radius:14px;padding:18px;text-align:center;font-size:20px;font-weight:700;margin:12px 0;display:none}
.kartu{border:1px solid var(--line);border-radius:10px;padding:10px;width:85mm;min-height:55mm;background:#fff;color:#111;display:inline-block;margin:6px;vertical-align:top}
.kartu img{width:80px;height:80px}.kartu b{font-size:15px}
@media(max-width:640px){.wrap{padding:10px}td,th{font-size:14px}.topbar .user{display:none}}
@media print{.topbar,.tabs,.noprint{display:none!important}body{background:#fff;color:#000}.card{border:1px solid #999;break-inside:avoid}}
`;

export function layout(title: string, user: Row | null, body: string, extra = ''): string {
  const nav = user
    ? `<div class="tabs">
      <a class="tab" href="/">Beranda</a>
      ${user.peran === 'GURU' || user.peran === 'ADMIN' ? '<a class="tab" href="/scan">Scan</a><a class="tab" href="/absensi">Absensi Siswa</a><a class="tab" href="/rekap">Rekap</a><a class="tab" href="/kartu">Kartu QR</a>' : ''}
      ${user.peran === 'ADMIN' ? '<a class="tab" href="/admin">Admin</a>' : ''}
      ${user.peran === 'MURID' ? '<a class="tab" href="/saya">Kehadiran Saya</a>' : ''}
      ${user.peran === 'ORTU' ? '<a class="tab" href="/anak">Anak Saya</a>' : ''}
      </div>`
    : '';
  return `<!DOCTYPE html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} — muse-piket</title><link rel="manifest" href="/public/manifest.json"><style>${CSS}</style></head>
<body><div class="topbar"><b>muse-piket</b><span class="sp"></span>
${user ? `<span class="user">${esc(user.nama)} · ${esc(user.peran)}</span>` : ''}
<button class="btn ghost noprint" style="padding:7px 12px;min-height:36px" onclick="toggleTema()">🌙/☀️</button>
${user ? '<a class="btn ghost noprint" style="padding:7px 12px;min-height:36px" href="/logout">Keluar</a>' : ''}</div>
<div class="wrap">${nav}${body}</div>
<script>
function temaAwal(){try{return localStorage.getItem('mp-tema')||(matchMedia('(prefers-color-scheme: light)').matches?'light':'gelap')}catch(e){return 'gelap'}}
document.documentElement.setAttribute('data-theme',temaAwal()==='light'?'light':'dark');
function toggleTema(){var t=document.documentElement.getAttribute('data-theme')==='light'?'gelap':'light';document.documentElement.setAttribute('data-theme',t==='light'?'light':'dark');try{localStorage.setItem('mp-tema',t)}catch(e){}}
</script>${extra}</body></html>`;
}

export function loginPage(pesan = ''): string {
  return layout(
    'Masuk',
    null,
    `<div class="card" style="max-width:420px;margin:40px auto"><h1>Masuk muse-piket</h1>
    <p class="muted">SMPN 1 Punggur — login username + kata sandi untuk admin, guru, murid, dan orang tua.</p>
    ${pesan ? `<p style="color:var(--bad)">${esc(pesan)}</p>` : ''}
    <form method="post" action="/login">
    <label>Username</label><input name="username" autocomplete="username" required>
    <label>Kata sandi</label><input name="password" type="password" autocomplete="current-password" required>
    <div style="margin-top:14px"><button class="btn" style="width:100%">Masuk</button></div></form>
    <p class="muted">Murid: username = NIS. Lupa kata sandi? Minta reset ke admin atau wali kelas.</p></div>`,
  );
}

export function dashboardPage(user: Row, data: any): string {
  const kartu: Record<string, string> = {
    ADMIN: 'Kelola master data, pengguna, jadwal piket, dan pengaturan di menu Admin.',
    GURU: 'Mulai scan dari menu Scan, atau lihat rekap kelas yang Anda ampu.',
    MURID: 'Anda hanya melihat kehadiran dan status kartu Anda sendiri.',
    ORTU: 'Anda hanya melihat kehadiran anak yang terhubung dengan akun Anda.',
  };
  return `<div class="card"><h1>Halo, ${esc(user.nama)}</h1><p class="muted">${kartu[user.peran] || ''}</p></div>
  ${data.piketHariIni ? `<div class="card"><h2>Anda piket hari ini</h2><p>Lihat <a href="/absensi">Absensi Siswa</a> untuk koreksi manual dan daftar Belum Absen.</p></div>` : ''}
  ${data.belumAbsen !== undefined ? `<div class="card"><h2>Belum absen hari ini</h2><p class="big">${data.belumAbsen}</p><p class="muted">murid masih berstatus Belum absen (bukan Alpa). Selesaikan lewat koreksi manual guru piket.</p><a class="btn" href="/absensi">Buka Absensi Siswa</a></div>` : ''}
  ${data.hariIni ? `<div class="card"><h2>Kehadiran hari ini</h2><p>${esc(data.hariIni)}</p></div>` : ''}`;
}
