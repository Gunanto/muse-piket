import { esc, type Row } from './db';
import { ssoConfig } from './sso';
import { namaSekolahTampil, teksFooterTampil } from './sekolah';
import { urlFotoSaya } from './foto';

// Aturan versioning (semver): patch untuk perbaikan, minor untuk fitur
// baru yang terlihat pengguna (1.1.0 = SSO GezyLogin), mayor untuk
// perubahan pemutus kompatibilitas.
// APP_VERSION adalah satu-satunya sumber kebenaran versi (dipakai footer).
export const APP_VERSION = '1.19.0';

export const CSS = `
:root{--bg:#0b0f1a;--card:#161c2e;--card2:#1d2540;--text:#f1f3f9;--muted:#9aa3b8;--line:#2a3352;--accent:#7c5cff;--accent2:#9d8cff;--accent-soft:#241d4d;--ok:#22c55e;--warn:#f59e0b;--bad:#ef4444;--input:#0f1526}
[data-theme="light"]{--bg:#f4f6fb;--card:#ffffff;--card2:#eef1f8;--text:#171c2b;--muted:#5b6478;--line:#dbe1ee;--accent:#6a4dff;--accent2:#7c5cff;--accent-soft:#ece8ff;--ok:#16a34a;--warn:#b45309;--bad:#dc2626;--input:#ffffff}
*{box-sizing:border-box}body{margin:0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:var(--bg);color:var(--text);min-height:100vh}
a{color:var(--accent2)}button,input,select,textarea{font:inherit;color:var(--text)}
.sidebar{display:flex;flex-direction:column;position:fixed;left:0;top:0;bottom:0;width:232px;background:var(--card);border-right:1px solid var(--line);z-index:20;padding:16px 12px}
.side-logo{font-size:19px;font-weight:800;padding:4px 10px 14px;border-bottom:1px solid var(--line);margin-bottom:12px}
.side-sekolah{font-size:12.5px;font-weight:600;color:var(--muted);margin-top:2px;line-height:1.35;overflow-wrap:anywhere}
.top-sekolah{font-size:13px;font-weight:600;color:var(--muted)}
.side-nav{display:flex;flex-direction:column;gap:4px;flex:1}
.side-link{display:flex;align-items:center;gap:11px;padding:10px 12px;border-radius:10px;color:var(--text);text-decoration:none;font-size:15px}
.side-link svg{flex:none}
.side-link.on{background:var(--accent);color:#fff}
.side-bottom{border-top:1px solid var(--line);padding-top:12px;display:flex;flex-direction:column;gap:10px}
.side-user{display:flex;align-items:center;gap:10px}
.avatar{width:38px;height:38px;border-radius:50%;background:var(--accent);color:#fff;display:flex;align-items:center;justify-content:center;font-weight:800;flex:none;overflow:hidden}
.avatar img{width:100%;height:100%;object-fit:cover;display:block}
/* Bulatan foto header + menu akun (1.19.0): foto profil pusat
   GezyLogin (salinan lokal) menggantikan inisial di kanan topbar;
   klik membuka menu akun (nama, peran, Keluar). Panel menempel
   tombol paling kanan, pola panel aplikasi/lonceng. */
.top-akun{position:relative;display:flex}
.akun-btn{width:44px;height:44px;border:0;background:none;border-radius:50%;cursor:pointer;display:flex;align-items:center;justify-content:center;flex:none;padding:3px}
.akun-btn:hover{background:var(--card2)}
.akun-btn .avatar{width:38px;height:38px}
.akun-panel{position:absolute;right:0;top:calc(100% + 8px);width:min(260px,calc(100vw - 24px));background:var(--card);border:1px solid var(--line);border-radius:14px;padding:12px;box-shadow:0 8px 24px rgba(0,0,0,.35);z-index:30;color:var(--text)}
.akun-panel[hidden]{display:none}
.akun-kepala{display:flex;align-items:center;gap:10px;padding:2px 4px 10px;border-bottom:1px solid var(--line);margin-bottom:8px}
.akun-kepala .avatar{width:44px;height:44px}
.akun-nama{font-weight:800;line-height:1.3;overflow-wrap:anywhere}
.akun-peran{font-size:.82rem;color:var(--muted)}
.akun-item{display:block;padding:10px;border-radius:10px;color:var(--text);text-decoration:none;font-weight:600}
a.akun-item:hover{background:var(--card2)}
.side-user .nama{font-size:14px;font-weight:700;line-height:1.3}
.side-user .peran{font-size:12px;color:var(--muted)}
.side-user .keluar{margin-left:auto;color:var(--muted);text-decoration:none;font-size:13px;flex:none}
.main{margin-left:232px;min-height:100vh;display:flex;flex-direction:column}
.main .wrap{flex:1;width:100%}
.topbar{position:sticky;top:0;z-index:15;display:flex;align-items:center;gap:6px;background:var(--card);border-bottom:1px solid var(--line);padding:8px 16px}
.top-kiri{flex:1;font-size:17px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.top-logo{display:none}
.top-btn{background:none;border:0;color:var(--text);width:44px;height:44px;border-radius:10px;cursor:pointer;display:flex;align-items:center;justify-content:center;flex:none;font-size:19px}
.top-btn:hover{background:var(--card2)}
/* Lonceng notifikasi (1.18.0): angka belum dibaca di pojok ikon,
   panel daftar selebar panel aplikasi, item belum dibaca berlatar
   accent-soft + titik merah, klik menuju halaman terkait sambil
   menandai dibaca, tombol Tandai semua sudah dibaca di kepala
   panel. Daftar dimuat dari /api/notifikasi saat panel dibuka;
   angka dimuat sekali saat halaman dibuka. */
.top-notif{position:relative;display:flex}
.notif-btn{position:relative}
.notif-badge{position:absolute;top:2px;right:2px;min-width:19px;height:19px;padding:0 5px;border-radius:999px;background:var(--bad);color:#fff;font-size:11.5px;font-weight:800;line-height:19px;text-align:center;pointer-events:none}
.notif-badge[hidden]{display:none}
.notif-panel{position:absolute;right:0;top:calc(100% + 8px);width:min(340px,calc(100vw - 24px));background:var(--card);border:1px solid var(--line);border-radius:14px;padding:12px;box-shadow:0 8px 24px rgba(0,0,0,.35);z-index:30;color:var(--text)}
.notif-panel p{margin:0}
.notif-kepala{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:2px 4px 8px}
.notif-judul-panel{font-size:.95rem;font-weight:800}
.notif-semua{background:none;border:0;padding:6px 2px;color:var(--accent2);font-size:.82rem;font-weight:700;cursor:pointer;text-align:right}
.notif-semua:hover{text-decoration:underline}
.notif-semua[hidden]{display:none}
#notifIsi{max-height:min(65vh,480px);overflow-y:auto}
.notif-status{margin:8px 4px;color:var(--muted);font-size:.875rem}
.notif-item{display:block;padding:10px;border-radius:10px;color:var(--text);text-decoration:none}
a.notif-item:hover{background:var(--card2)}
.notif-item.belum{background:var(--accent-soft,var(--card2))}
.notif-item-judul{display:block;font-size:.9rem;font-weight:700;line-height:1.35}
.notif-titik{display:inline-block;width:8px;height:8px;border-radius:50%;background:var(--bad);margin-right:6px;vertical-align:2px}
.notif-item-isi{display:block;margin-top:2px;font-size:.84rem;line-height:1.4;color:var(--muted)}
.notif-item-waktu{display:block;margin-top:4px;font-size:.76rem;color:var(--muted)}
/* Pengalih aplikasi disamakan ke model GezyCBT (1.17.6): tombol grid
   berbingkai 44px radius 8, panel 320px radius 14, nama sekolah di
   atas, kisi 3 kolom gap 6, ubin min 76px radius 10 tanpa bingkai,
   ikon 40px radius 10 di atas card2 (gambar 28px contain, glyph
   1.35rem), nama .8rem 600 satu baris ellipsis, yang sedang dibuka
   berlatar accent-soft + 'Di sini', Portal GezyLogin berikon rumah
   di bawah panel dipisah garis atas. */
.top-aplikasi{position:relative;display:flex}
.aplikasi-btn{border:1px solid var(--line);border-radius:8px;background:transparent}
.aplikasi-panel{position:absolute;right:0;top:calc(100% + 8px);width:min(320px,calc(100vw - 24px));background:var(--card);border:1px solid var(--line);border-radius:14px;padding:12px;box-shadow:0 8px 24px rgba(0,0,0,.35);z-index:30;color:var(--text)}
.aplikasi-sekolah{margin:4px 4px 10px;overflow:hidden;font-size:.875rem;font-weight:700;text-overflow:ellipsis;white-space:nowrap}
.aplikasi-kisi{display:grid;grid-template-columns:repeat(3,1fr);gap:6px}
.aplikasi-ubin{display:flex;flex-direction:column;align-items:center;gap:6px;padding:12px 6px 10px;border-radius:10px;color:var(--text);text-decoration:none;text-align:center;min-height:76px}
a.aplikasi-ubin:hover{background:var(--accent-soft)}
.aplikasi-ubin.di-sini{background:var(--accent-soft)}
.aplikasi-ikon{width:40px;height:40px;border-radius:10px;background:var(--card2);display:flex;align-items:center;justify-content:center;font-size:1.35rem;font-weight:700;line-height:1;flex:none}
.aplikasi-ikon img{width:28px;height:28px;object-fit:contain}
.aplikasi-nama{max-width:100%;overflow:hidden;font-size:.8rem;font-weight:600;line-height:1.25;text-overflow:ellipsis;white-space:nowrap}
.aplikasi-badge{font-size:.72rem;font-weight:700;color:var(--accent2)}
.aplikasi-portal{display:flex;align-items:center;justify-content:center;gap:8px;min-height:44px;margin-top:10px;padding:10px 12px;border-top:1px solid var(--line);border-radius:0 0 10px 10px;color:var(--accent2);font-weight:700;text-decoration:none}
.aplikasi-portal:hover{background:var(--accent-soft)}
.aplikasi-status{margin:8px 4px;color:var(--muted);font-size:.875rem}
.bottombar{display:none}
.tema-mengambang{position:fixed;right:16px;bottom:16px;z-index:20;background:var(--card);color:var(--text);border:1px solid var(--line);border-radius:999px;padding:10px 14px;cursor:pointer}
.wrap{max-width:960px;margin:0 auto;padding:16px}.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:16px;margin-bottom:14px}
h1{font-size:22px;margin:4px 0 12px}h2{font-size:17px;margin:0 0 10px}.muted{color:var(--muted);font-size:14px}
.row{display:flex;gap:10px;flex-wrap:wrap;align-items:center}.row>*{flex:1;min-width:140px}
input,select,textarea{background:var(--input);border:1px solid var(--line);border-radius:10px;padding:10px 12px;width:100%}
label{display:block;font-size:13px;color:var(--muted);margin:10px 0 4px}
/* Tombol mata lihat/sembunyikan kata sandi (1.11.1): target sentuh
   44x44 di dalam field, warna mengikuti variabel tema gelap/terang. */
.sandi-wrap{position:relative;display:block}
.sandi-wrap input{padding-right:52px;min-height:48px}
.sandi-mata{position:absolute;right:2px;top:50%;transform:translateY(-50%);width:44px;height:44px;min-width:44px;min-height:44px;display:flex;align-items:center;justify-content:center;background:none;border:0;border-radius:10px;color:var(--muted);cursor:pointer;padding:0}
.sandi-mata:hover{color:var(--text);background:var(--card2)}
.sandi-mata:focus-visible{outline:2px solid var(--accent2);outline-offset:-2px}
.sandi-mata svg{display:block}
.sandi-mata .ikon-sembunyi{display:none}
.sandi-mata[aria-pressed="true"] .ikon-lihat{display:none}
.sandi-mata[aria-pressed="true"] .ikon-sembunyi{display:block}
.btn{display:inline-block;background:var(--accent);color:#fff;border:0;border-radius:10px;padding:11px 18px;cursor:pointer;text-decoration:none;text-align:center;min-height:44px}
.btn.ghost{background:var(--card2);color:var(--text);border:1px solid var(--line)}
.btn.danger{background:var(--bad)}.btn.ok{background:var(--ok)}
table{width:100%;border-collapse:collapse}td,th{padding:9px 6px;border-bottom:1px solid var(--line);text-align:left;font-size:15px}
th{color:var(--muted);font-size:13px}
.pill{display:inline-block;padding:3px 10px;border-radius:999px;font-size:13px;background:var(--card2);border:1px solid var(--line)}
.pill.ok{background:var(--ok);color:#fff;border-color:var(--ok)}.pill.warn{background:var(--warn);color:#fff;border-color:var(--warn)}
.pill.bad{background:var(--bad);color:#fff;border-color:var(--bad)}
.subnav{display:flex;gap:8px;overflow-x:auto;padding:4px 2px 12px;margin-bottom:6px;scrollbar-width:thin}
.subnav a{flex:none;display:inline-flex;align-items:center;min-height:44px;padding:9px 16px;border-radius:999px;background:var(--card);border:1px solid var(--line);color:var(--text);text-decoration:none;font-size:15px}
.subnav a.on{background:var(--accent);border-color:var(--accent);color:#fff;font-weight:700}
.kisi-admin{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:14px}
.kisi-admin .card{margin-bottom:0}
.murid-absen{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;padding:10px 0;border-bottom:1px solid var(--line)}
.murid-absen .identitas{min-width:150px;flex:1}
.status-pilih{display:flex;gap:6px;flex-wrap:wrap}
.status-pilih label{margin:0;cursor:pointer}
.status-pilih input{position:absolute;opacity:0;width:1px;height:1px}
.status-pilih .tombol{display:flex;flex-direction:column;align-items:center;justify-content:center;min-width:54px;min-height:48px;padding:5px 8px;border:1px solid var(--line);border-radius:10px;background:var(--card2);color:var(--muted);line-height:1.15}
.status-pilih .tombol b{font-size:17px;color:var(--text)}
.status-pilih .tombol small{font-size:11px}
.status-pilih label:has(input:checked) .tombol{color:#fff;border-color:transparent}
.status-pilih label:has(input:checked) .tombol b{color:#fff}
.status-pilih label[data-status="HADIR"]:has(input:checked) .tombol{background:var(--ok)}
.status-pilih label[data-status="SAKIT"]:has(input:checked) .tombol{background:var(--warn)}
.status-pilih label[data-status="IZIN"]:has(input:checked) .tombol{background:var(--accent)}
.status-pilih label[data-status="ALPA"]:has(input:checked) .tombol{background:var(--bad)}
.status-pilih label[data-status="TERLAMBAT"]:has(input:checked) .tombol{background:var(--warn)}
.status-pilih label:has(input:focus-visible) .tombol{outline:2px solid var(--accent2);outline-offset:2px}
.status-pilih label:has(input:disabled){cursor:default;opacity:.75}
.tabel-gulir{max-height:520px;overflow:auto}
.aksi-baris{display:flex;gap:8px;flex-wrap:wrap;align-items:center;min-width:230px}.aksi-baris form{display:flex;gap:8px;align-items:center;margin:0}.aksi-baris select{width:auto;min-height:44px}.aksi-baris .btn{padding:11px 14px}
.tabel-gulir th{position:sticky;top:0;background:var(--card)}
.check{display:flex;gap:10px;align-items:flex-start;margin:12px 0;font-size:15px;color:var(--text)}
.check input{width:auto;margin-top:3px;flex:none}
.big{font-size:44px;font-weight:800;text-align:center;margin:8px 0}
/* Kartu ringkasan dasbor warna-warni teks di tengah (1.17.4, pola
   GezyAsko 0.2.1): gradasi tetap terbaca di tema gelap maupun
   terang karena teksnya putih di atas warna; kisi auto-fit
   menyusut rapi di HP. */
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:12px;margin:12px 0}
.stat{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;border-radius:14px;padding:18px 12px;text-align:center;color:#fff;box-shadow:0 4px 14px rgba(15,23,42,.18)}
.stat:nth-child(6n+1){background:linear-gradient(135deg,#2563eb,#1d4ed8)}.stat:nth-child(6n+2){background:linear-gradient(135deg,#059669,#047857)}.stat:nth-child(6n+3){background:linear-gradient(135deg,#d97706,#b45309)}.stat:nth-child(6n+4){background:linear-gradient(135deg,#7c3aed,#6d28d9)}.stat:nth-child(6n+5){background:linear-gradient(135deg,#db2777,#be185d)}.stat:nth-child(6n+6){background:linear-gradient(135deg,#0891b2,#0e7490)}
.stat-icon{font-size:26px;background:rgba(255,255,255,.22);border-radius:999px;width:52px;height:52px;display:flex;align-items:center;justify-content:center;flex-shrink:0}
.stat b{display:block;font-size:30px;line-height:1.1}.stat span{color:rgba(255,255,255,.92);font-weight:600}
.scanbox{border:3px solid var(--accent);border-radius:16px;overflow:hidden;background:#000;min-height:280px}
.scanbox video{width:100%;display:block}
.flash-ok{background:var(--ok)!important}.flash-warn{background:var(--warn)!important}.flash-bad{background:var(--bad)!important}
#flash{border-radius:14px;padding:18px;text-align:center;font-size:20px;font-weight:700;margin:12px 0;display:none}
.kartu{border:1px solid var(--line);border-radius:10px;padding:10px;width:85mm;min-height:55mm;background:#fff;color:#111;display:inline-block;margin:6px;vertical-align:top}
.kartu img{width:80px;height:80px}.kartu b{font-size:15px}
/* Layar absensi kelas (1.14.0): begitu kelas dipilih, formulir kelas
   mengambil alih halaman utama di laptop; di HP/iPad (<=1024px) ia
   menjadi pop-up full layar di atas sidebar/bar bawah, gulir hanya di
   dalamnya. Bar Simpan+Tutup lengket di atas dan di bawah supaya guru
   tidak perlu menggulir melewati ringkasan semua kelas. */
.absen-layar{background:var(--card);border:1px solid var(--line);border-radius:14px}
.absen-bar{position:sticky;z-index:5;display:flex;gap:10px;align-items:center;flex-wrap:wrap;background:var(--card);padding:12px 16px}
.absen-bar.atas{top:61px;border-bottom:1px solid var(--line);border-radius:14px 14px 0 0}
.absen-bar.bawah{bottom:0;border-top:1px solid var(--line);border-radius:0 0 14px 14px}
.absen-bar .judul{flex:1;min-width:160px;font-size:17px;font-weight:700}
.absen-bar .ringkasan-simpan{flex:1;min-width:200px;margin:0;font-size:14px}
.absen-isi{padding:12px 16px 16px}
@media(max-width:1024px){
.absen-layar{position:fixed;inset:0;z-index:40;border:0;border-radius:0;overflow-y:auto;-webkit-overflow-scrolling:touch}
.absen-bar.atas{top:0;border-radius:0;padding-top:calc(12px + env(safe-area-inset-top))}
.absen-bar.bawah{border-radius:0;padding-bottom:calc(12px + env(safe-area-inset-bottom))}
body.absen-terbuka{overflow:hidden}}
@media print{.absen-layar{position:static;overflow:visible;border:0}.absen-bar{display:none!important}}
.footer{max-width:960px;margin:8px auto 24px;padding:12px 16px;border-top:1px solid var(--line);color:var(--muted);font-size:13px;text-align:center;line-height:1.6}
.footer b{color:var(--text)}
@media(max-width:640px){.wrap{padding:10px}td,th{font-size:14px}
.sidebar{display:none}
.main{margin-left:0;padding-bottom:64px}
.bottombar{display:flex;position:fixed;left:0;right:0;bottom:0;z-index:20;background:var(--card);border-top:1px solid var(--line);padding:6px 4px calc(6px + env(safe-area-inset-bottom));justify-content:space-around;align-items:center}
.bottom-link{display:flex;align-items:center;justify-content:center;flex:1;min-width:0;max-width:48px;height:44px;border-radius:12px;color:var(--muted);text-decoration:none}
.bottom-link.on{background:var(--accent);color:#fff}
.topbar{padding:8px 12px}.top-judul{display:none}.top-logo{display:inline}
/* Panel aplikasi di HP: lembar selebar layar di bawah topbar —
   tombol grid bukan tombol paling kanan, panel 308px yang menempel
   ke tombol akan meluber keluar layar kiri. Panel lonceng (1.18.0)
   mengikuti lembar yang sama supaya konsisten. */
.aplikasi-panel{position:fixed;left:12px;right:12px;width:auto;top:68px}
.notif-panel{position:fixed;left:12px;right:12px;width:auto;top:68px}
.akun-panel{position:fixed;left:12px;right:12px;width:auto;top:68px}}
@media print{.sidebar,.topbar,.bottombar,.noprint,.footer,.tema-mengambang,.sandi-mata{display:none!important}.main{margin-left:0}body{background:#fff;color:#000}.card{border:1px solid #999;break-inside:avoid}}
`;

