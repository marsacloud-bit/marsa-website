#!/usr/bin/env node
/*
  Marsa (مرسى) — owner 2026-12-13 «بحث العميل في خانة واحدة»: the one-box client picker (assets/js/client-combo.js,
  window.MarsaClientCombo) and its use at every client picker. Pure Node (vm + tests/lib/fake-dom.js), no database.

  Covers: ES5 source, no innerHTML; the app.cc_* strings (ar = en, same {vars}); the ARIA combobox pattern (role,
  aria-expanded / -controls / -activedescendant, listbox / option); typing → ONE debounced search (200 ms) with the
  typed term; stale answers ignored (sequence counter); the same term reuses the last answer; loading + «لا توجد نتائج»
  states; keyboard (↓ ↑ Enter) + click pick; Escape closes (and stops the modal's own Escape); the allowEmpty choice
  (empty value); the hidden input (name) carries the id and fires 'change'; an outside value change re-syncs the text;
  textName (free text → a second hidden input, typing drops the pick); disabled; names in <bdi dir=auto>; the typed part
  in <mark> as text; every converted site: ONE box (no client <select> / search button left when the component is
  loaded), the script order + precache + sw VERSION.

  usage:  node supabase/tests/client-combo-tests.js [/path/to/marsa-website] [--quiet]
*/
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { makeDom } = require('./lib/fake-dom.js');

const args = process.argv.slice(2);
const QUIET = args.includes('--quiet');
const ROOT = path.resolve(args.find(a => !a.startsWith('--')) || path.join(__dirname, '..', '..'));
const rd = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const J = JSON.stringify;

