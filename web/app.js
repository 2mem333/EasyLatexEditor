import { createState, patch, goto, openFind, selectRange, EditorView } from './lib/editor.js';
import { L, lang, setLang } from './dil.js';
import * as pdfjs from './lib/pdfjs/pdf.min.mjs';
pdfjs.GlobalWorkerOptions.workerSrc = '/lib/pdfjs/pdf.worker.min.mjs';
const $ = id => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
let P = null, S = null, view = null, cur = null, buffers = new Map(), index = { labels: [], cites: [] }, lastErrors = [], compiling = false, chatAbort = null;

async function call(name, body = {}) {
  let r; try { r = await fetch('/api/' + name, { method: 'POST', headers: { 'x-dizgi': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) }); } catch { throw new Error(L('Dizgi kapanmış görünüyor. Dizgi.bat dosyasını yeniden çalıştır.')); }
  const j = await r.json(); if (!r.ok) throw Object.assign(new Error(L(j.error)), { code: j.code, raw: j.error }); return j;
}
let toastT; const toast = m => { $('toast').textContent = m; $('toast').hidden = false; clearTimeout(toastT); toastT = setTimeout(() => $('toast').hidden = true, 6000); };
const guard = f => async (...a) => { try { return await f(...a); } catch (e) { toast(e.message); } };
function askBox(title, text, buttons, input) {
  return new Promise(res => {
    $('ask-title').textContent = title; $('ask-text').textContent = text; $('ask-input').hidden = input == null; $('ask-input').value = input ?? '';
    $('ask-buttons').replaceChildren(...buttons.map(([label, value], i) => el('button', { value, textContent: label, className: i === buttons.length - 1 ? 'primary' : 'ghost', type: 'button', onclick: () => $('ask-box').close(value) })));
    $('ask-box').querySelector('form').onsubmit = e => { e.preventDefault(); $('ask-box').close(buttons.at(-1)[1]); };
    $('ask-box').returnValue = ''; $('ask-box').onclose = () => res({ choice: $('ask-box').returnValue, input: $('ask-input').value.trim() }); $('ask-box').showModal();
  });
}
const status = (t, bad, busy) => { $('status').textContent = t; $('status').className = !t ? '' : bad ? 'bad' : busy ? 'busy' : 'ok'; };

