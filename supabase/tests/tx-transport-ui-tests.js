#!/usr/bin/env node
/*
  Marsa — phase 6 (20261219000100): the transport statement «كشف حركة النقل», screens.
  Covers: the view #transport_sheet (assets/js/rpt/transport-sheet.js): wiring (admin.html, admin.js, app-shell.js,
  plat-chrome.js, sw.js), i18n (assets/i18n/tts.js, ar = en), CSS (pages/tts.css), the pure helpers (hash query ↔ filters,
  tiles, the pick rule, row classes, the choice options), the export def (rpt/export.js defs.transport_sheet: the nine
  columns in the owner's order, LTR mono numbers, Gregorian + Hijri, the file's own client / transaction / state columns,
  totals, verify, criteria, a CSV run audited first), the render (tiles, period chips, yellow rows with their words, a row
  click opens #txv/<id>, «اختر المعاملة» only where the server allows it, the choice dialog with its search, clearing a
  choice, filters in the hash, empty / error states, roles).
  Pure Node, no database, no network (vm + window shim + supabase/tests/lib/fake-dom.js; the real MarsaOps.ui kit).

  usage:  node supabase/tests/tx-transport-ui-tests.js [/path/to/marsa-website] [--quiet]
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
let pass = 0, fail = 0; const fails = []; let sec = '';
function section(t) { sec = t; if (!QUIET) console.log('\n== ' + t); }
function check(name, fn) {
  let r; try { r = fn(); } catch (e) { r = 'threw: ' + (e && e.stack || e); }
  if (r !== true && r && typeof r === 'object') { try { JSON.stringify(r); } catch (e) { r = 'got a non-true value (' + (r.tagName || typeof r) + ')'; } }
  if (r === true) { pass++; if (!QUIET) console.log('  ok  ' + name); }
  else { fail++; fails.push(sec + ' :: ' + name + ' → ' + (typeof r === 'string' ? r : J(r))); if (!QUIET) console.log('  FAIL ' + name + ' → ' + (typeof r === 'string' ? r : J(r))); }
}
function eq(name, got, want) { check(name, () => J(got) === J(want) || ('got ' + J(got) + ' want ' + J(want))); }
const settle = async (n) => { for (let i = 0; i < (n || 8); i++) await new Promise(r => setTimeout(r, 0)); };

const F = {
  view: 'assets/js/rpt/transport-sheet.js', dict: 'assets/i18n/tts.js', alerts: 'assets/js/ops/alerts.js', exp: 'assets/js/rpt/export.js', colfilter: 'assets/js/rpt/colfilter.js',
  xlite: 'assets/js/xlsx-lite.js', xlsx: 'assets/js/rpt/xlsx.js', rptDict: 'assets/i18n/rpt.js', lrptDict: 'assets/i18n/lrpt.js', opsDict: 'assets/i18n/ops.js',
  admin: 'assets/js/admin.js', shell: 'assets/js/app-shell.js', chrome: 'assets/js/plat-chrome.js', supa: 'assets/js/supa.js'
};
const SRC = {}; Object.keys(F).forEach(k => { SRC[k] = rd(F[k]); });
const ADMIN_HTML = rd('admin.html'), SW = rd('sw.js'), CSS = rd('assets/css/pages/tts.css');

/* ------------------------------------------------------------ static */
section('static: ES5, no innerHTML, compile, wiring, i18n, CSS');
const strip = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"\\])\/\/.*$/gm, '$1');
['view', 'dict'].forEach(k => {
  check(F[k] + ': an IIFE in strict mode, ES5 only', () => {
    const s = strip(SRC[k]);
    return (/^\(function \(\) \{\s*'use strict';/m.test(SRC[k].replace(/^\/\*[\s\S]*?\*\/\s*/, '')) && !/=>/.test(s) && !/\b(let|const|class)\s/.test(s) && !/`/.test(s)) || 'es5';
  });
});
check('export.js def block: ES5 (no arrows / let / const / template strings)', () => {
  const s = strip(SRC.exp.slice(SRC.exp.indexOf('function tt('), SRC.exp.indexOf('function objMap(')));
  return (s.length > 2000 && !/=>/.test(s) && !/\b(let|const|class)\s/.test(s) && !/`/.test(s)) || 'es5';
});
check('transport-sheet.js / export.js: never innerHTML / outerHTML / insertAdjacentHTML / document.write', () =>
  ['view', 'exp'].every(k => !/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(SRC[k])) || 'html');
check('transport-sheet.js + the export def: no UI text in the code (no Arabic outside comments; the list separators aside)', () =>
  (!/[\u0600-\u06FF]/.test(strip(SRC.view).replace(/'؛ '|'، '/g, '')) && !/[\u0600-\u06FF]/.test(strip(SRC.exp.slice(SRC.exp.indexOf('function tt('), SRC.exp.indexOf('function objMap('))).replace(/'[؛،]'|'؛ '|'، '/g, ''))) || 'arabic');
check('every changed file compiles', () => { ['view', 'dict', 'exp', 'admin', 'shell', 'chrome'].forEach(k => new vm.Script(SRC[k], { filename: F[k] })); new vm.Script(SW); return true; });
check('admin.html: tts.css after fee.css; i18n/tts.js after i18n/lrpt.js; rpt/transport-sheet.js right after rpt/fasah-recon.js, after export.js / colfilter.js, before admin.js', () => {
  const i = s => ADMIN_HTML.indexOf(s);
  const between = ADMIN_HTML.slice(i('rpt/fasah-recon.js'), i('rpt/transport-sheet.js'));
  return (i('pages/tts.css') > i('pages/fee.css') && i('i18n/tts.js') > i('i18n/lrpt.js') && i('rpt/transport-sheet.js') > i('rpt/fasah-recon.js')
    && (between.match(/<script /g) || []).length === 1 && i('rpt/transport-sheet.js') > i('rpt/export.js') && i('rpt/transport-sheet.js') > i('rpt/colfilter.js')
    && i('rpt/transport-sheet.js') < i('assets/js/admin.js')) || 'order';
});
check('admin.js: transport_sheet after reports in NAV_ORDER and in the reports group', () =>
  ((SRC.admin.match(/'search', 'reports', 'transport_sheet', 'fasah_recon'/g) || []).length === 2) || 'nav');
check('app-shell.js: reports item #transport_sheet for staff + fallback labels ar / en', () =>
  (/\{ id: 'transport_sheet', key: 'tts\.nav_title', href: 'admin\.html#transport_sheet', icon: 'truck', allow: R\.staff \}/.test(SRC.shell)
    && (SRC.shell.match(/'tts\.nav_title':/g) || []).length === 2) || 'shell');
check('plat-chrome.js: transport_sheet in the reports group after reports', () => /'reports', 'transport_sheet', 'fasah_recon', 'changes'/.test(SRC.chrome) || 'chrome');
check('sw.js: VERSION 2026-12-07.14 or newer, comment starts with "owner: ", the phase 5 note kept; tts.css / transport-sheet.js / i18n/tts.js precached', () => {
  const m = SW.match(/var VERSION = '([^']+)';\s+\/\/ (.{7})/) || [];
  return ((m[1] || '').localeCompare('2026-12-07.14', undefined, { numeric: true }) >= 0 && m[2] === 'owner: ' && /owner: new transaction flow, phase 6 — the transport statement/.test(SW)
    && SW.indexOf('owner: new transaction flow, phase 5 — the transactions\' fee invoices') !== -1
    && ["'assets/css/pages/tts.css'", "'assets/js/rpt/transport-sheet.js'", "'assets/i18n/tts.js'"].every(x => SW.indexOf(x) !== -1)) || J(m.slice(1));
});
check('export.js: an org switch resets the view (ORG_VIEWS has transport_sheet)', () => /var ORG_VIEWS = \[[^\]]*'transport_sheet'\]/.test(SRC.exp) || 'org');
let D = null;
check('i18n/tts.js: ar and en have the same keys and the same {vars}', () => {
  const dd = {};
  vm.runInNewContext(SRC.dict, { window: { MarsaI18n: { register(ns, d) { dd[ns] = d; } } } });
  D = dd.tts;
  const vars = s => (String(s).match(/\{[a-z]+\}/g) || []).sort().join();
  const ak = Object.keys(D.ar).sort(), ek = Object.keys(D.en).sort();
  const bad = ak.filter(k => vars(D.ar[k]) !== vars(D.en[k]));
  return (ak.length > 90 && J(ak) === J(ek) && !bad.length) || J({ onlyAr: ak.filter(k => ek.indexOf(k) === -1), onlyEn: ek.filter(k => ak.indexOf(k) === -1), bad });
});
check('i18n/tts.js: every key used by transport-sheet.js (T) and export.js (tt) exists, incl. the label families', () => {
  const used = new Set();
  [[SRC.view, /\bT\('([a-z_]+)'/g], [SRC.exp, /\btt\('([a-z_]+)'/g]].forEach(p => { let m; while ((m = p[1].exec(p[0]))) used.add(m[1]); });
  ['match_ok', 'match_review', 'match_picked', 'reason_no_match', 'reason_no_numbers', 'reason_conflict', 'reason_linked_differs', 'reason_declaration', 'reason_bl', 'reason_container',
    'archive_only', 'archive_exclude', 'period_today', 'period_week', 'period_month', 'period_all', 'tile_count', 'tile_ok', 'tile_review', 'tile_picked', 'tile_archive',
    'pick_k_declaration', 'pick_k_bl', 'pick_k_container', 'pick_by_declaration', 'pick_by_bl', 'pick_by_container'].forEach(k => used.add(k));
  const miss = [...used].filter(k => !/_$/.test(k) && (D.ar[k] == null || D.en[k] == null));
  return (used.size > 70 && !miss.length) || J(miss);
});
check('i18n: the nine column names in the owner\'s words; «تحتاج مراجعة» with the words of why', () =>
  (D.ar.c_date === 'تاريخ الموعد' && D.ar.c_truck === 'رقم الشاحنة' && D.ar.c_phone === 'جوال السائق' && D.ar.c_declaration === 'رقم البيان' && D.ar.c_container === 'رقم الحاوية'
    && D.ar.c_bl === 'رقم البوليصة' && D.ar.c_port === 'الميناء' && /العميل/.test(D.ar.c_party) && /مراجعة/.test(D.ar.match_review) && /معاملة/.test(D.ar.reason_conflict)) || 'words');
check('i18n: no Hindi digits; no platform name written', () => (!/[\u0660-\u0669\u06F0-\u06F9]/.test(SRC.dict) && !/مرسى|مرساة|MARSA\b|Marsa\b/.test(strip(SRC.dict))) || 'digits/brand');
check('tts.css: scoped to the view / its dialog; yellow rows with the warning colour; LTR mono numbers; sticky header; no navy', () =>
  (/\.tts-view \.rpt-table tbody tr\.tts-tone-yellow > td/.test(CSS) && /var\(--warning\)/.test(CSS) && /\.tts-mono[^{]*\{[^}]*monospace[^}]*direction: ltr/.test(CSS)
    && /position: sticky/.test(CSS) && !/navy|#1e3a8a|#0b1f44/i.test(CSS) && !/min-width: \d{4}px|[^-]width: \d{4}px/.test(CSS)
    && CSS.split('\n').filter(l => /^[.\[@]/.test(l) && !/^(\.tts-|\[dir="ltr"\] \.tts-|@media)/.test(l)).length === 0) || 'css');
check('transport-sheet.js: reads only transport_sheet / transport_sheet_find_tx; writes only transport_sheet_pick; no AI, no other writes', () => {
  const calls = (SRC.view.match(/U\.call\(api, '([A-Za-z]+)'/g) || []).map(x => x.slice(13, -1));
  return (J([...new Set(calls)].sort()) === J(['transportSheet', 'transportSheetFindTx', 'transportSheetPick']) && !/aiExtract|\.from\(|rpc\(/.test(SRC.view)) || J(calls);
});
check('every MarsaApi call of the screen exists in supa.js (and in its export list); transport_sheet in EXPORT_REPORTS', () => {
  const names = ['transportSheet', 'transportSheetPick', 'transportSheetFindTx', 'logReportExport'];
  const miss = names.filter(n => !new RegExp('function ' + n + '\\(').test(SRC.supa) || !new RegExp('\\b' + n + ': ' + n + '\\b|\\b' + n + ',').test(SRC.supa));
  return (!miss.length && /'tx_fees', 'transport_sheet'\], EXPORT_FORMATS/.test(SRC.supa)) || J(miss);
});

/* ------------------------------------------------------------ context */
const dicts = { ar: {}, en: {} }; let LANG = 'ar';
const I18N = {
  register(ns, d) { ['ar', 'en'].forEach(l => Object.keys((d && d[l]) || {}).forEach(k => { dicts[l][ns + '.' + k] = d[l][k]; })); },
  t(key, vars) { let s = dicts[LANG][key] != null ? dicts[LANG][key] : (dicts.ar[key] != null ? dicts.ar[key] : key); if (vars) Object.keys(vars).forEach(k => { s = s.split('{' + k + '}').join(String(vars[k])); }); return s; },
  has(key) { return dicts.ar[key] != null; }, lang() { return LANG; }, brand() { return 'Marsa'; }, brandSlug() { return 'test'; }
};
function makeStorage() { const m = {}; return { getItem(k) { return Object.prototype.hasOwnProperty.call(m, k) ? m[k] : null; }, setItem(k, v) { m[k] = String(v); }, removeItem(k) { delete m[k]; } }; }
const ok = d => Promise.resolve({ data: d, error: null });
const err = (code, field) => Promise.resolve({ data: null, error: { code, field: field || null, message: code } });
function context() {
  const { document, Node } = makeDom();
  document.documentElement = new Node('html'); document.documentElement.dir = 'rtl';
  document.contains = () => true; document.activeElement = null;
  if (!document.removeEventListener) document.removeEventListener = () => {};
  if (!document.addEventListener) document.addEventListener = () => {};
  const hashes = [];
  const location = { hash: '' };
  const w = { MarsaI18n: I18N, document, localStorage: makeStorage(), sessionStorage: makeStorage(), open: () => null, confirm: () => true, print: () => {},
    addEventListener() {}, removeEventListener() {}, dispatchEvent() {}, innerWidth: 1366, innerHeight: 900, MARSA_CONFIG: {},
    URL: { createObjectURL: () => 'blob:test', revokeObjectURL() {} } };
  w.window = w;
  const c = { window: w, document, location, history: { state: null, replaceState(s, t, u) { hashes.push(u); location.hash = u; } },
    Intl, Date, Math, String, Object, Array, JSON, Number, RegExp, parseInt, parseFloat, isFinite, isNaN, Promise, setTimeout, clearTimeout, setInterval, clearInterval,
    encodeURIComponent, decodeURIComponent, Error, TextDecoder, TextEncoder, Uint8Array, DataView, ArrayBuffer, Blob,
    Event: function (t, x) { this.type = t; Object.assign(this, x || {}); }, CustomEvent: function (t) { this.type = t; }, console };
  vm.createContext(c);
  ['rptDict', 'lrptDict', 'opsDict', 'dict', 'alerts', 'xlite', 'xlsx', 'exp', 'colfilter', 'view'].forEach(k => vm.runInContext(SRC[k], c, { filename: F[k] }));
  return { document, w, c, hashes };
}
const base = context();
const P = base.w.MarsaOps.views.transport_sheet._pure, K = base.w.MarsaExport.kit();

const TX1 = 'aaaaaaaa-0000-4000-8000-000000000001', TX2 = 'aaaaaaaa-0000-4000-8000-000000000002', TX3 = 'aaaaaaaa-0000-4000-8000-000000000003';
const AP1 = 'cccccccc-0000-4000-8000-000000000001', AP2 = 'cccccccc-0000-4000-8000-000000000002', AP3 = 'cccccccc-0000-4000-8000-000000000003', AP4 = 'cccccccc-0000-4000-8000-000000000004';
const B1 = 'bbbbbbbb-0000-4000-8000-000000000001', B2 = 'bbbbbbbb-0000-4000-8000-000000000002';
function row(o) {
  return Object.assign({ appointment_id: AP1, appointment_at: '2026-12-09T07:30:00Z', appointment_day: '2026-12-09', appointment_no: 'A-1', appointment_status: 'scheduled',
    movement_type: 'import', source: 'card', card_id: 'card-1', truck_plate: '1234 ABC', driver_name: 'سائق تجريبي', driver_phone: '0500000001',
    declaration_no: '1234567', container_no: 'TSTU 1234568', bl_number: 'TESTBL0001', port_name: 'ميناء جدة الإسلامي', port_code: 'SAJED', port_source: 'card',
    card: { declaration_no: '1234567', bl_number: 'TESTBL0001', container_no: 'TSTU 1234568', port: 'ميناء جدة الإسلامي' },
    transaction_id: TX1, tx_ref: 'MRS-2026-000001', client_id: 'c1', client_name: 'تجريبي — عميل', branch_id: B1, is_archive: false, tx_hidden: false,
    linked_transaction_id: TX1, linked_tx_ref: 'MRS-2026-000001', resolved_transaction_id: TX1, match: 'ok', tone: 'none', reasons: [], candidates: [],
    tx_numbers: { declarations: ['1234567'], bls: ['TESTBL0001'], containers: ['TSTU 1234568'] }, pick: null, can_pick: true, updated_at: '2026-12-09T08:00:00Z' }, o || {});
}
function rowsAll() {
  return [
    row(),
    row({ appointment_id: AP2, truck_plate: '5555 XYZ', declaration_no: '7654321', container_no: 'TSTU 7654320', bl_number: 'TESTBL0009', match: 'review', tone: 'yellow',
      card: { declaration_no: '7654321', bl_number: 'TESTBL0009', container_no: 'TSTU 7654320', port: null },
      reasons: ['conflict'], transaction_id: null, tx_ref: null, client_name: null, client_id: null, linked_transaction_id: TX1, linked_tx_ref: 'MRS-2026-000001',
      candidates: [{ transaction_id: TX2, tx_ref: 'MRS-2026-000002', client_name: 'تجريبي — ثان', is_archive: false, by: ['declaration'], linked: false },
        { transaction_id: TX3, tx_ref: 'ARC-0003', client_name: 'تجريبي — أرشيف', is_archive: true, by: ['container', 'bl'], linked: false }], tx_numbers: null }),
    row({ appointment_id: AP3, transaction_id: TX2, tx_ref: 'MRS-2026-000002', client_name: 'تجريبي — ثان', match: 'review', tone: 'yellow', reasons: ['bl'],
      tx_numbers: { declarations: ['1234567'], bls: ['TESTBL0002'], containers: ['TSTU 1234568'] }, port_name: 'ميناء الملك عبدالعزيز', port_source: 'transaction' }),
    row({ appointment_id: AP4, transaction_id: TX3, tx_ref: 'ARC-0003', client_name: 'تجريبي — أرشيف', is_archive: true, source: 'manual', match: 'picked', tone: 'none',
      pick: { transaction_id: TX3, by: 'u2', by_name: 'موظف النقل', at: '2026-12-08T10:00:00Z', reason: 'مؤكد بالهاتف' }, can_pick: false, appointment_day: '2026-12-01', appointment_at: '2026-12-01T00:00:00+03:00' })
  ];
}
const TOTALS = { count: 4, ok: 1, review: 2, picked: 1, archive: 1, cards: 3, manual: 1 };

(async function main() {
  /* ------------------------------------------------------------ pure */
  section('pure: hash query ↔ state ↔ filters, tiles, the pick rule, row class, the choice options');
  eq('defaults: the current month, newest first', P.defaults(), { period: 'month', date_from: '', date_to: '', q: '', match: '', archive: '', branch_id: '', include_cancelled: false, sort: 'appointment_desc', offset: 0 });
  const st = P.fromQuery({ period: 'week', q: 'TSTU', match: 'review', archive: 'only', branch: B1, cancelled: '1', sort: 'asc', from: 'bad', to: '2026-12-31' });
  eq('fromQuery: known values kept, a malformed date dropped', [st.period, st.q, st.match, st.archive, st.branch_id, st.include_cancelled, st.sort, st.date_from, st.date_to],
    ['week', 'TSTU', 'review', 'only', B1, true, 'appointment_asc', '', '2026-12-31']);
  eq('fromQuery: unknown period / match / archive / branch are dropped', P.fromQuery({ period: 'year', match: 'x', archive: 'all', branch: 'b1', sort: 'z' }), P.defaults());
  eq('toFilters: the default sends period month (explicit), nothing else', P.toFilters(P.defaults()), { period: 'month' });
  eq('toFilters: a date range replaces the period', P.toFilters(Object.assign(P.defaults(), { period: 'week', date_from: '2026-12-01' })), { date_from: '2026-12-01' });
  eq('toFilters: «الكل» is sent; a one-character search is not; a trimmed search is', [P.toFilters(Object.assign(P.defaults(), { period: 'all', q: 'x' })), P.toFilters(Object.assign(P.defaults(), { q: '  TS ' }))],
    [{ period: 'all' }, { period: 'month', q: 'TS' }]);
  eq('toFilters: match / archive / branch / cancelled / the oldest-first order', P.toFilters(st), { date_to: '2026-12-31', q: 'TSTU', match: 'review', archive: 'only', branch_id: B1, include_cancelled: true, sort: 'appointment_asc' });
  check('toFilters only uses keys the data layer passes (supa.js TTS_FILTER_KEYS)', () => {
    const m = SRC.supa.match(/var TTS_FILTER_KEYS = \[([\s\S]*?)\];/); const keys = (m ? m[1] : '').match(/'[a-z_]+'/g).map(x => x.slice(1, -1));
    return Object.keys(P.toFilters(st)).concat(Object.keys(P.toFilters(P.defaults()))).every(k => keys.indexOf(k) !== -1) || J(keys);
  });
  eq('toQuery: the default month stays out of the hash', P.toQuery(P.defaults()), {});
  eq('toQuery ∘ fromQuery round trip', P.toQuery(P.fromQuery(P.toQuery(st))), P.toQuery(st));
  const s1 = P.tileToggle(P.defaults(), 'review');
  eq('tile «تحتاج مراجعة» → match review; again = undo; «من الأرشيف» → archive only; «كل المواعيد» clears both',
    [s1.match, P.tileOn(s1, 'review'), P.tileToggle(s1, 'review').match, P.tileToggle(s1, 'archive').archive, P.tileToggle(P.tileToggle(s1, 'archive'), 'count').match, P.tileToggle(P.tileToggle(s1, 'archive'), 'count').archive, P.tileOn(P.defaults(), 'count')],
    ['review', true, '', 'only', '', '', true]);
  const apiW = { can: set => set === 'transportWriter' }, apiR = { can: () => false };
  eq('canPick: the server\'s can_pick AND a transport writer; never on a cancelled / rescheduled appointment',
    [P.canPick(apiW, row()), P.canPick(apiW, row({ can_pick: false })), P.canPick(apiR, row()), P.canPick(apiW, row({ appointment_status: 'cancelled' })), P.canPick(apiW, row({ appointment_status: 'rescheduled' }))],
    [true, false, false, false, false]);
  eq('rowClass: yellow, picked, cancelled muted, clickable only with a visible transaction', [P.rowClass(rowsAll()[1]), P.rowClass(rowsAll()[2]), P.rowClass(rowsAll()[3]), P.rowClass(row({ tx_hidden: true })), P.rowClass(row({ appointment_status: 'cancelled' }))],
    ['tts-row tts-tone-yellow', 'tts-row tts-tone-yellow is-clickable', 'tts-row tts-picked is-clickable', 'tts-row', 'tts-row is-muted is-clickable']);
  const po = P.pickOptions(rowsAll()[1]);
  eq('pickOptions: the candidates (with why), then the transaction the card is saved on; each once', po.map(o => o[0]), [TX2, TX3, TX1]);
  check('pickOptions: labels carry the reference, the client, «أرشيف» and the words of why', () =>
    (po[0][1].indexOf('MRS-2026-000002') === 0 && po[0][1].indexOf(D.ar.pick_by_declaration) !== -1 && po[1][1].indexOf('(' + D.ar.archive + ')') !== -1
      && po[1][1].indexOf(D.ar.pick_by_container) !== -1 && po[2][1].indexOf(D.ar.pick_linked) !== -1) || J(po));
  eq('pickOptions: the current choice first', P.pickOptions(rowsAll()[3]).map(o => o[0]), [TX3, TX1]);
  eq('findOption: reference — client · numbers; a bad id → null', [P.findOption({ transaction_id: TX2, tx_ref: 'MRS-2', client_name: 'ع', declaration_no: '99', bl_number: 'BL1', containers: ['TSTU 1'] }), P.findOption({ transaction_id: 'x' })],
    [[TX2, 'MRS-2 — ع · 99 · BL1 · TSTU 1'], null]);

  /* ------------------------------------------------------------ export def */
  section('export: defs.transport_sheet');
  const DEF = K.defs.transport_sheet;
  check('def: report transport_sheet, transportSheet, paged with fingerprint check, numbered file', () =>
    (DEF && DEF.report === 'transport_sheet' && DEF.method === 'transportSheet' && DEF.paged === true && DEF.seq === true && DEF.rowId({ appointment_id: AP1 }) === AP1) || 'def');
  const cols = DEF.columns({});
  const screen = cols.filter(c => !c.fileOnly), file = cols.filter(c => !c.screenOnly);
  eq('screen columns (the owner\'s order): date, truck, driver, phone, declaration, container, B/L, port, client and transaction', screen.map(c => c.key),
    ['appointment_day', 'truck_plate', 'driver_name', 'driver_phone', 'declaration_no', 'container_no', 'bl_number', 'port', 'party']);
  eq('file columns: the same order, the Hijri date after the date, the client / transaction / state as their own columns', file.map(c => c.key),
    ['appointment_day', 'appointment_hijri', 'truck_plate', 'driver_name', 'driver_phone', 'declaration_no', 'container_no', 'bl_number', 'port', 'client_name', 'tx_ref', 'state']);
  check('LTR mono: truck, phone, declaration, container, B/L', () => cols.filter(c => c.cls === 'tts-num' && c.ltr).map(c => c.key).join() === 'truck_plate,driver_phone,declaration_no,container_no,bl_number' || 'ltr');
  const R = rowsAll();
  eq('Hijri: 2026-12-09 → 1448/06/29 هـ (Umm al-Qura, digits 0-9)', [K.hijriDay('2026-12-09'), cols.find(c => c.key === 'appointment_hijri').value(R[0]), K.hijriDay('bad')], ['1448/06/29', '1448/06/29 هـ', '']);
  eq('state words: matching / needs review + why / chosen by + name', R.map(x => cols.find(c => c.key === 'state').value(x)),
    [D.ar.match_ok, D.ar.match_review + ': ' + D.ar.reason_conflict, D.ar.match_review + ': ' + D.ar.reason_bl, D.ar.picked_by.replace('{name}', 'موظف النقل')]);
  eq('file tones: the state of a yellow row and the differing number are «warning»', [R.map(x => cols.find(c => c.key === 'state').tone(x)), R.map(x => cols.find(c => c.key === 'bl_number').tone(x))],
    [[null, 'warning', 'warning', null], [null, null, 'warning', null]]);
  check('date cell: Gregorian day + time (Riyadh) and the Hijri day under it; a midnight time is not shown', () => {
    const c = cols[0].cell(R[0]), c4 = cols[0].cell(R[3]);
    return (c.querySelector('.tts-greg').textContent === '2026-12-09 10:30' && /1448\/06\/29/.test(c.querySelector('.tts-hijri').textContent) && c.querySelector('.tts-hijri').textContent.indexOf(D.ar.hijri_suffix) !== -1
      && c4.querySelector('.tts-greg').textContent === '2026-12-01') || [c.textContent, c4.textContent];
  });
  check('number cell: a B/L the transaction does not have is marked, its own number in the title', () => {
    const b = cols.find(c => c.key === 'bl_number').cell(R[2]), ok0 = cols.find(c => c.key === 'bl_number').cell(R[0]);
    return (b.tagName === 'BDI' && b.getAttribute('dir') === 'ltr' && /tts-diff/.test(b.className) && b.getAttribute('title') === D.ar.diff_title.replace('{v}', 'TESTBL0002')
      && !/tts-diff/.test(ok0.className)) || [b.className, b.getAttribute('title')];
  });
  check('port: from the transaction when the card did not name it (muted + the words in the title)', () => {
    const p = cols.find(c => c.key === 'port').cell(R[2]);
    return (/is-from-tx/.test(p.className) && p.getAttribute('title') === D.ar.port_from_tx && p.textContent === 'ميناء الملك عبدالعزيز') || p.className;
  });
  check('party cell: hidden branch → words only; no transaction → «لا توجد معاملة» + «تحتاج مراجعة» + why; archive pill; chosen by', () => {
    const pc = cols.find(c => c.key === 'party');
    const h = pc.cell(row({ tx_hidden: true }), {}), n = pc.cell(R[1], {}), a = pc.cell(R[3], {});
    return (h.textContent === D.ar.tx_hidden && !h.querySelector('a') && n.textContent.indexOf(D.ar.no_tx) !== -1 && n.textContent.indexOf(D.ar.match_review) !== -1 && n.textContent.indexOf(D.ar.reason_conflict) !== -1
      && a.textContent.indexOf(D.ar.archive) !== -1 && a.querySelector('a.ops-ref').getAttribute('href') === '#txv/' + TX3 && a.textContent.indexOf('موظف النقل') !== -1) || [h.textContent, n.textContent, a.textContent];
  });
  eq('totals row: one line with the count, the reviews and the choices', DEF.totalsRows({ total: 4, totals: TOTALS }), [{ truck_plate: D.ar.tot_line.replace('{n}', '4').replace('{r}', '2').replace('{p}', '1') }]);
  eq('verify: the count and the reviews checked against the rows', [DEF.verify(R, { totals: TOTALS }), DEF.verify(R.slice(1), { totals: TOTALS }), DEF.verify(R, { totals: Object.assign({}, TOTALS, { review: 1 }) })], [null, 'count', 'review']);
  {
    // a tile narrowed the rows (match / archive): total < totals.count (the tiles are counted before the narrowing, 20261219000100)
    const R2 = R.filter(x => x.match === 'review'), d2 = { total: R2.length, totals: TOTALS };
    eq('verify with a pressed tile: the rows against total (not the tile totals); the reviews not checked; a short read still caught',
      [DEF.verify(R2, d2), DEF.verify(R2.slice(1), d2), DEF.verify(R, { total: 4, totals: TOTALS })], [null, 'count', null]);
    eq('totals row with a pressed tile: a plain count line (the tile totals describe more than the file)', DEF.totalsRows(d2), [{ truck_plate: K.t('total_n', { n: String(R2.length) }) }]);
  }
  eq('criteria: period, match, archive, cancelled, order in words', DEF.criteria({ period: 'week', match: 'review', archive: 'only', include_cancelled: true, sort: 'appointment_asc' }, {}),
    [[D.ar.crit_period, D.ar.period_week], [D.ar.crit_match, D.ar.match_review], [D.ar.crit_archive, D.ar.archive_only], [D.ar.crit_cancelled, D.ar.yes], [D.ar.crit_sort, D.ar.sort_asc]]);
  const rc0 = [];
  await DEF.read({ orgId: 'org', MarsaApi: { transportSheet: (o, f) => { rc0.push([o, f]); return ok({ rows: [] }); } } }, { period: 'all', limit: 500 });
  eq('read: transport_sheet(orgId, filters) — the org first', rc0, [['org', { period: 'all', limit: 500 }]]);
  {
    const calls = [];
    const api = { orgId: 'org', userId: 'u', userName: 'أنا', orgName: 'مكتب', MarsaApi: {
      isOnline: () => true,
      transportSheet: (o, f) => { calls.push(['read', JSON.parse(J(f))]); return ok({ rows: R, total: 4, totals: TOTALS, fingerprint: 'fp1' }); },
      logReportExport: p => { calls.push(['log', JSON.parse(J(p))]); return ok({ id: 'x' }); } } };
    const res = await base.w.MarsaExport.run({ api, def: DEF, format: 'csv', filters: { period: 'month', q: 'TS', include_cancelled: true }, ctx: {} });
    const head = res.text ? res.text.replace(/^\uFEFF/, '').split('\r\n')[0].split(',') : [];
    check('CSV run: audited first with the screen filters (no limit / offset), then the file with the file columns (no combined cell)', () =>
      (res.ok && calls[1] && calls[1][0] === 'log' && J(calls[1][1]) === J({ report: 'transport_sheet', format: 'csv', filters: { period: 'month', q: 'TS', include_cancelled: true }, row_count: 4 })
        && calls[0][1].limit === 500 && calls[0][1].offset === 0
        && head.length === 13 && J(head.slice(1)) === J([D.ar.c_date, D.ar.c_hijri, D.ar.c_truck, D.ar.c_driver, D.ar.c_phone, D.ar.c_declaration, D.ar.c_container, D.ar.c_bl, D.ar.c_port, D.ar.c_client, D.ar.c_tx, D.ar.c_state])
        && res.text.indexOf('1448/06/29') !== -1 && res.text.indexOf(D.ar.reason_conflict) !== -1 && res.text.indexOf(D.ar.c_party) === -1) || J({ ok: res.ok, err: res.error, head, calls: calls.map(c => c[0]) }));
  }

  /* ------------------------------------------------------------ render */
  async function show(o) {
    o = o || {};
    const ctx = context(), rc = [], log = { go: [], toasts: [] };
    const U = ctx.w.MarsaOps.ui;
    const roles = o.roles || ['transport_staff'];
    const STAFF = ['clearance_staff', 'transport_staff', 'accountant', 'accounts_manager', 'operations_manager', 'branch_manager', 'supervisor', 'admin'];
    const TW = ['clearance_staff', 'transport_staff', 'operations_manager', 'branch_manager', 'supervisor', 'admin'];
    let rows = o.rows || rowsAll();
    const A = Object.assign({
      isOnline: () => true,
      transportSheet: (org, f) => { rc.push(['list', org, JSON.parse(J(f))]); return o.listErr ? err(o.listErr) : ok({ total: rows.length, limit: 2000, offset: 0, today: '2026-12-09', rows, totals: TOTALS, fingerprint: 'fp' }); },
      transportSheetPick: (ap, tx, reason) => { rc.push(['pick', ap, tx, reason]); return o.pickErr ? err(o.pickErr, o.pickField) : ok(Object.assign({}, rows[1], { match: tx ? 'picked' : 'review' })); },
      transportSheetFindTx: (org, q) => { rc.push(['find', org, q]); return ok({ items: [{ transaction_id: TX1, tx_ref: 'MRS-2026-000001', client_name: 'تجريبي — عميل' }, { transaction_id: 'aaaaaaaa-0000-4000-8000-000000000009', tx_ref: 'MRS-2026-000009', client_name: 'تجريبي — تاسع', declaration_no: '9999' }] }); },
      logReportExport: p => { rc.push(['log', p]); return ok({ id: 'x' }); }
    }, o.A || {});
    const api = {
      orgId: 'org', roles, userId: 'u', branches: o.branches || [{ id: B1, name_ar: 'جدة' }, { id: B2, name_ar: 'الدمام' }],
      can(set) {
        if (set === 'staff') return roles.some(r => STAFF.indexOf(r) !== -1);
        if (set === 'transportWriter') return roles.some(r => TW.indexOf(r) !== -1);
        return false;
      },
      t: k => k, el: U.el, toast(m, t) { log.toasts.push([m, t]); }, confirm: () => Promise.resolve(true), go(h) { log.go.push(h); },
      label: (d, c) => c, fmtDate: v => String(v), isEn: () => false, errText: e => (e && e.message) || 'err',
      newIdemKey: () => 'k', hashQuery: () => o.q || {}, MarsaApi: A
    };
    const root = ctx.document.createElement('div'); ctx.document.body.appendChild(root);
    if (o.reset !== false) ctx.w.MarsaOps.views.transport_sheet._reset();
    await ctx.w.MarsaOps.views.transport_sheet.render(root, api); await settle(12);
    return { ctx, root, rc, log, api, setRows(r) { rows = r; } };
  }
  const txt = n => (n && n.textContent) || '';
  const lists = v => v.rc.filter(x => x[0] === 'list');

  section('render: the statement');
  let v = await show();
  check('view: staff, title key tts.nav_title, truck icon, _reset for an org switch', () => {
    const V = v.ctx.w.MarsaOps.views.transport_sheet;
    return (V.allow === 'staff' && V.titleKey === 'tts.nav_title' && V.icon === 'truck' && typeof V._reset === 'function') || 'meta';
  });
  eq('first load: transport_sheet(org, {period month, limit 2000, offset 0})', lists(v)[0], ['list', 'org', { period: 'month', limit: 2000, offset: 0 }]);
  check('title + sub from i18n; five tiles: all / matching / needs review (warning) / chosen / archive', () => {
    const t = v.root.querySelectorAll('[data-tile]');
    return (txt(v.root.querySelector('.ops-title')) === D.ar.nav_title && J(t.map(x => x.getAttribute('data-tile'))) === J(['count', 'ok', 'review', 'picked', 'archive'])
      && /^4/.test(txt(t[0])) && /^2/.test(txt(t[2])) && t[2].className.indexOf('adm-tile-warning') !== -1 && t[0].getAttribute('aria-pressed') === 'true') || t.map(txt);
  });
  check('period chips: today / week / month / all; «الشهر» pressed', () => {
    const ch = v.root.querySelectorAll('[data-period]');
    return (J(ch.map(c => c.getAttribute('data-period'))) === J(['today', 'week', 'month', 'all']) && ch[2].getAttribute('aria-pressed') === 'true' && txt(ch[0]) === D.ar.period_today) || ch.map(c => c.getAttribute('aria-pressed'));
  });
  check('nine header columns in the owner\'s order, each with an Excel-style filter button; no file-only column', () => {
    const ths = v.root.querySelectorAll('thead th');
    return (J(ths.map(h => txt(h.querySelector('.rpt-th-label') || h))) === J([D.ar.c_date, D.ar.c_truck, D.ar.c_driver, D.ar.c_phone, D.ar.c_declaration, D.ar.c_container, D.ar.c_bl, D.ar.c_port, D.ar.c_party])
      && ths.every(h => /has-cf/.test(h.className))) || ths.map(txt);
  });
  const trs = () => v.root.querySelectorAll('tbody tr').filter(r => r.getAttribute('data-id'));
  check('rows: one per appointment with its tone class; no totals foot on screen', () =>
    (J(trs().map(r => r.className)) === J(['tts-row is-clickable', 'tts-row tts-tone-yellow', 'tts-row tts-tone-yellow is-clickable', 'tts-row tts-picked is-clickable'])
      && J(trs().map(r => r.getAttribute('data-id'))) === J([AP1, AP2, AP3, AP4]) && !v.root.querySelector('tfoot')) || trs().map(r => r.className));
  check('numbers LTR mono: truck, phone, declaration, container, B/L', () => {
    const tds = trs()[0].querySelectorAll('td');
    return [1, 3, 4, 5, 6].every(i => /tts-num/.test(tds[i].className) && tds[i].querySelector('bdi').getAttribute('dir') === 'ltr') && txt(tds[5]) === 'TSTU 1234568' || tds.map(x => x.className);
  });
  check('yellow rows carry their words: «تحتاج مراجعة» + why; the differing B/L is marked', () => {
    const r = trs();
    return (txt(r[1]).indexOf(D.ar.match_review) !== -1 && txt(r[1]).indexOf(D.ar.reason_conflict) !== -1 && txt(r[2]).indexOf(D.ar.reason_bl) !== -1
      && !!r[2].querySelector('[data-diff="bl"]') && txt(r[0]).indexOf(D.ar.match_review) === -1) || r.map(txt);
  });
  check('«اختر المعاملة» where the server allows it: primary words on a yellow row, «تغيير» on others; none where can_pick is false', () => {
    const r = trs(), b = x => x.querySelector('[data-act="tts-pick"]');
    return (txt(b(r[1])) === D.ar.pick && txt(b(r[0])) === D.ar.pick_change && !b(r[3])) || r.map(x => txt(b(x)));
  });
  const box = v.root.querySelector('.tts-table');
  const td0 = trs()[0].querySelectorAll('td')[2];
  box.dispatch('click', { target: td0, button: 0 }); await settle();
  eq('a click anywhere on a row opens the transaction screen #txv/<id>', v.log.go.slice(-1), ['#txv/' + TX1]);
  const n0 = v.log.go.length;
  box.dispatch('click', { target: trs()[1].querySelectorAll('td')[2], button: 0 });
  box.dispatch('click', { target: td0, button: 0, ctrlKey: true });
  box.dispatch('click', { target: trs()[0].querySelector('a.ops-ref'), button: 0 });
  eq('a row without a transaction, ctrl-clicks and links do not navigate the row', v.log.go.length, n0);

  section('filters: chips, tiles, search, dates, branch, cancelled, order, hash');
  v.root.querySelector('[data-period="week"]').click(); await settle(12);
  eq('chip «الأسبوع» → period week', lists(v).slice(-1)[0][2], { period: 'week', limit: 2000, offset: 0 });
  check('the hash carries the filters (#transport_sheet?period=week)', () => /^#transport_sheet\?period=week$/.test(v.ctx.hashes.slice(-1)[0] || '') || J(v.ctx.hashes));
  v.root.querySelector('[data-tile="review"]').click(); await settle(12);
  eq('tile «تحتاج مراجعة» → match review', lists(v).slice(-1)[0][2], { period: 'week', match: 'review', limit: 2000, offset: 0 });
  check('tile pressed state follows the filter', () => (v.root.querySelector('[data-tile="review"]').getAttribute('aria-pressed') === 'true' && v.root.querySelector('[data-tile="count"]').getAttribute('aria-pressed') === 'false') || 'pressed');
  v.root.querySelector('[data-tile="review"]').click(); await settle(12);
  v.root.querySelector('[data-tile="archive"]').click(); await settle(12);
  eq('tile again = undo; «من الأرشيف» → archive only', lists(v).slice(-1)[0][2], { period: 'week', archive: 'only', limit: 2000, offset: 0 });
  const search = v.root.querySelector('input[type="search"]');
  const before = lists(v).length;
  search.value = 'T'; search.dispatch('input'); await new Promise(r => setTimeout(r, 300)); await settle(12);
  check('one character: no reload, a calm hint', () => (lists(v).length === before && v.root.querySelector('.tts-search-hint').hidden === false) || J(lists(v).length));
  search.value = 'TSTU'; search.dispatch('input'); await new Promise(r => setTimeout(r, 300)); await settle(12);
  check('search → q; the search box stays (focus kept); the hint hides', () => (lists(v).slice(-1)[0][2].q === 'TSTU' && v.root.querySelector('input[type="search"]') === search && v.root.querySelector('.tts-search-hint').hidden === true) || J(lists(v).slice(-1)[0]));
  const from = v.root.querySelector('input[name="date_from"]');
  from.value = '2026-12-01'; from.dispatch('change'); await settle(12);
  check('a from date replaces the period chips; no chip pressed', () => {
    const f = lists(v).slice(-1)[0][2];
    return (f.date_from === '2026-12-01' && !f.period && v.root.querySelectorAll('[data-period]').every(c => c.getAttribute('aria-pressed') === 'false')) || J(f);
  });
  const bsel = v.root.querySelector('select[name="branch_id"]');
  bsel.value = B2; bsel.dispatch('change'); await settle(12);
  eq('branch → branch_id', lists(v).slice(-1)[0][2].branch_id, B2);
  const cc = v.root.querySelector('input[name="include_cancelled"]');
  cc.checked = true; cc.dispatch('change'); await settle(12);
  eq('«إظهار المواعيد الملغاة» → include_cancelled true', lists(v).slice(-1)[0][2].include_cancelled, true);
  const so = v.root.querySelector('select[name="sort"]');
  so.value = 'appointment_asc'; so.dispatch('change'); await settle(12);
  eq('order oldest first → sort appointment_asc', lists(v).slice(-1)[0][2].sort, 'appointment_asc');
  check('the hash holds them all', () => { const h = v.ctx.hashes.slice(-1)[0] || ''; return (/from=2026-12-01/.test(h) && /branch=/.test(h) && /cancelled=1/.test(h) && /sort=asc/.test(h) && /archive=only/.test(h) && /q=TSTU/.test(h)) || h; });
  v.root.querySelector('[data-act="tts-clear"]').click(); await settle(12);
  eq('«مسح الفلاتر» → back to the month', lists(v).slice(-1)[0][2], { period: 'month', limit: 2000, offset: 0 });
  const nR = lists(v).length;
  v.root.querySelector('[data-act="tts-refresh"]').click(); await settle(12);
  eq('«تحديث» reads again with the same filters', [lists(v).length - nR, lists(v).slice(-1)[0][2]], [1, { period: 'month', limit: 2000, offset: 0 }]);
  v = await show({ q: { period: 'today', match: 'picked', archive: 'exclude' } });
  eq('#transport_sheet?period=today&match=picked&archive=exclude opens filtered', lists(v)[0][2], { period: 'today', match: 'picked', archive: 'exclude', limit: 2000, offset: 0 });
  v = await show({ branches: [{ id: B1, name_ar: 'جدة' }] });
  check('one branch: no branch filter', () => !v.root.querySelector('select[name="branch_id"]') || 'branch');

  section('the choice of transaction');
  v = await show();
  const modal = () => v.ctx.document.querySelector('.ops-modal-backdrop');
  trs()[1].querySelector('[data-act="tts-pick"]').click(); await settle();
  check('dialog: the card numbers (LTR), the reason for review, the candidates + the saved-on transaction, a reason field', () => {
    const m = modal(), sel = m && m.querySelector('select[name="transaction_id"]');
    const opts = sel ? sel.querySelectorAll('option').map(o => o.value) : [];
    return (m && txt(m).indexOf(D.ar.pick_title) !== -1 && txt(m).indexOf('7654321') !== -1 && txt(m).indexOf(D.ar.reason_conflict) !== -1
      && J(opts) === J(['', TX2, TX3, TX1]) && !!m.querySelector('textarea[name="reason"]') && m.querySelectorAll('.tts-pick-card bdi').every(b => b.getAttribute('dir') === 'ltr')) || J(opts);
  });
  modal().querySelector('form').dispatch('submit'); await settle();
  check('nothing chosen on a row without a choice: required, nothing saved', () => (!v.rc.some(x => x[0] === 'pick') && !!modal()) || 'saved');
  const fq = modal().querySelector('[data-act="tts-find-q"]');
  fq.value = 'M'; modal().querySelector('[data-act="tts-find-go"]').click(); await settle();
  check('search: one character → the hint, nothing read', () => (!v.rc.some(x => x[0] === 'find') && txt(modal().querySelector('.tts-find-msg')) === D.ar.pick_find_short) || 'find');
  fq.value = 'MRS-2026'; modal().querySelector('[data-act="tts-find-go"]').click(); await settle(12);
  check('search: transport_sheet_find_tx(org, text); new results added once and the first selected', () => {
    const sel = modal().querySelector('select[name="transaction_id"]'), opts = sel.querySelectorAll('option').map(o => o.value);
    return (v.rc.some(x => x[0] === 'find' && x[1] === 'org' && x[2] === 'MRS-2026') && J(opts) === J(['', TX2, TX3, TX1, 'aaaaaaaa-0000-4000-8000-000000000009']) && sel.value === TX1
      && txt(modal().querySelector('.tts-find-msg')) === D.ar.pick_found.replace('{n}', '1')) || J({ opts, v: sel.value });
  });
  modal().querySelector('select[name="transaction_id"]').value = TX2;
  modal().querySelector('textarea[name="reason"]').value = 'مؤكد من البيان';
  const nL = lists(v).length;
  modal().querySelector('form').dispatch('submit'); await settle(16);
  eq('save: transport_sheet_pick(appointment, transaction, reason)', v.rc.filter(x => x[0] === 'pick'), [['pick', AP2, TX2, 'مؤكد من البيان']]);
  check('after saving: the dialog closes, a toast, the list reads again', () => (!modal() && v.log.toasts.slice(-1)[0][0] === D.ar.pick_saved && lists(v).length === nL + 1) || J(v.log.toasts));
  v = await show({ rows: [row({ match: 'picked', pick: { transaction_id: TX1, by: 'u', by_name: 'أنا', at: '2026-12-09T08:00:00Z', reason: null } })] });
  trs()[0].querySelector('[data-act="tts-pick"]').click(); await settle();
  check('a chosen row: the first option is «بلا اختيار», the current choice selected', () => {
    const sel = modal().querySelector('select[name="transaction_id"]'), o = sel.querySelectorAll('option');
    return (o[0].value === '' && txt(o[0]) === D.ar.pick_none && sel.value === TX1 && o[1].textContent.indexOf(D.ar.pick_current) !== -1) || J(o.map(x => [x.value, txt(x)]));
  });
  modal().querySelector('select[name="transaction_id"]').value = '';
  modal().querySelector('form').dispatch('submit'); await settle(16);
  check('«بلا اختيار» clears: transport_sheet_pick(appointment, null, null) + «أُلغي الاختيار»', () =>
    (J(v.rc.filter(x => x[0] === 'pick')) === J([['pick', AP1, null, null]]) && v.log.toasts.slice(-1)[0][0] === D.ar.pick_cleared) || J(v.rc.filter(x => x[0] === 'pick')));
  v = await show({ pickErr: 'MRS_BAD_TRANSITION', pickField: 'transaction_cancelled' });
  trs()[1].querySelector('[data-act="tts-pick"]').click(); await settle();
  modal().querySelector('select[name="transaction_id"]').value = TX3;
  modal().querySelector('form').dispatch('submit'); await settle(16);
  check('a refused choice stays in the dialog with the message; nothing reloads', () => (!!modal() && modal().querySelector('.ops-form-error').hidden === false && lists(v).length === 1) || 'refused');

  section('roles, empty, error');
  v = await show({ roles: ['accountant'] });
  check('staff without transport writing (accountant): rows, no «اختر المعاملة»', () => (trs().length === 4 && !v.root.querySelector('[data-act="tts-pick"]')) || 'ro');
  v = await show({ roles: ['client'] });
  check('not staff: forbidden state, nothing read', () => (!lists(v).length && !v.root.querySelector('table')) || 'forbidden');
  v = await show({ rows: [] });
  check('no rows: a calm empty state with «مسح الفلاتر»', () => (txt(v.root).indexOf(D.ar.empty_title) !== -1 && !!v.root.querySelector('[data-act="tts-clear-empty"]') && !v.root.querySelector('table')) || txt(v.root).slice(0, 200));
  v = await show({ listErr: 'MRS_INTERNAL' });
  check('error: an error state with retry; tiles show «—»', () =>
    (!!v.root.querySelector('.alert-danger') && v.root.querySelectorAll('[data-tile]').every(t => txt(t.querySelector('.stat-value')) === '—')) || txt(v.root).slice(0, 200));
  v.root.querySelector('.alert-danger button').click(); await settle(12);
  eq('retry reads again', lists(v).length, 2);
  v = await show();
  check('export bar: Excel / CSV / print present and enabled', () => {
    const b = v.root.querySelectorAll('.rpt-export-bar button');
    return (J(b.map(x => x.getAttribute('data-format'))) === J(['xlsx', 'csv', 'print']) && b.every(x => !x.disabled)) || b.map(x => x.disabled);
  });
  LANG = 'en';
  v = await show();
  check('English: the title and the column names from i18n', () => (txt(v.root.querySelector('.ops-title')) === D.en.nav_title && txt(v.root.querySelector('thead th')).indexOf(D.en.c_date) !== -1) || txt(v.root.querySelector('.ops-title')));
  LANG = 'ar';

  section('the range the server used; the movements tab points here; number cells never break');
  eq('rangeText: from–to with the Hijri day, one side, none', [P.rangeText('2026-12-01', '2026-12-31', d => d === '2026-12-01' ? '1448/06/10' : ''), P.rangeText('2026-12-01', null, () => ''), P.rangeText(null, '2026-12-31', () => ''), P.rangeText(null, null)],
    [D.ar.range_between.replace('{f}', D.ar.range_day.replace('{g}', '2026-12-01').replace('{h}', '1448/06/10')).replace('{t}', '2026-12-31'),
      D.ar.range_from.replace('{f}', '2026-12-01'), D.ar.range_to.replace('{t}', '2026-12-31'), D.ar.range_all]);
  v = await show({ A: { transportSheet: () => ok({ total: 4, rows: rowsAll(), totals: TOTALS, date_from: '2026-12-01', date_to: '2026-12-31', fingerprint: 'fp' }) } });
  check('the effective range is shown under the filters (Gregorian + Hijri): «المواعيد من … إلى …»', () => {
    const p = v.root.querySelector('.tts-range-used');
    return (p && !p.hidden && txt(p).indexOf('2026-12-01') !== -1 && txt(p).indexOf('2026-12-31') !== -1 && txt(p).indexOf(D.ar.hijri_suffix) !== -1) || txt(p);
  });
  check('the movements tab of «التقارير» links to the statement (i18n ar + en, #transport_sheet)', () => {
    const r = rd('assets/js/rpt/reports.js');
    return (/kind === 'movements' && window\.MarsaOps/.test(r) && /tsT\('mv_banner'\)/.test(r) && /U\.go\(api, '#transport_sheet'\)/.test(r)
      && !!(D.ar.mv_banner && D.en.mv_banner && D.ar.mv_open && D.en.mv_open)) || 'banner';
  });
  check('tts.css: the number cells never break mid-number (nowrap; names wrap)', () => /td\.tts-num bdi \{[^}]*white-space: nowrap/.test(CSS) || 'nowrap');

  /* ------------------------------------------------------------ done */
  console.log('\n' + (fail ? 'FAILED' : 'PASSED') + ': ' + pass + ' passed, ' + fail + ' failed');
  if (fail) { fails.forEach(f => console.log('  - ' + f)); process.exit(1); }
})().catch(e => { console.error(e); process.exit(1); });
