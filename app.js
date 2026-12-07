/* =========================================================
   BUZ PİSTİ – Seansa Göre Ayakkabı Numarası Seçimi
   Veriler tarayıcının IndexedDB veritabanında gün sonuna kadar tutulur.
   Yeni bir güne geçildiğinde eski günün verileri otomatik temizlenir.
   ========================================================= */

// ==================== SABİTLER ====================
// 11.00 – 22.00 arası seanslar (4 satır x 3 sütun = 12 kutu)
const SESSION_HOURS = [
  '11.00', '12.00', '13.00',
  '14.00', '15.00', '16.00',
  '17.00', '18.00', '19.00',
  '20.00', '21.00', '22.00'
];

// Ayakkabı numaraları ve başlangıç stokları (5 satır x 4 sütun = 20 kutu)
const INITIAL_STOCKS = {
  26: 2, 27: 2, 28: 1, 29: 1,
  30: 2, 31: 2, 32: 5, 33: 5,
  34: 4, 35: 4, 36: 8, 37: 6,
  38: 8, 39: 5, 40: 6, 41: 4,
  42: 6, 43: 5, 44: 3, 45: 4,
  46: 1
};
const SIZES = Object.keys(INITIAL_STOCKS).map(Number).sort((a, b) => a - b);
const GRID_COLS = 4;

const DB_NAME = 'buzPistiDB';
const DB_VERSION = 1;
const AUTO_SHRINK_MS = 1500; // işlem sonrası kutunun küçülme süresi
const CACHE_KEY = 'buzPisti_cache_v1'; // localStorage önbellek anahtarı

// ==================== DURUM ====================
let db = null;
const state = {
  activeSession: null,  // '11.00' vb.
  given: {},            // { '11.00': { 26: 1, 27: 0, ... }, ... }
  expandedSize: null
};
let shrinkTimer = null;

// ==================== YARDIMCILAR ====================
function todayKey() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function $(id) { return document.getElementById(id); }

function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove('show'), 1600);
}

function getGiven(session, size) {
  return (state.given[session] && state.given[session][size]) || 0;
}

function getRemaining(session, size) {
  return INITIAL_STOCKS[size] - getGiven(session, size);
}

// ==================== ÖNBELLEK (localStorage) ====================
// Her ekleme/çıkarma işleminde senkron olarak yazılır; sayfa yenilense
// (hatta IndexedDB yazımı bitmeden kapansa) bile veriler kaybolmaz.
function saveCache() {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({
      date: todayKey(),
      activeSession: state.activeSession,
      given: state.given,
      updatedAt: Date.now()
    }));
  } catch (err) {
    console.error('Önbellek yazılamadı:', err);
  }
}

function loadCache() {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (!data || data.date !== todayKey()) {   // önceki güne aitse sil
      localStorage.removeItem(CACHE_KEY);
      return null;
    }
    return data;
  } catch (err) {
    console.error('Önbellek okunamadı:', err);
    return null;
  }
}

function clearCache() {
  try { localStorage.removeItem(CACHE_KEY); } catch (e) { /* yoksay */ }
}

// Önbellekteki seans verilerini IndexedDB'ye eşitle
function syncCacheToDB() {
  if (!db) return Promise.resolve();
  const t = tx('sessions', 'readwrite');
  const store = t.objectStore('sessions');
  Object.keys(state.given).forEach((session) => {
    store.put({ session, date: todayKey(), given: state.given[session] });
  });
  return new Promise((res, rej) => { t.oncomplete = res; t.onerror = () => rej(t.error); });
}