// ---------- Editör ----------
const CMDS = 'section subsection subsubsection paragraph textbf textit emph underline texttt cite ref eqref label includegraphics caption centering footnote item frac sqrt sum int alpha beta gamma delta epsilon theta lambda mu pi sigma omega mathbb mathcal mathbf left right leq geq neq infty cdot times dots begin end input include usepackage newcommand bibliography bibliographystyle hline toprule midrule bottomrule multicolumn url href text'.split(' ').map(c => ({ label: '\\' + c, type: 'keyword' }));
const ENVS = 'equation align itemize enumerate figure table tabular abstract theorem lemma proof definition algorithm center verbatim cases matrix pmatrix'.split(' ');
function complete(c) {
  let m = c.matchBefore(/\\(?:[a-zA-Z]*cite[a-zA-Z]*\*?(?:\[[^\]]*\])*)\{[^}]*/);
  const from = () => c.pos - m.text.split(/[{,]\s*/).pop().length;
  if (m) return { from: from(), options: index.cites.map(x => ({ label: x.key, detail: x.title.slice(0, 60) })), validFor: /^[^,}]*$/ };
  if (m = c.matchBefore(/\\(?:[a-zA-Z]*ref)\{[^}]*/)) return { from: from(), options: index.labels.map(label => ({ label })), validFor: /^[^,}]*$/ };
  if (m = c.matchBefore(/\\(?:begin|end)\{[^}]*/)) return { from: from(), options: ENVS.map(label => ({ label })), validFor: /^[^}]*$/ };
  if (m = c.matchBefore(/\\[a-zA-Z]+/)) return { from: m.from, options: CMDS, validFor: /^\\[a-zA-Z]*$/ };
  return null;
}
let saveT;
const saveAndCompile = () => P.main ? compile() : guard(saveAll)();
const mark = () => { const b = buffers.get(cur); $('dirty').textContent = b?.dirty ? L('Kaydediliyor…') : b ? L('Kaydedildi') : ''; };
const hooks = {
  onChange: () => { const b = buffers.get(cur); if (!b) return; b.dirty = true; b.ver = (b.ver || 0) + 1; mark(); clearTimeout(saveT); saveT = setTimeout(guard(async () => { await saveAll(); if ($('auto').checked && P.main && S.tex.engines.length) compile(); }), 1200); },
  onSelect: st => showSelection(st), complete,
  project: { L, find: async q => { await saveAll(); return call('find', q); }, open: guard(async (h, q) => { await openFile(h.file); openFind(view, q); selectRange(view, h.line, h.col, h.len); }) },
  keys: [{ key: 'Mod-s', preventDefault: true, run: () => (saveAndCompile(), true) }, { key: 'Mod-Enter', run: () => (compile(), true) }],
};
const textOf = f => f === cur ? view.state.doc.toString() : buffers.get(f).state.doc.toString();
let saving = null;
function saveAll() { return saving = (saving || Promise.resolve()).catch(() => {}).then(doSave); }
async function doSave() {
  clearTimeout(saveT);
  for (const [f, b] of buffers) if (b.dirty) {
    const ver = b.ver, content = textOf(f);
    try { b.mtime = (await call('save', { file: f, content, mtime: b.mtime })).mtime; }
    catch (e) {
      if (e.code !== 'CONFLICT') { if (f === cur) $('dirty').textContent = L('Kaydedilemedi'); throw e; }
      const { choice } = await askBox(L('Dosya dışarıda değişmiş'), L`${f} başka bir programda değiştirilmiş. Hangi hali kalsın?`, [[L('Diskteki hali'), 'disk'], [L('Benim yazdığım'), 'mine']]);
      if (choice === 'mine') b.mtime = (await call('save', { file: f, content })).mtime;
      else if (choice === 'disk') { b.dirty = false; await refresh(f); continue; }
      else throw new Error(L`${f} kaydedilmedi`);
    }
    if (b.ver === ver) b.dirty = false;
  }
  mark();
}
async function refresh(f, data) {
  const b = buffers.get(f); if (!b) return;
  data ||= await call('read', { file: f }); b.mtime = data.mtime; b.dirty = false;
  if (f === cur) patch(view, data.content); else buffers.delete(f);
  mark();
}
async function openFile(f, line, frac) {
  const kind = P.files.find(x => x.path === f)?.kind ?? 'text';
  if (cur !== f) {
    if (kind === 'text' && !buffers.has(f)) { const d = await call('read', { file: f }); buffers.set(f, { mtime: d.mtime, dirty: false, state: createState(d.content, hooks) }); }
    if (cur && view) { buffers.get(cur).state = view.state; buffers.get(cur).top = view.scrollDOM.scrollTop; }
    view?.destroy(); view = null; $('editor').replaceChildren(); $('filename').textContent = f; cur = null;
    if (kind === 'image') { const r = await fetch('/api/raw?f=' + encodeURIComponent(f), { headers: { 'x-dizgi': '1' } }); $('editor').replaceChildren(el('img', { src: URL.createObjectURL(await r.blob()), alt: f })); }
    else { cur = f; const b = buffers.get(f); view = new EditorView({ state: b.state, parent: $('editor') }); if (b.top) requestAnimationFrame(() => view && (view.scrollDOM.scrollTop = b.top)); }
    mark(); reveal(f); drawTree(f); showSelection(view?.state);
  }
  if (line && view) goto(view, line, frac);
}
let openDirs = new Set();
const dirKey = () => 'agac:' + P.root;
const loadDirs = () => { try { openDirs = new Set(JSON.parse(localStorage.getItem(dirKey())) || []); } catch { openDirs = new Set(); } };
const saveDirs = () => { try { localStorage.setItem(dirKey(), JSON.stringify([...openDirs])); } catch {} };
function reveal(f) { const parts = f.split('/').slice(0, -1); parts.forEach((_, i) => openDirs.add(parts.slice(0, i + 1).join('/'))); if (parts.length) saveDirs(); }
let treeOn = null;
function drawTree(on = treeOn) {
  treeOn = on; const root = { dirs: new Map(), files: [] };
  for (const f of P.files) { const parts = f.path.split('/'); let d = root; for (const x of parts.slice(0, -1)) { if (!d.dirs.has(x)) d.dirs.set(x, { dirs: new Map(), files: [] }); d = d.dirs.get(x); } d.files.push(f); }
  const count = d => d.files.length + [...d.dirs.values()].reduce((n, x) => n + count(x), 0), sort = (a, b) => a.localeCompare(b, 'tr', { numeric: true });
  const list = (d, path, depth) => {
    const pad = e => { e.style.paddingLeft = 9 + depth * 15 + 'px'; return e; };
    const files = [...d.files].sort((a, b) => sort(a.path, b.path)).map(f => pad(el('button', { title: f.path, disabled: f.kind === 'other', className: 'file' + (f.path === on ? ' on' : ''), onclick: guard(() => openFile(f.path)) }, el('span', { textContent: f.path.split('/').pop() }), ...(f.path === P.main ? [el('span', { className: 'tag', textContent: L('Ana') })] : []))));
    const dirs = [...d.dirs].sort((a, b) => sort(a[0], b[0])).flatMap(([name, x]) => {
      const full = path + name, isOpen = openDirs.has(full), b = pad(el('button', { className: 'folder', title: full, onclick: () => { isOpen ? openDirs.delete(full) : openDirs.add(full); saveDirs(); drawTree(); [...$('tree').querySelectorAll('.folder')].find(q => q.title === full)?.focus(); } }, el('i', { className: 'chev' }), el('span', { textContent: name }), el('span', { className: 'count', textContent: count(x) })));
      b.setAttribute('aria-expanded', isOpen); return isOpen ? [b, ...list(x, full + '/', depth + 1)] : [b];
    });
    return [...dirs, ...files];
  };
  const top = $('tree').scrollTop; $('tree').replaceChildren(...list(root, '', 0)); $('tree').scrollTop = top;
}
const updateIndex = () => call('index').then(i => index = i).catch(() => {});