const IKON: Record<string, string> = {
  beranda: '<path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/>',
  scan: '<path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/>',
  absensi: '<path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><rect x="8" y="2" width="8" height="4" rx="1" ry="1"/><path d="M9 13l2 2 4-4"/>',
  'izin-pulang': '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/>',
  'perlu-dihubungi': '<path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/>',
  rekap: '<line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/>',
  kartu: '<rect x="1" y="4" width="22" height="16" rx="2" ry="2"/><line x1="1" y1="10" x2="23" y2="10"/>',
  admin: '<line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/>',
  saya: '<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
  anak: '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  tema: '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>',
  lonceng: '<path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>',
  aplikasi: '<rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/>',
  tautan: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
  sinkronisasi: '<polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/>',
  keluar: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/>',
};

function ikon(nama: string, ukuran = 18, tebal = 2): string {
  return `<svg width="${ukuran}" height="${ukuran}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${tebal}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${IKON[nama] || ''}</svg>`;
}

// Ikon mata / mata coret (gaya Feather, sama seperti ikon lain).
const IKON_MATA = '<svg class="ikon-lihat" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>';
const IKON_MATA_CORET = '<svg class="ikon-sembunyi" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>';

/**
 * Field kata sandi dengan tombol mata lihat/sembunyikan (1.11.1).
 * `atribut` adalah atribut input tepercaya dari kode sendiri (name,
 * autocomplete, required, placeholder, minlength) — JANGAN isi dari
 * data pengguna. type="password" selalu dipasang di sini; tombolnya
 * type="button" sehingga tidak pernah ikut submit. Perilaku toggle
 * ada di skrip layout (delegasi klik .sandi-mata).
 */
