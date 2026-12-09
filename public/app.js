// muse-piket — logika halaman Scan: kamera QR + antrean luring (IndexedDB).
// Setiap scan disimpan dulu di antrean, baru dikirim; kirim ulang idempoten via clientScanId.
let sesiId = null;
let qrScanner = null;
let mengirim = false;

const $ = (id) => document.getElementById(id);
function uuid() {
  return (crypto.randomUUID ? crypto.randomUUID() : 'id-' + Date.now() + '-' + Math.random().toString(16).slice(2));
}
function bunyi(ok) {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.frequency.value = ok === true ? 880 : ok === 'sudah' ? 520 : 220;
    o.connect(g); g.connect(ctx.destination);
    o.start(); g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.25); o.stop(ctx.currentTime + 0.25);
    if (navigator.vibrate) navigator.vibrate(ok === true ? 60 : 120);
  } catch (e) { /* bunyi opsional */ }
}
function flash(teks, kelas) {
  const el = $('flash');
  el.textContent = teks;
  el.className = kelas;
  el.style.display = 'block';
  setTimeout(() => { el.style.display = 'none'; }, 1500);
}

// --- IndexedDB: antrean scan luring ---
let dbp = null;
function db() {
  if (dbp) return dbp;
  dbp = new Promise((res, rej) => {
    const req = indexedDB.open('muse-piket', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('antrean', { keyPath: 'clientScanId' });
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });
  return dbp;
}
async function simpanAntrean(item) {
  const d = await db();
  return new Promise((res, rej) => {
    const tx = d.transaction('antrean', 'readwrite');
    tx.objectStore('antrean').put(item);
    tx.oncomplete = res; tx.onerror = () => rej(tx.error);
  });
}
async function ambilAntrean() {
  const d = await db();
  return new Promise((res, rej) => {
    const req = d.transaction('antrean', 'readonly').objectStore('antrean').getAll();
    req.onsuccess = () => res(req.result || []);
    req.onerror = () => rej(req.error);
  });
}
async function hapusAntrean(id) {
  const d = await db();
  return new Promise((res) => {
    const tx = d.transaction('antrean', 'readwrite');
    tx.objectStore('antrean').delete(id);
    tx.oncomplete = res; tx.onerror = res;
  });
}
async function perbaruiLabelAntrean() {
  const items = await ambilAntrean().catch(() => []);
  $('antrean').textContent = 'Antrean luring: ' + items.length + ' menunggu terkirim';
}

async function kirimScan(item, dariAntrean) {
  try {
    const r = await fetch('/api/scan', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(item),
    });
    const data = await r.json();
    if (!r.ok) {
      flash(data.error || 'Gagal mengirim', 'flash-bad');
      bunyi(false);
      return false;
    }
    if (data.hasil === 'HADIR' || data.hasil === 'TERLAMBAT') {
      flash(data.nama + ' — ' + (data.hasil === 'TERLAMBAT' ? 'Terlambat ' : 'Hadir ') + (data.jamHadir || ''), data.hasil === 'TERLAMBAT' ? 'flash-warn' : 'flash-ok');
      bunyi(true);
    } else if (data.hasil === 'SUDAH_TERCATAT') {
      flash(data.nama + ' — sudah tercatat', 'flash-warn');
      bunyi('sudah');
    } else {
      flash((data.nama ? data.nama + ' — ' : '') + data.hasil, 'flash-bad');
      bunyi(false);
    }
    $('hitung').textContent = (data.sudah ?? '?') + ' / ' + (data.total ?? '?');
    muatBelum();
    return true;
  } catch (e) {
    // Sinyal buruk: simpan ke antrean, kirim lagi nanti.
    if (!dariAntrean) await simpanAntrean(item);
    await perbaruiLabelAntrean();
    flash('Luring — scan disimpan, akan terkirim otomatis', 'flash-warn');
    return false;
  }
}

async function prosesAntrean() {
  if (mengirim) return;
  mengirim = true;
  try {
    const items = await ambilAntrean();
    for (const it of items) {
      const ok = await kirimScan(it, true);
      if (ok) await hapusAntrean(it.clientScanId);
      else break; // masih luring, berhenti dulu
    }
  } finally {
    mengirim = false;
    await perbaruiLabelAntrean();
  }
}

async function scanToken(token) {
  if (!sesiId || !token) return;
  const item = { sesiId, token: token.trim(), clientScanId: uuid(), scannedAt: new Date().toISOString() };
  const ok = await kirimScan(item, false);
  if (!ok && navigator.onLine === false) await perbaruiLabelAntrean();
}

async function muatBelum() {
  if (!sesiId) return;
  try {
    const r = await fetch('/api/sesi/' + sesiId + '/kehadiran');
    const data = await r.json();
    if (!data.ok) return;
    const belum = data.kehadiran.filter((k) => k.status === 'BELUM_ABSEN');
    const sudah = data.kehadiran.length - belum.length;
    $('hitung').textContent = sudah + ' / ' + data.kehadiran.length;
    $('daftarBelum').textContent = belum.length ? belum.map((k) => k.nama).join(', ') : 'Semua sudah tercatat.';
  } catch (e) { /* abaikan */ }
}

document.addEventListener('DOMContentLoaded', () => {
  const btnMulai = $('btnMulai');
  if (!btnMulai) return;
  btnMulai.addEventListener('click', async () => {
    const jadwalId = Number($('jadwal').value);
    const tanggal = $('tanggal').value;
    if (!jadwalId) { alert('Tidak ada jadwal hari ini'); return; }
    const r = await fetch('/api/sesi', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jadwalId, tanggal }),
    });
    const data = await r.json();
    if (!data.ok) { alert(data.error || 'Gagal membuka sesi'); return; }
    sesiId = data.sesiId;
    $('areaScan').style.display = 'block';
    btnMulai.disabled = true;
    await muatBelum();
    await prosesAntrean();
    // Kamera
    try {
      if (window.Html5Qrcode) {
        qrScanner = new Html5Qrcode('reader');
        let lastToken = '', lastAt = 0;
        await qrScanner.start(
          { facingMode: 'environment' },
          { fps: 10, qrbox: { width: 250, height: 250 } },
          (decoded) => {
            const now = Date.now();
            if (decoded === lastToken && now - lastAt < 2000) return; // abaikan pantulan yang sama
            lastToken = decoded; lastAt = now;
            scanToken(decoded);
          },
          () => {},
        );
      } else {
        $('reader').innerHTML = '<p style="color:#fff;padding:20px">Kamera QR tidak tersedia di peramban ini — pakai kolom token manual di bawah.</p>';
      }
    } catch (e) {
      $('reader').innerHTML = '<p style="color:#fff;padding:20px">Kamera tidak bisa dibuka (' + e + ') — pakai kolom token manual di bawah.</p>';
    }
  });
  $('btnToken').addEventListener('click', () => {
    const t = $('tokenManual').value;
    $('tokenManual').value = '';
    scanToken(t);
  });
  $('tokenManual').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); $('btnToken').click(); }
  });
  $('btnSelesai').addEventListener('click', async () => {
    if (!sesiId) return;
    await prosesAntrean();
    await fetch('/api/sesi/' + sesiId + '/selesai', { method: 'POST' });
    alert('Sesi selesai. Murid yang belum terpindai tetap Belum absen — selesaikan lewat guru piket di halaman Absensi Siswa.');
    location.href = '/absensi';
  });
  window.addEventListener('online', prosesAntrean);
  setInterval(prosesAntrean, 15000);
  perbaruiLabelAntrean();
});