let pass = 0, fail = 0;
const fails = [];
let sec = '';
function section(t) { sec = t; if (!QUIET) console.log('\n== ' + t); }
async function check(name, fn) {
  let r;
  try { r = await fn(); } catch (e) { r = 'threw: ' + (e && e.stack || e); }
  if (r === true) { pass++; if (!QUIET) console.log('  ok  ' + name); }
  else { fail++; fails.push(sec + ' :: ' + name + ' → ' + (typeof r === 'string' ? r : J(r))); if (!QUIET) console.log('  FAIL ' + name + ' → ' + (typeof r === 'string' ? r : J(r))); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const settle = async (n) => { for (let i = 0; i < (n || 5); i++) await Promise.resolve(); };

const SRC = rd('assets/js/client-combo.js');
const APPD = rd('assets/i18n/app.js');
const strip = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"\\])\/\/.*$/gm, '$1');

function context() {
  const { document } = makeDom();
  const winL = {};
  const w = {
    document,
    addEventListener(t, f) { (winL[t] = winL[t] || []).push(f); },
    removeEventListener(t, f) { winL[t] = (winL[t] || []).filter(x => x !== f); }
  };
  w.window = w;
  const c = { window: w, document, setTimeout, clearTimeout, Promise, Object, Array, String, JSON, Math, console };
  vm.createContext(c);
  vm.runInContext(APPD, c, { filename: 'app.js' });
  vm.runInContext(SRC, c, { filename: 'client-combo.js' });
  return { c, w, document, winL };
}
const ROWS = [
  { id: 'c1', name_ar: 'شركة الأمل للتجارة', name_en: 'Amal Trading', cr_number: '1010101010' },
  { id: 'c2', name_ar: 'مؤسسة البحر', vat_number: '300000000000003' },
  { id: 'c3', name_ar: 'الأمل الجديد' }
];
// a search stub: records terms; answers after `delay` ms (per term when a map is given)
function stub(o) {
  o = o || {};
  const calls = [];
  const fn = (term, limit) => {
    calls.push({ term, limit });
    const d = typeof o.delay === 'function' ? o.delay(term) : (o.delay || 0);
    const rows = o.rows ? o.rows(term) : ROWS.filter(r => !term || r.name_ar.indexOf(term) !== -1 || (r.name_en || '').toLowerCase().indexOf(term.toLowerCase()) !== -1);
    return new Promise(res => setTimeout(() => res({ data: rows, error: null }), d));
  };
  fn.calls = calls;
  return fn;
}
const opts = n => n.querySelectorAll('[role="option"]');
const typeIn = (input, v) => { input.value = v; input.dispatch('input'); };
const key = (input, k, extra) => input.dispatch('keydown', Object.assign({ key: k }, extra || {}));

(async function main() {
  section('source rules');
  await check('client-combo.js: ES5 (no let / const / => / class / template strings), no innerHTML / insertAdjacentHTML', () => {
    const s = strip(SRC);
    const bad = [/\blet\s/, /\bconst\s/, /=>/, /\bclass\s+[A-Z]/, /`/, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/].filter(r => r.test(s));
    return !bad.length || bad.map(String).join(' ');
  });
  await check('client-combo.js: no UI text in the code (Arabic only in comments; strings from app.cc_*)', () => !/[\u0600-\u06FF]/.test(strip(SRC)) || (strip(SRC).match(/.{0,30}[\u0600-\u06FF].{0,30}/) || [])[0]);
  await check('i18n app.js: the cc_* keys exist in ar and en with the same {vars}; «لا توجد نتائج» for cc_empty', () => {
    const { w } = context();
    const D = w.MarsaAppDict, keys = Object.keys(D.ar).filter(k => /^cc_/.test(k));
    const vars = s => (String(s).match(/\{\w+\}/g) || []).sort().join(',');
    const need = ['cc_placeholder', 'cc_loading', 'cc_empty', 'cc_failed', 'cc_clear', 'cc_min', 'cc_cr', 'cc_vat', 'cc_auto'];
    const miss = need.filter(k => !(k in D.ar) || !(k in D.en));
    const diff = keys.filter(k => !(k in D.en) || vars(D.ar[k]) !== vars(D.en[k]));
    return (!miss.length && !diff.length && D.ar.cc_empty === 'لا توجد نتائج') || J({ miss, diff });
  });

  section('ARIA + structure');
  {
    const { w, document } = context();
    const s = stub();
    const cc = w.MarsaClientCombo.create({ id: 'x-client', inputName: 'client_id', search: s, ariaLabel: 'العميل' });
    document.body.appendChild(cc.node);
    await check('one text input [role=combobox] with aria-expanded=false, aria-controls → the listbox, aria-autocomplete=list; a hidden input carries the name', () => {
      const ins = cc.node.querySelectorAll('input');
      const vis = ins.filter(i => i.getAttribute('type') !== 'hidden'), hid = ins.filter(i => i.getAttribute('type') === 'hidden');
      const lb = document.getElementById(cc.input.getAttribute('aria-controls'));
      return (vis.length === 1 && vis[0] === cc.input && cc.input.id === 'x-client' && cc.input.getAttribute('role') === 'combobox'
        && cc.input.getAttribute('aria-expanded') === 'false' && cc.input.getAttribute('aria-autocomplete') === 'list'
        && lb && lb.getAttribute('role') === 'listbox' && hid.length === 1 && hid[0].getAttribute('name') === 'client_id'
        && !cc.node.querySelector('select')) || J({ vis: vis.length, hid: hid.length });
    });
    await check('focus with an empty box: the first clients are listed (minChars 0) — one search with an empty term', async () => {
      cc.input.dispatch('focus'); await sleep(5); await settle();
      return (s.calls.length === 1 && s.calls[0].term === '' && cc.input.getAttribute('aria-expanded') === 'true' && opts(cc.node).length === 3) || J(s.calls);
    });
    await check('options: role=option, ids <id>-opt-N, aria-selected=false; names in <bdi dir=auto>; CR / VAT in the sub line', () => {
      const o = opts(cc.node);
      return (o[0].id === 'x-client-opt-0' && o.every(x => x.getAttribute('aria-selected') === 'false') && o[0].querySelector('bdi').getAttribute('dir') === 'auto'
        && /1010101010/.test(o[0].textContent) && /300000000000003/.test(o[1].textContent)) || J(o.map(x => x.textContent));
    });
    await check('↓ ↓ ↑: aria-activedescendant follows; aria-selected on one option only', () => {
      key(cc.input, 'ArrowDown'); key(cc.input, 'ArrowDown'); key(cc.input, 'ArrowUp');
      const o = opts(cc.node);
      return (cc.input.getAttribute('aria-activedescendant') === 'x-client-opt-0' && o.filter(x => x.getAttribute('aria-selected') === 'true').length === 1
        && o[0].getAttribute('aria-selected') === 'true') || cc.input.getAttribute('aria-activedescendant');
    });
    await check('Enter picks the active option: the box shows the name, the hidden input holds the id, the list closes', () => {
      const ev = key(cc.input, 'Enter');
      return (cc.input.value === 'شركة الأمل للتجارة' && cc.hidden.value === 'c1' && cc.getValue() === 'c1' && cc.input.getAttribute('aria-expanded') === 'false'
        && !cc.input.hasAttribute('aria-activedescendant')) || J({ v: cc.input.value, h: cc.hidden.value, ev: !!ev });
    });
  }

  section('typing: debounce, stale answers, states');
  {
    const { w } = context();
    const s = stub({ delay: t => (t === 'ا' ? 80 : 5) });
    let changes = [];
    const cc = w.MarsaClientCombo.create({ inputName: 'client', search: s, onChange: r => changes.push(r && r.id) });
    await check('typing «ا» then «الأ» within 200 ms → ONE search with «الأ» (no call per keystroke)', async () => {
      typeIn(cc.input, 'ا'); await sleep(50); typeIn(cc.input, 'الأ');
      await sleep(120);
      const before = s.calls.length;
      await sleep(150); await settle();
      return (before === 0 && s.calls.length === 1 && s.calls[0].term === 'الأ') || J({ before, calls: s.calls });
    });
    await check('results are shown with the typed part in <mark> (text nodes only)', () => {
      const o = opts(cc.node), m = o[0] && o[0].querySelector('mark');
      return (o.length === 2 && m && m.textContent === 'الأ') || J(o.map(x => x.textContent));
    });
    await check('a slow answer for an older term is ignored (sequence counter)', async () => {
      const s2 = stub({ delay: t => (t === 'م' ? 120 : 10) });
      const c2 = w.MarsaClientCombo.create({ search: s2, debounce: 0 });
      typeIn(c2.input, 'م'); await sleep(20);       // slow search starts
      typeIn(c2.input, 'الأمل'); await sleep(60); await settle();
      const mid = opts(c2.node).map(x => x.getAttribute('data-id'));
      await sleep(120); await settle();              // the old answer arrives now
      const after = opts(c2.node).map(x => x.getAttribute('data-id'));
      return (J(mid) === J(['c1', 'c3']) && J(after) === J(['c1', 'c3']) && s2.calls.length === 2) || J({ mid, after, calls: s2.calls });
    });
    await check('loading state («جارٍ البحث…») while waiting; «لا توجد نتائج» when nothing matches', async () => {
      const s3 = stub({ delay: 40, rows: () => [] });
      const c3 = w.MarsaClientCombo.create({ search: s3, debounce: 0 });
      typeIn(c3.input, 'zzz'); await sleep(5);
      const st = c3.node.querySelector('[data-mcc="status"]');
      const loading = st.textContent;
      await sleep(60); await settle();
      return (loading === 'جارٍ البحث…' && st.textContent === 'لا توجد نتائج' && !st.hidden && opts(c3.node).length === 0) || J({ loading, now: st.textContent });
    });
    await check('a failed search says so (no rows, no crash)', async () => {
      const c4 = w.MarsaClientCombo.create({ search: () => Promise.resolve({ data: null, error: { message: 'x' } }), debounce: 0 });
      typeIn(c4.input, 'a'); await sleep(5); await settle();
      return /تعذّر البحث/.test(c4.node.querySelector('[data-mcc="status"]').textContent) || c4.node.textContent;
    });
    await check('the same term again reuses the last answer (no new call)', async () => {
      const n = s.calls.length;
      key(cc.input, 'Escape');
      cc.input.dispatch('focus'); await sleep(5); await settle();
      return (s.calls.length === n && opts(cc.node).length === 2) || J(s.calls);
    });
    await check('a click on an option picks it: hidden value + onChange(row) + a "change" event on the hidden input', async () => {
      let hc = 0; cc.hidden.addEventListener('change', () => hc++);
      opts(cc.node)[1].dispatch('click');
      return (cc.hidden.value === 'c3' && cc.input.value === 'الأمل الجديد' && J(changes) === J(['c3']) && hc === 1) || J({ v: cc.hidden.value, changes, hc });
    });
    await check('typing does not change the chosen client; leaving the box restores its name', async () => {
      typeIn(cc.input, 'مؤس'); cc.input.dispatch('blur'); await sleep(200); await settle();
      return (cc.hidden.value === 'c3' && cc.input.value === 'الأمل الجديد' && changes.length === 1) || J({ v: cc.hidden.value, t: cc.input.value });
    });
    await check('emptying the box removes the choice (value "" + onChange(null))', async () => {
      typeIn(cc.input, '');
      return (cc.hidden.value === '' && changes[changes.length - 1] === null) || J({ v: cc.hidden.value, changes });
    });
  }

  section('Escape, allowEmpty, outside change, textName, disabled');
  {
    const { w, winL } = context();
    const s = stub();
    const cc = w.MarsaClientCombo.create({ inputName: 'client', allowEmpty: 'تلقائي', search: s, debounce: 0 });
    await check('allowEmpty: its text is the placeholder and the first option (value "")', async () => {
      cc.input.dispatch('focus'); await sleep(5); await settle();
      const o = opts(cc.node);
      return (cc.input.getAttribute('placeholder') === 'تلقائي' && o[0].textContent === 'تلقائي' && o[0].getAttribute('data-id') === '' && o.length === 4) || J(o.map(x => x.textContent));
    });
    await check('Escape closes the list (preventDefault + stopPropagation) and a window capture listener guards modals while open', () => {
      const open = (winL.keydown || []).length;
      let pd = 0, sp = 0;
      key(cc.input, 'Escape', { preventDefault() { pd++; }, stopPropagation() { sp++; } });
      return (open === 1 && pd === 1 && sp === 1 && cc.input.getAttribute('aria-expanded') === 'false' && (winL.keydown || []).length === 0) || J({ open, pd, sp });
    });
    await check('Escape with the list closed is left to the page (the dialog may close)', () => {
      let pd = 0; key(cc.input, 'Escape', { preventDefault() { pd++; } });
      return pd === 0 || 'prevented';
    });
    await check('Enter with the list open and nothing active does not submit the form', async () => {
      cc.input.dispatch('focus'); await sleep(5); await settle();
      let pd = 0; key(cc.input, 'Enter', { preventDefault() { pd++; } });
      return pd === 1 || 'not prevented';
    });
    await check('picking the allowEmpty choice → empty value', async () => {
      cc.pick(ROWS[1]);
      const was = cc.hidden.value;
      cc.input.dispatch('focus'); await sleep(5); await settle();
      // the chosen client shows the first clients (empty term) with the allowEmpty choice first
      key(cc.input, 'ArrowDown'); key(cc.input, 'Enter');
      return (was === 'c2' && cc.hidden.value === '' && cc.input.value === '') || J({ was, v: cc.hidden.value });
    });
    await check('an outside change of the hidden input (value + "change") re-syncs the visible name', () => {
      cc.remember(ROWS);
      cc.hidden.value = 'c1'; cc.hidden.dispatch('change');
      const a = cc.input.value;
      cc.hidden.value = ''; cc.hidden.dispatch('change');
      return (a === 'شركة الأمل للتجارة' && cc.input.value === '' && cc.getValue() === '') || J({ a, b: cc.input.value });
    });
    await check('setValue(id, label) preselects without onChange; the label shows', () => {
      let n = 0;
      const c2 = w.MarsaClientCombo.create({ inputName: 'client', search: s, onChange: () => n++ });
      c2.setValue('c9', 'عميل محفوظ');
      return (c2.hidden.value === 'c9' && c2.input.value === 'عميل محفوظ' && n === 0) || J({ v: c2.hidden.value, n });
    });
    await check('textName: typed text goes to a second hidden input; a pick clears it; typing after a pick drops the pick', async () => {
      const c3 = w.MarsaClientCombo.create({ inputName: 'client_id', textName: 'client_q', search: s, debounce: 0 });
      typeIn(c3.input, ' أمل ');
      const q1 = c3.textInput.value;
      await sleep(5); await settle();
      key(c3.input, 'ArrowDown'); key(c3.input, 'Enter');
      const afterPick = [c3.hidden.value, c3.textInput.value];
      typeIn(c3.input, 'بحر');
      return (q1 === 'أمل' && c3.textInput.getAttribute('name') === 'client_q' && J(afterPick) === J(['c1', '']) && c3.hidden.value === '' && c3.textInput.value === 'بحر')
        || J({ q1, afterPick, now: [c3.hidden.value, c3.textInput.value] });
    });
    await check('disabled: the input is disabled, focus opens nothing, the clear button is hidden', async () => {
      const s4 = stub();
      const c4 = w.MarsaClientCombo.create({ search: s4, disabled: true, value: 'c1', valueLabel: 'x' });
      c4.input.dispatch('focus'); await sleep(5); await settle();
      return (c4.input.disabled && s4.calls.length === 0 && c4.input.getAttribute('aria-expanded') === 'false' && c4.node.querySelector('[data-mcc="clear"]').hidden) || J(s4.calls);
    });
    await check('MarsaClientCombo.of(node) finds the box from its hidden input', () => w.MarsaClientCombo.of(cc.hidden) === w.MarsaClientCombo.of(cc.input) && !!w.MarsaClientCombo.of(cc.hidden));
  }

  section('review fixes: Enter never picks / submits a stale list; stale cache hits; disable; announcements; direction');
  {
    const { w } = context();
    const ROWS2 = [{ id: 'a', name_en: 'Ahmed Co' }, { id: 'b', name_en: 'Ahmad Trading' }];
    const s = stub({ rows: t => ROWS2.filter(r => r.name_en.toLowerCase().indexOf(t.toLowerCase()) !== -1) });
    const cc = w.MarsaClientCombo.create({ inputName: 'client', search: s });
    await check('Enter right after typing (search still pending) does not pick the single row of the previous term, and does not submit', async () => {
      typeIn(cc.input, 'ahme'); await sleep(240); await settle();
      const shown = opts(cc.node).map(x => x.getAttribute('data-id'));
      typeIn(cc.input, 'ahmad');
      let pd = 0; key(cc.input, 'Enter', { preventDefault() { pd++; } });
      await sleep(20); await settle();
      return (J(shown) === J(['a']) && cc.getValue() === '' && pd === 1 && J(opts(cc.node).map(x => x.getAttribute('data-id'))) === J(['b']))
        || J({ shown, v: cc.getValue(), pd, now: opts(cc.node).map(x => x.getAttribute('data-id')) });
    });
    await check('Enter on a fresh single result picks it', () => {
      let pd = 0; key(cc.input, 'Enter', { preventDefault() { pd++; } });
      return (cc.getValue() === 'b' && pd === 1) || J({ v: cc.getValue(), pd });
    });
    await check('a highlighted row of the old list is dropped while typing (Enter within the debounce picks nothing)', async () => {
      cc.clear(); typeIn(cc.input, 'ahm'); await sleep(240); await settle();
      key(cc.input, 'ArrowDown');
      typeIn(cc.input, 'ahmad');
      let pd = 0; key(cc.input, 'Enter', { preventDefault() { pd++; } });
      await sleep(20); await settle();
      return (cc.getValue() === '' && pd === 1 && !cc.input.hasAttribute('aria-activedescendant')) || J({ v: cc.getValue(), pd });
    });
    await check('Enter with the list closed and typed text that is not the chosen client: no submit (searches instead); the chosen name as is submits', async () => {
      cc.pick(ROWS2[0]);
      typeIn(cc.input, 'xyz'); key(cc.input, 'Escape');
      let pd = 0; key(cc.input, 'Enter', { preventDefault() { pd++; } });
      await sleep(10); await settle();
      const searched = cc.isOpen();
      key(cc.input, 'Escape'); cc.input.dispatch('blur'); await sleep(200);
      let pd2 = 0; key(cc.input, 'Enter', { preventDefault() { pd2++; } });
      return (pd === 1 && searched && cc.getValue() === 'a' && cc.input.value === 'Ahmed Co' && pd2 === 0) || J({ pd, searched, v: cc.getValue(), t: cc.input.value, pd2 });
    });
    await check('a cached term shown again is not overwritten by the answer of an older request still in flight', async () => {
      const s2 = stub({ delay: t => (t === 'ab' ? 80 : 5), rows: t => (t === 'ab' ? [{ id: 'ab1', name_en: 'ab-only' }] : [{ id: 'a1', name_en: 'a-row' }]) });
      const c2 = w.MarsaClientCombo.create({ search: s2, debounce: 0 });
      typeIn(c2.input, 'a'); await sleep(20); await settle();
      typeIn(c2.input, 'ab'); await sleep(10);
      typeIn(c2.input, 'a'); await sleep(10); await settle();
      await sleep(100); await settle();
      return J(opts(c2.node).map(x => x.getAttribute('data-id'))) === J(['a1']) || J(opts(c2.node).map(x => x.textContent));
    });
    await check('disable(true) closes an open list; a click on a row while disabled changes nothing', async () => {
      const s3 = stub();
      const c3 = w.MarsaClientCombo.create({ search: s3, debounce: 0, value: 'c1', valueLabel: 'شركة الأمل للتجارة' });
      c3.input.dispatch('focus'); await sleep(5); await settle();
      const row = opts(c3.node)[1];
      c3.disable(true);
      const open = c3.isOpen();
      c3.input.disabled = true; row.dispatch('click');
      return (!open && c3.getValue() === 'c1' && c3.input.getAttribute('aria-disabled') === 'true') || J({ open, v: c3.getValue() });
    });
    await check('screen readers: an always-present live region outside the list panel announces the result count', async () => {
      const c4 = w.MarsaClientCombo.create({ search: stub(), debounce: 0 });
      const live = c4.node.querySelector('[data-mcc="live"]');
      typeIn(c4.input, 'الأمل'); await sleep(100); await settle();
      return (live && !live.hidden && live.getAttribute('aria-live') === 'polite' && live.parentNode === c4.node && live.textContent === 'عدد النتائج: 2') || (live ? live.textContent : 'no live');
    });
    await check('an empty box inherits the page direction (no dir); typed text gets dir=auto; maxlength 80', () => {
      const c5 = w.MarsaClientCombo.create({ search: stub() });
      const d0 = c5.input.hasAttribute('dir');
      typeIn(c5.input, 'abc');
      const d1 = c5.input.getAttribute('dir');
      typeIn(c5.input, '');
      return (!d0 && d1 === 'auto' && !c5.input.hasAttribute('dir') && c5.input.getAttribute('maxlength') === '80') || J({ d0, d1 });
    });
    await check('repaint(): late pinned rows show in the open list without a new request', async () => {
      let pins = [];
      const s6 = stub({ rows: () => [] });
      const c6 = w.MarsaClientCombo.create({ search: s6, debounce: 0, pinned: t => (t ? [] : pins) });
      c6.input.dispatch('focus'); await sleep(5); await settle();
      const before = opts(c6.node).length, n = s6.calls.length;
      pins = [ROWS[0]]; c6.repaint();
      return (before === 0 && opts(c6.node).length === 1 && s6.calls.length === n) || J({ before, after: opts(c6.node).length });
    });
  }

  section('every client picker uses ONE box (source)');
  const S = {
    admin: rd('assets/js/admin.js'), ocrm: rd('assets/js/ocr-match.js'), docb: rd('assets/js/doc-batch.js'), limp: rd('assets/js/imp/legacy-import.js'),
    arc: rd('assets/js/arc/arc-entry.js'), cust: rd('assets/js/fin/custody.js'), inv: rd('assets/js/fin/invoices.js'), mrg: rd('assets/js/fin/margins.js'),
    cont: rd('assets/js/msg/contacts.js'), reg: rd('assets/js/rpt/register.js'), rep: rd('assets/js/rpt/reports.js'), srch: rd('assets/js/rpt/search.js'),
    exp: rd('assets/js/rpt/export.js'), alerts: rd('assets/js/ops/alerts.js')
  };
  const fnBody = (src, start, end) => { const i = src.indexOf(start); const j = src.indexOf(end, i + 1); return i < 0 ? '' : src.slice(i, j < 0 ? undefined : j); };
  await check('admin.js reqConvert: one box (clientCombo name=client, «automatic» choice), the separate search input / «بحث» button are gone, no innerHTML options', () => {
    const b = fnBody(S.admin, 'function reqConvert(', '\n  /* ----');
    return (/clientCombo\(\{ id: 'adf-client', name: 'client', allowEmpty: clientAuto\(\)/.test(b) && !/adf-csearch|client-search|sel\.innerHTML/.test(b)) || 'reqConvert';
  });
  await check('admin.js txNew: the client box is the combobox (hidden client_id fires change → showClient); the focus-time list load only without it', () => {
    const b = fnBody(S.admin, 'function txNew(', 'onSubmit: function (form)');
    return (/clientCombo\(\{ id: 'adg-client_id', name: 'client_id'/.test(b) && /clientSel = ccTx \? ccTx\.hidden/.test(b) && /if \(!ccTx\) clientSel\.addEventListener\('focus'/.test(b)) || 'txNew';
  });
  await check('admin.js invite: one box (name=client); the search box + button only without the component', () => {
    const b = fnBody(S.admin, 'function inviteDialog(', 'onSubmit: function (form)');
    return (/clientCombo\(\{ id: 'adg-client', name: 'client', required: true/.test(b) && /cc \? cc\.node : el\('div', \{ class: 'adm-inline-row' \}/.test(b) && /var clientQ = cc \? null/.test(b)) || 'invite';
  });
  await check('admin.js pickClientOption: a match candidate is picked into the combobox (MarsaClientCombo.of → pick)', () => /MarsaClientCombo\.of\(sel\)[\s\S]{0,120}cc\.pick\(x\)/.test(S.admin) || 'pick');
  await check('ocr-match.js new-tx step 1: the box is id ocr-nt-client (focus given back after a pick); the old search + select only without the component', () =>
    (/CC\.create\(\{\s*id: 'ocr-nt-client'/.test(S.ocrm) && /if \(cc\) pick\.appendChild\(cc\.node\);\s*else \{ pick\.appendChild\(q\); pick\.appendChild\(sel\); \}/.test(S.ocrm)
      && /again\.__marsaCombo\.focus\(true\)/.test(S.ocrm)) || 'ocr-match');
  await check('doc-batch.js manual pick: one box id docb-client-q → pickClient + scheduleSave, focus back after the rebuild', () =>
    (/id: 'docb-client-q'/.test(S.docb) && /pickClient\(row\.id,[\s\S]{0,120}scheduleSave\(\);/.test(S.docb) && /getElementById\('docb-client-q'\)/.test(S.docb)) || 'doc-batch');
  await check('legacy-import.js: a client mapping row is one box; row.value() reads the box; the search input only without it', () =>
    (/k === 'clients' && CC && typeof CC\.create === 'function'/.test(S.limp) && /if \(cc\) return cc\.getValue\(\)/.test(S.limp) && /k === 'clients' && !cc/.test(S.limp) && /map_client_saved/.test(S.limp)) || 'limp');
  await check('arc-entry.js: one box (candidates with % first, then typed results); «حفظ العميل» reads it; the find button only without it', () =>
    (/pinned: pins/.test(S.arc) && /cc\.getValue\(\)/.test(S.arc) && /'data-arc': 'client-q'/.test(S.arc) && /\} else if \(!frozen\) \{/.test(S.arc)) || 'arc');
  await check('custody.js: the ledger filter and the entry form use the box (data-name=client_id on its hidden input; focus back after draw())', () =>
    (/U\.clientCombo && U\.clientCombo\(api, \{ name: 'client_id'/.test(S.cust) && /id: 'cu-f-client_id'/.test(S.cust) && /cc \? cc\.hidden : control\)\.setAttribute\('data-name'/.test(S.cust) && /ccC\.focus\(true\)/.test(S.cust)) || 'custody');
  await check('invoices.js / contacts.js: formModal field type "client"; alerts.js formModal renders it as one box (hidden input = the value)', () =>
    (/name: 'client_id', label: t\('f_client'\), type: 'client'/.test(S.inv) && /type: 'client', api: api/.test(S.cont) && /f\.type === 'client'/.test(S.alerts) && /ctl\[f\.name\] = ccm\.hidden/.test(S.alerts)) || 'formModal');
  await check('alerts.js formModal: Escape on an open list does not close the modal', () => /getAttribute\('aria-expanded'\) === 'true'\) return;/.test(S.alerts) || 'esc');
  await check('alerts.js formModal: a client field error sets aria-invalid on / focuses the visible box (not the hidden input)', () =>
    (/function visCtl\(c\) \{ return c && c\.__marsaCombo \? c\.__marsaCombo\.input : c; \}/.test(S.alerts) && /var first = visCtl\(ctl\[names\[0\]\]\)/.test(S.alerts)
      && /function focusField\(name\) \{ var c = visCtl\(ctl\[name\]\)/.test(S.alerts)) || 'visCtl');
  await check('ocr-match.js: the run / save lock goes through the box (disable() closes its list), offline search shows the failed state', () =>
    (/ns\.__marsaCombo\) ns\.__marsaCombo\.disable\(lock\)/.test(S.ocrm) && /has\('listClients'\)\)\) return null;/.test(S.ocrm)) || 'ocr lock');
  await check('margins.js: the client filter is one box', () => /U\.clientCombo \? U\.clientCombo\(api, \{ name: 'client_id'/.test(S.mrg) || 'margins');
  await check('rpt register / reports / search: K.clientField (client_id + client_q in one box); the separate client_q field hidden with the box (clientQField)', () => {
    const n = (s, re) => (s.match(re) || []).length;
    const sel = /K\.select\('client_id'/g;
    return (n(S.reg, sel) === 0 && n(S.rep, sel) === 0 && n(S.srch, sel) === 0 && n(S.rep, /K\.clientField\(/g) === 7 && n(S.reg, /K\.clientField\(/g) === 1 && n(S.srch, /K\.clientField\(/g) === 1
      && n(S.rep, /K\.clientQField\(/g) === 3 && /function clientQField\(node\) \{ return hasClientCombo\(\) \? null : node; \}/.test(S.exp) && /textName: o\.withQ \? 'client_q' : null/.test(S.exp))
      || J({ reg: n(S.reg, sel), rep: n(S.rep, sel), cf: n(S.rep, /K\.clientField\(/g) });
  });

  section('every client picker uses ONE box (DOM: formModal + rpt field)');
  {
    // the Ops kit (alerts.js) + the combobox in one fake page: a formModal with a client field and the rpt K.clientField
    const { document } = makeDom();
    document.documentElement = document.createElement('html');
    document.activeElement = null; document.contains = () => true; document.removeEventListener = () => {};
    const w = { document, MarsaI18n: null, addEventListener() {}, removeEventListener() {}, dispatchEvent() {} };
    w.window = w;
    const calls = [];
    w.MarsaApi = { listClients: o => { calls.push(o); return Promise.resolve({ data: ROWS, error: null }); } };
    const c = { window: w, document, setTimeout, clearTimeout, Promise, Object, Array, String, JSON, Math, Date, Intl, RegExp, Number, parseInt, isNaN, isFinite, console,
      Event: function (t, x) { this.type = t; Object.assign(this, x || {}); }, CustomEvent: function (t) { this.type = t; } };
    vm.createContext(c);
    vm.runInContext(APPD, c, { filename: 'app.js' });
    vm.runInContext(SRC, c, { filename: 'client-combo.js' });
    let kitOk = true;
    try { vm.runInContext(rd('assets/i18n/ops.js'), c, { filename: 'ops.js' }); } catch (e) { /* dictionary optional here */ }
    try { vm.runInContext(S.alerts, c, { filename: 'alerts.js' }); } catch (e) { kitOk = 'alerts.js: ' + e.message; }
    const U = w.MarsaOps && w.MarsaOps.ui;
    await check('formModal {type:"client"}: one combobox input, no <select>; the hidden input named client_id is the value; listClients scoped to api.orgId', async () => {
      if (kitOk !== true || !U) return kitOk === true ? 'no kit' : kitOk;
      const api = { orgId: 'ORG1', MarsaApi: w.MarsaApi };
      U.formModal({ title: 'x', fields: [{ name: 'client_id', label: 'العميل', type: 'client', api: api, options: [['', '—']] }], submit: () => Promise.resolve({ data: {}, error: null }) });
      await settle();
      const bd = document.querySelector('.app-modal-backdrop');
      if (!bd) return 'no modal';
      const cb = bd.querySelectorAll('[role="combobox"]'), sel = bd.querySelectorAll('select');
      cb[0].dispatch('focus'); await sleep(5); await settle();
      const o = bd.querySelectorAll('[role="option"]'); o[1].dispatch('click');
      const v = bd.__ops.values();
      return (cb.length === 1 && sel.length === 0 && calls.length === 1 && calls[0].orgId === 'ORG1' && v.client_id === 'c2') || J({ cb: cb.length, sel: sel.length, calls, v });
    });
  }

  section('rpt filters: K.clientField (DOM)');
  {
    const { document } = makeDom();
    document.documentElement = document.createElement('html');
    document.activeElement = null; document.contains = () => true; document.removeEventListener = () => {};
    const w = { document, addEventListener() {}, removeEventListener() {}, dispatchEvent() {} };
    w.window = w;
    const calls = [];
    w.MarsaApi = { listClients: o => { calls.push(o); return Promise.resolve({ data: ROWS, error: null }); } };
    const c = { window: w, document, setTimeout, clearTimeout, Promise, Object, Array, String, JSON, Math, Date, Intl, RegExp, Number, parseInt, parseFloat, isNaN, isFinite, console,
      encodeURIComponent, decodeURIComponent, Error, Event: function (t, x) { this.type = t; Object.assign(this, x || {}); }, CustomEvent: function (t) { this.type = t; } };
    vm.createContext(c);
    let err = null;
    try {
      ['assets/i18n/app.js', 'assets/js/client-combo.js', 'assets/i18n/ops.js', 'assets/i18n/rpt.js', 'assets/js/ops/alerts.js', 'assets/js/rpt/export.js']
        .forEach(f => vm.runInContext(rd(f), c, { filename: f }));
    } catch (e) { err = e.message; }
    await check('K.clientField(withQ): one combobox, hidden client_id + client_q; a pick fills client_id and empties client_q; free text → client_q', async () => {
      if (err || !w.MarsaExport) return 'load: ' + (err || 'no MarsaExport');
      const K = w.MarsaExport.kit();
      const api = { orgId: 'ORG2', MarsaApi: w.MarsaApi };
      const f = K.clientField(api, [{ id: 'c2', name_ar: 'مؤسسة البحر' }], 'c2', { withQ: true });
      const cb = f.querySelectorAll('[role="combobox"]'), id = f.querySelector('input[name="client_id"]'), q = f.querySelector('input[name="client_q"]');
      const start = [cb[0].value, id.value, q.value];
      cb[0].value = 'أمل'; cb[0].dispatch('input');
      const typed = [id.value, q.value];
      await sleep(260); await settle();
      return (cb.length === 1 && !f.querySelector('select') && J(start) === J(['مؤسسة البحر', 'c2', '']) && J(typed) === J(['', 'أمل']) && calls.length === 1 && calls[0].orgId === 'ORG2'
        && K.clientQField('x') === null) || J({ cb: cb.length, start, typed, calls });
    });
  }

  section('wiring: script order, precache, sw VERSION, CSS');
  const adm = rd('admin.html'), ocr = rd('ocr.html'), sw = rd('sw.js'), css = rd('assets/css/app.css');
  await check('admin.html / ocr.html: client-combo.js once, after pwa.js and before the scripts that use it', () => {
    const ok = (html, after, before) => {
      const i = html.indexOf('src="assets/js/client-combo.js"');
      return i > 0 && html.split('src="assets/js/client-combo.js"').length === 2 && html.indexOf('src="' + after + '"') < i && before.every(b => html.indexOf('src="' + b + '"') > i);
    };
    return (ok(adm, 'assets/js/pwa.js', ['assets/js/ops/alerts.js', 'assets/js/doc-batch.js', 'assets/js/admin.js', 'assets/js/rpt/export.js'])
      && ok(ocr, 'assets/js/pwa.js', ['assets/js/ocr-match.js', 'assets/js/doc-batch.js'])) || 'order';
  });
  await check('sw.js: client-combo.js precached; VERSION comment starts with "owner: " and names the one-box client search', () =>
    (/'assets\/js\/client-combo\.js'/.test(sw) && /var VERSION = '[^']+';\s+\/\/ owner: [^\n]*client-combo\.js/.test(sw)) || 'sw');
  await check('app.css: == 16 CLIENT COMBOBOX (logical properties, 44px rows, no new colour tokens)', () => {
    const i = css.indexOf('/* == 16 CLIENT COMBOBOX'), s = i < 0 ? '' : css.slice(i);
    return (i > 0 && /min-height: 44px/.test(s) && /inset-inline/.test(s) && !/(^|[^-])(left|right)\s*:/.test(s) && !/--[a-z-]+\s*:/.test(s)) || 'css';
  });

  console.log('\nMarsa — one-box client picker tests: ' + pass + ' passed, ' + fail + ' failed (' + (pass + fail) + ' checks)');
  if (fail) { console.log('\nFailures:\n  ' + fails.join('\n  ')); process.exitCode = 1; }
})();