export function fieldSandi(atribut: string): string {
  return `<span class="sandi-wrap"><input ${atribut} type="password"><button type="button" class="sandi-mata" aria-label="Tampilkan kata sandi" aria-pressed="false" title="Tampilkan kata sandi">${IKON_MATA}${IKON_MATA_CORET}</button></span>`;
}

interface MenuItem {
  kunci: string;
  label: string;
  href: string;
}

function menuUntuk(user: Row | null): MenuItem[] {
  if (!user) return [];
  const m: MenuItem[] = [{ kunci: 'beranda', label: 'Beranda', href: '/' }];
  if (user.peran === 'GURU' || user.peran === 'ADMIN') {
    // Guru hanya-lihat (pengawas/kepala sekolah murni, 1.17.5)
    // tidak memindai: menu Scan disembunyikan.
    if (!Number(user.hanya_lihat ?? 0)) {
      m.push({ kunci: 'scan', label: 'Scan', href: '/scan' });
    }
    m.push(
      { kunci: 'absensi', label: 'Absensi Siswa', href: '/absensi' },
      { kunci: 'izin-pulang', label: 'Izin Pulang', href: '/izin-pulang' },
      { kunci: 'perlu-dihubungi', label: 'Perlu Dihubungi', href: '/perlu-dihubungi' },
      { kunci: 'rekap', label: 'Rekap', href: '/rekap' },
      { kunci: 'kartu', label: 'Kartu QR', href: '/kartu' },
    );
  }
  if (user.peran === 'ADMIN') {
    // Satu tautan Admin ke landing; tugas-tugas admin dipecah jadi
    // sub-menu di dalam halaman admin (sub-nav), bukan di sidebar.
    m.push({ kunci: 'admin', label: 'Admin', href: '/admin' });
  }
  if (user.peran === 'MURID') m.push({ kunci: 'saya', label: 'Kehadiran Saya', href: '/saya' });
  if (user.peran === 'ORTU') m.push({ kunci: 'anak', label: 'Anak Saya', href: '/anak' });
  return m;
}

