// Dizgi: bilgisayarında çalışan, Claude destekli LaTeX editörü.
// Dış paket kullanmaz; sadece Node.js yeterli. Yalnızca 127.0.0.1 dinler.
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const store = require('./lib/store');
const project = require('./lib/project');
const latex = require('./lib/latex');
const claude = require('./lib/claude');

const PORT = Number(process.env.DIZGI_PORT) || 4317;
const WEB = path.join(__dirname, 'web');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.wasm': 'application/wasm', '.pdf': 'application/pdf' };

function readBody(req) {
  return new Promise((resolve, reject) => {
    const parts = []; let size = 0;
    req.on('data', c => { size += c.length; if (size > 30e6) { reject(new Error('İstek çok büyük')); req.destroy(); } else parts.push(c); });
    req.on('end', () => { try { resolve(parts.length ? JSON.parse(Buffer.concat(parts).toString('utf8')) : {}); } catch { reject(new Error('Geçersiz istek')); } });
    req.on('error', reject);
  });
}

function publicSettings() {
  const c = store.config();
  return { provider: c.provider, apiModel: c.apiModel, cliModel: c.cliModel, hasKey: !!(c.apiKey || process.env.ANTHROPIC_API_KEY), texDir: c.texDir || '' };
}

const api = {
  state: async () => ({ project: project.info(), recents: store.config().recents.filter(p => fs.existsSync(p)), settings: publicSettings(), tex: await latex.detect(), claudeCode: claude.findCli() }),
  browse: b => project.browse(b.path),
  open: b => { const p = project.open(b.path); claude.reset(); latex.reset(); return p; },
  tree: () => project.info(),
  read: b => project.read(b.file),
  save: b => project.save(b.file, b.content, b.mtime),
  create: b => project.create(b.file),
  prefs: b => project.setPrefs(b),
  index: () => project.index(),
  find: b => project.find(b),
  compile: b => latex.compile(b),
  stopCompile: () => latex.stop(),
  inverse: b => latex.inverse(b),
  forward: b => latex.forward(b),
  newChat: () => claude.reset(),
  apply: b => claude.apply(b.id),
  reject: b => claude.reject(b.id),
  undo: b => claude.undo(b.id),
  settings: async b => {
    const c = store.config();
    if (b.provider === 'cli' || b.provider === 'api') c.provider = b.provider;
    for (const k of ['apiModel', 'cliModel']) if (typeof b[k] === 'string' && /^[\w.\-]*$/.test(b[k])) c[k] = b[k];
    if (typeof b.apiKey === 'string' && b.apiKey.trim()) c.apiKey = b.apiKey.trim();
    if (b.clearKey) delete c.apiKey;
    if (typeof b.texDir === 'string') c.texDir = b.texDir.trim();
    store.save(); claude.reset();
    return { settings: publicSettings(), tex: await latex.detect(true), claudeCode: claude.findCli() };
  },
};

const server = http.createServer(async (req, res) => {
  const json = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };
  try {
    // Başka sitelerin bu sunucuya erişmesini engelle (DNS rebinding ve CSRF).
    if (![`localhost:${PORT}`, `127.0.0.1:${PORT}`].includes(req.headers.host)) return json(403, { error: 'Yasak' });
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (url.pathname.startsWith('/api/')) {
      if (req.headers['x-dizgi'] !== '1') return json(403, { error: 'Yasak' });
      const name = url.pathname.slice(5);
      if (name === 'pdf' || name === 'raw') {
        const f = name === 'pdf' ? latex.pdfPath() : project.resolve(url.searchParams.get('f'));
        if (!f || !fs.existsSync(f)) return json(404, { error: 'Dosya yok' });
        res.writeHead(200, { 'Content-Type': MIME[path.extname(f).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store' });
        return fs.createReadStream(f).pipe(res);
      }
      if (req.method !== 'POST') return json(405, { error: 'Yöntem desteklenmiyor' });
      const body = await readBody(req);
      if (name === 'chat') {
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' });
        const ac = new AbortController();
        res.on('close', () => ac.abort());
        const send = o => { if (!res.writableEnded && !res.destroyed) res.write(JSON.stringify(o) + '\n'); };
        try { await claude.chat(body, send, ac.signal); } catch (e) { if (!ac.signal.aborted) send({ type: 'error', text: e.message }); }
        return res.end();
      }
      if (!Object.hasOwn(api, name)) return json(404, { error: 'Bilinmeyen istek' });
      return json(200, (await api[name](body)) ?? { ok: true });
    }
    const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
    const f = path.resolve(WEB, rel);
    if (!f.startsWith(WEB + path.sep) || !fs.existsSync(f) || !fs.statSync(f).isFile()) return json(404, { error: 'Bulunamadı' });
    res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Frame-Options': 'DENY',
      'Content-Security-Policy': "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self' blob: data:; worker-src 'self' blob:; connect-src 'self' blob: data:" });
    fs.createReadStream(f).pipe(res);
  } catch (e) {
    if (res.headersSent) res.end(); else json(e.status || 400, { error: e.message, code: e.code });
  }
});

function openBrowser() {
  if (process.env.DIZGI_NO_OPEN) return;
  const url = `http://localhost:${PORT}`;
  const [cmd, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  spawn(cmd, args, { stdio: 'ignore', windowsHide: true }).on('error', () => {});
}

server.on('error', e => {
  if (e.code === 'EADDRINUSE') { console.log('Dizgi zaten açık, tarayıcıda gösteriliyor. / Already open, showing it in the browser.'); openBrowser(); setTimeout(() => process.exit(0), 800); }
  else { console.error(e.message); process.exit(1); }
});
server.listen(PORT, '127.0.0.1', () => { console.log(`\n  Dizgi çalışıyor: http://localhost:${PORT}\n  Kapatmak için bu pencereyi kapat. / Close this window to quit.\n`); openBrowser(); });
