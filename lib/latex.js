'use strict';
// Derleme: motoru, kaynakça ve dizin araçlarını doğrudan çalıştırır (latexmk ve Perl gerekmez).
// Bütün yan dosyalar Dizgi'nin kendi klasörüne yazılır, proje klasörü temiz kalır.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const store = require('./store'), project = require('./project'), synctex = require('./synctex');
const WIN = process.platform === 'win32';
let cache = null, last = null, child = null, busy = false, stopped = false;

function texDirs() {
  const d = [store.config().texDir];
  if (WIN) {
    const L = process.env.LOCALAPPDATA || '', P = process.env.ProgramFiles || 'C:\\Program Files';
    d.push(path.join(L, 'Programs', 'MiKTeX', 'miktex', 'bin', 'x64'), path.join(P, 'MiKTeX', 'miktex', 'bin', 'x64'));
    for (const base of ['C:\\texlive', 'D:\\texlive']) try { for (const y of fs.readdirSync(base).sort().reverse()) d.push(path.join(base, y, 'bin', 'windows'), path.join(base, y, 'bin', 'win32')); } catch {}
  } else d.push('/Library/TeX/texbin', '/usr/local/texlive/bin');
  return d.filter(Boolean);
}
const find = n => store.which(n, texDirs());

function run(cmd, args, { cwd, env, timeout = 180000, track = false } = {}) {
  return new Promise(resolve => {
    let out = '', timedOut = false;
    const p = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, windowsHide: true, detached: !WIN, stdio: ['ignore', 'pipe', 'pipe'] });
    if (track) child = p;
    const t = setTimeout(() => { timedOut = true; kill(p); }, timeout);
    const add = d => { if (out.length < 2e6) out += d; };
    p.stdout.on('data', add); p.stderr.on('data', add);
    const done = code => { clearTimeout(t); if (track) child = null; resolve({ code, out, timedOut }); };
    p.on('error', e => { out += e.message; done(-1); }); p.on('close', done);
  });
}
function kill(p) {
  if (!p?.pid) return;
  if (WIN) spawn('taskkill', ['/pid', String(p.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => {});
  else try { process.kill(-p.pid, 'SIGKILL'); } catch {}
}
exports.stop = () => { if (busy) { stopped = true; kill(child); } };

exports.detect = async force => {
  if (cache && !force) return cache;
  const engines = ['pdflatex', 'xelatex', 'lualatex'].filter(find);
  let dist = null;
  if (engines.length) { const r = await run(find(engines[0]), ['--version'], { timeout: 30000 }); dist = /MiKTeX/i.test(r.out) ? 'MiKTeX' : (r.out.match(/TeX Live \d+/) || ['TeX'])[0]; }
  return cache = { engines, dist, bibtex: !!find('bibtex'), biber: !!find('biber') };
};

const read = f => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const hash = s => crypto.createHash('sha1').update(s).digest('hex');
function files(dir, re, out = []) {
  let items = []; try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch {}
  for (const i of items) { const f = path.join(dir, i.name); i.isDirectory() ? files(f, re, out) : re.test(i.name) && out.push(f); }
  return out;
}
const auxState = b => hash(files(b, /\.(aux|toc|lof|lot|out|bbl|ind|nav)$/).sort().map(f => f + read(f)).join('\0'));

function mirrorDirs(from, to, depth = 0) {
  fs.mkdirSync(to, { recursive: true });
  if (depth > 5) return;
  for (const i of fs.readdirSync(from, { withFileTypes: true })) if (i.isDirectory() && !i.name.startsWith('.') && i.name !== 'node_modules') mirrorDirs(path.join(from, i.name), path.join(to, i.name), depth + 1);
}
// .bib/.bst dosyalarını derleme klasörüne kopyalar: Türkçe karakterli yollarda ortam değişkenine bağımlı kalmayız.
function bring(cwd, b, name) {
  const s = path.resolve(cwd, name), d = path.resolve(b, name);
  if (fs.existsSync(s) && d.startsWith(b + path.sep)) { fs.mkdirSync(path.dirname(d), { recursive: true }); fs.copyFileSync(s, d); return read(s); }
  return '';
}

function parseLog(log, cwd) {
  const errors = [], warnings = [], seen = new Set(), L = log.replace(/\r/g, '').split('\n');
  const rel = f => { const p = path.relative(project.root(), path.resolve(cwd, f)).split(path.sep).join('/'); return p.startsWith('..') ? null : p; };
  const add = (arr, o) => { const k = o.file + ':' + o.line + o.text; if (!seen.has(k)) { seen.add(k); arr.push(o); } };
  for (let i = 0; i < L.length; i++) {
    let m = L[i].match(/^((?:[A-Za-z]:)?[^:]+\.\w+):(\d+): (.+)$/);
    if (m) {
      const ctx = L.slice(i + 1, i + 12).find(x => /^l\.\d+/.test(x));
      add(errors, { file: rel(m[1]), line: +m[2], text: m[3] + (ctx ? '  →  ' + ctx.replace(/^l\.\d+\s*/, '').trim() : '') }); continue;
    }
    if ((m = L[i].match(/^! (.+)$/)) && !/==> Fatal error/.test(L[i])) { const c = L.slice(i, i + 12).join('\n').match(/^l\.(\d+)/m); add(errors, { file: null, line: c ? +c[1] : null, text: m[1] }); continue; }
    if ((m = L[i].match(/^(?:LaTeX|Package (\S+)|Class (\S+)) (?:Font )?Warning: (.+)$/))) {
      let t = m[3]; while (L[i + 1] && /^(\s{4,}|\(\S+\)\s)/.test(L[i + 1])) t += ' ' + L[++i].replace(/^\(\S+\)/, '').trim();
      if (!/Rerun|has changed|Label\(s\) may/.test(t)) add(warnings, { file: null, line: +(t.match(/on input line (\d+)/) || [])[1] || null, text: t });
    }
  }
  return { errors: errors.slice(0, 60), warnings: warnings.slice(0, 80), overfull: (log.match(/^Overfull/gm) || []).length };
}

exports.compile = async ({ main, engine }) => {
  if (busy) throw new Error('Derleme zaten sürüyor');
  const src = project.resolve(main);
  if (!fs.existsSync(src)) throw new Error('Ana dosya bulunamadı');
  const text = read(src);
  const magic = (text.slice(0, 2000).match(/^%\s*!\s*TEX\s+(?:TS-)?program\s*=\s*(\w+)/im) || [])[1]?.toLowerCase();
  const eng = ['pdflatex', 'xelatex', 'lualatex'].find(e => e === (engine || magic)) || (/\\usepackage(\[[^\]]*\])?\{(fontspec|unicode-math|polyglossia)\}/.test(text) ? 'xelatex' : 'pdflatex');
  const exe = find(eng);
  if (!exe) throw Object.assign(new Error(`${eng} bulunamadı. MiKTeX veya TeX Live kurulu değilse kur, kuruluysa Ayarlar'dan klasörünü göster.`), { code: 'NO_TEX' });
  busy = true; stopped = false;
  const t0 = Date.now(), cwd = path.dirname(src), base = path.basename(src).replace(/\.[^.]+$/, '');
  const job = /^[\w.\-]+$/.test(base) ? base : 'belge';
  const b = path.join(store.DIR, 'derleme', hash(src + '|' + eng).slice(0, 16));
  const J = e => path.join(b, job + e), steps = [];
  try {
    mirrorDirs(cwd, b);
    const env = { max_print_line: '10000', error_line: '254', half_error_line: '238' };
    const args = ['-interaction=nonstopmode', '-file-line-error', '-synctex=1', '-no-shell-escape', `-output-directory=${b}`, `-jobname=${job}`, path.basename(src)];
    const started = Date.now() - 2000;
    const pass = async () => {
      steps.push(eng); const r = await run(exe, args, { cwd, env, track: true });
      if (stopped) throw new Error('Derleme durduruldu');
      if (r.timedOut) throw new Error('Derleme 3 dakikayı aştı ve durduruldu. Belgede sonsuz döngü olabilir.');
      const ok = fs.existsSync(J('.pdf')) && fs.statSync(J('.pdf')).mtimeMs >= started && !/Fatal error occurred|no output PDF file produced/.test(read(J('.log')));
      return { ok, out: r.out };
    };
    let before = auxState(b), r = await pass(), extra = [];
    // Kaynakça ve dizin
    const aux = files(b, /\.aux$/).map(read).join('\n'), bcf = read(J('.bcf'));
    let tool = null, key = '';
    if (bcf && /\\usepackage(\[[^\]]*\])?\{biblatex\}|\\RequirePackage(\[[^\]]*\])?\{biblatex\}|<bcf:controlfile/.test(text + bcf)) {
      tool = 'biber'; key = bcf; for (const m of bcf.matchAll(/<bcf:datasource[^>]*>([^<]+)</g)) key += bring(cwd, b, m[1]);
    } else if (/\\bibdata\{/.test(aux)) {
      tool = 'bibtex'; key = (aux.match(/\\(citation|bibstyle|bibdata)\{[^}]*\}/g) || []).join();
      for (const m of aux.matchAll(/\\bibdata\{([^}]*)\}/g)) for (const n of m[1].split(',')) key += bring(cwd, b, n.trim().replace(/\.bib$/, '') + '.bib');
      for (const m of aux.matchAll(/\\bibstyle\{([^}]*)\}/g)) key += bring(cwd, b, m[1] + '.bst');
    }
    if (tool && (read(path.join(b, 'kaynakca.key')) !== hash(key) || !fs.existsSync(J('.bbl')))) {
      const t = find(tool);
      if (!t) extra.push({ file: null, line: null, text: `${tool} bulunamadı, kaynakça oluşturulamadı` });
      else {
        steps.push(tool);
        const sep = path.delimiter, q = await run(t, [job], { cwd: b, track: true, env: { BIBINPUTS: [b, cwd, ''].join(sep), BSTINPUTS: [b, cwd, ''].join(sep) } });
        if (stopped) throw new Error('Derleme durduruldu');
        const re = tool === 'biber' ? /^(?:ERROR|WARN) - .+$/gm : /^(?:Warning--.+|I couldn't .+|I found no .+|.*---line \d+ of file .+|Repeated entry.+)$/gm;
        const msgs = (q.out + '\n' + read(J('.blg'))).replace(/\r/g, '').match(re) || [];
        extra.push(...[...new Set(msgs)].slice(0, 20).map(t => ({ file: null, line: null, text: `${tool}: ${t}` })));
        fs.writeFileSync(path.join(b, 'kaynakca.key'), hash(key));
      }
    } else if (tool) extra = JSON.parse(read(path.join(b, 'kaynakca.json')) || '[]');
    if (tool) fs.writeFileSync(path.join(b, 'kaynakca.json'), JSON.stringify(extra));
    if (fs.existsSync(J('.idx')) && find('makeindex')) { steps.push('makeindex'); await run(find('makeindex'), [job], { cwd: b, track: true }); }
    for (let i = 0; i < 4 && r.ok; i++) {
      const now = auxState(b);
      if (now === before && !/Rerun to get|Rerun LaTeX|rerun to get/.test(read(J('.log')))) break;
      before = now; r = await pass();
    }
    const log = read(J('.log')) || r.out, parsed = parseLog(log, cwd);
    if (r.ok) { fs.copyFileSync(J('.pdf'), path.join(b, 'son.pdf')); const syn = path.join(b, 'son.synctex.gz'); if (fs.existsSync(J('.synctex.gz'))) fs.copyFileSync(J('.synctex.gz'), syn); last = { pdf: path.join(b, 'son.pdf'), syn, cwd }; }
    else if (!parsed.errors.length) parsed.errors.push({ file: null, line: null, text: (r.out.trim().split('\n').slice(-6).join(' ') || 'PDF oluşmadı') });
    parsed.warnings.unshift(...extra);
    return { pdf: r.ok, ...parsed, engine: eng, steps, ms: Date.now() - t0, log: log.slice(-300000) };
  } finally { busy = false; }
};
exports.pdfPath = () => last?.pdf;
exports.reset = () => { last = null; };

function map() {
  if (!last || !fs.existsSync(last.syn)) throw new Error('Önce belgeyi derle');
  return last.map ||= synctex.parse(fs.readFileSync(last.syn), f => {
    const r = path.relative(project.root(), path.resolve(last.cwd, f)); return r.startsWith('..') || path.isAbsolute(r) ? null : r.split(path.sep).join('/');
  }, f => { try { return project.read(f).content.split('\n'); } catch { return null; } });
}
exports.inverse = b => synctex.inverse(map(), +b.page, +b.x, +b.y, !!b.loose);
exports.forward = b => synctex.forward(map(), b.file, +b.line, +b.frac || 0);
