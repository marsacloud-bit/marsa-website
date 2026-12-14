#!/usr/bin/env node
/*
  Marsa — phase 7 (20261220000100): «إدخال المعاملات المنتهية», screens.
  Covers: the view #archive_entry (assets/js/arc/arc-entry.js): wiring (admin.html, admin.js, app-shell.js, plat-chrome.js,
  sw.js), i18n (assets/i18n/arc.js, ar = en, digits 0-9), CSS (pages/arc.css), the pure helpers (folders, junk files, the
  name hint only for unread kinds, progress words, issue words, the accounting column, Hijri dates, containers), and the
  render: the batches list, a batch (progress bar with pause / resume and the pause reason, the drop zone: a dropped folder
  is hashed → registered → uploaded → marked stored in that order, a failed upload keeps the file with «أعد المحاولة»),
  the review queue (status word + colour, attention words, LTR mono numbers, the accounting column titled with the
  program's name), a group (values side by side, «صُحّح», a choice sends archiveChoose with the version, steps with
  Gregorian + Hijri dates or «بلا تاريخ مستند», the blockers) and «اعتماد المعاملة كمنتهية» (nothing saved without the
  confirmation; one archiveApprove call).
  Pure Node, no database, no network (vm + window shim + supabase/tests/lib/fake-dom.js; the real MarsaOps.ui kit).

  usage:  node supabase/tests/tx-archive-intake-ui-tests.js [/path/to/marsa-website] [--quiet]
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
const settle = async (n) => { for (let i = 0; i < (n || 10); i++) await new Promise(r => setTimeout(r, 0)); };

const F = {
  view: 'assets/js/arc/arc-entry.js', queue: 'assets/js/arc/arc-queue.js', dict: 'assets/i18n/arc.js', alerts: 'assets/js/ops/alerts.js',
  colfilter: 'assets/js/rpt/colfilter.js', opsDict: 'assets/i18n/ops.js', rptDict: 'assets/i18n/rpt.js',
  admin: 'assets/js/admin.js', shell: 'assets/js/app-shell.js', chrome: 'assets/js/plat-chrome.js', supa: 'assets/js/supa.js'
};
const SRC = {}; Object.keys(F).forEach(k => { SRC[k] = rd(F[k]); });
const ADMIN_HTML = rd('admin.html'), SW = rd('sw.js'), CSS = rd('assets/css/pages/arc.css');

// the dictionary as registered
const D = (() => { let got = null; const w = { MarsaI18n: { register(ns, d) { if (ns === 'arc') got = d; } } }; vm.runInNewContext(SRC.dict, { window: w }); return got; })();

/* ------------------------------------------------------------ static */
section('static: ES5, no innerHTML, compile, wiring, i18n, CSS');
const strip = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"\\])\/\/.*$/gm, '$1');
['view', 'dict'].forEach(k => {
  check(F[k] + ': an IIFE in strict mode, ES5 only', () => {
    const s = strip(SRC[k]);
    return (/^\(function \(\) \{\s*'use strict';/m.test(SRC[k].replace(/^\/\*[\s\S]*?\*\/\s*/, '')) && !/=>/.test(s) && !/\b(let|const|class)\s/.test(s) && !/`/.test(s)) || 'es5';
  });
});
check('arc-entry.js: never innerHTML / outerHTML / insertAdjacentHTML / document.write', () => !/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(SRC.view) || 'html');
check('arc-entry.js: no UI text in the code (no Arabic outside comments)', () => !/[\u0600-\u06FF]/.test(strip(SRC.view)) || (strip(SRC.view).match(/.{0,30}[\u0600-\u06FF].{0,30}/) || [])[0]);
check('arc-entry.js: no AI call, no direct table / rpc access (the reading is arc-queue.js; writes through MarsaApi.archive*)', () =>
  (!/aiExtract|saveExtraction|\.from\(|\brpc\(/.test(SRC.view)) || 'direct');
check('every changed file compiles', () => { ['view', 'dict', 'admin', 'shell', 'chrome'].forEach(k => new vm.Script(SRC[k], { filename: F[k] })); new vm.Script(SW); return true; });
check('admin.html: arc.css after tts.css; i18n/arc.js after i18n/tts.js; doc-batch.js → arc-queue.js → arc-entry.js after alerts.js / colfilter.js / tx-view.js / dft-kit.js and before admin.js; each once', () => {
  const i = s => ADMIN_HTML.indexOf(s), n = s => ADMIN_HTML.split(s).length - 1;
  const order = [i('assets/js/ops/alerts.js'), i('assets/js/bill/dft-kit.js'), i('assets/js/ops/tx-view.js'), i('assets/js/rpt/colfilter.js'),
    i('assets/js/doc-batch.js'), i('assets/js/arc/arc-queue.js'), i('assets/js/arc/arc-entry.js'), i('assets/js/admin.js')];
  return (i('pages/tts.css') < i('pages/arc.css') && i('i18n/tts.js') < i('i18n/arc.js') && order.every((x, k) => x > 0 && (!k || x > order[k - 1]))
    && ['assets/css/pages/arc.css', 'assets/i18n/arc.js', 'assets/js/doc-batch.js', 'assets/js/arc/arc-queue.js', 'assets/js/arc/arc-entry.js'].every(s => n(s) === 1)) || J(order);
});
check('admin.js: archive_entry after imports in NAV_ORDER and in the daily group', () =>
  ((SRC.admin.match(/'imports', 'archive_entry'/g) || []).length === 2) || 'nav');
check('app-shell.js: the nav item #archive_entry for ops writers (upload icon) + ar / en fallback labels', () =>
  (/\{ id: 'archive_entry', key: 'arc\.nav_title', href: 'admin\.html#archive_entry', icon: 'upload', allow: R\.opsWriter \}/.test(SRC.shell)
    && (SRC.shell.match(/'arc\.nav_title':/g) || []).length === 2 && SRC.shell.indexOf("'arc.nav_title': '" + D.ar.nav_title + "'") !== -1
    && SRC.shell.indexOf("'arc.nav_title': '" + D.en.nav_title + "'") !== -1) || 'shell');
check('plat-chrome.js: archive_entry in the ops group after imports', () => /'bulk', 'imports', 'archive_entry'\]/.test(SRC.chrome) || 'chrome');
check('sw.js: VERSION 2026-12-07.15 (or newer), comment starts with "owner: ", the phase 7 note kept (a later phase may come first), phase 6 kept; arc.css / arc-queue.js / arc-entry.js / i18n/arc.js / doc-batch.js precached', () => {
  const m = SW.match(/var VERSION = '([^']+)';\s+\/\/ (.{7})/) || [];
  return ((m[1] || '').localeCompare('2026-12-07.15', undefined, { numeric: true }) >= 0 && m[2] === 'owner: '
    && /owner: new transaction flow, phase 7 — «إدخال المعاملات المنتهية»/.test(SW)
    && /owner: new transaction flow, phase 6 — the transport statement/.test(SW)
    && ["'assets/css/pages/arc.css'", "'assets/js/arc/arc-queue.js'", "'assets/js/arc/arc-entry.js'", "'assets/i18n/arc.js'", "'assets/js/doc-batch.js'"].every(x => SW.indexOf(x) !== -1)) || J(m.slice(1));
});
check('i18n arc: ar and en have the same keys; no Hindi digits; the platform name is never written', () => {
  const a = Object.keys(D.ar).sort(), e = Object.keys(D.en).sort();
  const vals = a.map(k => D.ar[k]).concat(e.map(k => D.en[k]));
  return (J(a) === J(e) && a.length > 200 && !vals.some(v => /[\u0660-\u0669\u06F0-\u06F9]/.test(v)) && !vals.some(v => /مرسى|مرساة|MARSA/i.test(v))) || J({ onlyAr: a.filter(k => !(k in D.en)), onlyEn: e.filter(k => !(k in D.ar)) });
});
check('i18n arc: every literal key the screen uses exists', () => {
  const used = [...new Set((SRC.view.match(/\bT\('([A-Za-z0-9_]+)'/g) || []).map(s => s.slice(3, -1)))].filter(k => !/_$/.test(k));
  const miss = used.filter(k => !(k in D.ar));
  return (!miss.length && used.length > 150) || J(miss);
});
check('i18n arc: every label family is complete (statuses, filters, file states, kinds, blockers, pause reasons, issue codes of the migration)', () => {
  const need = [];
  ['reading', 'ready', 'review', 'conflict', 'approved', 'attached', 'skipped'].forEach(s => need.push('st_' + s));
  ['all', 'review', 'conflict', 'ready', 'approved'].forEach(s => need.push('flt_' + s));
  ['registered', 'stored', 'queued', 'reading', 'read', 'reused', 'attachment', 'failed', 'duplicate', 'hidden'].forEach(s => need.push('fst_' + s));
  ['waiting', 'hashing', 'saving', 'stored', 'reused', 'duplicate', 'failed', 'too_big'].forEach(s => need.push('up_' + s));
  ['bill_of_lading', 'commercial_invoice', 'packing_list', 'customs_declaration', 'appointment', 'fee_invoice', 'delivery_order', 'empty_return_receipt', 'other', 'none'].forEach(s => need.push('kind_' + s));
  ['client', 'bl_number', 'containers', 'duplicate', 'red', 'reading', 'conflict', 'other'].forEach(s => need.push('blk_' + s));
  ['staff', 'quota', 'budget'].forEach(s => need.push('pause_' + s));
  ['red', 'yellow', 'note'].forEach(s => need.push('lv_' + s));
  const mig = rd('supabase/migrations/20261220000100_tx_archive_entry.sql');
  (mig.match(/\('archive_issue', '([a-z_]+)'/g) || []).forEach(x => need.push('is_' + x.replace(/^\('archive_issue', '/, '').replace(/'$/, '')));
  const miss = need.filter(k => !(k in D.ar));
  return (!miss.length && need.length > 70) || J(miss);
});
check('i18n arc: the owner\'s words (title, approve button, progress line, «صُحّح», quota pause, «بلا تاريخ مستند»)', () =>
  (D.ar.nav_title === 'إدخال المعاملات المنتهية' && D.ar.approve === 'اعتماد المعاملة كمنتهية' && D.ar.corrected === 'صُحّح'
    && /قُرئت \{read\} من \{total\}/.test(D.ar.progress_main) && /تحتاج مراجعة \{review\}/.test(D.ar.progress_main) && /اعتُمدت \{approved\}/.test(D.ar.progress_main)
    && /حصة اليوم/.test(D.ar.paused_quota) && /لوحة المنصة/.test(D.ar.paused_quota) && D.ar.step_no_date === 'بلا تاريخ مستند') || J([D.ar.approve, D.ar.progress_main, D.ar.paused_quota, D.ar.step_no_date]));
check('every MarsaApi call of the screen exists in supa.js and its export list', () => {
  const names = [...new Set((SRC.view.match(/call\((?:api, )?'([A-Za-z]+)'/g) || []).map(x => x.replace(/^call\((?:api, )?'/, '').replace(/'$/, '')))];
  const miss = names.filter(n => !new RegExp('function ' + n + '\\(').test(SRC.supa) || !new RegExp('\\b' + n + ': ' + n + '\\b').test(SRC.supa));
  return (!miss.length && names.length >= 20 && names.indexOf('archiveApprove') !== -1) || J({ miss, names });
});
check('arc.css: scoped to the view (the LTR mono class aside); sticky progress + sticky queue header; LTR mono numbers; no navy; no fixed 4-digit widths', () =>
  (CSS.split('\n').filter(l => /^\s*\.[a-z]/.test(l) && !/^\s*\.arc-view\b/.test(l) && !/^\s*\.arc-mono\s*\{/.test(l)).length === 0
    && /\.arc-progress\s*\{[^}]*position: sticky/.test(CSS) && /thead th\s*\{[^}]*position: sticky/.test(CSS)
    && /\.arc-mono[^{]*\{[^}]*monospace/.test(CSS) && /\.arc-mono[^{]*\{[^}]*direction: ltr/.test(CSS)
    && !/navy|#1e3a8a|#0b1f44/i.test(CSS) && !/min-width: \d{4}px|[^-]width: \d{4}px/.test(CSS)) || 'css');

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
function context(o) {
  o = o || {};
  const { document, Node } = makeDom();
  document.documentElement = new Node('html'); document.documentElement.dir = 'rtl';
  document.contains = () => true; document.activeElement = null;
  if (!document.removeEventListener) document.removeEventListener = () => {};
  if (!document.addEventListener) document.addEventListener = () => {};
  const location = { hash: '' };
  const w = { MarsaI18n: I18N, document, localStorage: makeStorage(), sessionStorage: makeStorage(), open: () => null, confirm: () => true, print: () => {},
    addEventListener() {}, removeEventListener() {}, dispatchEvent() {}, innerWidth: 1366, innerHeight: 900, MARSA_CONFIG: {},
    URL: { createObjectURL: () => 'blob:test', revokeObjectURL() {} } };
  w.window = w;
  const c = { window: w, document, location, history: { state: null, replaceState() {} },
    Intl, Date, Math, String, Object, Array, JSON, Number, RegExp, parseInt, parseFloat, isFinite, isNaN, Promise, setTimeout, clearTimeout, setInterval, clearInterval,
    encodeURIComponent, decodeURIComponent, Error, TextDecoder, TextEncoder, Uint8Array, DataView, ArrayBuffer, Blob,
    Event: function (t, x) { this.type = t; Object.assign(this, x || {}); }, CustomEvent: function (t) { this.type = t; }, console };
  vm.createContext(c);
  ['opsDict', 'rptDict', 'dict', 'alerts', 'colfilter'].forEach(k => vm.runInContext(SRC[k], c, { filename: F[k] }));
  if (o.queue !== false && !o.fakeQueue) vm.runInContext(SRC.queue, c, { filename: F.queue });
  if (o.fakeQueue) w.MarsaArcQueue = o.fakeQueue;
  // the accounting kit: the program's display name (bill/dft-kit.js acctName / setAcct)
  w.MarsaOps.dftKit = { _n: null, setAcct(label) { this._n = label || null; }, acctName() { return this._n; } };
  vm.runInContext(SRC.view, c, { filename: F.view });
  return { document, w, c };
}
const base = context();
const P = base.w.MarsaOps.views.archive_entry._pure;

const ORG = 'eeeeeeee-0000-4000-8000-000000000001';
const BAT = 'bbbbbbbb-0000-4000-8000-000000000001';
const G1 = 'aaaaaaaa-0000-4000-8000-000000000001', G2 = 'aaaaaaaa-0000-4000-8000-000000000002', G3 = 'aaaaaaaa-0000-4000-8000-000000000003', G4 = 'aaaaaaaa-0000-4000-8000-000000000004';
const TX1 = 'dddddddd-0000-4000-8000-000000000001';
const FL1 = 'ffffffff-0000-4000-8000-000000000001', FL2 = 'ffffffff-0000-4000-8000-000000000002', FL3 = 'ffffffff-0000-4000-8000-000000000003';
const CL1 = 'cccccccc-0000-4000-8000-000000000001';
const PROG = { batch_id: BAT, status: 'open', paused: false, pause_reason: null, files: { total: 12, by_state: { read: 7, attachment: 2, queued: 0, failed: 1, reused: 2 } },
  groups: { total: 4, reading: 0, review: 1, conflict: 1, ready: 1, approved: 1, attached: 0, skipped: 0, read: 4 }, daily_remaining: 37 };
function grp(o) {
  return Object.assign({ id: G1, batch_id: BAT, seq: 1, status: 'ready', issues: [{ code: 'missing_packing', level: 'note', args: {} }], bl_number: 'TESTBL0001',
    containers: ['TSTU1234568', 'TSTU7654320', 'TSTU1111110'], declaration_no: '1234567', client: { id: CL1, name: 'تجريبي — عميل' }, folder_hint: ['معاملة 1'], files_n: 4,
    transaction_id: null, tx_ref: null, is_trial: true, invoice_hint: 'at_approval', version: 3 }, o || {});
}
function groupsAll() {
  return [
    grp(),
    grp({ id: G2, seq: 2, status: 'review', client: null, invoice_hint: 'no_declaration', declaration_no: null,
      issues: [{ code: 'client_missing', level: 'yellow', args: {} }, { code: 'value_differs', level: 'yellow', args: { key: 'invoice_type', kinds: ['customs_declaration', 'commercial_invoice'] } },
        { code: 'missing_packing', level: 'note', args: {} }, { code: 'only_final_declaration', level: 'yellow', args: {} }] }),
    grp({ id: G3, seq: 3, status: 'conflict', bl_number: 'TESTBL0003', issues: [{ code: 'two_bls', level: 'red', args: { bls: ['TESTBL0003', 'TESTBL0004'] } }] }),
    grp({ id: G4, seq: 4, status: 'approved', transaction_id: TX1, tx_ref: 'MRS-2026-000044', issues: [] })
  ];
}
function detailOf(o) {
  return Object.assign({
    group: grp({ status: 'review', issues: [{ code: 'value_differs', level: 'yellow', args: { key: 'bl_number', kinds: ['customs_declaration', 'bill_of_lading'] } }], choices: {} }),
    files: [
      { id: FL1, name: 'BL.pdf', folder: 'معاملة 1', state: 'read', kind: 'bill_of_lading', kind_source: 'ai', storage_path: ORG + '/a_' + BAT + '/' + FL1 + '/BL.pdf' },
      { id: FL2, name: 'DECL.pdf', folder: 'معاملة 1', state: 'read', kind: 'customs_declaration', kind_source: 'ai', declaration_stage: 'prepared', storage_path: ORG + '/a_' + BAT + '/' + FL2 + '/DECL.pdf' },
      { id: FL3, name: 'EIR.pdf', folder: 'معاملة 1', state: 'attachment', kind: 'empty_return_receipt', kind_source: 'name', storage_path: ORG + '/a_' + BAT + '/' + FL3 + '/EIR.pdf' }
    ],
    values: [{ key: 'bl_number', agree: false, chosen: 'TESTBL0001', values: [
      { file_id: FL1, kind: 'bill_of_lading', value: 'TESTBL0001' },
      { file_id: FL2, kind: 'customs_declaration', value: 'TESTBL0001', printed: '1000LBTSET', corrected: true },
      { file_id: FL2, kind: 'customs_declaration', value: 'TESTBL0009' }] }],
    steps: [
      { code: 'o_new', label_ar: 'جديدة', label_en: 'New', sort_order: 1, date: '2026-12-01T09:00:00Z', day: '2026-12-01', basis: { kind: 'commercial_invoice', file_id: FL1 } },
      { code: 'o_active', label_ar: 'نشطة', label_en: 'Active', sort_order: 2, date: '2026-12-09T09:00:00Z', day: '2026-12-09', date_hijri: '1448/06/29', basis: { kind: 'customs_declaration', file_id: FL2 } },
      { code: 'o_opdone', label_ar: 'انتهت عملياتها', label_en: 'Operations done', sort_order: 3, date: null, basis: null }
    ],
    final_status: 'active', client: { chosen: CL1, method: 'fasah', candidates: [{ client_id: CL1, name_ar: 'تجريبي — عميل', confidence: 100 }] },
    duplicates: [], eir: [], bl_number: 'TESTBL0001', containers: ['TSTU1234568'], declaration_no: '1234567', has_declaration: true, blocking: []
  }, o || {});
}
const txt = n => (n && n.textContent) || '';

(async function main() {
  /* ------------------------------------------------------------ pure */
  section('pure helpers');
  eq('folderOf: the relative folder; a loose file → \'\'; backslashes', [P.folderOf('A/B/x.pdf'), P.folderOf('x.pdf'), P.folderOf('A\\y.pdf'), P.folderOf('/A/z.pdf')], ['A/B', '', 'A', 'A']);
  eq('isJunk: .DS_Store, Thumbs.db, ~$ lock files and empty files are skipped; a PDF is not',
    [P.isJunk('.DS_Store', 10), P.isJunk('Thumbs.db', 10), P.isJunk('~$inv.docx', 10), P.isJunk('a.pdf', 0), P.isJunk('a.pdf', 10)], [true, true, true, true, false]);
  const fromName = n => /fee/.test(n) ? 'fee_invoice' : /bl/.test(n) ? 'bill_of_lading' : /eir/.test(n) ? 'empty_return_receipt' : null;
  eq('kindHint: a name hint only for the unread kinds (a B/L is always read by the AI)', [P.kindHint('fee.pdf', fromName), P.kindHint('bl.pdf', fromName), P.kindHint('eir.pdf', fromName), P.kindHint('x.pdf', fromName)],
    ['fee_invoice', null, 'empty_return_receipt', null]);
  eq('progressText: «قُرئت X من Y · تحتاج مراجعة N · اعتُمدت M» with 0-9 digits (review = review + conflict)', P.progressText(PROG),
    D.ar.progress_main.replace('{read}', '4').replace('{total}', '4').replace('{review}', '2').replace('{approved}', '1'));
  check('filesText: files total / done / waiting / failed + today\'s remaining readings, digits 0-9 only', () => {
    const s = P.filesText(PROG);
    return (s.indexOf('12') !== -1 && s.indexOf('11') !== -1 && s.indexOf('37') !== -1 && !/[\u0660-\u0669]/.test(s)) || s;
  });
  eq('percent: read groups / all groups; 0 when nothing yet', [P.percent(PROG), P.percent({}), P.percent({ groups: { total: 4, read: 1 } })], [100, 0, 25]);
  eq('pauseText: staff / quota / budget words; an unknown reason → staff', [P.pauseText('quota'), P.pauseText('budget'), P.pauseText('x')], [D.ar.pause_quota, D.ar.pause_budget, D.ar.pause_staff]);
  eq('statusTone: green ready, yellow review, red conflict, grey reading', ['ready', 'review', 'conflict', 'reading'].map(P.statusTone), ['success', 'warning', 'danger', 'neutral']);
  eq('filterStatus: «الكل» sends nothing', [P.filterStatus('all'), P.filterStatus('review'), P.filterStatus('x')], [null, 'review', null]);
  const at = P.attention(groupsAll()[1].issues, 2);
  eq('attention: up to 2, yellow before notes, and «و{n} أخرى» counts the rest', [at.shown.map(i => i.code), at.more], [['client_missing', 'value_differs'], 2]);
  eq('issueText: value_differs names the field and the documents', P.issueText(groupsAll()[1].issues[1]),
    D.ar.is_value_differs.replace('{key}', D.ar.k_invoice_type).replace('{kinds}', D.ar.kind_customs_declaration + D.ar.and + D.ar.kind_commercial_invoice));
  check('issueParts: two_bls returns the B/Ls apart (shown LTR mono)', () => J(P.issueParts(groupsAll()[2].issues[0]).codes) === J(['TESTBL0003', 'TESTBL0004']) || 'codes');
  eq('invoiceCell before approval: grey «يُبحث عنها عند الاعتماد» / «لا بيان» / trial', [P.invoiceCell(grp({ is_trial: false }), null, true).text, P.invoiceCell(grp({ is_trial: false, invoice_hint: 'no_declaration' }), null, true).text, P.invoiceCell(grp(), null, true).text],
    [D.ar.inv_at_approval, D.ar.inv_no_decl, D.ar.inv_trial]);
  eq('invoiceCell after approval: green issued, yellow draft, grey none; «—» for a non-finance reader',
    [P.invoiceCell(groupsAll()[3], { status: 'green' }, true), P.invoiceCell(groupsAll()[3], { status: 'yellow', reason: 'draft' }, true).text, P.invoiceCell(groupsAll()[3], { status: 'grey' }, true).text, P.invoiceCell(groupsAll()[3], { status: 'green' }, false).text],
    [{ text: D.ar.inv_issued, tone: 'success', no: null }, D.ar.inv_draft, D.ar.inv_none, '—']);
  eq('fmtCtr: «TSTU 1234568»; anything else as it came', [P.fmtCtr('tstu1234568'), P.fmtCtr('TSTU 1234568'), P.fmtCtr('ABC')], ['TSTU 1234568', 'TSTU 1234568', 'ABC']);
  eq('hijriDay: 2026-12-09 → 1448/06/29 (Umm al-Qura, digits 0-9); bad → \'\'', [P.hijriDay('2026-12-09'), P.hijriDay('x')], ['1448/06/29', '']);
  eq('stepDate: the Riyadh day + the printed Hijri when sent, else computed; no date → null',
    [P.stepDate({ date: '2026-12-09T09:00:00Z', day: '2026-12-09', date_hijri: '1448-06-29' }), P.stepDate({ date: '2026-12-09T09:00:00Z' }), P.stepDate({ date: null })],
    [{ g: '2026-12-09', h: '1448/06/29' }, { g: '2026-12-09', h: '1448/06/29' }, null]);
  eq('blockerWords: each blocker once, in words', P.blockerWords(['client', 'client', 'bl_number', 'zzz']), [D.ar.blk_client, D.ar.blk_bl_number, D.ar.blk_other]);
  eq('nextGroup: the next open row after the current one, wrapping; approved rows skipped', [P.nextGroup(groupsAll(), G1).id, P.nextGroup(groupsAll(), G3).id, P.nextGroup([groupsAll()[3]], G4)], [G2, G1, null]);
  eq('READ_KINDS: the five read kinds (status_labels archive_read_kind)', P.READ_KINDS, ['bill_of_lading', 'commercial_invoice', 'packing_list', 'customs_declaration', 'appointment']);

  /* ------------------------------------------------------------ render helpers */
  async function show(o) {
    o = o || {};
    const ctx = context(o), rc = [], log = { go: [], toasts: [], confirms: [] };
    const U = ctx.w.MarsaOps.ui;
    const roles = o.roles || ['admin'];
    let groups = o.groups || groupsAll();
    let progress = o.progress || PROG;
    const A = Object.assign({
      isOnline: () => true,
      util: { sha256Hex: f => { rc.push(['sha', f.name]); return Promise.resolve((f.name.length.toString(16) + 'a'.repeat(64)).slice(0, 64)); } },
      archiveListBatches: (org, f) => { rc.push(['batches', org]); return ok(o.batches || [{ id: BAT, title: 'دفعة تجريبية', status: o.batchStatus || 'open', pause_reason: o.pauseReason || null, is_trial: true, branch_name: 'جدة', created_at: '2026-12-09T08:00:00Z', progress }]); },
      archiveProgress: b => { rc.push(['progress', b]); return ok(progress); },
      archiveListGroups: (b, f) => { rc.push(['list', b, JSON.parse(J(f))]); return ok({ rows: groups, total: groups.length, is_trial: true, provider: 'daftra', provider_label: o.providerLabel || 'دفترة' }); },
      txInvoiceStatusBulk: ids => { rc.push(['inv', ids]); return ok(ids.map(id => ({ transaction_id: id, status: 'green', daftra_number: 'INV-77' }))); },
      archiveRegroup: b => { rc.push(['regroup', b]); return ok(progress); },
      archiveRegisterFiles: (b, files) => { rc.push(['register', files.map(f => f.name)]); return ok(files.map((f, k) => ({ client_key: f.client_key, file_id: 'ffffffff-1111-4000-8000-' + String(k + 1).padStart(12, '0'), storage_path: ORG + '/a_' + BAT + '/x' + k + '/' + f.name, state: 'registered', stored: false, kind_hint: f.kind_hint || null }))); },
      archiveUploadBytes: (p, file) => { rc.push(['upload', file.name]); return o.uploadFail && o.uploadFail[file.name]-- > 0 ? err('UPLOAD') : ok({ path: p }); },
      archiveMarkStored: id => { rc.push(['mark', id]); return ok({ id, state: 'queued' }); },
      archiveGetGroup: id => { rc.push(['get', id]); return ok(o.detail || detailOf()); },
      archiveChoose: (g, v, key, value, fileId) => { rc.push(['choose', g, v, key, value, fileId]); return ok(grp()); },
      archiveSetClient: (g, v, c) => { rc.push(['client', g, v, c]); return ok(grp()); },
      archiveApprove: (g, v, key) => { rc.push(['approve', g, v, !!key]); return o.approveErr ? err(o.approveErr) : ok({ transaction_id: TX1, ref: 'MRS-2026-000099', final_status: 'active', opening: { status: 'trial' }, steps: [], events_n: 2, documents_n: 3 }); },
      archivePause: b => { rc.push(['pause', b]); progress = Object.assign({}, progress, { paused: true, status: 'paused', pause_reason: 'staff' }); return ok({ id: b, status: 'paused', pause_reason: 'staff' }); },
      archiveResume: b => { rc.push(['resume', b]); progress = Object.assign({}, progress, { paused: false, status: 'open', pause_reason: null }); return ok({ id: b, status: 'open' }); },
      archiveClaim: (b, n) => { rc.push(['claim', b, n]); return ok({ files: [], daily_remaining: 37 }); }
    }, o.A || {});
    const STAFF = ['clearance_staff', 'operations_manager', 'branch_manager', 'supervisor', 'admin'];
    const api = {
      orgId: ORG, roles, userId: 'u', branches: [{ id: 'b1', name_ar: 'جدة' }],
      can(set) {
        if (set === 'opsWriter' || set === 'staff' || set === 'transportWriter') return roles.some(r => STAFF.indexOf(r) !== -1);
        if (set === 'finRead') return roles.indexOf('admin') !== -1 || roles.indexOf('accountant') !== -1;
        return false;
      },
      t: k => k, el: U.el, toast(m, t) { log.toasts.push([m, t]); },
      confirm: x => { log.confirms.push(x); return Promise.resolve(o.confirm !== false); }, go(h) { log.go.push(h); },
      label: (d, c) => c, fmtDate: v => String(v), isEn: () => LANG === 'en', errText: e => (e && e.message) || 'err',
      newIdemKey: () => 'k', hashQuery: () => ({}), MarsaApi: A
    };
    const root = ctx.document.createElement('div'); ctx.document.body.appendChild(root);
    ctx.w.MarsaOps.views.archive_entry._reset();
    await ctx.w.MarsaOps.views.archive_entry.render(root, api, o.param === undefined ? BAT : o.param); await settle(20);
    return { ctx, root, rc, log, api, setGroups(g) { groups = g; } };
  }
  const calls = (v, k) => v.rc.filter(x => x[0] === k);
  // the queue listens on its table box (the fake DOM does not bubble): click a row's status cell through it
  const rowClick = async (v, i) => {
    const td = v.root.querySelectorAll('tr.arc-row')[i].querySelector('td.arc-c-status');
    v.root.querySelector('.arc-table').dispatch('click', { target: td }); await settle();
  };

  section('render: the batches');
  let v = await show({ param: null });
  check('view meta: ops writers, title key arc.nav_title, upload icon, _reset for an org switch', () => {
    const V = v.ctx.w.MarsaOps.views.archive_entry;
    return (V.allow === 'opsWriter' && V.titleKey === 'arc.nav_title' && V.icon === 'upload' && typeof V._reset === 'function') || 'meta';
  });
  check('batches: title from i18n, «دفعة جديدة», one row with the trial badge, its progress line and «فتح»', () => {
    const r = v.root.querySelectorAll('tr.arc-batch-row');
    return (txt(v.root.querySelector('.ops-title')) === D.ar.nav_title && v.root.querySelector('[data-act="arc-new-batch"]') && r.length === 1
      && r[0].querySelector('[data-trial="1"]') && txt(r[0]).indexOf(P.progressText(PROG)) !== -1 && !!r[0].querySelector('[data-act="arc-open-batch"]')) || txt(v.root);
  });
  v.root.querySelector('[data-act="arc-open-batch"]').click(); await settle();
  eq('«فتح» goes to #archive_entry/<batch>', v.log.go, ['#archive_entry/' + BAT]);
  // owner decision 2026-12-14: «معاملة جديدة» → «معاملة منتهية (أرشيف)» lands on #archive_entry/new → the list + the new batch dialog at once
  v = await show({ param: 'new' });
  check('#archive_entry/new: the batches list paints and the «دفعة جديدة» dialog opens by itself (no batch RPC for «new»)', () => {
    const m = v.ctx.document.querySelector('.ops-modal');
    return (v.root.querySelectorAll('tr.arc-batch-row').length === 1 && m && txt(m).indexOf(D.ar.batch_new) !== -1
      && !v.rc.some(x => x[1] === 'new')) || J([!!m, v.rc]);
  });
  { const m = v.ctx.document.querySelector('.ops-modal'), bd = m && m.parentNode; if (bd && bd.parentNode) bd.parentNode.removeChild(bd); }
  v = await show({ param: null, roles: ['accountant'] });
  check('a non ops writer sees «not allowed» and no RPC is called', () => (!v.rc.length && !v.root.querySelector('[data-act="arc-new-batch"]')) || J(v.rc));

  section('render: a batch — progress, queue');
  v = await show();
  check('progress bar: the main line, the files line, a progressbar at 100%, «إيقاف مؤقت»', () => {
    const bar = v.root.querySelector('[role="progressbar"]');
    return (txt(v.root.querySelector('[data-arc="progress-main"]')) === P.progressText(PROG) && txt(v.root.querySelector('[data-arc="progress-files"]')) === P.filesText(PROG)
      && bar && bar.getAttribute('aria-valuenow') === '100' && !!v.root.querySelector('[data-act="arc-pause"]')) || txt(v.root.querySelector('.arc-progress'));
  });
  check('trial batch: the trial note is shown', () => txt(v.root.querySelector('.arc-notes')).indexOf(D.ar.trial_note) !== -1 || txt(v.root.querySelector('.arc-notes')));
  eq('queue: archive_list_groups(batch, {limit 200, offset 0})', calls(v, 'list')[0], ['list', BAT, { limit: 200, offset: 0 }]);
  eq('the invoice status is asked only for approved rows with a transaction', calls(v, 'inv'), [['inv', [TX1]]]);
  const trs = v.root.querySelectorAll('tr.arc-row');
  check('one row per transaction, the status word + colour (green / yellow / red / approved)', () =>
    (trs.length === 4 && J(trs.map(t => t.getAttribute('data-status'))) === J(['ready', 'review', 'conflict', 'approved'])
      && /arc-tone-success/.test(trs[0].className) && /arc-tone-warning/.test(trs[1].className) && /arc-tone-danger/.test(trs[2].className)
      && txt(trs[1].querySelector('[data-status-word]')) === D.ar.st_review && txt(trs[2].querySelector('[data-status-word]')) === D.ar.st_conflict) || J(trs.map(t => t.className)));
  check('«ما يحتاج انتباهك»: two issues in words + «و2 أخرى»', () => {
    const a = trs[1].querySelector('.arc-att');
    return (a && a.querySelectorAll('li.arc-issue').length === 2 && txt(a).indexOf(D.ar.is_client_missing) !== -1 && txt(a).indexOf(D.ar.att_more.replace('{n}', '2')) !== -1) || txt(a);
  });
  check('B/L and containers: LTR monospace bdi; containers as «TSTU 1234568», 2 shown + «more»', () => {
    const m = trs[0].querySelectorAll('bdi.arc-mono');
    return (m.length >= 3 && m.every(b => b.getAttribute('dir') === 'ltr') && txt(m[0]) === 'TESTBL0001' && txt(m[1]) === 'TSTU 1234568'
      && txt(trs[0]).indexOf(D.ar.more_n.replace('{n}', '1')) !== -1) || J(m.map(txt));
  });
  check('the accounting column is titled with the program\'s name (provider_label → setAcct → acctName)', () => {
    const th = v.root.querySelectorAll('thead th');
    return txt(th[th.length - 1]).indexOf('دفترة') === 0 || J(th.map(txt));
  });
  check('accounting column words: before approval grey «يُبحث…» / «لا بيان»/ trial; after: «فاتورة صادرة» + its number LTR', () =>
    (txt(trs[1].querySelector('.arc-c-acct')) === D.ar.inv_trial && txt(trs[3].querySelector('.arc-c-acct')).indexOf(D.ar.inv_issued) === 0
      && txt(trs[3].querySelector('.arc-c-acct bdi.arc-mono')) === 'INV-77') || J(trs.map(t => txt(t.querySelector('.arc-c-acct')))));
  check('filter chips: الكل / تحتاج مراجعة / متعارضة / جاهزة / اعتُمدت with counts in 0-9', () => {
    const c = v.root.querySelectorAll('[data-filter]');
    return (J(c.map(x => x.getAttribute('data-filter'))) === J(['all', 'review', 'conflict', 'ready', 'approved']) && txt(c[0]) === D.ar.flt_all + ' (4)') || J(c.map(txt));
  });
  v.root.querySelector('[data-filter="conflict"]').click(); await settle();
  eq('a chip reloads with the status filter', calls(v, 'list').slice(-1)[0][2], { limit: 200, offset: 0, status: 'conflict' });
  check('no write RPC ran while only looking (no approve / choose / client)', () => (!calls(v, 'approve').length && !calls(v, 'choose').length && !calls(v, 'client').length) || 'writes');

  section('render: pause / resume, quota pause');
  v = await show();
  v.root.querySelector('[data-act="arc-pause"]').click(); await settle();
  check('«إيقاف مؤقت» → archive_pause; the staff pause words; «استئناف» shown', () =>
    (calls(v, 'pause').length === 1 && txt(v.root.querySelector('[data-arc="progress-state"]')) === D.ar.paused_staff && !!v.root.querySelector('[data-act="arc-resume"]')) || txt(v.root.querySelector('.arc-progress')));
  v.root.querySelector('[data-act="arc-resume"]').click(); await settle();
  check('«استئناف» → archive_resume; the pause button is back', () => (calls(v, 'resume').length === 1 && !!v.root.querySelector('[data-act="arc-pause"]')) || J(v.rc.map(x => x[0])));
  v = await show({ progress: Object.assign({}, PROG, { paused: true, status: 'paused', pause_reason: 'quota' }), batchStatus: 'paused', pauseReason: 'quota' });
  check('a quota pause shows «انتهت حصة اليوم … لوحة المنصة» and does not start reading', () =>
    (txt(v.root.querySelector('[data-arc="progress-state"]')) === D.ar.paused_quota && !calls(v, 'claim').length) || txt(v.root.querySelector('.arc-progress')));
  v = await show({ progress: Object.assign({}, PROG, { paused: true, status: 'paused', pause_reason: 'budget' }), batchStatus: 'paused', pauseReason: 'budget' });
  check('a budget pause has its own words', () => txt(v.root.querySelector('[data-arc="progress-state"]')) === D.ar.paused_budget || txt(v.root.querySelector('.arc-progress')));

  {
    // the reading loop (arc-queue.js) reports onState({state, reason}); an edge function without the archive read → «القراءة غير متاحة بعد»
    const runs = [];
    const fakeQueue = { run(b, opts) { runs.push([b, typeof opts.onState]); opts.onState({ state: 'running' }); return Promise.resolve().then(() => { opts.onState({ state: 'stopped', reason: 'reading_unavailable' }); return { state: 'stopped', reason: 'reading_unavailable' }; }); },
      stop() { return Promise.resolve(); }, pause() { return Promise.resolve(); } };
    v = await show({ fakeQueue, progress: Object.assign({}, PROG, { files: { total: 3, by_state: { queued: 3 } } }) });
    check('queued files start the page-driven reading loop once; a stop for reading_unavailable shows its words', () =>
      (runs.length === 1 && runs[0][0] === BAT && txt(v.root.querySelector('[data-arc="progress-state"]')) === D.ar.reading_unavailable) || J({ runs, s: txt(v.root.querySelector('[data-arc="progress-state"]')) }));
  }

  section('render: the drop zone — stored before any reading');
  {
    const mkFile = (name, size) => ({ name, size: size || 100, type: 'application/pdf' });
    const fileEntry = (f) => ({ isFile: true, isDirectory: false, name: f.name, file(cb) { cb(f); } });
    const dirEntry = (name, kids) => ({ isFile: false, isDirectory: true, name, createReader() { let done = false; return { readEntries(cb) { if (done) cb([]); else { done = true; cb(kids); } } }; } });
    const dt = { items: [
      { webkitGetAsEntry: () => dirEntry('معاملة 1', [fileEntry(mkFile('BL.pdf')), fileEntry(mkFile('.DS_Store')), dirEntry('sub', [fileEntry(mkFile('INV.pdf'))])]) },
      { webkitGetAsEntry: () => fileEntry(mkFile('loose.pdf')) }
    ] };
    v = await show({ uploadFail: { 'INV.pdf': 1 } });
    const zone = v.root.querySelector('[data-arc="drop"]');
    check('drop zone: folder and files pickers; the folder input carries webkitdirectory', () =>
      (!!zone && !!v.root.querySelector('[data-act="arc-pick-folder"]') && v.root.querySelector('[data-arc="dir-input"]').hasAttribute('webkitdirectory')) || 'zone');
    zone.dispatch('drop', { dataTransfer: dt }); await settle(40);
    const seq = v.rc.filter(x => ['sha', 'register', 'upload', 'mark', 'regroup'].indexOf(x[0]) !== -1).map(x => x[0]);
    eq('register gets the three real files (.DS_Store skipped), folders kept', calls(v, 'register')[0], ['register', ['BL.pdf', 'INV.pdf', 'loose.pdf']]);
    check('order: every hash, then one register, then upload → mark per file, then regroup', () => {
      const r = seq.indexOf('register'), firstUp = seq.indexOf('upload');
      return (seq.slice(0, 3).every(x => x === 'sha') && r === 3 && firstUp > r && seq.lastIndexOf('regroup') > seq.lastIndexOf('mark')) || J(seq);
    });
    eq('a failed upload is not marked stored', calls(v, 'mark').length, 2);
    check('the failed file stays in the list with «لم يُحفظ…» and «أعد المحاولة»', () => {
      const rows = v.root.querySelectorAll('tr.arc-up-row');
      const bad = rows.filter(r => r.querySelector('[data-up="failed"]'));
      return (rows.length === 3 && bad.length === 1 && txt(bad[0]).indexOf('INV.pdf') !== -1 && !!bad[0].querySelector('[data-act="arc-retry-upload"]')
        && txt(rows[0].querySelector('.arc-up-folder')) === 'معاملة 1' && txt(rows[2].querySelector('.arc-up-folder')) === D.ar.folder_root) || J(rows.map(txt));
    });
    v.root.querySelector('[data-act="arc-retry-upload"]').click(); await settle(30);
    check('retry: the same File is uploaded again (no second register) and then marked stored', () =>
      (calls(v, 'register').length === 1 && calls(v, 'upload').filter(x => x[1] === 'INV.pdf').length === 2 && calls(v, 'mark').length === 3
        && !v.root.querySelector('[data-up="failed"]')) || J(v.rc.map(x => x[0] + ':' + (x[1] || ''))));
    check('nothing was read by the screen itself (no aiExtract on the API)', () => !v.rc.some(x => x[0] === 'ai') || 'ai');
  }

  section('render: a group — side by side, «صُحّح», steps, approve');
  v = await show();
  await rowClick(v, 0);
  eq('a row click opens the group (archive_get_group)', calls(v, 'get').map(x => x[1]), [G1]);
  check('values side by side: three radios for the B/L, the chosen one checked; the B/L values LTR mono', () => {
    const r = v.root.querySelectorAll('input[type="radio"]');
    return (r.length === 3 && r.filter(x => x.checked).length === 2 && v.root.querySelector('.arc-values bdi.arc-mono').getAttribute('dir') === 'ltr') || J(r.map(x => [x.value, x.checked]));
  });
  check('«صُحّح» badge on the corrected value, the printed value in its title', () => {
    const b = v.root.querySelector('[data-corrected="1"]');
    return (b && txt(b) === D.ar.corrected && b.getAttribute('title') === D.ar.printed.replace('{v}', '1000LBTSET')) || (b && b.getAttribute('title'));
  });
  check('steps by name: Gregorian + Hijri dates (LTR) with the source document; «بلا تاريخ مستند» where none', () => {
    const s = v.root.querySelectorAll('li.arc-step');
    return (s.length === 3 && txt(s[0].querySelector('.arc-greg')) === '2026-12-01' && txt(s[0].querySelector('.arc-hijri')).indexOf('1448/06/') !== -1
      && txt(s[1].querySelector('.arc-hijri')).indexOf('1448/06/29') !== -1 && txt(s[1].querySelector('.arc-hijri')).indexOf(D.ar.hijri_mark) !== -1
      && s[0].querySelector('.arc-greg').getAttribute('dir') === 'ltr' && txt(s[2]).indexOf(D.ar.step_no_date) !== -1
      && txt(s[1].querySelector('.arc-step-src')).indexOf(D.ar.kind_customs_declaration) !== -1) || J(s.map(txt));
  });
  check('the client card shows the chosen client and how it was found (Fasah number)', () =>
    (txt(v.root.querySelector('[data-arc="client-now"]')).indexOf('تجريبي — عميل') !== -1 && txt(v.root.querySelector('[data-arc="client-now"]')).indexOf(D.ar.cm_fasah) !== -1) || txt(v.root.querySelector('[data-arc="client-now"]')));
  check('the transport writer sees «اعتماد إيصال الإرجاع» on the EIR attachment', () => !!v.root.querySelector('[data-file="' + FL3 + '"] [data-act="arc-eir"]') || 'eir');
  const radios = v.root.querySelectorAll('input[type="radio"]');
  radios[2].checked = true; radios[2].dispatch('change'); await settle();
  eq('a choice sends archiveChoose(group, version, key, value, file) — nothing else is written', [calls(v, 'choose'), calls(v, 'approve').length], [[['choose', G1, 3, 'bl_number', 'TESTBL0009', FL2]], 0]);
  check('one prominent «اعتماد المعاملة كمنتهية» button, enabled when nothing blocks', () => {
    const b = v.root.querySelectorAll('[data-act="arc-approve"]');
    return (b.length === 1 && txt(b[0]) === D.ar.approve && !b[0].disabled && /btn-primary/.test(b[0].className)) || b.length;
  });

  // the confirmation refused: nothing is saved
  v = await show({ confirm: false });
  await rowClick(v, 0);
  v.root.querySelector('[data-act="arc-approve"]').click(); await settle();
  check('approve asks first (what will be written, «لن يُبلَّغ العميل»); refused → no archiveApprove', () =>
    (v.log.confirms.length === 1 && v.log.confirms[0].title === D.ar.approve_title && v.log.confirms[0].okText === D.ar.approve_ok
      && /3/.test(v.log.confirms[0].text) && v.log.confirms[0].text.indexOf(D.ar.approve_text_trial) !== -1 && !calls(v, 'approve').length) || J(v.log.confirms));
  check('after a refused confirmation the button is usable again', () => !v.root.querySelector('[data-act="arc-approve"]').disabled || 'disabled');
  check('approve_text tells that the client is not notified', () => /لن يُبلَّغ العميل/.test(D.ar.approve_text) || D.ar.approve_text);

  // confirmed: one call, the result with the transaction link
  v = await show();
  await rowClick(v, 0);
  const btn = v.root.querySelector('[data-act="arc-approve"]');
  btn.click(); btn.click(); await settle(20);
  check('confirmed → archiveApprove(group, version, idempotency key) exactly once (a second click while busy does nothing)', () =>
    J(calls(v, 'approve')) === J([['approve', G1, 3, true]]) || J(calls(v, 'approve')));
  check('after approval: the result words, the opening line, a link to the transaction', () => {
    const box = v.root.querySelector('[data-arc="approved"]');
    const a = box && box.querySelector('a.arc-tx-link');
    return (box && txt(box).indexOf(D.ar.approved_result.replace('{steps}', '2').replace('{docs}', '3')) !== -1 && txt(box.querySelector('.arc-opening')) === D.ar.op_trial
      && a && a.getAttribute('href') === '#txv/' + TX1 && txt(a.querySelector('bdi.arc-mono')) === 'MRS-2026-000099') || txt(box);
  });

  // blocked
  v = await show({ detail: detailOf({ blocking: ['client', 'bl_number'], group: grp({ status: 'review', client: null }) }) });
  await rowClick(v, 0);
  check('blocked: the button is disabled and the reasons are listed in words', () => {
    const b = v.root.querySelector('[data-act="arc-approve"]'), l = v.root.querySelector('[data-arc="blockers"]');
    return (b.disabled && l && txt(l).indexOf(D.ar.blk_client) !== -1 && txt(l).indexOf(D.ar.blk_bl_number) !== -1) || txt(l);
  });
  v.root.querySelector('[data-act="arc-approve"]').click(); await settle();
  check('a disabled approve never calls the server', () => (!calls(v, 'approve').length && !v.log.confirms.length) || 'called');

  // a stale version
  v = await show({ approveErr: 'MRS_ARCHIVE_STALE' });
  await rowClick(v, 0);
  v.root.querySelector('[data-act="arc-approve"]').click(); await settle(20);
  check('MRS_ARCHIVE_STALE → the words and the group read again', () =>
    (calls(v, 'get').length === 2 && v.log.toasts.some(t => t[0] === D.ar.err_MRS_ARCHIVE_STALE)) || J(v.log.toasts));

  // an approved group: no write controls
  v = await show({ detail: detailOf({ group: grp({ status: 'approved', transaction_id: TX1, tx_ref: 'MRS-2026-000044' }) }) });
  await rowClick(v, 0);
  check('an approved group: the done box with the link; no approve, radios disabled, no skip', () =>
    (!!v.root.querySelector('[data-arc="approved"] a.arc-tx-link') && !v.root.querySelector('[data-act="arc-approve"]')
      && v.root.querySelectorAll('input[type="radio"]').every(r => r.disabled) && !v.root.querySelector('[data-act="arc-skip"]')) || 'frozen');

  // review fixes: settings, typed B/L, not a duplicate, approval warnings, new issues / blockers
  v = await show();
  await rowClick(v, 0);
  check('transaction details: operation / mode / cargo selectors (import / sea / container by default) and a typed B/L input (LTR mono)', () => {
    const o = v.root.querySelector('[data-arc="set-operation"]'), m = v.root.querySelector('[data-arc="set-mode"]'), c = v.root.querySelector('[data-arc="set-cargo_unit_type"]');
    const b = v.root.querySelector('[data-arc="bl-type"]');
    return (o && m && c && o.value === 'import' && m.value === 'sea' && c.value === 'container' && b && b.getAttribute('dir') === 'ltr' && /arc-mono/.test(b.className)) || 'settings';
  });
  {
    const c = v.root.querySelector('[data-arc="set-cargo_unit_type"]');
    c.value = 'roro'; c.dispatch('change'); await settle();
    const b = v.root.querySelector('[data-arc="bl-type"]');
    b.value = ' tst7654321 '; v.root.querySelector('[data-act="arc-bl-type"]').click(); await settle();
    eq('a setting / a typed B/L → archiveChoose(group, version, key, value, null)', calls(v, 'choose'),
      [['choose', G1, 3, 'cargo_unit_type', 'roro', null], ['choose', G1, 3, 'bl_number', 'TST7654321', null]]);
  }
  v = await show({ detail: detailOf({ blocking: ['declaration_bl', 'eir_role'], group: grp({ status: 'review', issues: [
      { code: 'container_reused', level: 'yellow', args: { refs: ['MRS-2026-000011'] } },
      { code: 'declaration_incomplete', level: 'yellow', args: { fields: ['status', 'declaration_date'] } },
      { code: 'declaration_stage_unknown', level: 'note', args: {} }] }),
    duplicates: [{ transaction_id: TX1, ref: 'MRS-2026-000011', by: ['bl'], strong: true }] }),
    A: { archiveResolveDuplicate: (g, ver, action, tx) => { v.rc.push(['dup', g, ver, action, tx || null]); return Promise.resolve({ data: grp(), error: null }); } } });
  await rowClick(v, 0);
  check('the new blockers and issues are in words (declaration B/L, EIR role, a reused container, an incomplete declaration with its fields, the stage)', () => {
    const l = txt(v.root.querySelector('[data-arc="blockers"]')), i = txt(v.root.querySelector('.arc-issues'));
    return (l.indexOf(D.ar.blk_declaration_bl) !== -1 && l.indexOf(D.ar.blk_eir_role) !== -1 && i.indexOf(D.ar.is_container_reused) !== -1
      && i.indexOf(D.ar.dmiss_status) !== -1 && i.indexOf(D.ar.dmiss_declaration_date) !== -1 && i.indexOf(D.ar.is_declaration_stage_unknown) !== -1) || J({ l, i });
  });
  check('no circle before an issue (one plain line): the level is the hidden word', () =>
    (!v.root.querySelector('.arc-lv-dot') && !!v.root.querySelector('.arc-issue .ops-sr')) || 'dot');
  v.root.querySelector('[data-act="arc-dup-not"]').click(); await settle();
  eq('«ليست نفس المعاملة» asks first, then archiveResolveDuplicate(group, version, not_duplicate)', [v.log.confirms.map(x => x.title), calls(v, 'dup')],
    [[D.ar.dup_not_title], [['dup', G1, 3, 'not_duplicate', null]]]);
  v = await show({ A: { archiveApprove: () => Promise.resolve({ data: { transaction_id: TX1, ref: 'MRS-2026-000099', final_status: 'new', opening: { status: 'trial' }, events_n: 1, documents_n: 2,
    declaration: { status: 'skipped', missing: ['status'] }, appointments: { status: 'failed', code: 'MRS_INVALID' }, invoice_type_kept: 'COMMERCIAL INVOICE' }, error: null }) } });
  await rowClick(v, 0);
  v.root.querySelector('[data-act="arc-approve"]').click(); await settle(20);
  check('after approval: what was not recorded is said in yellow (declaration skipped with its fields, appointment refused, invoice type kept)', () => {
    const box = txt(v.root.querySelector('[data-arc="approved"]'));
    return (box.indexOf(D.ar.apw_decl_skipped.replace('{fields}', D.ar.dmiss_status)) !== -1 && box.indexOf(D.ar.apw_appt_failed) !== -1
      && box.indexOf(D.ar.apw_invoice_type.replace('{v}', 'COMMERCIAL INVOICE')) !== -1) || box;
  });
  check('the quota pause text tells staff to press resume (never promises «غدًا»)', () =>
    (D.ar.paused_quota.indexOf('غدًا') === -1 && D.en.paused_quota.indexOf('tomorrow') === -1 && D.ar.paused_quota.indexOf('استئناف') !== -1) || D.ar.paused_quota);

  section('render: English');
  LANG = 'en';
  v = await show();
  check('English: title, progress words and the status words from i18n', () =>
    (txt(v.root.querySelector('.ops-title')) === 'دفعة تجريبية' && txt(v.root.querySelector('[data-arc="progress-main"]')) === D.en.progress_main.replace('{read}', '4').replace('{total}', '4').replace('{review}', '2').replace('{approved}', '1')
      && txt(v.root.querySelectorAll('tr.arc-row')[0].querySelector('[data-status-word]')) === D.en.st_ready) || txt(v.root.querySelector('[data-arc="progress-main"]')));
  LANG = 'ar';

  console.log('\n' + '-'.repeat(70));
  if (fail) { console.log('FAILED — ' + pass + ' passed, ' + fail + ' failed'); fails.forEach(f => console.log('  - ' + f)); process.exit(1); }
  console.log('OK — ' + pass + ' passed, 0 failed');
})().catch(e => { console.error(e); process.exit(1); });