function kunciAktif(title: string): string {
  if (title === 'Beranda') return 'beranda';
  if (title === 'Scan QR') return 'scan';
  if (title === 'Absensi Siswa') return 'absensi';
  if (title === 'Izin Pulang' || title === 'Surat Izin Pulang') return 'izin-pulang';
  if (title === 'Perlu Dihubungi') return 'perlu-dihubungi';
  if (title === 'Rekap') return 'rekap';
  if (title === 'Kartu QR' || title === 'Kartu diterbitkan' || title === 'Cetak Kartu') return 'kartu';
  if ([
    'Admin', 'Sinkronisasi', 'Tautan SSO',
    'Jadwal Piket', 'Pengguna', 'Kelas', 'Pengaturan',
  ].includes(title)) return 'admin';
  if (title === 'Kehadiran Saya') return 'saya';
  if (title === 'Anak Saya') return 'anak';
  return '';
}

/**
 * Bulatan avatar pengguna (1.19.0): foto profil pusat (salinan
 * lokal /foto-saya) bila ada, inisial nama bila belum mengatur
 * foto di GezyLogin. Dipakai sidebar + tombol menu akun header.
 */
export function avatarPengguna(user: Row): string {
  const foto = urlFotoSaya(
    user.foto_ada !== null && user.foto_ada !== undefined,
    user.foto_pusat_pada ?? null,
  );
  if (foto) {
    return `<span class="avatar"><img src="${esc(foto)}" alt="Foto ${esc(user.nama)}"></span>`;
  }
  return `<span class="avatar" aria-hidden="true">${esc((user.nama || '?').trim().charAt(0).toUpperCase())}</span>`;
}

