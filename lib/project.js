'use strict';
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const store = require('./store');
let root = null;
const SKIP = new Set(['.git', '.svn', 'node_modules', '__MACOSX', '.vs', '.vscode', '.idea']);
const TEXT = /\.(tex|bib|cls|sty|bst|bbx|cbx|def|cfg|clo|ltx|txt|md|csv|tikz|bbl)$/i;
const IMAGE = /\.(png|jpe?g|gif|svg)$/i;
const JUNK = /\.(aux|log|out|toc|lof|lot|blg|bcf|fls|fdb_latexmk|synctex\.gz|run\.xml|nav|snm|vrb)$/i;
const err = (m, status = 400, code) => Object.assign(new Error(m), { status, code });

exports.root = () => root;
const need = () => { if (!root) throw err('Önce bir klasör aç'); return root; };

exports.resolve = rel => {
  need();
  if (typeof rel !== 'string' || !rel || rel.includes('\0')) throw err('Geçersiz dosya adı');
  const f = path.resolve(root, rel);
  const inside = p => p.startsWith(root + path.sep);
  if (!inside(f)) throw err('Dosya proje klasörünün dışında', 403);
  let p = f; while (!fs.existsSync(p)) p = path.dirname(p);
  const real = fs.realpathSync.native(p);
  if (real !== root && !inside(real)) throw err('Dosya proje klasörünün dışında', 403);
  return f;
};

function walk(dir = root, out = [], depth = 0) {
  if (depth > 6 || out.length > 3000) return out;
  let items = []; try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const it of items) {
    if (SKIP.has(it.name) || it.name.startsWith('~$')) continue;
    const full = path.join(dir, it.name), rel = path.relative(root, full).split(path.sep).join('/');
    if (it.isDirectory()) walk(full, out, depth + 1);
    else if (it.isFile() && !JUNK.test(it.name)) out.push({ path: rel, kind: TEXT.test(it.name) ? 'text' : IMAGE.test(it.name) ? 'image' : 'other' });
  }
  return out;
}
exports.walk = () => { need(); return walk().sort((a, b) => a.path.localeCompare(b.path, 'tr')); };

const slurp = f => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
exports.info = () => {
  if (!root) return null;
  const files = exports.walk();
  const mains = files.filter(f => /\.tex$/i.test(f.path) && /^[^%\n]*\\documentclass/m.test(slurp(path.join(root, f.path)))).map(f => f.path)
    .sort((a, b) => (/(^|\/)main\.tex$/i.test(b) - /(^|\/)main\.tex$/i.test(a)) || a.split('/').length - b.split('/').length);
  const prefs = store.config().projects[root] || {};
  return { root, name: path.basename(root), files, mains, main: mains.includes(prefs.main) ? prefs.main : mains[0] || null, engine: prefs.engine || '', rules: prefs.rules || '' };
};
exports.open = dir => {
  let d; try { d = fs.realpathSync.native(path.resolve(String(dir))); if (!fs.statSync(d).isDirectory()) throw 0; } catch { throw err('Bu klasör açılamadı'); }
  if (path.dirname(d) === d || d === os.homedir()) throw err('Tüm diski veya kullanıcı klasörünü değil, makalenin kendi klasörünü seç');
  root = d;
  const c = store.config(); c.recents = [d, ...c.recents.filter(x => x !== d)].slice(0, 8); store.save();
  return exports.info();
};
exports.setPrefs = b => {
  need(); const c = store.config(), p = c.projects[root] ||= {};
  for (const k of ['main', 'engine', 'rules']) if (typeof b[k] === 'string') p[k] = b[k].slice(0, 8000);
  store.save();
};
exports.browse = p => {
  if (!p) p = fs.existsSync(path.join(os.homedir(), 'Desktop')) ? path.join(os.homedir(), 'Desktop') : os.homedir();
  if (p === '::drives') return { path: '', parent: null, dirs: 'CDEFGHIJKLMNOPQRSTUVWXYZAB'.split('').map(x => x + ':\\').filter(x => fs.existsSync(x)).map(x => ({ name: x, path: x })) };
  p = path.resolve(p);
  let items; try { items = fs.readdirSync(p, { withFileTypes: true }); } catch { throw err('Klasör okunamadı'); }
  const parent = path.dirname(p);
  return { path: p, parent: parent !== p ? parent : process.platform === 'win32' ? '::drives' : null, tex: items.filter(i => /\.tex$/i.test(i.name)).length,
    dirs: items.filter(i => i.isDirectory() && !i.name.startsWith('.') && !SKIP.has(i.name)).map(i => ({ name: i.name, path: path.join(p, i.name) })).sort((a, b) => a.name.localeCompare(b.name, 'tr')) };
};

