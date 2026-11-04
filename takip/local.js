/* Emanet Takip – yerel veri katmanı: veriler telefonun hafızasında (IndexedDB) saklanır,
   seçilen klasöre otomatik yedek alınır. Eski Supabase fonksiyonlarının (et_*) yerel karşılığı. */
'use strict';
const APP = window.AndroidApp || null;          // Android uygulamasının köprüsü (tarayıcıda yok)
const LDB = (() => {
  let idb = null, db = null;
  const empty = () => ({ v: 1, seq: 1, cfg: {}, firms: [], products: [], shipments: [], moves: [] });
  function open() {
    return new Promise((res, rej) => {
      const r = indexedDB.open('emanet-takip', 1);
      r.onupgradeneeded = () => { const d = r.result; ['kv', 'photos'].forEach(s => { if (!d.objectStoreNames.contains(s)) d.createObjectStore(s); }); };
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error || new Error('Hafıza açılamadı'));
    });
  }
  function req(store, mode, fn) {
    return new Promise((res, rej) => {
      const t = idb.transaction(store, mode), r = fn(t.objectStore(store));
      let out; if (r) r.onsuccess = () => { out = r.result; };
      t.oncomplete = () => res(out); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error || new Error('Kayıt yapılamadı'));
    });
  }
  const kvGet = k => req('kv', 'readonly', s => s.get(k));
  const kvSet = (k, v) => req('kv', 'readwrite', s => s.put(v, k));
  const photoGet = id => req('photos', 'readonly', s => s.get(Number(id)));
  const photoSet = (id, d) => req('photos', 'readwrite', s => d ? s.put(d, Number(id)) : s.delete(Number(id)));
  const photoKeys = () => req('photos', 'readonly', s => s.getAllKeys());
  async function init() {
    if (db) return;
    idb = await open();
    db = (await kvGet('db')) || empty();
    try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) { /* yoksay */ }
  }
  async function save() { await kvSet('db', db); Yedek.plan(); }
  const nextId = () => db.seq++;
  const now = () => new Date().toISOString();
  const nOrNull = v => (v === '' || v == null || !isFinite(Number(v))) ? null : Number(v);
  const txt = v => String(v ?? '').trim();
  async function hash(p) {
    const s = 'emanet-takip:' + p;
    try {
      const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
      return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
    } catch (e) { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) | 0; return 'x' + h; }
  }
  const byName = (a, b) => String(a.name).localeCompare(String(b.name), 'tr');
  const fail = m => { throw new Error(m); };

  const F = {
    async et_login({ p_pass }) { return !db.cfg.pass || (await hash(p_pass || '')) === db.cfg.pass; },
    async et_data() {
      const ph = await photoKeys();
      return {
        firms: db.firms.slice().sort(byName),
        products: db.products.slice().sort((a, b) => String(a.code).localeCompare(String(b.code), 'tr') || byName(a, b)),
        shipments: db.shipments.slice().sort((a, b) => String(b.ship_date).localeCompare(String(a.ship_date)) || b.id - a.id),
        moves: db.moves.slice().sort((a, b) => String(b.move_date).localeCompare(String(a.move_date)) || b.id - a.id),
        photos: ph.map(Number), ai: !!db.cfg.gemini_key,
      };
    },
    async et_save_firm({ p_id, p_name }) {
      const name = txt(p_name); if (!name) fail('Firma adı boş olamaz');
      if (db.firms.some(f => f.id !== p_id && f.name.toLocaleLowerCase('tr') === name.toLocaleLowerCase('tr'))) fail('Bu firma zaten var');
      if (p_id) { const f = db.firms.find(x => x.id === p_id) || fail('Firma bulunamadı'); f.name = name; }
      else db.firms.push({ id: p_id = nextId(), name, logo: null, created_at: now() });
      await save(); return p_id;
    },
    async et_delete_firm({ p_id }) {
      if (db.products.some(p => p.firm_id === p_id) || db.shipments.some(s => s.firm_id === p_id)) fail('Firmanın ürünü veya sevkiyatı var; önce onları silin');
      db.firms = db.firms.filter(f => f.id !== p_id); await save();
    },
    async et_save_firm_logo({ p_id, p_data }) {
      const f = db.firms.find(x => x.id === p_id) || fail('Firma bulunamadı');
      f.logo = p_data || null; await save();
    },
    async et_save_product({ p }) {
      const name = txt(p.name); if (!name) fail('Ürün adı boş olamaz');
      if (!p.firm_id) fail('Firma seçin');
      const pack = nOrNull(p.pack) || null, hard = nOrNull(p.hard) || null;
      if (hard && !pack) fail('Sertleştirici için önce teneke litresini girin');
      const v = { firm_id: Number(p.firm_id), code: txt(p.code), name, pack, hard, opening: Number(p.opening) || 0, warn: Number(p.warn) || 0 };
      let id = p.id;
      if (id) Object.assign(db.products.find(x => x.id === id) || fail('Ürün bulunamadı'), v);
      else db.products.push({ id: id = nextId(), ...v, created_at: now() });
      await save(); return id;
    },
    async et_delete_product({ p_id }) {
      if (db.shipments.some(s => s.items.some(i => i.product_id === p_id))) fail('Bu ürünün sevkiyatı var; önce sevkiyatları silin');
      db.products = db.products.filter(p => p.id !== p_id); db.moves = db.moves.filter(m => m.product_id !== p_id); await save();
    },
    async et_save_shipment({ p }) {
      const firm = Number(p.firm_id); if (!firm) fail('Firma seçin');
      const items = p.items || []; if (!items.length) fail('En az bir ürün ekleyin');
      items.forEach(it => {
        if (!db.products.some(x => x.id === Number(it.product_id) && x.firm_id === firm)) fail('Ürün bu firmaya ait değil');
        const b = Number(it.boya) || 0, s = Number(it.sert) || 0; if (b < 0 || s < 0 || b + s <= 0) fail('Miktar geçersiz');
      });
      let s = p.id ? db.shipments.find(x => x.id === p.id) : null;
      if (p.id && !s) fail('Sevkiyat bulunamadı');
      if (!s) { s = { id: nextId(), created_at: now() }; db.shipments.push(s); }
      Object.assign(s, { firm_id: firm, ship_date: txt(p.ship_date).slice(0, 10) || s.ship_date || today(), irsaliye: txt(p.irsaliye), note: txt(p.note) });
      s.items = items.map(it => ({ id: nextId(), shipment_id: s.id, product_id: Number(it.product_id), teneke: nOrNull(it.teneke), boya: Number(it.boya) || 0, sert: Number(it.sert) || 0 }));
      await save(); return s.id;
    },
    async et_delete_shipment({ p_id }) { db.shipments = db.shipments.filter(s => s.id !== p_id); await photoSet(p_id, null); await save(); },
    async et_save_move({ p }) {
      if (!db.products.some(x => x.id === Number(p.product_id))) fail('Ürün bulunamadı');
      if (!(Number(p.qty))) fail('Miktar giriniz');
      const id = nextId();
      db.moves.push({ id, product_id: Number(p.product_id), move_date: txt(p.move_date).slice(0, 10) || today(), qty: Number(p.qty), note: txt(p.note), created_at: now() });
      await save(); return id;
    },
    async et_delete_move({ p_id }) { db.moves = db.moves.filter(m => m.id !== p_id); await save(); },
    async et_set_pass({ p_new }) {
      if (p_new === '') { delete db.cfg.pass; await save(); return; }
      if (String(p_new || '').length < 4) fail('Yeni şifre en az 4 karakter olmalı');
      db.cfg.pass = await hash(p_new); await save();
    },
    async et_get_ai_key() { return db.cfg.gemini_key || null; },
    async et_set_ai_key({ p_key }) { const k = txt(p_key); if (k) db.cfg.gemini_key = k; else delete db.cfg.gemini_key; await save(); },
    async et_save_photo({ p_id, p_data }) { await photoSet(p_id, p_data || null); Yedek.dirty(p_id); Yedek.plan(); },
    async et_get_photo({ p_id }) { return (await photoGet(p_id)) || null; },
  };

  return {
    init,
    async call(fn, params = {}) { await init(); const f = F[fn]; if (!f) throw new Error('Bilinmeyen işlem: ' + fn); return f(params); },
    hasPass: () => !!(db && db.cfg.pass),
    isEmpty: () => !db || (!db.firms.length && !db.products.length && !db.shipments.length),
    // ---- yedek ----
    async dump(withPhotos) {
      await init();
      const out = { app: 'emanet-takip', surum: 1, tarih: now(), db };
      if (withPhotos) { out.photos = {}; for (const k of await photoKeys()) out.photos[k] = await photoGet(k); }
      return out;
    },
    photoKeys: async () => { await init(); return (await photoKeys()).map(Number); },
    photoGet: async id => { await init(); return photoGet(id); },
    photoSet: async (id, d) => { await init(); return photoSet(id, d); },
    async restore(obj) {
      await init();
      if (!obj || obj.app !== 'emanet-takip' || !obj.db || !Array.isArray(obj.db.firms)) throw new Error('Bu dosya Emanet Takip yedeği değil');
      const d = Object.assign(empty(), obj.db);
      const ids = [...d.firms, ...d.products, ...d.shipments, ...d.moves, ...d.shipments.flatMap(s => s.items || [])].map(x => Number(x.id) || 0);
      d.seq = Math.max(Number(d.seq) || 1, ...ids.map(i => i + 1), 1);
      db = d; await kvSet('db', db);
      if (obj.photos) for (const [k, v] of Object.entries(obj.photos)) if (v) await photoSet(k, v);
      Yedek.plan();
    },
  };
})();