// ---------- PDF ----------
let doc = null, zoom = null, observer = null, gen = 0, pdfBlob = null;
let lastW = 500; const fit = p => Math.max(.3, ((lastW = $('pdf').clientWidth || lastW) - 38) / p.width);
async function loadPdf() {
  const r = await fetch('/api/pdf', { headers: { 'x-dizgi': '1' } }); if (!r.ok) return;
  pdfBlob = await r.blob(); const old = doc;
  doc = await pdfjs.getDocument({ data: await pdfBlob.arrayBuffer(), cMapUrl: '/lib/pdfjs/cmaps/', cMapPacked: true, standardFontDataUrl: '/lib/pdfjs/standard_fonts/', wasmUrl: '/lib/pdfjs/wasm/' }).promise;
  await layout(); (old?.loadingTask ?? old)?.destroy?.(); $('save-pdf').disabled = false; $('pdf-info').textContent = L`${doc.numPages} sayfa`;
}
const dpr = () => window.devicePixelRatio || 1, pagesOf = () => [...$('pdf').querySelectorAll('.page')];
// Sayfa boyu ekran pikselinin tam katı olmalı; yoksa tarayıcı görüntüyü esnetir ve yazı bulanıklaşır.
function size(d) {
  const o = d._, k = dpr(), s = zoom || fit(o.v1), W = Math.round(o.v1.width * s * k), H = Math.round(o.v1.height * s * k);
  Object.assign(o, { s, k, W, H }); d.style.width = W / k + 'px'; d.style.height = H / k + 'px'; d.style.setProperty('--total-scale-factor', s);
}
const showZoom = () => { const p = pagesOf()[0]; if (p) $('zoom').textContent = L`%${Math.round(p._.s * 75)}`; };
async function layout() {
  if (!doc) return; const g = ++gen, box = $('pdf'), old = pagesOf(), ratio = box.scrollHeight > 0 ? box.scrollTop / box.scrollHeight : 0, pages = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const p = await doc.getPage(n); if (g !== gen) return; const d = el('div', { className: 'page' }); d._ = { p, n, v1: p.getViewport({ scale: 1 }), turn: 0 }; size(d);
    d.ondblclick = guard(e => toCode(d, e.clientX, e.clientY));
    pages.push(d);
  }
  // Yenisi çizilene kadar eski görüntü dursun, her derlemede beyaz yanıp sönmesin.
  pages.forEach((d, i) => { const c = old[i]?.querySelector('canvas'); if (c) d.append(c); }); old.forEach(d => { d._.task?.cancel(); d._.layer?.cancel(); });
  observer?.disconnect(); observer = new IntersectionObserver(es => es.forEach(e => { const o = e.target._; o.near = e.isIntersecting; o.near ? draw(e.target) : clear(e.target); }), { root: box, rootMargin: '900px' });
  box.replaceChildren(...pages); align(); showZoom(); box.scrollTop = ratio * box.scrollHeight; pages.forEach(p => observer.observe(p));
}
// Ölçeği değiştirir; (x, y) ekran noktasının altındaki yer sabit kalır. Önce var olan görüntü esner, durunca net çizilir.
let redrawT;
function rescale(x, y) {
  const pages = pagesOf(), box = $('pdf'); if (!pages.length || !box.clientWidth) return; const b = box.getBoundingClientRect(); x ??= b.left + box.clientWidth / 2; y ??= b.top + box.clientHeight / 2;
  const d = pages.find(p => p.getBoundingClientRect().bottom >= y) || pages.at(-1), r = d.getBoundingClientRect(), fx = (x - r.left) / r.width, fy = (y - r.top) / r.height;
  pages.forEach(size); const q = d.getBoundingClientRect(); box.scrollLeft += q.left + fx * q.width - x; box.scrollTop += q.top + fy * q.height - y; showZoom();
  clearTimeout(redrawT); redrawT = setTimeout(() => { align(); pages.forEach(p => p._.near && draw(p)); }, 140);
}
// Sayfaları ekranın piksel ızgarasına hizalar (panel genişliği küsuratlı olabiliyor).
function align() {
  const k = dpr(), pages = pagesOf(); pages.forEach(p => p.style.left = p.style.top = '0px');
  const at = pages.map(p => p.getBoundingClientRect()), off = x => Math.round(x * k) / k - x; pages.forEach((p, i) => { p.style.left = off(at[i].left) + 'px'; p.style.top = off(at[i].top) + 'px'; });
}
function clear(d) {
  const o = d._, sel = getSelection(); if (sel.rangeCount && !sel.isCollapsed && sel.getRangeAt(0).intersectsNode(d)) return;
  o.turn++; o.task?.cancel(); o.layer?.cancel(); d.replaceChildren(); o.key = null;
}
async function draw(d) {
  const o = d._, key = o.W + 'x' + o.H + '@' + o.k; if (o.key === key) return; o.key = key; const turn = ++o.turn; o.task?.cancel(); o.layer?.cancel();
  const c = el('canvas', { width: o.W, height: o.H }), layer = el('div', { className: 'textLayer' });
  try {
    o.task = o.p.render({ canvas: c, viewport: o.p.getViewport({ scale: o.s * o.k }) }); await o.task.promise; if (o.turn !== turn) return;
    d.querySelector('canvas')?.remove(); d.prepend(c);
    if (d.querySelector('.textLayer')) return; // metin ve bağlantılar ölçekle birlikte kendiliğinden büyür
    o.layer = new pdfjs.TextLayer({ textContentSource: o.p.streamTextContent(), container: layer, viewport: o.p.getViewport({ scale: o.s }) }); await o.layer.render(); if (o.turn !== turn) return;
    const end = el('div', { className: 'endOfContent' }); layer.append(end); layer._end = end; layer.onpointerdown = () => layer.classList.add('selecting'); const ls = await links(d).catch(e => (console.warn(e), '')); if (o.turn !== turn) return; d.append(layer, ls);
  } catch (e) { if (o.turn === turn && !/cancel/i.test(e.name + e.message)) { console.warn(e); o.key = null; } }
}
// PDF içindeki bağlantılar: içindekiler, atıflar, şekil numaraları ve web adresleri.
const spot = (v, x, y) => { const m = v.transform; return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]; }; // PDF noktasını sayfadaki yere çevirir
async function links(d) {
  const o = d._, box = el('div', { className: 'links' });
  for (const a of await o.p.getAnnotations()) {
    if (a.subtype !== 'Link' || !(a.dest || a.url)) continue; const [x1, y1] = spot(o.v1, a.rect[0], a.rect[1]), [x2, y2] = spot(o.v1, a.rect[2], a.rect[3]), w = o.v1.width, h = o.v1.height, l = el('a', { draggable: false });
    Object.assign(l.style, { left: Math.min(x1, x2) / w * 100 + '%', top: Math.min(y1, y2) / h * 100 + '%', width: Math.abs(x2 - x1) / w * 100 + '%', height: Math.abs(y2 - y1) / h * 100 + '%' });
    if (a.url) { if (!/^(https?|mailto):/i.test(a.url)) continue; Object.assign(l, { href: a.url, target: '_blank', rel: 'noopener noreferrer', title: a.url }); }
    else { l.href = '#'; l.setAttribute('aria-label', L('Belgede ilgili yere git')); l.onclick = guard(async e => { e.preventDefault(); await jump(a.dest); }); }
    l.ondblclick = e => e.stopPropagation(); box.append(l);
  }
  return box;
}
let trail = [];
const back = el('button', { id: 'back', className: 'ghost', textContent: L('← Geri dön'), hidden: true, onclick: () => { const t = trail.pop(), box = $('pdf'); if (t) { const d = pagesOf()[t.i]; if (d) box.scrollTop = d.offsetTop + t.f * d.offsetHeight; } back.hidden = !trail.length; } });
$('pdf-pane').append(back);
async function jump(dest) {
  const to = typeof dest === 'string' ? await doc.getDestination(dest) : dest; if (!Array.isArray(to)) throw new Error(L('Bu bağlantının hedefi bulunamadı'));
  const i = Number.isInteger(to[0]) ? to[0] : await doc.getPageIndex(to[0]), box = $('pdf'), pages = pagesOf(), d = pages[i]; if (!d) return;
  const kind = to[1]?.name, y = kind === 'XYZ' ? to[3] : /^FitB?H$/.test(kind) ? to[2] : kind === 'FitR' ? to[5] : null, at = y == null ? 0 : Math.max(0, spot(d._.v1, 0, y)[1] * d._.s);
  const now = pages.findLast(p => p.offsetTop <= box.scrollTop) || pages[0]; trail.push({ i: pages.indexOf(now), f: (box.scrollTop - now.offsetTop) / now.offsetHeight }); trail = trail.slice(-30); back.hidden = false;
  box.scrollTop = d.offsetTop + at - 14;
}
// Fareyle seçerken boşluğa gelince seçimin sayfa sonuna sıçramasını önler (PDF.js görüntüleyicisindeki yöntem).
let prevRange = null;
const endSelect = () => { document.querySelectorAll('.textLayer.selecting').forEach(l => { l.append(l._end); l._end.removeAttribute('style'); l.classList.remove('selecting'); }); prevRange = null; };
addEventListener('pointerup', endSelect); addEventListener('blur', endSelect);
document.addEventListener('selectionchange', () => {
  const sel = getSelection(); if (!sel.rangeCount || !document.querySelector('.textLayer.selecting')) return; const q = sel.getRangeAt(0);
  document.querySelectorAll('.textLayer').forEach(l => l._end && q.intersectsNode(l) && l.classList.add('selecting'));
  const start = prevRange && (q.compareBoundaryPoints(Range.END_TO_END, prevRange) === 0 || q.compareBoundaryPoints(Range.START_TO_END, prevRange) === 0);
  let n = start ? q.startContainer : q.endContainer; if (n.nodeType === 3) n = n.parentNode;
  if (!start && q.endOffset === 0) do { while (n && !n.previousSibling) n = n.parentNode; n = n?.previousSibling; } while (n && !n.childNodes.length);
  const l = n?.parentElement?.closest('.textLayer');
  if (l?._end && n !== l._end) { Object.assign(l._end.style, { width: l.clientWidth + 'px', height: l.clientHeight + 'px', userSelect: 'text' }); n.parentElement.insertBefore(l._end, start ? n : n.nextSibling); }
  prevRange = q.cloneRange();
});
// Times gibi fontlarda ş, ğ, İ PDF'e "işaret + harf" olarak iki parça yazılıyor; kopyalarken tek harfe çevirir.
const joinAccents = t => t.replace(/([\u00b8\u02d8\u02d9\u00a8\u02c6])\s*([sScCgGIuUoOaA])/g, (m, a, c) => { const x = (c + { '\u00b8': '\u0327', '\u02d8': '\u0306', '\u02d9': '\u0307', '\u00a8': '\u0308', '\u02c6': '\u0302' }[a]).normalize('NFC'); return x.length === 1 ? x : m; });
document.addEventListener('copy', e => { const sel = getSelection(), n = sel.anchorNode, x = n?.nodeType === 3 ? n.parentElement : n; if (!x?.closest?.('.textLayer') || sel.isCollapsed) return; e.clipboardData.setData('text/plain', joinAccents(pdfjs.normalizeUnicode(sel.toString()).replace(/\0/g, ''))); e.preventDefault(); });
const setZoom = (f, x, y) => { const p = pagesOf()[0]; if (!p) return; zoom = f && Math.min(5, Math.max(.3, p._.s * f)); rescale(x, y); };
// Dokunmatik yüzeyde iki parmak (tarayıcıya Ctrl+tekerlek olarak gelir): sayfayı değil, yalnızca PDF'i büyüt.
let pinch = null;
$('pdf-pane').addEventListener('wheel', e => {
  if (!e.ctrlKey && !e.metaKey) return; e.preventDefault(); const dy = Math.max(-25, Math.min(25, e.deltaY * (e.deltaMode ? 16 : 1)));
  if (!pinch) { pinch = { f: 1 }; requestAnimationFrame(() => { const p = pinch; pinch = null; setZoom(p.f, p.x, p.y); }); }
  pinch.f *= Math.exp(-dy * .01); pinch.x = e.clientX; pinch.y = e.clientY;
}, { passive: false });
let resizeT; new ResizeObserver(() => { clearTimeout(resizeT); resizeT = setTimeout(() => rescale(), 200); }).observe($('pdf'));
(function watchDpr() { matchMedia(`(resolution: ${dpr()}dppx)`).addEventListener('change', () => { rescale(); watchDpr(); }, { once: true }); })();
// Orta şerit: imlecin PDF'teki yeri ve PDF'teki yerin kodu.
async function showInPdf() {
  if (!cur || !doc) return toast(L('Önce belgeyi derle')); fold(false);
  const st = view.state, pos = st.selection.main.head, ln = st.doc.lineAt(pos), t = await call('forward', { file: cur, line: ln.number, frac: ln.length ? (pos - ln.from) / ln.length : 0 });
  const d = t.page && pagesOf()[t.page - 1]; if (!d) return toast(L("Bu satırın PDF'te karşılığı bulunamadı"));
  const s = d._.s; spotAt = { d, fx: (t.x + t.w / 2) / d._.v1.width, fy: t.at / d._.v1.height };
  $('pdf').scrollTop = d.offsetTop + t.at * s - $('pdf').clientHeight / 2; mark2(d, t.x / d._.v1.width, (t.y - 2) / d._.v1.height, t.w / d._.v1.width, (t.h + 4) / d._.v1.height);
}
let markT; function mark2(d, x, y, w, h) {
  document.querySelector('.mark')?.remove(); const m = el('div', { className: 'mark' }); Object.assign(m.style, { left: x * 100 + '%', top: y * 100 + '%', width: w * 100 + '%', height: h * 100 + '%' });
  clearTimeout(markT); d.append(m); markT = setTimeout(() => m.remove(), 2600);
}
let spotAt = null; // PDF'te en son tıklanan ya da gösterilen yer
$('pdf').addEventListener('pointerdown', e => { const d = e.target.closest?.('.page'); if (d) { const r = d.getBoundingClientRect(); spotAt = { d, fx: (e.clientX - r.left) / r.width, fy: (e.clientY - r.top) / r.height }; } });
async function toCode(d, cx, cy, loose) {
  const q = d.getBoundingClientRect(), s = d._.s, t = await call('inverse', { page: d._.n, x: (cx - q.left) / s, y: (cy - q.top) / s, loose });
  if (!t.file) return loose ? false : toast(L('Bu kısım otomatik oluşturuluyor, kodda doğrudan karşılığı yok')); await openFile(t.file, t.line, t.frac); return true;
}
async function showInCode() {
  if (!doc) return toast(L('Önce belgeyi derle')); if (folded()) return fold(false);
  const b = $('pdf').getBoundingClientRect(), pages = pagesOf(); let d, x, y;
  if (spotAt?.d.isConnected) { const r = spotAt.d.getBoundingClientRect(); x = r.left + spotAt.fx * r.width; y = r.top + spotAt.fy * r.height; if (y >= b.top && y <= b.bottom) d = spotAt.d; }
  if (!d) { x = b.left + b.width / 2; y = b.top + b.height / 2; d = pages.find(p => p.getBoundingClientRect().bottom >= y) || pages.at(-1); }
  if (!await toCode(d, x, y, true)) toast(L('Bu sayfada koda bağlı metin yok'));
}
let place = null; const folded = () => $('pdf-pane').hidden;
function fold(on) {
  if (on === folded()) return; const box = $('pdf'), b = $('fold-pdf');
  if (on) { const p = pagesOf().findLast(p => p.offsetTop <= box.scrollTop + 1); place = p && { i: pagesOf().indexOf(p), f: (box.scrollTop - p.offsetTop) / p.offsetHeight }; }
  $('pdf-pane').hidden = document.querySelector('[data-pane=chat-pane]').hidden = on; if (!on && $('chat-pane').hidden) document.querySelector('[data-pane=chat-pane]').hidden = true;
  b.setAttribute('aria-expanded', !on); b.title = on ? L("PDF'i göster") : L("PDF'i gizle"); b.setAttribute('aria-label', b.title);
  if (!on) { rescale(); const p = place && pagesOf()[place.i]; if (p) box.scrollTop = p.offsetTop + place.f * p.offsetHeight; }
}