// Satır sonlarını (CRLF) ve BOM'u korur; editör ve Claude hep \n görür.
exports.read = rel => {
  const f = exports.resolve(rel);
  if (!fs.existsSync(f)) throw err('Dosya yok', 404);
  const buf = fs.readFileSync(f);
  if (buf.length > 8e6) throw err('Dosya çok büyük');
  let s; try { s = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buf); } catch { throw err('Bu dosya UTF-8 değil. Bozulmaması için açılmadı; önce UTF-8 olarak kaydet.'); }
  return { file: rel, content: s.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n'), mtime: fs.statSync(f).mtimeMs };
};
exports.save = (rel, content, mtime) => {
  if (typeof content !== 'string') throw err('İçerik yok');
  const f = exports.resolve(rel);
  if (!TEXT.test(rel)) throw err('Bu dosya türü düzenlenemez');
  let bom = '', crlf = false;
  if (fs.existsSync(f)) {
    if (mtime != null && Math.abs(fs.statSync(f).mtimeMs - mtime) > 1) throw err('Dosya başka bir programda değişmiş', 409, 'CONFLICT');
    const old = fs.readFileSync(f, 'utf8');
    if (old.startsWith('\uFEFF')) bom = '\uFEFF';
    const n = (old.match(/\n/g) || []).length; crlf = n > 0 && (old.match(/\r\n/g) || []).length > n / 2;
  } else fs.mkdirSync(path.dirname(f), { recursive: true });
  let s = content.replace(/\r\n/g, '\n'); if (crlf) s = s.replace(/\n/g, '\r\n');
  fs.writeFileSync(f + '.dizgi-tmp', bom + s);
  try { fs.renameSync(f + '.dizgi-tmp', f); } catch (e) { fs.rmSync(f + '.dizgi-tmp', { force: true }); throw err('Dosya yazılamadı, başka bir program kullanıyor olabilir: ' + e.code); }
  return { mtime: fs.statSync(f).mtimeMs };
};
exports.create = rel => {
  if (!TEXT.test(rel || '')) throw err('Dosya adı .tex, .bib gibi bir uzantıyla bitmeli');
  if (fs.existsSync(exports.resolve(rel))) throw err('Bu adda bir dosya var');
  exports.save(rel, ''); return exports.info();
};
// Bütün metin dosyalarında arama; editördeki arama kutusuyla aynı kurallar.
exports.find = b => {
  const s = String(b.search || ''); if (!s) return [];
  let re; try { re = new RegExp(b.regexp ? s : s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gu' + (b.caseSensitive ? '' : 'i')); } catch { throw err('Geçersiz ifade'); }
  const word = c => !!c && /[\p{L}\p{N}_]/u.test(c), hits = [];
  for (const f of exports.walk()) {
    if (f.kind !== 'text') continue; let L; try { L = exports.read(f.path).content.split('\n'); } catch { continue; }
    for (let i = 0; i < L.length; i++) for (const m of L[i].matchAll(re)) {
      if (!m[0]) continue; const a = m.index, z = a + m[0].length; if (b.wholeWord && ((word(L[i][a - 1]) && word(m[0][0])) || (word(L[i][z]) && word(m[0].at(-1))))) continue;
      hits.push({ file: f.path, line: i + 1, col: a, match: m[0].slice(0, 80), len: m[0].length, before: (a > 30 ? '…' : '') + L[i].slice(Math.max(0, a - 30), a), after: L[i].slice(z, z + 60) }); if (hits.length >= 300) return hits;
    }
  }
  return hits;
};
exports.index = () => {
  const labels = new Set(), cites = new Map();
  for (const f of exports.walk()) {
    if (/\.tex$/i.test(f.path)) for (const m of slurp(path.join(root, f.path)).matchAll(/\\(label|bibitem(?:\[[^\]]*\])?)\{([^}]+)\}/g)) m[1] === 'label' ? labels.add(m[2]) : cites.set(m[2], '');
    if (/\.bib$/i.test(f.path)) for (const m of slurp(path.join(root, f.path)).matchAll(/@(\w+)\s*\{\s*([^,\s]+)\s*,([\s\S]*?)(?=\n@|$)/g)) if (!/^(comment|string|preamble)$/i.test(m[1])) cites.set(m[2], (m[3].match(/\btitle\s*=\s*[{"]+([^}"\n]+)/i) || [])[1] || '');
  }
  return { labels: [...labels], cites: [...cites].map(([key, title]) => ({ key, title })) };
};
