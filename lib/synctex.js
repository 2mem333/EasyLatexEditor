'use strict';
// Kod ile PDF arasındaki eşlemeyi derleyicinin yazdığı .synctex.gz dosyasından okur (dış program gerekmez).
const zlib = require('node:zlib');
const PT = 72 / 72.27 / 65536; // TeX birimi (sp) -> PDF noktası

// inProject(ad): dosya projedeyse göreli yolunu, değilse null döndürür. source(yol): dosyanın satırları.
exports.parse = (gz, inProject, source) => {
  const L = zlib.gunzipSync(gz).toString('utf8').split('\n'), files = new Map(), pages = [];
  let page = null, stack = [], pv = 0, ship = '';
  const num = s => s === '=' ? pv : (pv = +s);
  for (const l of L) {
    const c = l[0];
    if (c === 'I' && l.startsWith('Input:')) { const m = l.match(/^Input:(\d+):(.*?)\r?$/); if (m) { const r = m[2] && inProject(m[2]); if (r && !/\.(sty|cls|def|cfg|aux|toc|lof|lot|out|bbl|ind)$/i.test(r)) files.set(m[1], r); } continue; }
    if (c === '{') { page = { n: parseInt(l.slice(1)), boxes: [] }; pages.push(page); stack = []; ship = ''; continue; }
    if (c === '}') { page = null; continue; }
    if (!page) continue;
    if (c === ')' || c === ']') { stack.pop(); continue; }
    if (!'[(hvxkg$r'.includes(c)) continue;
    const m = l.match(/^.(\d+),(\d+)(?:,-?\d+)?:(-?\d+),(-?\d+|=)(?::(-?\d+)(?:,(-?\d+),(-?\d+))?)?/); if (!m) { if (c === '(' || c === '[') stack.push(null); continue; }
    const tag = m[1], line = +m[2], x = m[3] * PT, y = num(m[4]) * PT;
    if (!ship) ship = tag + ':' + line; // sayfa çıkarılırken etkin olan satır; üst ve alt bilgi kutuları bunu taşır
    if (c === '(' || c === '[') { const b = { h: c === '(', x, y: y - (m[6] || 0) * PT, w: (m[5] || 0) * PT, H: (+(m[6] || 0) + +(m[7] || 0)) * PT, pts: [], page, ship }; stack.push(b); if (b.h) page.boxes.push(b); continue; }
    const b = stack.findLast(q => q?.h); if (b && files.has(tag)) b.pts.push({ tag, line, x });
  }
  const text = new Map(); // TeX paragrafın sonundaki boş satırı da yazıyor; asıl metin satırına çevir
  const real = q => { if (!text.has(q.tag)) text.set(q.tag, source(files.get(q.tag))); const T = text.get(q.tag); let l = q.line; while (l > 1 && T && /^\s*(%.*)?$/.test(T[l - 1] ?? '')) l--; return l; };
  for (const p of pages) {
    let B = p.boxes.filter(b => b.pts.length && b.w > 0 && b.H > 0); const all = b => b.pts.every(q => q.tag + ':' + q.line === b.ship);
    const first = B.findIndex(b => !all(b)); if (first > 0) B = B.slice(first); // üst bilgi ve sayfa numarası
    while (B.length > 1 && all(B.at(-1)) && B.at(-1).pts.length < 4) B.pop();
    for (const b of B) { const own = b.pts.filter(q => q.tag + ':' + q.line !== b.ship); if (own.length) b.pts = own; b.pts.forEach(q => q.line = real(q)); }
    p.boxes = B;
  }
  return { files, pages };
};
const inside = (a, b) => a !== b && a.x >= b.x - 1 && a.y >= b.y - 3 && a.x + a.w <= b.x + b.w + 1 && a.y + a.H <= b.y + b.H + 3 && a.w * a.H < b.w * b.H;
// Bir kaynak satırının PDF'teki satırları, belge sırasıyla (atıf köşelisi gibi iç kutular hariç).
function boxesOf(d, tag, line) {
  return d.pages.flatMap(p => { const B = p.boxes.filter(b => b.pts.some(q => q.tag === tag && q.line === line)); return B.filter(b => !B.some(o => inside(b, o))); });
}
exports.forward = (d, file, line, frac = 0) => {
  const tags = [...d.files].filter(([, f]) => f === file).map(([t]) => t); if (!tags.length) return {};
  let best = null; // imleç boş ya da yorum satırındaysa en yakın dolu satır
  for (const p of d.pages) for (const b of p.boxes) for (const q of b.pts) if (tags.includes(q.tag)) { const k = Math.abs(q.line - line) + (q.line > line ? .4 : 0); if (!best || k < best.k) best = { k, tag: q.tag, line: q.line }; }
  if (!best || best.k > 40) return {};
  const bs = boxesOf(d, best.tag, best.line), t = bs[best.line === line ? Math.min(bs.length - 1, Math.floor(frac * bs.length)) : best.line < line ? bs.length - 1 : 0]; if (!t) return {};
  const same = bs.filter(b => b.page === t.page), x = Math.min(...same.map(b => b.x)), y = Math.min(...same.map(b => b.y));
  return { page: t.page.n, at: t.y + t.H / 2, x, y, w: Math.max(...same.map(b => b.x + b.w)) - x, h: Math.max(...same.map(b => b.y + b.H)) - y };
};
// loose: noktanın üstünde metin yoksa sayfadaki en yakın satırı al.
exports.inverse = (d, page, x, y, loose) => {
  const p = d.pages.find(q => q.n === page); if (!p) return {};
  let best = null;
  for (const b of p.boxes) {
    const dy = Math.max(b.y - y, y - b.y - b.H, 0), dx = Math.max(b.x - x, x - b.x - b.w, 0), k = dy * 1000 + dx * 10 + b.H * b.w / 1e6;
    if (!loose && dy > 10) continue; if (!best || k < best.k) best = { k, b };
  }
  if (!best) return {};
  const b = best.b, q = b.pts.findLast(q => q.x <= x) || b.pts[0], bs = boxesOf(d, q.tag, q.line), i = bs.findIndex(o => o === b || (o.page === b.page && inside(b, o)));
  const o = bs[i] || b, x0 = o.x, x1 = o.x + o.w, within = Math.min(1, Math.max(0, (x - x0) / (x1 - x0)));
  return { file: d.files.get(q.tag), line: q.line, frac: i < 0 ? 0 : (i + within) / bs.length };
};