// ==================== VERİTABANI (IndexedDB) ====================
function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const d = e.target.result;
      if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta', { keyPath: 'key' });
      // Her seans için verilen ayakkabı sayıları
      if (!d.objectStoreNames.contains('sessions')) d.createObjectStore('sessions', { keyPath: 'session' });
      // Tüm işlem geçmişi (ekleme / iptal)
      if (!d.objectStoreNames.contains('transactions')) {
        d.createObjectStore('transactions', { keyPath: 'id', autoIncrement: true });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function tx(storeNames, mode = 'readonly') {
  return db.transaction(storeNames, mode);
}

function reqToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

// Gün değiştiyse tüm verileri temizle (gün sonu sıfırlama)
async function ensureToday() {
  if (!db) return false;
  const today = todayKey();
  const meta = await reqToPromise(tx('meta').objectStore('meta').get('date'));
  if (!meta || meta.value !== today) {
    const t = tx(['meta', 'sessions', 'transactions'], 'readwrite');
    t.objectStore('sessions').clear();
    t.objectStore('transactions').clear();
    t.objectStore('meta').put({ key: 'date', value: today });
    await new Promise((res, rej) => { t.oncomplete = res; t.onerror = () => rej(t.error); });
    state.given = {};
    if (state.activeSession) state.given[state.activeSession] = {};
    clearCache();
    saveCache();
    return true;
  }
  return false;
}

async function loadAll() {
  const rows = await reqToPromise(tx('sessions').objectStore('sessions').getAll());
  state.given = {};
  rows.forEach((r) => { state.given[r.session] = r.given || {}; });
}

function saveChange(session, size, type) {
  if (!db) return Promise.resolve(); // DB yoksa veri zaten önbellekte
  const t = tx(['sessions', 'transactions'], 'readwrite');
  t.objectStore('sessions').put({ session, date: todayKey(), given: state.given[session] });
  t.objectStore('transactions').add({
    date: todayKey(),
    time: new Date().toISOString(),
    session,
    size,
    type,                                   // 'ekle' | 'iptal'
    remaining: getRemaining(session, size)
  });
  return new Promise((res, rej) => { t.oncomplete = res; t.onerror = () => rej(t.error); });
}

// ==================== SEANS EKRANI ====================
function renderSessions() {
  const nowHour = new Date().getHours();
  $('session-grid').innerHTML = SESSION_HOURS.map((h) => {
    const hourNum = parseInt(h, 10);
    const totalGiven = SIZES.reduce((s, size) => s + getGiven(h, size), 0);
    let cls = 'session-box';
    if (hourNum < nowHour) cls += ' past';
    if (hourNum === nowHour) cls += ' current';
    return `
      <div class="${cls}" data-session="${h}">
        <div class="hour">${h}</div>
        <div class="info">${totalGiven > 0 ? totalGiven + ' ayakkabı verildi' : 'Seans'}</div>
      </div>`;
  }).join('');
}

function selectSession(session) {
  state.activeSession = session;
  if (!state.given[session]) state.given[session] = {};
  $('step-sessions').classList.add('hidden');
  $('step-sizes').classList.remove('hidden');
  $('btn-back').classList.remove('hidden');
  $('subtitle').textContent = `${session} Seansı`;
  $('active-session-label').textContent = `${session} Seansı`;
  saveCache();
  renderSizes();
}

function backToSessions() {
  shrinkBox();
  state.activeSession = null;
  $('step-sizes').classList.add('hidden');
  $('step-sessions').classList.remove('hidden');
  $('btn-back').classList.add('hidden');
  $('subtitle').textContent = 'Seans seçiniz';
  saveCache();
  renderSessions();
}

// ==================== AYAKKABI EKRANI ====================
function renderSizes() {
  const s = state.activeSession;
  $('size-grid').innerHTML = SIZES.map((size, i) => {
    const row = Math.floor(i / GRID_COLS);
    const col = i % GRID_COLS;
    return `
      <div class="size-cell row-${row} col-${col}">
        <div class="size-box" id="box-${size}" data-size="${size}">
          <div class="num">${size}</div>
          <div class="left"></div>
          <div class="controls">
            <button type="button" class="btn-minus" data-action="iptal" title="İptal">&minus;</button>
            <button type="button" class="btn-plus" data-action="ekle" title="Ayakkabı ekle">+</button>
          </div>
        </div>
      </div>`;
  }).join('');
  SIZES.forEach((size) => updateBox(size));
  updateSummary();
}

function updateBox(size) {
  const s = state.activeSession;
  const box = $(`box-${size}`);
  if (!box) return;
  const left = getRemaining(s, size);
  box.querySelector('.left').textContent = `Kalan: ${left}`;
  box.classList.toggle('out', left <= 0);
  box.classList.toggle('low', left > 0 && left <= 2);
  box.querySelector('.btn-plus').disabled = left <= 0;
  box.querySelector('.btn-minus').disabled = getGiven(s, size) <= 0;
}

function updateSummary() {
  const s = state.activeSession;
  const given = SIZES.reduce((a, size) => a + getGiven(s, size), 0);
  const left = SIZES.reduce((a, size) => a + getRemaining(s, size), 0);
  $('sum-given').textContent = given;
  $('sum-left').textContent = left;
}

// Kutuyu büyüt
function expandBox(size) {
  if (state.expandedSize === size) return;
  shrinkBox();
  state.expandedSize = size;
  $(`box-${size}`).classList.add('expanded');
  $('backdrop').classList.remove('hidden');
}

// Kutuyu küçült
function shrinkBox() {
  clearTimeout(shrinkTimer);
  if (state.expandedSize !== null) {
    const box = $(`box-${state.expandedSize}`);
    if (box) box.classList.remove('expanded');
  }
  state.expandedSize = null;
  $('backdrop').classList.add('hidden');
}

async function handleAction(size, action) {
  const s = state.activeSession;
  // Gece yarısı geçtiyse önce sıfırla
  if (await ensureToday()) {
    toast('Yeni gün başladı, veriler sıfırlandı.');
    renderSizes();
    shrinkBox();
    return;
  }

  const given = getGiven(s, size);
  if (action === 'ekle') {
    if (getRemaining(s, size) <= 0) { toast(`${size} numara stokta yok!`); return; }
    state.given[s][size] = given + 1;
  } else {
    if (given <= 0) { toast('İptal edilecek ayakkabı yok.'); return; }
    state.given[s][size] = given - 1;
  }

  saveCache();          // önce senkron önbelleğe yaz (yenilemede kaybolmasın)
  updateBox(size);
  updateSummary();

  try {
    await saveChange(s, size, action);
    toast(action === 'ekle' ? `${size} No verildi (Kalan: ${getRemaining(s, size)})` : `${size} No iptal edildi (Kalan: ${getRemaining(s, size)})`);
  } catch (err) {
    console.error(err);
    toast('Kayıt hatası!');
  }

  // İşlem bittiğinde kutu küçülür (art arda basışlarda süre yenilenir)
  clearTimeout(shrinkTimer);
  shrinkTimer = setTimeout(shrinkBox, AUTO_SHRINK_MS);
}

// ==================== OLAYLAR ====================
function bindEvents() {
  $('session-grid').addEventListener('click', (e) => {
    const box = e.target.closest('.session-box');
    if (box) selectSession(box.dataset.session);
  });

  $('size-grid').addEventListener('click', (e) => {
    const box = e.target.closest('.size-box');
    if (!box) return;
    const size = Number(box.dataset.size);
    const btn = e.target.closest('button[data-action]');
    if (btn) {
      e.stopPropagation();
      handleAction(size, btn.dataset.action);
      return;
    }
    expandBox(size);
  });

  $('backdrop').addEventListener('click', shrinkBox);
  $('btn-back').addEventListener('click', backToSessions);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') shrinkBox(); });

  // Uygulama açık kalırsa gün değişimini kontrol et
  setInterval(async () => {
    if (!db && !loadCache()) {               // DB yoksa sadece önbellekle gün kontrolü
      state.given = {};
      if (state.activeSession) state.given[state.activeSession] = {};
      saveCache();
      if (state.activeSession) renderSizes(); else renderSessions();
      return;
    }
    if (await ensureToday()) {
      toast('Yeni gün başladı, veriler sıfırlandı.');
      if (state.activeSession) renderSizes(); else renderSessions();
    }
  }, 60 * 1000);
}

// ==================== BAŞLAT ====================
async function init() {
  $('date-pill').textContent = new Date().toLocaleDateString('tr-TR');
  bindEvents();

  // 1) Önce önbellekten anında yükle
  const cache = loadCache();
  if (cache) state.given = cache.given || {};

  // 2) IndexedDB'yi aç; önbellek yoksa verileri oradan al, varsa DB'yi eşitle
  try {
    db = await openDB();
    await ensureToday();
    if (cache) {
      state.given = cache.given || {};
      await syncCacheToDB();
    } else {
      await loadAll();
      saveCache();
    }
  } catch (err) {
    console.error('Veritabanı açılamadı:', err);
    if (!cache) toast('Veritabanı açılamadı, veriler sadece önbellekte tutulacak.');
  }

  // 3) Yenilemeden önce açık olan seansa geri dön
  if (cache && cache.activeSession && SESSION_HOURS.includes(cache.activeSession)) {
    selectSession(cache.activeSession);
  } else {
    renderSessions();
  }
}

// Sayfa kapanırken / yenilenirken son durumu önbelleğe yaz
window.addEventListener('pagehide', saveCache);
window.addEventListener('beforeunload', saveCache);

document.addEventListener('DOMContentLoaded', init);