/* ---------- Yedekleme: seçilen klasöre otomatik ----------
   Klasörde: EmanetTakip-yedek.json (her değişiklikte güncellenir), Gunluk/EmanetTakip-YYYY-MM-DD.json
   (son 30 gün) ve Belgeler/irsaliye-<no>.jpg|pdf (irsaliye belgeleri, bir kez yazılır). */
const Yedek = (() => {
  const MAIN = 'EmanetTakip-yedek.json';
  let timer = null, running = false, again = false, dirHandle = null;
  const dirty = new Set();   // belgesi yeni değişen sevkiyatlar (dosyası yeniden yazılır)
  const LAST = 'et_son_yedek';
  const lsG = k => { try { return localStorage.getItem(k); } catch (e) { return null; } };
  const lsS = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* yoksay */ } };
  const ext = d => String(d).startsWith('data:application/pdf') ? 'pdf' : 'jpg';
  const b64 = d => String(d).split(',')[1] || '';

  // --- tarayıcı (bilgisayar) için klasör: File System Access API ---
  const fsOk = () => !APP && 'showDirectoryPicker' in window;
  async function handleStore(h) {
    const r = indexedDB.open('emanet-takip', 1);
    await new Promise(res => { r.onsuccess = res; r.onerror = res; });
    if (!r.result) return null;
    return new Promise(res => {
      const t = r.result.transaction('kv', h === undefined ? 'readonly' : 'readwrite'), s = t.objectStore('kv');
      const q = h === undefined ? s.get('yedekKlasor') : s.put(h, 'yedekKlasor');
      q.onsuccess = () => res(h === undefined ? q.result : h); q.onerror = () => res(null);
    });
  }
  async function webDir(ask) {
    if (!dirHandle) dirHandle = await handleStore();
    if (!dirHandle) return null;
    let p = await dirHandle.queryPermission({ mode: 'readwrite' });
    if (p !== 'granted' && ask) p = await dirHandle.requestPermission({ mode: 'readwrite' });
    return p === 'granted' ? dirHandle : null;
  }
  async function webPath(dir, path, create) {
    const parts = path.split('/'); let d = dir;
    for (const s of parts.slice(0, -1)) d = await d.getDirectoryHandle(s, { create });
    return d.getFileHandle(parts[parts.length - 1], { create });
  }

  const io = {
    async name() {
      if (APP) return APP.folderName() || '';
      if (fsOk()) { const h = dirHandle || await handleStore(); return h ? h.name : ''; }
      return '';
    },
    async ready() { if (APP) return !!APP.folderName(); if (fsOk()) return !!(await webDir(false)); return false; },
    async writeText(path, text) {
      if (APP) return APP.writeText(path, text);
      const d = await webDir(false); if (!d) return false;
      const w = await (await webPath(d, path, true)).createWritable(); await w.write(text); await w.close(); return true;
    },
    async writeData(path, dataUrl) {
      if (APP) return APP.writeBase64(path, b64(dataUrl));
      const d = await webDir(false); if (!d) return false;
      const bin = Uint8Array.from(atob(b64(dataUrl)), c => c.charCodeAt(0));
      const w = await (await webPath(d, path, true)).createWritable(); await w.write(bin); await w.close(); return true;
    },
    async exists(path) {
      if (APP) return APP.exists(path);
      const d = await webDir(false); if (!d) return false;
      try { await webPath(d, path, false); return true; } catch (e) { return false; }
    },
    async readText(path) {
      if (APP) return APP.readText(path);
      const d = await webDir(true); if (!d) return null;
      try { return await (await (await webPath(d, path, false)).getFile()).text(); } catch (e) { return null; }
    },
    async readData(path) {
      if (APP) { const s = APP.readBase64(path); return s ? (path.endsWith('.pdf') ? 'data:application/pdf;base64,' : 'data:image/jpeg;base64,') + s : null; }
      const d = await webDir(true); if (!d) return null;
      try { const f = await (await webPath(d, path, false)).getFile(); return await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(f); }); } catch (e) { return null; }
    },
    async list(dir) {
      if (APP) { try { return JSON.parse(APP.list(dir) || '[]'); } catch (e) { return []; } }
      const d = await webDir(false); if (!d) return [];
      try { const sub = await d.getDirectoryHandle(dir); const out = []; for await (const k of sub.keys()) out.push(k); return out; } catch (e) { return []; }
    },
  };

  async function run() {
    if (running) { again = true; return; }
    if (!(await io.ready())) return;
    running = true;
    try {
      const data = await LDB.dump(false);
      const json = JSON.stringify(data);
      if (!(await io.writeText(MAIN, json))) throw new Error('Yedek dosyası yazılamadı');
      const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
      await io.writeText(`Gunluk/EmanetTakip-${d.toISOString().slice(0, 10)}.json`, json);
      if (APP && APP.prune) APP.prune('Gunluk', 'EmanetTakip-', 30);
      // irsaliye belgeleri: henüz yazılmamış olanlar
      const var_ = new Set(await io.list('Belgeler'));
      for (const id of await LDB.photoKeys()) {
        const ph = await LDB.photoGet(id); if (!ph) continue;
        const fn = `irsaliye-${id}.${ext(ph)}`;
        if (dirty.has(id) || !var_.has(fn)) { await io.writeData('Belgeler/' + fn, ph); dirty.delete(id); }
      }
      lsS(LAST, new Date().toISOString());
      document.dispatchEvent(new Event('yedek-alindi'));
    } catch (e) {
      console.error(e);
      document.dispatchEvent(new CustomEvent('yedek-hata', { detail: e.message }));
    } finally {
      running = false;
      if (again) { again = false; plan(); }
    }
  }
  function plan() { clearTimeout(timer); timer = setTimeout(run, 2500); }

  return {
    io, plan, run, MAIN,
    dirty: id => dirty.add(Number(id)),
    last: () => lsG(LAST),
    canPick: () => !!APP || fsOk(),
    async pick() {
      if (APP) {
        return new Promise(res => { window.__klasorSecildi = n => { window.__klasorSecildi = null; res(n || ''); }; APP.pickFolder(); });
      }
      if (fsOk()) { const h = await window.showDirectoryPicker({ id: 'emanet-takip', mode: 'readwrite' }); dirHandle = h; await handleStore(h); return h.name; }
      return '';
    },
    async needsPermission() { return fsOk() && !!(await handleStore()) && !(await webDir(false)); },
    async allow() { return !!(await webDir(true)); },
    // klasördeki yedekten geri yükle (belgeler dahil)
    async fromFolder() {
      const t = await io.readText(MAIN);
      if (!t) throw new Error('Seçili klasörde ' + MAIN + ' bulunamadı');
      const obj = JSON.parse(t); obj.photos = {};
      for (const n of await io.list('Belgeler')) {
        const m = n.match(/^irsaliye-(\d+)\.(jpg|pdf)$/); if (!m) continue;
        const d = await io.readData('Belgeler/' + n); if (d) obj.photos[m[1]] = d;
      }
      return obj;
    },
  };
})();