// ---------- Derleme ----------
let again = false;
const secs = ms => (ms / 1000).toFixed(1).replace('.', lang === 'en' ? '.' : ',');
const compile = guard(async () => {
  if (compiling) { again = true; return; }
  if (!P.main) throw new Error(L('\\documentclass içeren bir .tex dosyası bulunamadı'));
  compiling = true; $('compile').textContent = L('Durdur'); status(L('Derleniyor…'), false, true);
  try {
    await saveAll(); let r;
    // Sayfa derleme sırasında yenilendiyse eskisi hala sürüyordur: onu durdurup baştan başla.
    for (let i = 0; !r; i++) try { r = await call('compile', { main: P.main, engine: P.engine }); } catch (e) { if (!/zaten sürüyor/.test(e.raw) || i > 20) throw e; await call('stopCompile'); await new Promise(q => setTimeout(q, 250)); }
    lastErrors = r.errors; showProblems(r);
    status(r.errors.length ? L`${r.errors.length} hata` : r.warnings.length ? L`Derlendi, ${secs(r.ms)} sn, ${r.warnings.length} uyarı` : L`Derlendi, ${secs(r.ms)} sn`, r.errors.length);
    if (r.pdf) await loadPdf(); updateIndex();
  } catch (e) { status(e.code === 'NO_TEX' ? L('Derleyici yok') : L('Derlenemedi'), true); throw e; }
  finally { compiling = false; $('compile').textContent = L('Derle'); if (again) { again = false; compile(); } }
});
function showProblems(r) {
  const items = [...r.errors.map(x => [x, 'err']), ...r.warnings.map(x => [x, 'warn'])]; $('problems').hidden = !items.length; $('ask-fix').hidden = !r.errors.length;
  $('problems-title').textContent = r.errors.length && r.warnings.length ? L`${r.errors.length} hata, ${r.warnings.length} uyarı` : r.errors.length ? L`${r.errors.length} hata` : L`${r.warnings.length} uyarı`; $('log').textContent = r.log;
  $('problem-list').replaceChildren(...items.map(([x, c]) => el('button', { className: c, onclick: guard(() => x.file ? openFile(x.file, x.line) : $('log-box').showModal()) }, el('b', { textContent: x.file ? `${x.file}:${x.line}` : x.line ? L`satır ${x.line}` : '' }), el('span', { textContent: L(x.text) }))));
}

