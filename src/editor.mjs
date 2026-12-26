import { EditorView, keymap, runScopeHandlers, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection, highlightSpecialChars } from '@codemirror/view';
import { EditorState, Transaction } from '@codemirror/state';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { StreamLanguage, syntaxHighlighting, HighlightStyle, bracketMatching, indentUnit } from '@codemirror/language';
import { stex } from '@codemirror/legacy-modes/mode/stex';
import { search, searchKeymap, highlightSelectionMatches, SearchQuery, setSearchQuery, getSearchQuery, openSearchPanel, closeSearchPanel, findNext, findPrevious, replaceNext, replaceAll } from '@codemirror/search';
import { autocompletion, completionKeymap, closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { tags as t } from '@lezer/highlight';
const style = HighlightStyle.define([{ tag: [t.tagName, t.keyword], color: 'var(--kw)' }, { tag: t.comment, color: 'var(--com)', fontStyle: 'italic' }, { tag: [t.special(t.variableName), t.string, t.number], color: 'var(--math)' }, { tag: [t.atom, t.bracket], color: 'var(--br)' }]);
const theme = EditorView.theme({ '&': { color: 'var(--text)', backgroundColor: 'var(--ed)' }, '.cm-scroller': { fontFamily: 'Consolas,"Cascadia Mono",monospace', lineHeight: '1.6' }, '.cm-content': { caretColor: 'var(--text)' }, '.cm-cursor': { borderLeftColor: 'var(--text)' }, '.cm-gutters': { backgroundColor: 'var(--ed)', color: 'var(--muted)', border: 'none' }, '.cm-activeLine,.cm-activeLineGutter': { backgroundColor: 'color-mix(in srgb,var(--soft) 45%,transparent)' }, '&.cm-focused .cm-selectionBackground,.cm-selectionBackground': { backgroundColor: 'var(--sel)!important' }, '&.cm-focused': { outline: 'none' }, '.cm-panels,.cm-tooltip': { backgroundColor: 'var(--panel)', color: 'var(--text)', borderColor: 'var(--line)' }, '.cm-searchMatch': { backgroundColor: 'var(--hit)' }, '.cm-searchMatch.cm-searchMatch-selected': { backgroundColor: 'var(--hitnow)' }, '.cm-selectionMatch': { backgroundColor: 'var(--same)' }, '&.cm-focused .cm-matchingBracket': { backgroundColor: 'var(--same)', color: 'inherit' }, '.cm-tooltip': { border: '1px solid var(--line)', borderRadius: '9px', overflow: 'hidden', boxShadow: '0 6px 22px var(--shadow)' }, '.cm-completionDetail': { color: 'var(--muted)' }, '[aria-selected] .cm-completionDetail': { color: 'inherit' }, '.cm-tooltip-autocomplete ul li[aria-selected]': { backgroundColor: 'var(--accent)', color: 'var(--on)' } });
const svg = d => `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="${d}"/></svg>`;
function searchPanel(view, project) {
  const L = project.L;
  const el = (tag, props, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
  const btn = (className, title, html, onclick) => { const b = el('button', { type: 'button', className, title, innerHTML: html, onclick }); b.setAttribute('aria-label', title); return b; };
  const flags = { caseSensitive: false, regexp: false, wholeWord: false }; let range = null, listed = false, wait, tick;
  const find = el('input', { className: 'f-input', placeholder: L('Ara'), spellcheck: false, autocomplete: 'off' }), rep = el('input', { className: 'f-input', placeholder: L('Yenisiyle değiştir'), spellcheck: false, autocomplete: 'off' });
  find.setAttribute('main-field', 'true'); find.setAttribute('aria-label', L('Ara')); rep.setAttribute('aria-label', L('Yenisiyle değiştir'));
  const toggle = (key, title, html) => { const b = btn('f-flag', title, html, () => { flags[key] = !flags[key]; commit(); find.focus(); }); b._sync = () => b.setAttribute('aria-pressed', flags[key]); return b; };
  const fCase = toggle('caseSensitive', L('Büyük/küçük harfe duyarlı'), 'Aa'), fRe = toggle('regexp', L('Düzenli ifade (regex)'), '[.*]'), fWord = toggle('wholeWord', L('Yalnızca tam kelime'), 'W');
  const fSel = btn('f-flag', L('Yalnızca seçili metinde ara'), svg('M2 3.5h12M2 6.5h12M2 9.5h12M2 12.5h7'), () => { const s = view.state.selection.main; if (range) range = null; else if (s.empty) return say(L('Önce metin seç')); else range = { from: s.from, to: s.to }; commit(true); find.focus(); }); fSel._sync = () => fSel.setAttribute('aria-pressed', !!range);
  const info = el('span', { className: 'f-count' }), list = el('div', { className: 'f-list', hidden: true }); info.setAttribute('role', 'status');
  const say = t => info.textContent = t;
  const all = btn('f-pill icon', L('Bütün dosyalarda ara'), svg('M2 3.5h11M2 7.5h4M2 11.5h4M12.6 9.6a2.3 2.3 0 1 1-4.6 0 2.3 2.3 0 0 1 4.6 0M12 11.3l2.2 2.2'), () => { listed = !listed; all.setAttribute('aria-pressed', listed); showAll(); });
  const step = f => { f(view); count(); };
  const dom = el('div', { className: 'finder', onkeydown: e => {
    if (e.key === 'Enter' && e.target === find) { e.preventDefault(); step(e.shiftKey ? findPrevious : findNext); } else if (e.key === 'Enter' && e.target === rep) { e.preventDefault(); step(replaceNext); } else if (runScopeHandlers(view, e, 'search-panel')) e.preventDefault();
  } },
    el('div', { className: 'f-row' }, el('div', { className: 'f-box' }, find, fCase, fRe, fWord, fSel), btn('f-close', L('Kapat (Esc)'), svg('M3.5 3.5l9 9M12.5 3.5l-9 9'), () => { closeSearchPanel(view); view.focus(); })),
    el('div', { className: 'f-row' }, btn('f-pill icon', L('Önceki (Shift+Enter)'), svg('M3.5 10 8 5.5 12.5 10'), () => step(findPrevious)), btn('f-pill icon', L('Sonraki (Enter)'), svg('M3.5 6 8 10.5 12.5 6'), () => step(findNext)), all, info),
    el('div', { className: 'f-row' }, el('div', { className: 'f-box' }, rep)),
    el('div', { className: 'f-row' }, btn('f-pill', L('Bu eşleşmeyi değiştir'), L('Değiştir'), () => step(replaceNext)), btn('f-pill', L('Bu dosyadaki tüm eşleşmeleri değiştir'), L('Tümünü değiştir'), () => step(replaceAll))), list);
  function read(q) { if (find.value !== q.search) find.value = q.search; if (rep.value !== q.replace) rep.value = q.replace; for (const k in flags) flags[k] = q[k]; sync(); }
  const sync = () => [fCase, fRe, fWord, fSel].forEach(b => b._sync());
  function commit(force) {
    const q = new SearchQuery({ search: find.value, replace: rep.value, literal: true, ...flags, test: range ? (m, s, from, to) => !range || (from >= range.from && to <= range.to) : undefined });
    if (force || !q.eq(getSearchQuery(view.state))) view.dispatch({ effects: setSearchQuery.of(q) }); sync(); count(); clearTimeout(wait); if (listed) wait = setTimeout(showAll, 250);
  }
  function count() {
    const q = getSearchQuery(view.state); find.parentNode.classList.toggle('bad', !!q.search && !q.valid); if (!q.search) return say(''); if (!q.valid) return say(L('Geçersiz ifade'));
    const at = view.state.selection.main; let n = 0, i = 0; for (const c = q.getCursor(view.state); n < 5000;) { const r = c.next(); if (r.done) break; n++; if (r.value.from === at.from && r.value.to === at.to) i = n; }
    say(!n ? L('Bulunamadı') : i ? `${i} / ${n}` : L`${n + (n === 5000 ? '+' : '')} sonuç`);
  }
  async function showAll() {
    const q = getSearchQuery(view.state); list.hidden = !listed; if (!listed) return; if (!q.search || !q.valid) return list.replaceChildren(el('p', { textContent: L('Aranacak metni yaz') }));
    let hits; try { hits = await project.find({ search: q.search, ...flags }); } catch (e) { return list.replaceChildren(el('p', { textContent: e.message })); }
    list.replaceChildren(...(hits.length ? hits.map(h => el('button', { type: 'button', onclick: () => project.open(h, q) }, el('b', { textContent: `${h.file}:${h.line}` }), el('span', {}, h.before, el('mark', { textContent: h.match }), h.after))) : [el('p', { textContent: L('Hiçbir dosyada bulunamadı') })]));
  }
  find.oninput = rep.oninput = () => commit(); read(getSearchQuery(view.state));
  return { dom, top: true, mount: () => { find.select(); count(); }, update(u) {
    if (range && u.docChanged) range = { from: u.changes.mapPos(range.from, -1), to: u.changes.mapPos(range.to, 1) };
    for (const t of u.transactions) for (const e of t.effects) if (e.is(setSearchQuery) && (e.value.search !== find.value || e.value.replace !== rep.value)) { read(e.value); count(); }
    if (u.docChanged) { clearTimeout(wait); wait = setTimeout(() => { count(); showAll(); }, 250); } else if (u.selectionSet) { clearTimeout(tick); tick = setTimeout(count, 60); }
  } };
}
export function openFind(view, query) { openSearchPanel(view); if (query) view.dispatch({ effects: setSearchQuery.of(query) }); }
export function selectRange(view, line, col, len) { const l = view.state.doc.line(Math.min(line, view.state.doc.lines)), a = Math.min(l.from + col, l.to), b = Math.min(a + len, view.state.doc.length); view.dispatch({ selection: { anchor: a, head: b }, effects: EditorView.scrollIntoView(a, { y: 'center' }) }); }
export function createState(doc, { onChange, onSelect, complete, keys, project }) {
  return EditorState.create({ doc, extensions: [lineNumbers(), highlightActiveLine(), highlightActiveLineGutter(), highlightSpecialChars(), history(), drawSelection(), bracketMatching(), closeBrackets(), indentUnit.of('  '), search({ top: true, literal: true, createPanel: v => searchPanel(v, project) }), highlightSelectionMatches(), autocompletion({ override: [complete] }), EditorView.lineWrapping, EditorView.contentAttributes.of({ spellcheck: 'false' }), StreamLanguage.define(stex), syntaxHighlighting(style), theme,
    keymap.of([...keys, ...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...completionKeymap, indentWithTab]),
    EditorView.updateListener.of(u => { if (u.docChanged && !u.transactions.some(x => x.annotation(Transaction.remote))) onChange(); if (u.selectionSet || u.docChanged) onSelect(u.state); })] });
}
// Diskteki yeni içeriği yalnızca değişen kısmı değiştirerek yansıtır; imleç ve geri alma geçmişi korunur.
export function patch(view, next) {
  const cur = view.state.doc.toString(); if (cur === next) return;
  let a = 0, b = 0; const n = Math.min(cur.length, next.length);
  while (a < n && cur[a] === next[a]) a++; while (b < n - a && cur[cur.length - 1 - b] === next[next.length - 1 - b]) b++;
  view.dispatch({ changes: { from: a, to: cur.length - b, insert: next.slice(a, next.length - b) }, annotations: Transaction.remote.of(true) });
}
export function goto(view, line, frac = 0) {
  const l = view.state.doc.line(Math.max(1, Math.min(line, view.state.doc.lines))); let pos = l.from + Math.round(l.length * Math.min(1, Math.max(0, frac)));
  if (frac) { const back = l.text.lastIndexOf(' ', pos - l.from - 1); pos = l.from + back + 1; } // kelime başına al
  view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: 'center' }) }); view.focus();
}
export { EditorView };