export function layout(title: string, user: Row | null, body: string, extra = '', namaSekolah = namaSekolahTampil()): string {
  const menu = menuUntuk(user);
  const aktif = kunciAktif(title);
  const tautan = (item: MenuItem, cls: string, denganLabel: boolean) =>
    `<a class="${cls}${item.kunci === aktif ? ' on' : ''}" href="${item.href}" aria-label="${esc(item.label)}"${item.kunci === aktif ? ' aria-current="page"' : ''}>${ikon(item.kunci)}${denganLabel ? `<span>${esc(item.label)}</span>` : ''}</a>`;
  const sidebar = user
    ? `<aside class="sidebar"><div class="side-logo">GezyPiket<div class="side-sekolah">${esc(namaSekolah)}</div></div>
    <nav class="side-nav">${menu.map((m) => tautan(m, 'side-link', true)).join('')}</nav>
    <div class="side-bottom">
      <div class="side-user">${avatarPengguna(user)}
      <span><span class="nama">${esc(user.nama)}</span><br><span class="peran">${esc(user.peran)}${Number(user.hanya_lihat ?? 0) ? ' · Hanya lihat' : ''}</span></span>
      <a class="keluar" href="/logout">Keluar</a></div>
    </div></aside>`
    : '';
  // HP: bottombar hanya ikon navigasi + keluar; toggle tema pindah ke topbar.
  // Tanpa pengguna login (halaman login), toggle tema mengambang di pojok.
  const bottombar = user
    ? `<nav class="bottombar">${menu.map((m) => tautan(m, 'bottom-link', false)).join('')}<a class="bottom-link" href="/logout" aria-label="Keluar">${ikon('keluar')}</a></nav>`
    : `<button class="tema-mengambang noprint tema-ikon" onclick="toggleTema()" aria-label="Ganti tema" title="Ganti tema">☀️</button>`;
  // Topbar: di atas kolom konten (kanan sidebar di laptop, selebar layar di HP).
  // Kiri judul halaman (laptop) atau "GezyPiket" (HP); kanan pengalih
  // aplikasi (1.9.0) + ikon tema + lonceng. Panel aplikasi dimuat
  // malas dari /api/aplikasi saat pertama dibuka; sebelum/selain itu
  // isinya hanya tautan Portal GezyLogin, jadi kegagalan pusat tidak
  // pernah merusak halaman.
  const portal = `${ssoConfig().baseUrl}/portal`;
  const topbar = user
    ? `<header class="topbar"><div class="top-kiri"><span class="top-judul">${esc(title || 'GezyPiket')}</span><span class="top-logo">GezyPiket <span class="top-sekolah">· ${esc(namaSekolah)}</span></span>${Number(user.hanya_lihat ?? 0) ? ' <span class="pill warn">Hanya lihat</span>' : ''}</div>
    <div class="top-aplikasi"><button class="top-btn aplikasi-btn" id="aplikasiBtn" onclick="toggleAplikasi(event)" aria-label="Aplikasi" title="Aplikasi" aria-haspopup="true" aria-expanded="false" aria-controls="aplikasiPanel">${ikon('aplikasi', 23, 1.8)}</button>
    <div class="aplikasi-panel" id="aplikasiPanel" hidden role="menu" aria-label="Aplikasi Gezy">${namaSekolah ? `<p class="aplikasi-sekolah">${esc(namaSekolah)}</p>` : ''}
    <div id="aplikasiIsi"><p class="aplikasi-status">Memuat aplikasi…</p></div>
    <a class="aplikasi-portal" id="aplikasiPortal" href="${esc(portal)}">${ikon('beranda')}<span>Portal GezyLogin</span></a></div></div>
    <button class="top-btn tema-ikon" onclick="toggleTema()" aria-label="Ganti tema" title="Ganti tema">☀️</button>
    <div class="top-notif"><button class="top-btn notif-btn" id="notifBtn" onclick="toggleNotifikasi(event)" aria-label="Notifikasi" title="Notifikasi" aria-haspopup="true" aria-expanded="false" aria-controls="notifPanel">${ikon('lonceng')}<span class="notif-badge" id="notifBadge" hidden></span></button>
    <div class="notif-panel" id="notifPanel" hidden role="menu" aria-label="Notifikasi"><div class="notif-kepala"><span class="notif-judul-panel">Notifikasi</span><button type="button" class="notif-semua" id="notifSemua" onclick="tandaiSemuaNotifikasi(event)" hidden>Tandai semua sudah dibaca</button></div>
    <div id="notifIsi"><p class="notif-status">Memuat notifikasi…</p></div></div></div>
    <div class="top-akun"><button class="akun-btn" id="akunBtn" onclick="toggleAkun(event)" aria-label="Menu akun ${esc(user.nama)}" title="Menu akun" aria-haspopup="true" aria-expanded="false" aria-controls="akunPanel">${avatarPengguna(user)}</button>
    <div class="akun-panel" id="akunPanel" hidden role="menu" aria-label="Menu akun">
    <div class="akun-kepala">${avatarPengguna(user)}<span><span class="akun-nama">${esc(user.nama)}</span><br><span class="akun-peran">${esc(user.peran)}${Number(user.hanya_lihat ?? 0) ? ' · Hanya lihat' : ''} · ${esc(user.username)}</span></span></div>
    <a class="akun-item" href="/logout" role="menuitem">Keluar</a></div></div></header>`
    : '';
  return `<!DOCTYPE html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} — GezyPiket</title><link rel="icon" type="image/svg+xml" href="/public/favicon.svg"><link rel="manifest" href="/public/manifest.json"><style>${CSS}</style></head>
<body>${sidebar}${bottombar}
<div class="main">${topbar}<div class="wrap">${body}</div>
<footer class="footer"><div>${esc(teksFooterTampil())}</div><div>Versi ${APP_VERSION}</div></footer></div>
<script>
function temaAwal(){try{return localStorage.getItem('mp-tema')||(matchMedia('(prefers-color-scheme: light)').matches?'light':'gelap')}catch(e){return 'gelap'}}
// Ikon toggle tema mengikuti tema saat ini: 🌙 bila terang, ☀️ bila gelap.
function segarkanIkonTema(){var terang=document.documentElement.getAttribute('data-theme')==='light';document.querySelectorAll('.tema-ikon').forEach(function(el){el.textContent=terang?'🌙':'☀️';});}
document.documentElement.setAttribute('data-theme',temaAwal()==='light'?'light':'dark');
segarkanIkonTema();
function toggleTema(){var t=document.documentElement.getAttribute('data-theme')==='light'?'gelap':'light';document.documentElement.setAttribute('data-theme',t==='light'?'light':'dark');try{localStorage.setItem('mp-tema',t)}catch(e){}segarkanIkonTema();}
// Lonceng notifikasi (1.18.0): angka belum dibaca dimuat sekali
// saat halaman dibuka, daftar dimuat segar tiap panel dibuka dari
// /api/notifikasi. Klik item menandai dibaca (keepalive, jadi
// tetap tercatat walau halaman berpindah) lalu menuju halaman
// terkaitnya. Gagal ambil -> panel berkata jujur, halaman utuh.
function segarkanBadgeNotifikasi(n){var badge=document.getElementById('notifBadge');var b=document.getElementById('notifBtn');var semua=document.getElementById('notifSemua');
if(badge){badge.hidden=!n;badge.textContent=n>99?'99+':String(n);}
if(b)b.setAttribute('aria-label',n?'Notifikasi, '+n+' belum dibaca':'Notifikasi');
if(semua)semua.hidden=!n;}
function tutupNotifikasi(){var p=document.getElementById('notifPanel');if(p)p.hidden=true;var b=document.getElementById('notifBtn');if(b)b.setAttribute('aria-expanded','false');}
function toggleNotifikasi(ev){if(ev)ev.stopPropagation();var p=document.getElementById('notifPanel');if(!p)return;var buka=p.hidden;if(buka){if(typeof tutupAplikasi==='function')tutupAplikasi();tutupAkun();}p.hidden=!buka;var b=document.getElementById('notifBtn');if(b)b.setAttribute('aria-expanded',String(buka));if(buka)muatNotifikasi();}
// Menu akun header (1.19.0): bulatan foto/inisial paling kanan
// membuka panel nama+peran+Keluar; saling menutup dengan panel
// aplikasi dan lonceng, Escape/klik luar menutup.
function tutupAkun(){var p=document.getElementById('akunPanel');if(p)p.hidden=true;var b=document.getElementById('akunBtn');if(b)b.setAttribute('aria-expanded','false');}
function toggleAkun(ev){if(ev)ev.stopPropagation();var p=document.getElementById('akunPanel');if(!p)return;var buka=p.hidden;if(buka){if(typeof tutupAplikasi==='function')tutupAplikasi();tutupNotifikasi();}p.hidden=!buka;var b=document.getElementById('akunBtn');if(b)b.setAttribute('aria-expanded',String(buka));}
function waktuNotifikasi(iso){var d=new Date(iso);if(isNaN(d))return'';try{return d.toLocaleString('id-ID',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});}catch(e){return d.toLocaleString();}}
function itemNotifikasi(n){var el=document.createElement(n.tautan?'a':'div');el.className='notif-item'+(n.dibaca?'':' belum');if(n.tautan)el.href=n.tautan;
var judul=document.createElement('span');judul.className='notif-item-judul';
if(!n.dibaca){var titik=document.createElement('span');titik.className='notif-titik';titik.setAttribute('aria-hidden','true');judul.appendChild(titik);}
judul.appendChild(document.createTextNode(n.judul||''));el.appendChild(judul);
if(n.isi){var isi=document.createElement('span');isi.className='notif-item-isi';isi.textContent=n.isi;el.appendChild(isi);}
var waktu=document.createElement('span');waktu.className='notif-item-waktu';waktu.textContent=waktuNotifikasi(n.dibuat);el.appendChild(waktu);
if(!n.dibaca)el.addEventListener('click',function(){fetch('/api/notifikasi/'+n.id+'/dibaca',{method:'POST',keepalive:true}).catch(function(){});});
return el;}
function muatNotifikasi(){var isi=document.getElementById('notifIsi');if(!isi)return;
fetch('/api/notifikasi',{headers:{'Accept':'application/json'}}).then(function(r){if(!r.ok)throw new Error(r.status);return r.json();}).then(function(d){
segarkanBadgeNotifikasi(d.belumDibaca||0);isi.textContent='';
if(!d.notifikasi||!d.notifikasi.length){var p=document.createElement('p');p.className='notif-status';p.textContent='Belum ada notifikasi.';isi.appendChild(p);return;}
d.notifikasi.forEach(function(n){isi.appendChild(itemNotifikasi(n));});
}).catch(function(){isi.textContent='';var p=document.createElement('p');p.className='notif-status';p.textContent='Notifikasi gagal dimuat. Tutup lalu buka lagi panel ini.';isi.appendChild(p);});}
function tandaiSemuaNotifikasi(ev){if(ev)ev.stopPropagation();
fetch('/api/notifikasi/dibaca-semua',{method:'POST'}).then(function(r){if(!r.ok)throw new Error(r.status);return r.json();}).then(function(){muatNotifikasi();}).catch(function(){});}
if(document.getElementById('notifBtn')){fetch('/api/notifikasi',{headers:{'Accept':'application/json'}}).then(function(r){if(!r.ok)throw new Error(r.status);return r.json();}).then(function(d){segarkanBadgeNotifikasi(d.belumDibaca||0);}).catch(function(){});}
// Pengalih aplikasi (1.9.0): daftar diambil sekali dari /api/aplikasi
// (server yang bicara ke GezyLogin; secret/token tidak ke peramban).
// Gagal ambil -> panel tetap hanya tautan Portal GezyLogin.
var aplikasiDimuat=false;
function tutupAplikasi(){var p=document.getElementById('aplikasiPanel');if(p)p.hidden=true;var b=document.getElementById('aplikasiBtn');if(b)b.setAttribute('aria-expanded','false');}
function toggleAplikasi(ev){if(ev)ev.stopPropagation();var p=document.getElementById('aplikasiPanel');if(!p)return;var buka=p.hidden;if(buka){tutupNotifikasi();tutupAkun();}p.hidden=!buka;var b=document.getElementById('aplikasiBtn');if(b)b.setAttribute('aria-expanded',String(buka));if(buka)muatAplikasi();}
function ubinAplikasi(a){var el=document.createElement(a.di_sini||!a.href?'span':'a');el.className='aplikasi-ubin'+(a.di_sini?' di-sini':'');if(el.tagName==='A')el.href=a.href;if(a.di_sini){el.setAttribute('aria-current','page');el.title='Sedang dibuka';}
var ikon=document.createElement('span');ikon.className='aplikasi-ikon';ikon.setAttribute('aria-hidden','true');
if(a.icon&&/^https?:\\/\\//.test(a.icon)){var img=document.createElement('img');img.src=a.icon;img.alt='';img.loading='lazy';img.referrerPolicy='no-referrer';ikon.appendChild(img);}
else ikon.textContent=a.icon||(a.name||'?').trim().charAt(0).toUpperCase();
var nama=document.createElement('span');nama.className='aplikasi-nama';nama.textContent=a.name||'';
el.appendChild(ikon);el.appendChild(nama);
if(a.di_sini){var badge=document.createElement('span');badge.className='aplikasi-badge';badge.textContent='Di sini';el.appendChild(badge);}
return el;}
function muatAplikasi(){if(aplikasiDimuat)return;aplikasiDimuat=true;var isi=document.getElementById('aplikasiIsi');if(!isi)return;
fetch('/api/aplikasi',{headers:{'Accept':'application/json'}}).then(function(r){if(!r.ok)throw new Error(r.status);return r.json();}).then(function(d){
var portal=document.getElementById('aplikasiPortal');if(portal&&d.portal)portal.href=d.portal;
isi.textContent='';
if(!d.apps||!d.apps.length)return;
var kisi=document.createElement('div');kisi.className='aplikasi-kisi';
d.apps.forEach(function(a){kisi.appendChild(ubinAplikasi(a));});isi.appendChild(kisi);
}).catch(function(){isi.textContent='';});}
// Tombol mata kata sandi (1.11.1): field yang dirender fieldSandi()
// sudah punya tombol; field password lain yang belum terbungkus
// (mis. ditambah belakangan) dibungkus otomatis di sini — yang sudah
// terbungkus dilewati, jadi tidak pernah dobel. Klik hanya mengganti
// type password<->text: nilai tidak berubah, fokus + posisi kursor
// dikembalikan ke field, tombol type=button tidak ikut submit.
function tombolMataSandi(){var b=document.createElement('button');b.type='button';b.className='sandi-mata';b.setAttribute('aria-label','Tampilkan kata sandi');b.setAttribute('aria-pressed','false');b.title='Tampilkan kata sandi';
b.innerHTML='<svg class="ikon-lihat" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>'
+'<svg class="ikon-sembunyi" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>';
return b;}
document.querySelectorAll('input[type=password]').forEach(function(inp){
if(inp.closest('.sandi-wrap'))return;
var wrap=document.createElement('span');wrap.className='sandi-wrap';
inp.parentNode.insertBefore(wrap,inp);wrap.appendChild(inp);wrap.appendChild(tombolMataSandi());});
document.addEventListener('click',function(ev){
var btn=ev.target.closest?ev.target.closest('.sandi-mata'):null;
if(!btn)return;
var wrap=btn.closest('.sandi-wrap');if(!wrap)return;
var inp=wrap.querySelector('input');if(!inp)return;
var tampil=inp.type==='password';
var awal=null,akhir=null;try{awal=inp.selectionStart;akhir=inp.selectionEnd;}catch(e){}
inp.type=tampil?'text':'password';
btn.setAttribute('aria-pressed',String(tampil));
btn.setAttribute('aria-label',tampil?'Sembunyikan kata sandi':'Tampilkan kata sandi');
btn.title=tampil?'Sembunyikan kata sandi':'Tampilkan kata sandi';
inp.focus({preventScroll:true});
try{if(awal!==null)inp.setSelectionRange(awal,akhir);}catch(e){}
});
document.addEventListener('click',function(ev){var p=document.getElementById('notifPanel');if(p&&!p.hidden&&!p.contains(ev.target))tutupNotifikasi();
var ap=document.getElementById('aplikasiPanel');if(ap&&!ap.hidden&&!ap.contains(ev.target))tutupAplikasi();
var ak=document.getElementById('akunPanel');if(ak&&!ak.hidden&&!ak.contains(ev.target))tutupAkun();});
document.addEventListener('keydown',function(ev){if(ev.key==='Escape'){var p=document.getElementById('aplikasiPanel');if(p&&!p.hidden){tutupAplikasi();var b=document.getElementById('aplikasiBtn');if(b)b.focus();}
var np=document.getElementById('notifPanel');if(np&&!np.hidden){tutupNotifikasi();var nb=document.getElementById('notifBtn');if(nb)nb.focus();}
var ak=document.getElementById('akunPanel');if(ak&&!ak.hidden){tutupAkun();var ab=document.getElementById('akunBtn');if(ab)ab.focus();}}});
</script>${extra}</body></html>`;
}

