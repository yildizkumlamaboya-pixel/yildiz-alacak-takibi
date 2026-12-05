/* İrsaliye girişi (yönetici): irsaliyenin fotoğrafını/PDF'ini çek, Gemini ile oku, siparişsiz sevkiyat olarak
   direkt teslim alındı kaydet. Supabase: sql/15-irsaliye-girisi.sql */
let irsDoc = null, aiKeyCache = null, aiOkundu = null;
const GEMINI_MODELS = ['gemini-flash-latest', 'gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite', 'gemini-2.5-flash'];
const isPdfData = d => String(d || '').startsWith('data:application/pdf');
const sleepMs = ms => new Promise(r => setTimeout(r, ms));
const todayIso = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
const irsTarih = v => { const m = String(v || '').match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${m[3]}.${m[2]}.${m[1]}` : ''; };
const irsFirms = () => bayiNames().filter(n => products.some(p => p.allowed_bayi === n));

function irsBox(html) { const b = $('irsBox'); b.innerHTML = html; b.classList.toggle('d-none', !html); }
function irsThumb(d) {
  return isPdfData(d)
    ? `<span class="d-inline-flex flex-column align-items-center justify-content-center me-2 border rounded-3 bg-light text-danger" style="width:56px;height:64px;flex:none"><i class="bi bi-file-earmark-pdf fs-3"></i><span class="tiny">PDF</span></span>`
    : `<img src="${d}" alt="İrsaliye" style="height:64px;max-width:90px;object-fit:cover;border-radius:8px;border:1px solid #e5e7eb;flex:none" class="me-2">`;
}
const irsMsg = (inner, align = 'center') => `<div class="d-flex align-items-${align} p-2 border rounded-3 bg-white">${irsThumb(irsDoc)}<div class="tiny" style="min-width:0">${inner}</div></div>`;

function irsNew() {
  if (!isAdmin()) return;
  irsDoc = null; aiOkundu = null;
  const fs = irsFirms();
  $('irsFirm').innerHTML = fs.length ? `<option value="">Firma seçin...</option>` + fs.map(n => `<option value="${esc(n)}">${esc(n)}</option>`).join('')
    : '<option value="">Önce Emanet Stoklar ekranından firmaya ürün atayın</option>';
  if (fs.length === 1) $('irsFirm').value = fs[0];
  $('irsNo').value = ''; $('irsDate').value = todayIso(); $('irsPrep').value = ''; $('irsNote').value = '';
  personPicker('irsRecv', me.name, '');
  irsFirmChanged();
  irsBox('');
  switchTab('tabIrs');
}
function irsFirmChanged(items) {
  const f = $('irsFirm').value;
  if (!f) {
    $('irsItems').innerHTML = `<div class="alert alert-light border small mb-0">Önce firmayı seçin veya irsaliye fotoğrafını çekin.</div>`;
    $('irsTotal').innerText = '';
    return;
  }
  itemEditor('irsItems', products.filter(p => p.allowed_bayi === f), items || [], false);
  if (!$('irsItems').querySelector('.it-rows')) $('irsTotal').innerText = '';
}

function irsKucult(file, max = 1600, q = 0.75) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(img.src);
      res(c.toDataURL('image/jpeg', q));
    };
    img.onerror = () => rej(new Error('Fotoğraf açılamadı'));
    img.src = URL.createObjectURL(file);
  });
}
function readAsDataUrl(file) {
  return new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = () => rej(new Error('Dosya okunamadı')); fr.readAsDataURL(file); });
}
async function irsSecildi(inp) {
  const file = inp.files && inp.files[0]; inp.value = '';
  if (!file) return;
  try {
    if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) {
      if (file.size > 15 * 1024 * 1024) return notify('PDF çok büyük (en fazla 15 MB).', 'warning');
      let d = await readAsDataUrl(file);
      if (!isPdfData(d)) d = 'data:application/pdf;base64,' + String(d).split(',')[1];
      irsDoc = d;
    } else irsDoc = await irsKucult(file);
  } catch (e) { return notify(e.message, 'danger'); }
  await irsOku();
}
async function aiKey() {
  if (aiKeyCache) return aiKeyCache;
  const r = await rpc('portal_ai_key');
  aiKeyCache = r && r.data ? String(r.data) : '';
  return aiKeyCache;
}
async function irsOku() {
  if (!irsDoc) return;
  const busyMsg = t => irsBox(irsMsg(`<span class="spinner-border spinner-border-sm me-1"></span>${t}`));
  busyMsg('İrsaliye okunuyor…');
  if (!(await aiKey())) {
    irsBox(irsMsg(`${isPdfData(irsDoc) ? 'PDF' : 'Fotoğraf'} kayda eklenecek. Otomatik okuma için <a href="#" onclick="switchTab('tabAyarlar');return false">Ayarlar</a>'dan Gemini anahtarı girin; şimdilik bilgileri elle doldurun.`));
    return;
  }
  try {
    const r = await readIrsaliye(irsDoc, busyMsg);
    applyIrsaliye(r);
  } catch (e) {
    const yogun = /high demand|overloaded|unavailable|try again|quota|rate|exhausted|429|503/i.test(e.message);
    irsBox(irsMsg(`<div class="text-danger">${yogun ? 'Google şu an yoğun, irsaliye okunamadı.' : 'Okunamadı: ' + esc(e.message)}</div>
      <button class="btn btn-sm btn-primary mt-1" onclick="irsOku()"><i class="bi bi-arrow-repeat"></i> Tekrar Dene</button>
      <div class="text-secondary mt-1">İsterseniz bilgileri elle girin; belge yine de kaydedilir.</div>`));
  }
}
async function readIrsaliye(dataUrl, busyMsg = () => {}) {
  const key = await aiKey();
  const firmList = irsFirms();
  const prodList = products.map(p => ({ urun_id: p.id, firma: p.allowed_bayi, kod: p.code, ad: p.name,
    teneke_litre: packOf(p.id) || null, sertlestirici_litre: hardOf(p.id) > 0 ? hardOf(p.id) : null }));
  const prompt = `Bu belge (fotoğraf veya PDF) Türkiye'de düzenlenmiş bir sevk irsaliyesi (e-irsaliye olabilir); birden çok sayfa varsa hepsini oku. Malı gönderen (irsaliyeyi düzenleyen) firma, alıcı ise Yıldız Kumlama Boya'dır.
Görevin:
1) Düzenleyen firmayı aşağıdaki FİRMALAR listesinden eşleştir (listede yazıldığı gibi "firma"). Eşleşmezse null.
2) İrsaliye numarasını (seri ve sıra no birlikte) oku. Tarihleri oku: "Fiili Sevk Tarihi"/"Sevk Tarihi" alanını sevk_tarihi olarak, "Düzenleme Tarihi"/"İrsaliye Tarihi" alanını duzenleme_tarihi olarak YYYY-MM-DD biçiminde yaz (gün.ay.yıl biçimini doğru çevir). Okunamayanı null bırak. İrsaliyeyi düzenleyen/hazırlayan kişinin adı yazıyorsa "duzenleyen" olarak yaz.
3) İrsaliyedeki ürün satırlarından YALNIZCA aşağıdaki EMANET ÜRÜNLERİ listesindeki bir ürünle eşleşenleri al. Eşleştirirken ürün kodu, renk kodu (RAL vb.) ve ürün adını kullan; emin değilsen alma. Eşleşmeyen satırları "atlananlar" listesine yaz.
4) Her alınan satır için miktarı ve birimini oku. Birim: litre ise "L", kilogram ise "KG", teneke/kova/adet/ambalaj ise "ADET". Satırda "HARDENER", "HARD.", "SERTLEŞTİRİCİ", "SERT.", "KÜR", "CURING AGENT", "B KOMPONENT", "COMP. B" gibi bir ifade varsa o satır SERTLEŞTİRİCİDİR: "sertlestirici": true yaz ve onu ait olduğu boya ürününe (aynı ürün ailesi/kodu, aynı seri; renk kodu olmayabilir) eşleştir; sertleştiricinin kendisi listede ayrıca olmasa bile bu satırı ATLAMA. Ancak sertleştirici, listede OLMAYAN bir boyaya aitse (emanet dışı boya) onu alma, "atlananlar"a yaz.
Sayılarda Türkçe biçimi dikkate al (1.250,5 = 1250.5).
YALNIZCA şu JSON'u döndür:
{"firma": string|null, "irsaliye_no": string, "sevk_tarihi": "YYYY-MM-DD"|null, "duzenleme_tarihi": "YYYY-MM-DD"|null, "duzenleyen": string|null,
 "kalemler": [{"urun_id": number, "satir": string, "miktar": number, "birim": "L"|"KG"|"ADET", "sertlestirici": boolean}],
 "atlananlar": [string]}
FİRMALAR: ${JSON.stringify(firmList)}
EMANET ÜRÜNLERİ: ${JSON.stringify(prodList)}`;
  const body = { contents: [{ parts: [{ text: prompt }, { inline_data: { mime_type: isPdfData(dataUrl) ? 'application/pdf' : 'image/jpeg', data: dataUrl.split(',')[1] } }] }],
    generationConfig: { temperature: 0, responseMimeType: 'application/json' } };
  // Yoğunluk/kota hatasında sıradaki modele geçer; hepsi yoğunsa biraz bekleyip bir tur daha dener
  let lastErr = 'Model bulunamadı';
  for (let tur = 0; tur < 2; tur++) {
    if (tur) { busyMsg('Google yoğun, birkaç saniye içinde tekrar deneniyor…'); await sleepMs(4000); }
    for (const m of GEMINI_MODELS) {
      let res, j;
      try {
        res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`, {
          method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key }, body: JSON.stringify(body) });
        j = await res.json().catch(() => ({}));
      } catch (e) { lastErr = 'Bağlantı kurulamadı'; continue; }
      if ([404, 429, 500, 502, 503, 504].includes(res.status)) { lastErr = (j.error && j.error.message) || ('HTTP ' + res.status); continue; }
      if (!res.ok) throw new Error((j.error && j.error.message) || ('HTTP ' + res.status));
      const parts = ((((j.candidates || [])[0] || {}).content || {}).parts || []);
      const txt = parts.map(x => x.text || '').join('');
      const clean = txt.replace(/^```(json)?/i, '').replace(/```$/, '').trim();
      try { return JSON.parse(clean); } catch (e) { lastErr = 'Yanıt çözülemedi'; continue; }
    }
  }
  throw new Error(lastErr);
}
function isoDate(v) {   // 2026-10-13, 13.10.2026, 13/10/2026 → 2026-10-13
  const t = String(v || '').trim();
  let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = t.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})/);
  if (m) { const y = m[3].length === 2 ? '20' + m[3] : m[3]; return `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`; }
  return '';
}
const normName = s => String(s || '').toLocaleLowerCase('tr').replace(/[^a-z0-9çğıöşü]+/g, ' ').trim();
// Okunan irsaliyeyi forma uygular: teneke/adet → teneke, L → boya litresi; sertleştirici her zaman boya oranından hesaplanır
function applyIrsaliye(r) {
  const warn = [];
  const fs = irsFirms();
  let firm = fs.find(n => normName(n) === normName(r.firma)) || fs.find(n => r.firma && (normName(r.firma).includes(normName(n)) || normName(n).includes(normName(r.firma))));
  const items = (r.kalemler || []).filter(k => products.some(p => p.id === Number(k.urun_id)));
  if (!firm && items.length) firm = products.find(p => p.id === Number(items[0].urun_id)).allowed_bayi;
  if (firm) $('irsFirm').value = firm; else warn.push('Firma tanınamadı, elle seçin.');
  if (r.irsaliye_no) $('irsNo').value = String(r.irsaliye_no).trim();
  const tarih = isoDate(r.sevk_tarihi) || isoDate(r.duzenleme_tarihi);
  if (tarih) $('irsDate').value = tarih; else warn.push('Sevk tarihi okunamadı, kontrol edin.');
  if (r.duzenleyen) $('irsPrep').value = String(r.duzenleyen).trim();
  const by = new Map();
  items.forEach(k => {
    const p = products.find(x => x.id === Number(k.urun_id));
    if (firm && p.allowed_bayi !== firm) { warn.push(`${p.name} başka firmaya ait, alınmadı.`); return; }
    const q = Number(k.miktar) || 0; if (!(q > 0)) return;
    const pk = packOf(p.id), hl = hardOf(p.id);
    const o = by.get(p.id) || { p, boya: 0, sertOkunan: null, var: false };
    const unit = String(k.birim || 'L').toUpperCase();
    if (/hardener|\bhard\.|sertle[sş]tir|\bsert\.|(^|[^a-zçğıöşü])kür([^a-zçğıöşü]|$)|curing/.test(String(k.satir || '').toLocaleLowerCase('tr'))) k.sertlestirici = true;
    if (k.sertlestirici) {
      const l = unit === 'ADET' ? (hl > 0 ? q * hl : null) : q;
      if (l != null) o.sertOkunan = r2((o.sertOkunan || 0) + l);
    } else if (unit === 'ADET') {
      if (pk) o.boya = r2(o.boya + q * pk); else { o.boya = r2(o.boya + q); warn.push(`${p.name}: adet okundu, teneke litresi tanımlı değil; miktarı kontrol edin.`); }
      o.var = true;
    } else {
      if (unit === 'KG') warn.push(`${p.name}: miktar KG olarak okundu, litre olarak alındı; kontrol edin.`);
      o.boya = r2(o.boya + q); o.var = true;
    }
    by.set(p.id, o);
  });
  const rows = [];
  by.forEach(o => {
    const pid = o.p.id, pk = packOf(pid), hl = hardOf(pid);
    if (!o.var) { warn.push(`${o.p.name}: yalnızca sertleştirici bulundu, boyası irsaliyede yok; alınmadı.`); return; }
    const hasHard = pk > 0 && hl > 0;
    const sert = hasHard ? r2(o.boya / pk * hl) : 0;
    if (hasHard && o.sertOkunan != null && Math.abs(o.sertOkunan - sert) > 0.05)
      warn.push(`${o.p.name}: irsaliyede ${num(o.sertOkunan)} L sertleştirici okundu; boya oranına göre ${num(sert)} L alındı.`);
    rows.push(hasHard ? { product_id: pid, qty: r2(o.boya + sert), hardener_qty: sert } : { product_id: pid, qty: o.boya });
  });
  irsFirmChanged(rows);
  const skipped = (r.atlananlar || []).filter(Boolean);
  aiOkundu = { firm, no: $('irsNo').value, tarih };
  irsBox(irsMsg(`<div class="text-success fw-semibold"><i class="bi bi-check-circle"></i> İrsaliye okundu: ${rows.length} emanet ürünü bulundu.</div>
    <div>${firm ? esc(firm) + ' • ' : ''}${esc(r.irsaliye_no || '')}${tarih ? ' • Sevk ' + irsTarih(tarih) : ''}</div>
    ${skipped.length ? `<div class="text-secondary">Emanet dışı atlanan: ${skipped.map(esc).join(', ')}</div>` : ''}
    ${warn.length ? `<div class="text-danger">${warn.map(esc).join('<br>')}</div>` : ''}
    <div class="text-secondary">Kaydetmeden önce bilgileri kontrol edin.</div>`, 'start'));
}

async function irsKaydet() {
  const firm = $('irsFirm').value, no = $('irsNo').value.trim(), date = $('irsDate').value;
  if (!firm) return notify('Firmayı seçin.', 'warning');
  if (!no) { $('irsNo').focus(); return notify('İrsaliye numarasını yazın.', 'warning'); }
  if (!date) return notify('Sevk tarihini girin.', 'warning');
  if (date > todayIso()) return notify('Sevk tarihi bugünden sonra olamaz.', 'warning');
  const items = readItems('irsItems');
  if (!items) return;
  const recv = readPerson('irsRecv');
  if (!recv) return notify('Teslim alan kişiyi seçin veya yazın.', 'warning');
  let photo = irsDoc;
  if (photo && photo.length > 2900000) { photo = null; notify('Belge 2 MB\'tan büyük, sevkiyat belgesiz kaydedilecek.', 'warning'); }
  const total = r2(items.reduce((a, i) => a + i.qty, 0));
  const lines = items.map(i => `• ${(products.find(p => p.id === i.product_id) || {}).name}: ${qL(i, i.qty)}${tnkI(i, i.qty) ? ' (' + tnkI(i, i.qty) + ')' : ''}`).join('\n');
  if (!confirm(`${firm} • İrsaliye ${no} • ${irsTarih(date)}\n\n${lines}\n\nToplam ${num(total)} L teslim alınmış olarak kaydedilip emanet stoktan düşülsün mü?`)) return;
  const r = await rpc('portal_admin_irsaliye', { p_irsaliye: no, p_ship_date: date, p_prepared_by: $('irsPrep').value.trim(),
    p_received_by: recv, p_note: $('irsNote').value.trim(), p_items: items, p_photo: photo || null });
  if (!r) return;
  irsDoc = null;
  notify(`İrsaliye ${no} kaydedildi, ${num(total)} L emanet stoktan düşüldü.`);
  await loadData();
  navStack = [];
  switchTab('tabOnay', true);
}

// ---------- irsaliye belgesini göster ----------
let belgeModal = null;
function belgeDialog(title, body, footer) {
  let el = $('belgeModal');
  if (!el) {
    el = document.createElement('div');
    el.className = 'modal fade'; el.id = 'belgeModal'; el.tabIndex = -1;
    el.innerHTML = `<div class="modal-dialog modal-dialog-centered modal-dialog-scrollable"><div class="modal-content">
      <div class="modal-header py-2"><h6 class="modal-title fw-semibold" id="belgeTitle"></h6><button type="button" class="btn-close" data-bs-dismiss="modal"></button></div>
      <div class="modal-body" id="belgeBody"></div><div class="modal-footer py-2" id="belgeFoot"></div></div></div>`;
    document.body.appendChild(el);
    belgeModal = new bootstrap.Modal(el);
  }
  $('belgeTitle').innerHTML = title; $('belgeBody').innerHTML = body; $('belgeFoot').innerHTML = footer;
  belgeModal.show();
}
function dataToBlob(d) {
  const [head, b64] = String(d).split(',');
  const mime = (head.match(/data:([^;]+)/) || [])[1] || 'application/octet-stream';
  return new Blob([Uint8Array.from(atob(b64), c => c.charCodeAt(0))], { type: mime });
}
let belgeSon = null;
async function irsBelge(id) {
  const r = await rpc('portal_shipment_photo', { p_id: id });
  if (!r) return;
  const d = r.data;
  if (!d) return notify('Belge bulunamadı.', 'warning');
  const s = shipments.find(x => x.id === id) || {};
  const pdf = isPdfData(d);
  const name = `irsaliye-${String(s.irsaliye_no || id).replace(/[^\w.-]+/g, '_')}.${pdf ? 'pdf' : 'jpg'}`;
  belgeSon = { blob: dataToBlob(d), name };
  const url = URL.createObjectURL(belgeSon.blob);
  belgeDialog(`İrsaliye #${esc(s.irsaliye_no || '')} <span class="text-secondary fw-normal small">${esc(s.supplier || '')}</span>`,
    pdf ? `<div class="text-center py-3"><i class="bi bi-file-earmark-pdf text-danger" style="font-size:3rem"></i><div class="small mt-2">İrsaliye PDF olarak kayıtlı.</div></div>`
        : `<a href="${url}" target="_blank" rel="noopener"><img src="${url}" alt="İrsaliye" class="img-fluid rounded-3 border"></a>`,
    `${pdf ? `<a class="btn btn-dark btn-sm" href="${url}" target="_blank" rel="noopener"><i class="bi bi-box-arrow-up-right"></i> PDF'i Aç</a>` : ''}
     <button class="btn btn-outline-dark btn-sm" onclick="downloadBlob(belgeSon.blob, belgeSon.name)"><i class="bi bi-download"></i> İndir</button>`);
}

// ---------- Gemini anahtarı (Ayarlar) ----------
async function aiDurum() {
  if (!isAdmin() || !$('aiState')) return;
  aiKeyCache = null;
  const k = await aiKey();
  $('aiState').innerHTML = k ? `<span class="text-success"><i class="bi bi-check-circle"></i> Anahtar tanımlı (…${esc(k.slice(-4))}). İrsaliyeler otomatik okunur.</span>`
    : `<span class="text-danger"><i class="bi bi-exclamation-circle"></i> Anahtar yok; irsaliye bilgileri elle girilir.</span>`;
}
async function aiKaydet() {
  const k = $('aiKey').value.trim();
  if (k && !/^[A-Za-z0-9._-]{20,}$/.test(k)) return notify('Anahtar biçimi geçersiz görünüyor.', 'warning');
  if (k) {
    try {
      const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1', { headers: { 'x-goog-api-key': k } });
      if (res.status === 400 || res.status === 401 || res.status === 403) return notify('Google bu anahtarı kabul etmedi, kontrol edin.', 'danger');
    } catch (e) { /* bağlantı yoksa yine de kaydet */ }
  } else if (!confirm('Anahtar silinsin mi? İrsaliyeler otomatik okunmaz.')) return;
  const r = await rpc('portal_set_ai_key', { p_key: k });
  if (!r) return;
  $('aiKey').value = '';
  notify(k ? 'Gemini anahtarı kaydedildi.' : 'Anahtar silindi.');
  aiDurum();
}

// ---------- Emanet Takip'ten aktar (birleştirme) ----------
// Emanet Takip'te girilmiş sevkiyatları buraya "irsaliye girişi" olarak aktarır (emanet stoktan düşer).
// Kaynak: Emanet Takip yedek dosyası (EmanetTakip-yedek.json / tam yedek) veya online Emanet Takip verisi.
let etAktar = null;
function etProdEsle(firm, ep) {
  const ps = products.filter(p => p.allowed_bayi === firm);
  const code = String(ep.code || '').trim().toLocaleLowerCase('tr');
  return (code && ps.find(p => String(p.code || '').trim().toLocaleLowerCase('tr') === code))
    || ps.find(p => normName(p.name) === normName(ep.name)) || null;
}
function etHazirla(db, photos) {
  const fs = irsFirms();
  const firmOf = id => { const f = (db.firms || []).find(x => x.id === id); if (!f) return null;
    return fs.find(n => normName(n) === normName(f.name)) || fs.find(n => normName(f.name).includes(normName(n)) || normName(n).includes(normName(f.name))) || null; };
  const prods = new Map((db.products || []).map(p => [p.id, p]));
  const var_ = new Set(shipments.map(s => s.supplier + '|' + String(s.irsaliye_no).trim().toLocaleLowerCase('tr')));
  return (db.shipments || []).slice().sort((a, b) => String(a.ship_date).localeCompare(String(b.ship_date)) || a.id - b.id).map(s => {
    const etFirm = ((db.firms || []).find(x => x.id === s.firm_id) || {}).name || '?';
    const firm = firmOf(s.firm_id);
    const r = { id: s.id, firm, etFirm, no: String(s.irsaliye || '').trim(), date: String(s.ship_date || '').slice(0, 10), note: s.note || '', items: [], sorun: '' };
    if (!firm) r.sorun = `Firma eşleşmedi (${etFirm})`;
    else if (!r.no) r.sorun = 'İrsaliye no yok';
    else if (var_.has(firm + '|' + r.no.toLocaleLowerCase('tr'))) r.sorun = 'Zaten var';
    if (firm) for (const it of s.items || []) {
      const ep = prods.get(it.product_id) || {};
      const p = etProdEsle(firm, ep);
      if (!p) { r.sorun = r.sorun || `Ürün eşleşmedi: ${ep.name || '?'}`; continue; }
      const boya = Number(it.boya) || 0, sert = Number(it.sert) || 0, hasHard = packOf(p.id) > 0 && hardOf(p.id) > 0;
      if (!(boya + sert > 0)) continue;
      const ex = r.items.find(x => x.product_id === p.id);
      if (ex) { ex.qty = r2(ex.qty + boya + sert); if (hasHard) ex.hardener_qty = r2((ex.hardener_qty || 0) + sert); continue; }
      r.items.push(hasHard ? { product_id: p.id, qty: r2(boya + sert), hardener_qty: r2(sert), no_hardener: sert === 0 } : { product_id: p.id, qty: r2(boya + sert) });
    }
    if (!r.sorun && !r.items.length) r.sorun = 'Ürün yok';
    r.photo = photos ? photos[s.id] || null : null;
    return r;
  });
}
function etOnizle(rows, kaynak, getPhoto) {
  etAktar = { rows, getPhoto };
  const ok = rows.filter(r => !r.sorun).length;
  belgeDialog(`Emanet Takip'ten aktar <span class="text-secondary fw-normal small">${esc(kaynak)}</span>`,
    `<div class="small mb-2">${rows.length} sevkiyat bulundu, <b>${ok}</b> tanesi aktarılabilir. Aktarılanlar "teslim alındı" olarak kaydedilir ve <b>emanet stoktan düşer</b>. Burada zaten olan irsaliyeler atlanır.</div>
     ${rows.length ? `<div class="vstack gap-1">${rows.map((r, i) => `<label class="d-flex gap-2 align-items-start border rounded-3 p-2 small ${r.sorun ? 'bg-light text-secondary' : ''}">
       <input type="checkbox" class="form-check-input mt-1 et-sec" data-i="${i}" ${r.sorun ? 'disabled' : 'checked'}>
       <span style="min-width:0"><b>${esc(r.firm || r.etFirm)}</b> • #${esc(r.no)} • ${irsTarih(r.date)}${r.photo || r.hasPhoto ? ' <i class="bi bi-image"></i>' : ''}<br>
       ${r.items.map(i => `${esc((products.find(p => p.id === i.product_id) || {}).name)}: ${qL(i, i.qty)}`).join(' • ')}
       ${r.sorun ? `<br><span class="${r.sorun === 'Zaten var' ? 'text-secondary' : 'text-danger'}">${esc(r.sorun)}</span>` : ''}</span></label>`).join('')}</div>` : ''}
     <div id="etDurum" class="small mt-2"></div>`,
    `<button class="btn btn-light border btn-sm" data-bs-dismiss="modal">Kapat</button>
     <button id="etBtn" class="btn btn-dark btn-sm" onclick="busy(this, etAktarBasla)" ${ok ? '' : 'disabled'}><i class="bi bi-box-arrow-in-down me-1"></i>Seçilenleri Aktar</button>`);
}
async function etAktarBasla() {
  const sec = [...document.querySelectorAll('.et-sec:checked')].map(x => etAktar.rows[Number(x.dataset.i)]);
  if (!sec.length) return notify('Aktarılacak sevkiyat seçin.', 'warning');
  const tot = r2(sec.reduce((a, r) => a + r.items.reduce((b, i) => b + i.qty, 0), 0));
  if (!confirm(`${sec.length} sevkiyat (toplam ${num(tot)} L) aktarılıp emanet stoktan düşülsün mü?`)) return;
  let ok = 0; const hata = [];
  for (const r of sec) {
    $('etDurum').innerHTML = `<span class="spinner-border spinner-border-sm me-1"></span>${ok + hata.length + 1}/${sec.length} aktarılıyor…`;
    let photo = r.photo;
    if (!photo && r.hasPhoto && etAktar.getPhoto) { try { photo = await etAktar.getPhoto(r.id); } catch (e) { photo = null; } }
    if (photo && photo.length > 2900000) photo = null;
    const { error } = await sb.rpc('portal_admin_irsaliye', { p_user: me.name, p_pass: myPass, p_irsaliye: r.no, p_ship_date: r.date || null,
      p_prepared_by: null, p_received_by: 'Emanet Takip', p_note: [r.note, "Emanet Takip'ten aktarıldı"].filter(Boolean).join(' • '),
      p_items: r.items, p_photo: photo || null });
    if (error) hata.push(`#${r.no}: ${error.message}`); else ok++;
  }
  $('etDurum').innerHTML = `<div class="text-success"><i class="bi bi-check-circle"></i> ${ok} sevkiyat aktarıldı.</div>${hata.length ? `<div class="text-danger">${hata.map(esc).join('<br>')}</div>` : ''}`;
  $('etBtn').disabled = true;
  await loadData();
}
function etDosyaSec() {
  const inp = document.createElement('input'); inp.type = 'file'; inp.accept = '.json,application/json';
  inp.onchange = async () => {
    const f = inp.files && inp.files[0]; if (!f) return;
    let obj;
    try { obj = JSON.parse(await f.text()); } catch (e) { return notify('Dosya okunamadı: ' + e.message, 'danger'); }
    if (!obj || obj.app !== 'emanet-takip' || !obj.db) return notify('Bu dosya Emanet Takip yedeği değil.', 'danger');
    etOnizle(etHazirla(obj.db, obj.photos || {}), f.name);
  };
  inp.click();
}
async function etOnline() {
  const pw = prompt('Online Emanet Takip şifresi:');
  if (!pw) return;
  const { data, error } = await sb.rpc('et_data', { p_pass: pw });
  if (error) return notify(/Could not find/.test(error.message) ? 'Online Emanet Takip verisi bulunamadı.' : error.message, 'danger');
  const rows = etHazirla(data || {}, null);
  const ph = new Set((data && data.photos) || []);
  rows.forEach(r => { r.hasPhoto = ph.has(r.id); });
  etOnizle(rows, 'online veri', async id => { const r = await sb.rpc('et_get_photo', { p_pass: pw, p_id: id }); return r.error ? null : r.data; });
}
