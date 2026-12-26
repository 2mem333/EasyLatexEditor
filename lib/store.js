'use strict';
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const DIR = process.env.DIZGI_HOME || (process.platform === 'win32'
  ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Dizgi')
  : path.join(os.homedir(), '.dizgi'));
const FILE = path.join(DIR, 'ayarlar.json');
let cfg;
exports.DIR = DIR;
exports.config = () => {
  if (cfg) return cfg;
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch {}
  return cfg = { provider: 'cli', apiModel: 'claude-sonnet-5-6', cliModel: '', recents: [], projects: {}, ...saved };
};
exports.save = () => {
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(FILE + '.tmp', JSON.stringify(exports.config(), null, 2), { mode: 0o600 });
  fs.renameSync(FILE + '.tmp', FILE);
};
// Programı PATH'te ve verilen ek klasörlerde arar.
exports.which = (name, extra = []) => {
  const win = process.platform === 'win32';
  const exts = win ? ['.exe', '.cmd'] : [''];
  const dirs = [...extra, ...(process.env.PATH || process.env.Path || '').split(path.delimiter)];
  for (const d of dirs) for (const e of exts) {
    if (!d) continue;
    const f = path.join(d.replace(/^"|"$/g, ''), name + e);
    try { if (fs.statSync(f).isFile()) return f; } catch {}
  }
  return null;
};