export function loginPage(pesan = '', namaSekolah = namaSekolahTampil()): string {
  return layout(
    'Masuk',
    null,
    `<div class="card" style="max-width:420px;margin:40px auto"><h1>Masuk GezyPiket</h1>
    <p class="muted">${esc(namaSekolah)} — masuk dengan akun GezyLogin, atau username + kata sandi lokal untuk admin, guru, murid, dan orang tua.</p>
    ${pesan ? `<p style="color:var(--bad)">${esc(pesan)}</p>` : ''}
    <form method="post" action="/login">
    <label>Username</label><input name="username" autocomplete="username" required>
    <label>Kata sandi</label>${fieldSandi('name="password" autocomplete="current-password" required')}
    <div style="margin-top:14px"><button class="btn" style="width:100%">Masuk</button></div></form>
    <p class="muted" style="text-align:center;margin:14px 0 8px">atau</p>
    <a class="btn ghost" style="width:100%" href="/auth/sso/start">Masuk dengan GezyLogin</a>
    <p class="muted">Murid: username = NIS. Lupa kata sandi? Minta reset ke admin atau wali kelas.</p></div>`,
    '',
    namaSekolah,
  );
}

export function dashboardPage(user: Row, data: any): string {
  const kartu: Record<string, string> = {
    ADMIN: 'Kelola master data, pengguna, jadwal piket, dan pengaturan di menu Admin.',
    GURU: data.hanyaLihat
      ? 'Anda pengawas/kepala sekolah: lihat kehadiran semua kelas di Absensi Siswa, Perlu Dihubungi, dan Rekap — tanpa mengubah data.'
      : 'Pindai kartu murid dari menu Scan — tanpa memilih jadwal; atau lihat Absensi Siswa dan Rekap.',
    MURID: 'Anda hanya melihat kehadiran harian dan status kartu Anda sendiri.',
    ORTU: 'Anda hanya melihat kehadiran harian anak yang terhubung dengan akun Anda.',
  };
  const r = data.ringkasan;
  // Kartu warna-warni teks di tengah (1.17.4, pola GezyAsko 0.2.1):
  // enam status kehadiran hari ini, hitungan hanya murid aktif pada
  // kelas periode berjalan (ringkasanHarian menyaring kelas periode
  // lama/mendatang); label periode ditampilkan bila diketahui.
  const kartuStat = (ikon: string, angka: number, label: string) =>
    `<div class="stat"><span class="stat-icon">${ikon}</span><div><b>${angka}</b><span>${label}</span></div></div>`;
  const ringkasan = r
    ? `<div class="card"><h2>Kehadiran hari ini — semua kelas</h2>
  <p class="muted">${data.periodeAktif
    ? `Periode aktif: <b>${esc(data.periodeAktif)}</b> · hitungan hanya murid aktif pada periode ini, dari ${r.total} murid aktif.`
    : `Hitungan murid aktif hari ini, dari ${r.total} murid aktif.`}</p>
  <div class="cards">
  ${kartuStat('✅', r.hadir, 'Hadir')}
  ${kartuStat('⏰', r.terlambat, 'Terlambat')}
  ${kartuStat('🤒', r.sakit, 'Sakit')}
  ${kartuStat('📝', r.izin, 'Izin')}
  ${kartuStat('❌', r.alpa, 'Alpa')}
  ${kartuStat('❓', r.belum, 'Belum absen')}
  </div>
  <p class="muted">Belum absen = murid aktif belum berstatus akhir hari ini (bukan Alpa). Status akhir diputuskan guru piket bertugas.</p>
  <a class="btn" href="/absensi?filter=belum">Buka Absensi Siswa</a></div>`
    : '';
  const kelasWali = Array.isArray(data.kelasWali) && data.kelasWali.length
    ? `<div class="card"><h2>Kelas yang Anda walikan</h2>
  <table><tr><th>Kelas</th><th>Belum</th><th>Hadir</th><th>S/I/A</th><th></th></tr>
  ${data.kelasWali.map((k: any) => `<tr><td>${esc(k.kelas)}</td><td>${k.belum}</td><td>${k.hadir + k.terlambat}</td><td>${k.sakit}/${k.izin}/${k.alpa}</td><td><a href="/absensi?kelasId=${k.kelas_id}&filter=belum">Absensi</a> · <a href="/rekap?kelasId=${k.kelas_id}">Rekap</a></td></tr>`).join('')}
  </table></div>`
    : '';
  const labelKategori: Record<string, string> = {
    SAKIT: 'Sakit', KEPENTINGAN_KELUARGA: 'Kepentingan keluarga', LAINNYA: 'Lainnya',
  };
  const izinHariIni = Array.isArray(data.izinHariIni)
    ? `<div class="card"><h2>Izin pulang hari ini (${data.izinHariIni.length})</h2>
  ${data.izinHariIni.length
    ? `<table><tr><th>Murid</th><th>Kelas</th><th>Jam keluar</th><th>Kategori</th><th>Wali</th></tr>
  ${data.izinHariIni.map((r: any) => `<tr><td>${esc(r.murid_nama)}</td><td>${esc(r.kelas_nama)}</td><td>${esc(String(r.jam_keluar).slice(0, 5))}</td><td>${esc(labelKategori[r.kategori] || r.kategori)}</td><td>${r.wali_diketahui_at ? '<span class="pill ok">Diketahui</span>' : '<span class="pill warn">Belum diketahui</span>'}</td></tr>`).join('')}
  </table>`
    : '<p class="muted">Belum ada izin pulang hari ini.</p>'}
  <p style="margin-top:10px"><a class="btn" href="/izin-pulang">Buka Izin Pulang</a></p></div>`
    : '';
  const izinWali = Array.isArray(data.izinWaliBelumDiketahui) && data.izinWaliBelumDiketahui.length
    ? `<div class="card"><h2>Izin pulang murid kelas Anda — belum Anda ketahui (${data.izinWaliBelumDiketahui.length})</h2>
  ${data.izinWaliBelumDiketahui.map((r: any) => `<div class="murid-absen"><div class="identitas">
    <b>${esc(r.murid_nama)}</b> <span class="pill warn">Belum diketahui wali</span><br>
    <span class="muted">${esc(r.nis)} · Kelas ${esc(r.kelas_nama)} · ${esc(String(r.tanggal).slice(0, 10))}
    jam ${esc(String(r.jam_keluar).slice(0, 5))} · ${esc(labelKategori[r.kategori] || r.kategori)}</span><br>
    ${esc(r.alasan)}</div>
    <form method="post" action="/izin-pulang/${r.id}/diketahui" style="flex:none">
    <input type="hidden" name="kembali" value="/">
    <button class="btn ok">Sudah mengetahui</button></form></div>`).join('')}
  <p style="margin-top:10px"><a href="/izin-pulang">Lihat semua izin pulang</a></p></div>`
    : '';
  const perluDihubungi = data.perluDihubungi
    ? `<div class="card"><h2>Perlu Dihubungi hari ini</h2>
  <p><span class="pill ${data.perluDihubungi.total ? 'warn' : 'ok'}">${data.perluDihubungi.total} murid perlu dihubungi</span>
  <span class="pill ${data.perluDihubungi.belumDihubungi ? 'bad' : 'ok'}">${data.perluDihubungi.belumDihubungi} belum dihubungi</span></p>
  <p class="muted">${data.perluDihubungi.belum} Belum Absen lewat jam batas ${esc(data.perluDihubungi.jamBatas)} ·
  ${data.perluDihubungi.alpa} Alpa · ${data.perluDihubungi.terlambat} Terlambat${data.perluDihubungi.lingkupWali ? ' — murid kelas yang Anda walikan' : ''}.
  Kirim WA per murid ke orang tua/murid dengan teks siap kirim.</p>
  <a class="btn" href="/perlu-dihubungi">Buka Perlu Dihubungi</a></div>`
    : '';
  // Sapaan + status piket (1.8.0): guru selalu, admin hanya bila
  // terjadwal piket; murid/ortu tetap "Halo, <nama>".
  const sapaan = data.sapaan as
    | { judul: string; statusPiket: string | null; piketHariIni: boolean }
    | undefined;
  const kartuSapaan = sapaan
    ? `<div class="card"><h1>${esc(sapaan.judul)}</h1>${sapaan.statusPiket ? `<p><span class="pill ${sapaan.piketHariIni ? 'ok' : ''}">${esc(sapaan.statusPiket)}</span></p>` : ''}<p class="muted">${kartu[user.peran] || ''}</p></div>`
    : `<div class="card"><h1>Halo, ${esc(user.nama)}</h1><p class="muted">${kartu[user.peran] || ''}</p></div>`;
  return `${kartuSapaan}
  ${data.piketHariIni ? `<div class="card"><h2>${data.piketCadangan ? 'Anda piket cadangan hari ini (admin)' : 'Anda piket hari ini'}</h2><p>Buka <a href="/absensi">Absensi Siswa</a> untuk absensi manual halaman kelas (tandai H/S/I/A, bawaan H) dan daftar Belum Absen.</p></div>` : ''}
  ${perluDihubungi}
  ${ringkasan}
  ${izinWali}
  ${izinHariIni}
  ${kelasWali}
  ${data.hariIni ? `<div class="card"><h2>Kehadiran Anda hari ini</h2><p>${esc(data.hariIni)}</p><p class="muted">Kehadiran per jam pelajaran ada di GezyTeach.</p></div>` : ''}`;
}