// ---------- Claude ----------
const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
function md(s) {
  const keep = [], hold = h => '\u0001' + (keep.push(h) - 1) + '\u0001';
  s = esc(s).replace(/```\w*\n([\s\S]*?)(?:```|$)/g, (_, c) => '\n\n' + hold(`<pre>${c}</pre>`) + '\n\n').replace(/`([^`\n]+)`/g, (_, c) => hold(`<code>${c}</code>`)).replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>').replace(/^#+ (.+)$/gm, '<b>$1</b>');
  return s.split(/\n{2,}/).filter(x => x.trim()).map(b => /^\u0001\d+\u0001$/.test(b.trim()) ? b.trim() : /^\s*[-*] /.test(b) ? '<ul>' + b.trim().split(/\n(?=\s*[-*] )/).map(l => `<li>${l.replace(/^\s*[-*] /, '')}</li>`).join('') + '</ul>' : `<p>${b.trim().replace(/\n/g, '<br>')}</p>`).join('').replace(/\u0001(\d+)\u0001/g, (_, i) => keep[i]);
}
const visible = s => s.replace(/<edit file="[\s\S]*?<\/edit>/g, '\n\n').replace(/<edit file="[\s\S]*$/, '\n\n').replace(/<(e(d(it?)?)?)?$/, '');
function diff(a, b) {
  const T = s => s.match(/\s+|[\p{L}\p{N}]+|./gu) || [], A = T(a), B = T(b), out = document.createDocumentFragment(); let i = 0, j = 0, buf = '', kind = '';
  const flush = () => { if (buf) out.append(kind ? el(kind, { textContent: buf }) : buf); buf = ''; }, put = (k, t) => { if (k !== kind) { flush(); kind = k; } buf += t; };
  if (A.length * B.length > 4e6) { put('del', a); put('ins', b); flush(); return out; }
  const W = B.length + 1, D = new Uint16Array((A.length + 1) * W);
  for (let x = A.length - 1; x >= 0; x--) for (let y = B.length - 1; y >= 0; y--) D[x * W + y] = A[x] === B[y] ? D[(x + 1) * W + y + 1] + 1 : Math.max(D[(x + 1) * W + y], D[x * W + y + 1]);
  const ops = []; while (i < A.length || j < B.length) if (i < A.length && j < B.length && A[i] === B[j]) { ops.push(['', A[i++]]); j++; } else if (i < A.length && (j >= B.length || D[(i + 1) * W + j] >= D[i * W + j + 1])) ops.push(['del', A[i++]]); else ops.push(['ins', B[j++]]);
  let dels = '', ins = ''; const end = () => { if (dels) put('del', dels); if (ins) put('ins', ins); dels = ins = ''; };
  ops.forEach(([k, t], x) => { if (k === 'del') dels += t; else if (k === 'ins') ins += t; else if (/^[ \t]+$/.test(t) && (dels || ins) && ops[x + 1]?.[0]) { dels += t; ins += t; } else { end(); put('', t); } }); end();
  flush(); return out;
}
let cards = [];
function card(e) {
  const acts = el('div', { className: 'acts' }), c = el('div', { className: 'card' }, el('div', { className: 'top' }, el('button', { textContent: e.line ? L`${e.file}, satır ${e.line}` : e.file, onclick: guard(() => e.line && P.files.some(f => f.path === e.file) && openFile(e.file, e.line)) })), el('div', { className: 'diff' }, diff(e.old, e.new)), acts);
  const btn = (t, f, k = 'ghost small') => el('button', { textContent: t, className: k, onclick: async ev => { ev.target.disabled = true; try { await f(); } catch (x) { acts.append(el('span', { className: 'bad', textContent: x.message })); ev.target.disabled = false; } } });
  const o = { e, c, async apply(run = true) { await saveAll(); const r = await call('apply', { id: e.id }); e.status = 'applied'; paint(); if (r.created) { P = await call('tree'); drawTree(); } else await refresh(r.file, r); if (run) { await openFile(r.file, r.line); compile(); } } };
  function paint() {
    c.classList.toggle('rejected', e.status === 'rejected');
    acts.replaceChildren(...(e.problem ? [el('span', { className: 'bad', textContent: L(e.problem) }), btn(L("Claude'a bildir"), async () => { e.problem = L('Bildirildi'); paint(); ask(L`${e.file} için önerin uygulanamadı: metin dosyayla eşleşmedi. Dosyayı yeniden oku ve öneriyi düzelt.`); })]
      : e.status === 'applied' ? [el('span', { textContent: L('Uygulandı') }), btn(L('Geri al'), async () => { await saveAll(); const r = await call('undo', { id: e.id }); e.status = 'pending'; paint(); if (r.deleted) { buffers.delete(r.file); if (cur === r.file) { view.destroy(); view = null; cur = null; } P = await call('tree'); await openFile(P.main); } else await refresh(r.file, r); compile(); })]
      : e.status === 'rejected' ? [el('span', { textContent: L('Reddedildi') })]
      : [btn(L('Uygula'), () => o.apply(), 'primary small'), btn(L('Reddet'), async () => { await call('reject', { id: e.id }); e.status = 'rejected'; paint(); })]));
  }
  paint(); cards.push(o); return c;
}
function showSelection(st) { const r = st?.selection.main, t = r && !r.empty ? st.sliceDoc(r.from, r.to) : ''; $('selection').hidden = !t; $('selection').textContent = t && L`Seçili: ${t.replace(/\s+/g, ' ').slice(0, 90)}`; }
const TOOL = { Read: 'Okuyor', read_file: 'Okuyor', Grep: 'Arıyor', search: 'Arıyor', Glob: 'Dosyalara bakıyor', list_files: 'Dosyalara bakıyor' };
async function ask(message, withErrors) {
  if (chatAbort || !message.trim()) return; const box = $('messages'), st = view?.state, sel = st?.selection.main; box.querySelector('.empty')?.remove();
  const near = () => box.scrollHeight - box.scrollTop - box.clientHeight < 90, down = () => box.scrollTop = box.scrollHeight;
  chatAbort = new AbortController(); $('send').textContent = L('Durdur'); const tools = el('div', { className: 'tools', textContent: L('Düşünüyor…') }), out = el('div', { className: 'msg' }); box.append(el('div', { className: 'msg user', textContent: message }), out, tools); down();
  let text = '', mine = [];
  try {
    await saveAll();
    const r = await fetch('/api/chat', { method: 'POST', signal: chatAbort.signal, headers: { 'x-dizgi': '1', 'content-type': 'application/json' }, body: JSON.stringify({ message, file: cur, line: st && st.doc.lineAt(sel.head).number, selection: sel && !sel.empty ? st.sliceDoc(sel.from, sel.to) : '', errors: withErrors || lastErrors.length ? lastErrors : [] }) });
    const rd = r.body.pipeThrough(new TextDecoderStream()).getReader(); let buf = '';
    for (;;) {
      const { done, value } = await rd.read(); if (done) break; buf += value; const lines = buf.split('\n'); buf = lines.pop();
      for (const l of lines) {
        const o = JSON.parse(l), stick = near();
        if (o.type === 'text') { text += o.text; out.innerHTML = md(visible(text)); tools.textContent = /<edit file="(?![\s\S]*<\/edit>)/.test(text) ? L('Değişikliği hazırlıyor…') : L('Yazıyor…'); }
        if (o.type === 'tool') tools.textContent = `${L(TOOL[o.name] || L('Çalışıyor'))}${o.detail ? ': ' + o.detail : ''}`;
        if (o.type === 'edit') { box.insertBefore(card(o.edit), tools); mine.push(cards.at(-1)); }
        if (o.type === 'notice') box.insertBefore(el('div', { className: 'tools', textContent: L(o.text) }), tools);
        if (o.type === 'error') box.insertBefore(el('div', { className: 'msg error', textContent: L(o.text) }), tools);
        if (stick) down();
      }
    }
    const ok = mine.filter(x => !x.e.problem);
    if (ok.length > 1) { const b = el('button', { className: 'primary small', textContent: L`Hepsini uygula (${ok.length})`, onclick: guard(async () => { b.disabled = true; let n = 0; for (const x of ok) if (x.e.status === 'pending') { try { await x.apply(false); n++; } catch (e) { toast(`${x.e.file}: ${e.message}`); } } b.remove(); if (n) compile(); }) }); box.insertBefore(el('div', {}, b), tools); down(); }
  } catch (e) { box.insertBefore(el('div', { className: e.name === 'AbortError' ? 'tools' : 'msg error', textContent: e.name === 'AbortError' ? L('Durduruldu') : e.message }), tools); }
  finally { tools.remove(); if (!out.textContent.trim()) out.remove(); chatAbort = null; $('send').textContent = L('Gönder'); }
}
const emptyChat = () => { cards = []; $('messages').replaceChildren(el('p', { className: 'empty', textContent: L('Bir paragraf seçip "bunu kısalt" yazabilir ya da belge hakkında soru sorabilirsin. Değişiklikler sen onaylamadan dosyaya yazılmaz.') })); };

// ---------- Açılış, klasör, ayarlar ----------
async function start(p) {
  P = p; buffers.clear(); view?.destroy(); view = null; cur = null; doc = null; spotAt = null; trail = []; back.hidden = true; zoom = null; gen++; lastErrors = []; $('editor').replaceChildren(); $('problems').hidden = true; $('save-pdf').disabled = true; $('pdf-info').textContent = ''; $('zoom').textContent = L('Sığdır');
  $('pdf').replaceChildren(el('p', { className: 'empty', textContent: L("Derle'ye bas, PDF burada görünsün.") })); $('welcome').hidden = true; $('bar').hidden = $('work').hidden = false; status(''); emptyChat();
  document.title = P.name + ' - Dizgi'; $('project').textContent = P.name; $('project').title = P.root;
  const mains = P.mains.length ? P.mains : ['']; $('main').replaceChildren(...mains.map(m => el('option', { value: m, textContent: m || L('Bulunamadı') }))); $('main').value = P.main || ''; $('engine').value = P.engine;
  loadDirs(); treeOn = null; drawTree(); updateIndex(); const first = P.main || P.files.find(f => /\.tex$/i.test(f.path))?.path; if (first) await openFile(first);
  if (P.main && S.tex.engines.length) compile();
}
function checks() {
  const c = S.settings, line = t => el('div', { textContent: t });
  $('checks').replaceChildren(line(S.tex.dist ? L`LaTeX: ${S.tex.dist} bulundu` : L('LaTeX: bulunamadı. Derlemek için MiKTeX veya TeX Live kur.')), line(c.provider === 'api' ? (c.hasKey ? L('Claude: API anahtarı kayıtlı') : L('Claude: API anahtarı girilmemiş')) : S.claudeCode ? L('Claude: Claude Code bulundu') : L('Claude: Claude Code bulunamadı. Kur ya da API anahtarı gir.')), el('button', { className: 'ghost small', textContent: L('Ayarlar'), onclick: openSettings }));
}
function welcome() {
  $('welcome').hidden = false; checks();
  $('recents').replaceChildren(...(S.recents.length ? [el('h2', { textContent: L('Son açılanlar') }), ...S.recents.map(p => el('button', { onclick: guard(async () => start(await call('open', { path: p }))) }, p.split(/[\\/]/).pop(), el('small', { textContent: p })))] : []));
}
let at; const browse = guard(async p => {
  const r = await call('browse', { path: p }); at = r; $('path').value = r.path; $('browser-open').disabled = !r.path; $('tex-count').textContent = r.tex ? L`Bu klasörde ${r.tex} .tex dosyası var` : '';
  $('dirs').replaceChildren(...(r.parent ? [el('button', { textContent: L('↑ Üst klasör'), onclick: () => browse(r.parent) })] : []), ...r.dirs.map(d => el('button', { textContent: d.name, onclick: () => browse(d.path) }))); $('dirs').scrollTop = 0;
});
const pick = () => { $('browser').showModal(); browse(P ? P.root : ''); };
$('path-form').onsubmit = e => { e.preventDefault(); browse($('path').value.trim().replace(/^"|"$/g, '')); };
$('browser-cancel').onclick = () => $('browser').close();
$('browser-open').onclick = guard(async () => { if (P) await saveAll(); const p = await call('open', { path: at.path }); $('browser').close(); await start(p); });
// Tema: seçince hemen görünür, Vazgeç denirse eskisine döner.
const root = document.documentElement; let savedTheme = root.dataset.theme;
document.querySelectorAll('[name=theme]').forEach(r => r.onchange = () => root.dataset.theme = r.value);
function openSettings() {
  document.querySelector(`[name=lang][value=${lang}]`).checked = true;
  savedTheme = root.dataset.theme; document.querySelector(`[name=theme][value=${savedTheme}]`).checked = true;
  const c = S.settings; document.querySelector(`[name=provider][value=${c.provider}]`).checked = true; $('cli-state').textContent = S.claudeCode ? L('Bulundu. Claude aboneliğini kullanır.') : L('Bu bilgisayarda bulunamadı. Kurup bir kez giriş yapman gerekir. Claude aboneliğini kullanır.');
  $('cli-model').value = c.cliModel; $('api-model').value = c.apiModel; $('api-key').value = ''; $('api-key').placeholder = c.hasKey ? L('Kayıtlı, değiştirmek için yenisini yaz') : 'sk-ant-…'; $('clear-key').hidden = !c.hasKey;
  $('rules-set').hidden = !P; $('rules').value = P?.rules || ''; $('tex-dir').value = c.texDir; $('tex-state').textContent = S.tex.dist ? L`${S.tex.dist} bulundu: ${S.tex.engines.join(', ')}` : L('Bulunamadı'); $('settings').returnValue = ''; $('settings').showModal();
}
$('settings-cancel').onclick = () => $('settings').close();
$('clear-key').onclick = guard(async () => { Object.assign(S, await call('settings', { clearKey: true })); $('clear-key').hidden = true; $('api-key').placeholder = 'sk-ant-…'; });
$('settings').onclose = guard(async () => {
  if ($('settings').returnValue !== 'ok') { root.dataset.theme = savedTheme; return; }
  try { localStorage.setItem('tema', root.dataset.theme); } catch {}
  setLang(document.querySelector('[name=lang]:checked').value); const old = JSON.stringify(S.settings);
  Object.assign(S, await call('settings', { provider: document.querySelector('[name=provider]:checked').value, cliModel: $('cli-model').value, apiModel: $('api-model').value, apiKey: $('api-key').value, texDir: $('tex-dir').value })); $('api-key').value = '';
  if (P) { P.rules = $('rules').value; await call('prefs', { rules: P.rules }); if (old !== JSON.stringify(S.settings)) emptyChat(); } else checks();
});
try { $('auto').checked = localStorage.getItem('oto') !== '0'; } catch { $('auto').checked = true; }
$('auto').onchange = e => { try { localStorage.setItem('oto', e.target.checked ? '1' : '0'); } catch {} if (e.target.checked && P) compile(); };
$('project').onclick = $('pick').onclick = pick; $('open-settings').onclick = openSettings;
$('compile').onclick = () => compiling ? guard(() => call('stopCompile'))() : compile();
$('main').onchange = guard(async e => { P.main = e.target.value; await call('prefs', { main: P.main }); drawTree(); compile(); }); $('engine').onchange = guard(async e => { P.engine = e.target.value; await call('prefs', { engine: P.engine }); compile(); });
$('new-file').onclick = guard(async () => { const { choice, input } = await askBox(L('Yeni dosya'), L('Alt klasör için aralara / koy.'), [[L('Vazgeç'), ''], [L('Oluştur'), 'ok']], 'bolum.tex'); if (choice && input) { P = { ...await call('create', { file: input }) }; drawTree(); await openFile(input); } });
$('show-pdf').onclick = guard(showInPdf); $('show-code').onclick = guard(showInCode); $('fold-pdf').onclick = () => fold(!folded()); document.querySelectorAll('.bridge button').forEach(b => b.onpointerdown = e => e.stopPropagation()); $('zoom-in').onclick = () => setZoom(1.2); $('zoom-out').onclick = () => setZoom(1 / 1.2); $('zoom-fit').onclick = () => setZoom(null);
$('save-pdf').onclick = () => { const a = el('a', { href: URL.createObjectURL(pdfBlob), download: P.main.split('/').pop().replace(/\.tex$/i, '.pdf') }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); };
$('hide-problems').onclick = () => $('problems').hidden = true; $('show-log').onclick = () => $('log-box').showModal(); $('log-close').onclick = () => $('log-box').close(); $('ask-fix').onclick = () => ask(L('Derleme hatalarını incele ve düzeltmesini öner.'), true);
$('ask').onsubmit = e => { e.preventDefault(); if (chatAbort) return chatAbort.abort(); const v = $('input').value; if (v.trim()) { $('input').value = ''; ask(v); } };
$('input').onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!chatAbort) $('ask').requestSubmit(); } };
$('new-chat').onclick = guard(async () => { if (chatAbort) return toast(L('Önce cevabı durdur')); await call('newChat'); emptyChat(); });
const showFiles = on => { $('files').hidden = !on; $('toggle-files').setAttribute('aria-pressed', on); const b = $('fold-files'); b.setAttribute('aria-expanded', on); b.title = on ? L('Dosyaları gizle') : L('Dosyaları göster'); b.setAttribute('aria-label', b.title); };
$('toggle-files').onclick = $('fold-files').onclick = () => showFiles($('files').hidden);
$('toggle-chat').onclick = () => { const h = !$('chat-pane').hidden; $('chat-pane').hidden = h; document.querySelector('[data-pane=chat-pane]').hidden = h || folded(); $('toggle-chat').setAttribute('aria-pressed', !h); };
document.querySelectorAll('.split').forEach(s => s.onpointerdown = e => { const p = $(s.dataset.pane); if (p.hidden) return; e.preventDefault(); s.setPointerCapture(e.pointerId); const x = e.clientX, w = p.offsetWidth; s.onpointermove = m => p.style.width = (s.dataset.side === 'left' ? Math.max(130, Math.min(innerWidth * .4, w + m.clientX - x)) : Math.max(220, Math.min(innerWidth - 500, w + x - m.clientX))) + 'px'; s.onpointerup = () => s.onpointermove = null; });
addEventListener('keydown', e => { if ((e.ctrlKey || e.metaKey) && P && !document.querySelector('dialog[open]')) { if (e.defaultPrevented) return; if (e.key.toLowerCase() === 'f' && view && !e.shiftKey) { e.preventDefault(); openFind(view); } else if (e.key.toLowerCase() === 's') { e.preventDefault(); saveAndCompile(); } else if (e.key === 'Enter') { e.preventDefault(); compile(); } } });
addEventListener('beforeunload', e => { if ([...buffers.values()].some(b => b.dirty)) e.preventDefault(); });
// Pencereye dönünce dışarıda değişen dosyaları al.
addEventListener('focus', guard(async () => { if (!P || compiling || chatAbort) return; P = { ...await call('tree') }; drawTree(); for (const [f, b] of [...buffers]) if (!b.dirty) { const d = await call('read', { file: f }).catch(() => null); if (d && d.mtime !== b.mtime && !b.dirty) await refresh(f, d); } }));
(async () => { S = await call('state'); if (S.project) await start(S.project); else welcome(); })().catch(e => toast(e.message));
