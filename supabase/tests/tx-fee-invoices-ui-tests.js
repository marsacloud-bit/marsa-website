#!/usr/bin/env node
/*
  Marsa — phase 5 (20261218000100): the transactions' fee invoices «فواتير المعاملات وسداداتها», screens.
  Covers: the finance statement #tx_fees (assets/js/fin/fee-statement.js): wiring (admin.html, admin.js, app-shell.js,
  plat-chrome.js, sw.js), i18n (assets/i18n/fee.js, ar = en), CSS (pages/fee.css), the pure helpers (hash query ↔ filters,
  tiles, «سجّل في السدادات» rule, row tones, fee type rows), the export def (rpt/export.js defs.tx_fees), the render (totals
  tiles, period chips, colour words, a row click opens #txv/<id>, the record button only for finance writers when the
  server allows it, error state, the org admin's fee types card) and the payment form prefill (#payments/new?fee=<id>,
  fin/payments.js stateFromFee → record_fee_invoice_payment, back to #tx_fees).
  Pure Node, no database, no network (vm + window shim + supabase/tests/lib/fake-dom.js; the real MarsaOps.ui kit).

  usage:  node supabase/tests/tx-fee-invoices-ui-tests.js [/path/to/marsa-website] [--quiet]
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
  view: 'assets/js/fin/fee-statement.js', feeDict: 'assets/i18n/fee.js', alerts: 'assets/js/ops/alerts.js', exp: 'assets/js/rpt/export.js', colfilter: 'assets/js/rpt/colfilter.js',
  xlite: 'assets/js/xlsx-lite.js', xlsx: 'assets/js/rpt/xlsx.js', rptDict: 'assets/i18n/rpt.js', lrptDict: 'assets/i18n/lrpt.js', opsDict: 'assets/i18n/ops.js', payDict: 'assets/i18n/pay.js',
  norm: 'assets/js/legacy-norm.js', inv: 'assets/js/fin/invoices.js', payai: 'assets/js/fin/pay-ai.js', draft: 'assets/js/fin/draft.js', pay: 'assets/js/fin/payments.js',
  admin: 'assets/js/admin.js', shell: 'assets/js/app-shell.js', chrome: 'assets/js/plat-chrome.js', supa: 'assets/js/supa.js'
};
const SRC = {}; Object.keys(F).forEach(k => { SRC[k] = rd(F[k]); });
const ADMIN_HTML = rd('admin.html'), SW = rd('sw.js'), CSS = rd('assets/css/pages/fee.css');

/* ------------------------------------------------------------ static */
section('static: ES5, no innerHTML, compile, wiring, i18n, CSS');
const strip = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"\\])\/\/.*$/gm, '$1');
['view', 'feeDict'].forEach(k => {
  check(F[k] + ': an IIFE in strict mode, ES5 only', () => {
    const s = strip(SRC[k]);
    return (/^\(function \(\) \{\s*'use strict';/m.test(SRC[k].replace(/^\/\*[\s\S]*?\*\/\s*/, '')) && !/=>/.test(s) && !/\b(let|const|class)\s/.test(s) && !/`/.test(s)) || 'es5';
  });
});
check('fee-statement.js / payments.js / export.js: never innerHTML / outerHTML / insertAdjacentHTML / document.write', () =>
  ['view', 'pay', 'exp'].every(k => !/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(SRC[k])) || 'html');
check('fee-statement.js: no UI text in the code (no Arabic outside comments)', () => !/[\u0600-\u06FF]/.test(strip(SRC.view)) || 'arabic');
check('every changed file compiles', () => { ['view', 'feeDict', 'exp', 'pay', 'admin', 'shell', 'chrome'].forEach(k => new vm.Script(SRC[k], { filename: F[k] })); new vm.Script(SW); return true; });
check('admin.html: fee.css after txv.css; i18n/fee.js after i18n/pay.js; fin/fee-statement.js right after fin/payments.js, before admin.js (MarsaExport / MarsaColFilter are used at render time only)', () => {
  const i = s => ADMIN_HTML.indexOf(s);
  const between = ADMIN_HTML.slice(i('fin/payments.js'), i('fin/fee-statement.js'));
  return (i('pages/fee.css') > i('pages/txv.css') && i('i18n/fee.js') > i('i18n/pay.js') && i('fin/fee-statement.js') > i('fin/payments.js')
    && (between.match(/<script /g) || []).length === 1 && i('rpt/export.js') > 0 && i('rpt/colfilter.js') > 0
    && i('fin/fee-statement.js') < i('assets/js/admin.js')) || 'order';
});
check('admin.js: tx_fees after custody in NAV_ORDER and the finance group (payables, payments, custody kept together)', () =>
  ((SRC.admin.match(/'payables', 'payments', 'custody', 'tx_fees', 'margins'/g) || []).length === 2) || 'nav');
check('app-shell.js: finance item #tx_fees for finance readers + fallback labels ar / en', () =>
  (/\{ id: 'tx_fees', key: 'fee\.nav_title', href: 'admin\.html#tx_fees', icon: 'receipt', allow: R\.finRead \}/.test(SRC.shell)
    && (SRC.shell.match(/'fee\.nav_title':/g) || []).length === 2) || 'shell');
check('plat-chrome.js: tx_fees in the finance group after custody', () => /'payments', 'custody', 'tx_fees', 'margins'/.test(SRC.chrome) || 'chrome');
check('sw.js: VERSION 2026-12-07.13 or newer, comment starts with "owner: ", earlier notes kept; fee.css / fee-statement.js / i18n/fee.js / ops/fee-reader.js / i18n/feer.js precached', () => {
  const m = SW.match(/var VERSION = '([^']+)';\s+\/\/ (.{7})/) || [];
  return ((m[1] || '').localeCompare('2026-12-07.13', undefined, { numeric: true }) >= 0 && m[2] === 'owner: ' && /owner: new transaction flow, phase 5/.test(SW)
    && /ops\/fee-reader\.js new/.test(SW.slice(0, 13000))   // later notes are prepended: the window grows with them (+ ج8 phase 4, + "Marsa" in English only 2026-12-14)
    && SW.indexOf('owner: new transaction flow, phase 4 — the read-only search in the accounting program') !== -1
    && ["'assets/css/pages/fee.css'", "'assets/js/fin/fee-statement.js'", "'assets/i18n/fee.js'", "'assets/js/ops/fee-reader.js'", "'assets/i18n/feer.js'"]
      .every(x => SW.indexOf(x) !== -1)) || J(m.slice(1));
});
check('admin.html: the transaction-page reader is loaded: i18n/feer.js after i18n/fee.js; ops/fee-reader.js after ops/alerts.js, before ops/tx-view.js and admin.js', () => {
  const i = s => ADMIN_HTML.indexOf(s);
  return (i('i18n/feer.js') > i('i18n/fee.js') && i('ops/fee-reader.js') > i('ops/alerts.js') && i('ops/fee-reader.js') < i('ops/tx-view.js')
    && i('ops/fee-reader.js') < i('assets/js/admin.js')) || 'order';
});
check('admin.js: the section fee-invoices is mapped to the documents tab (TX_TAB_OF)', () => /'fee-invoices': 'docs'/.test(SRC.admin) || 'tab');
let FD = null;
check('i18n/fee.js: ar and en have the same keys and the same {vars}', () => {
  const dd = {};
  vm.runInNewContext(SRC.feeDict, { window: { MarsaI18n: { register(ns, d) { dd[ns] = d; } } } });
  FD = dd.fee;
  const vars = s => (String(s).match(/\{[a-z]+\}/g) || []).sort().join();
  const ak = Object.keys(FD.ar).sort(), ek = Object.keys(FD.en).sort();
  const bad = ak.filter(k => vars(FD.ar[k]) !== vars(FD.en[k]));
  return (ak.length > 80 && J(ak) === J(ek) && !bad.length) || J({ onlyAr: ak.filter(k => ek.indexOf(k) === -1), onlyEn: ek.filter(k => ak.indexOf(k) === -1), bad });
});
check('i18n/fee.js: every fee key used by fee-statement.js (T), export.js (ft) and payments.js (FT) exists, incl. the label families', () => {
  const used = new Set();
  [[SRC.view, /\bT\('([a-z_]+)'/g], [SRC.exp, /\bft\('([a-z_]+)'/g], [SRC.pay, /\bFT\('([a-z_]+)'/g]].forEach(p => { let m; while ((m = p[1].exec(p[0]))) used.add(m[1]); });
  ['status_unpaid', 'status_paid', 'status_undocumented', 'payer_office', 'payer_client', 'tone_red', 'tone_yellow', 'tone_green', 'tone_grey', 'mm_importer', 'mm_bl', 'mm_container',
    'period_today', 'period_week', 'period_month', 'period_all', 'tile_office', 'tile_client', 'tile_unpaid', 'tile_unrec', 'tile_red', 'tile_yellow'].forEach(k => used.add(k));
  const miss = [...used].filter(k => !/_$/.test(k) && (FD.ar[k] == null || FD.en[k] == null));
  return (used.size > 50 && !miss.length) || J(miss);
});
check('i18n: colours always with words — «متأخرة» red, «تختلف عن المعاملة» yellow, green paid with proof, grey archive', () =>
  (/متأخر/.test(FD.ar.tone_red) && /تختلف/.test(FD.ar.tone_yellow) && /إثبات/.test(FD.ar.tone_green) && /أرشيف/.test(FD.ar.tone_grey) && /late/i.test(FD.en.tone_red)) || J([FD.ar.tone_red, FD.ar.tone_yellow, FD.ar.tone_green, FD.ar.tone_grey]));
check('i18n: no Hindi digits in either language', () => !/[\u0660-\u0669\u06F0-\u06F9]/.test(SRC.feeDict) || 'digits');
check('fee.css: scoped to the statement / the pay banner; tone rows with the meaning colours; LTR mono numbers; no navy', () =>
  (/\.fee-statement \.rpt-table tbody tr\.fee-tone-red/.test(CSS) && /\.fee-statement \.rpt-table tbody tr\.fee-tone-yellow/.test(CSS) && /\.fee-statement \.rpt-table tbody tr\.fee-tone-green/.test(CSS)
    && /\.fee-mono[^{]*\{[^}]*monospace[^}]*direction: ltr/.test(CSS) && !/navy|#1e3a8a|#0b1f44/i.test(CSS)
    && CSS.split('\n').filter(l => /^[.\[@]/.test(l) && !/^(\.fee-|\.pay-fee-|\[dir="ltr"\] \.fee-|@media)/.test(l)).length === 0) || 'css');
check('fee-statement.js: reads only list_tx_fee_invoices / list_tx_fee_types / service items (+ the receipt: listDocuments / documentUrl); writes only saveTxFeeType; no AI, no payment writes', () => {
  const calls = (SRC.view.match(/U\.call\(api, '([A-Za-z]+)'/g) || []).map(x => x.slice(13, -1));
  return (J([...new Set(calls)].sort()) === J(['documentUrl', 'listDocuments', 'listServiceItems', 'listTxFeeInvoices', 'listTxFeeTypes', 'saveTxFeeType']) && !/aiExtract|recordFeeInvoicePayment|recordPaymentBundle/.test(SRC.view)) || J(calls);
});
check('every MarsaApi call of the new screens exists in supa.js (and in its export list)', () => {
  const names = ['listTxFeeInvoices', 'listTxFeeTypes', 'saveTxFeeType', 'getTxFeeInvoice', 'recordFeeInvoicePayment', 'listServiceItems', 'listDocuments', 'documentUrl'];
  const miss = names.filter(n => !new RegExp('function ' + n + '\\(').test(SRC.supa) || !new RegExp('\\b' + n + ': ' + n + '\\b|\\b' + n + ',').test(SRC.supa));
  return !miss.length || J(miss);
});

/* ------------------------------------------------------------ context */
const dicts = { ar: {}, en: {} }; let LANG = 'ar';
const I18N = {
  register(ns, d) { ['ar', 'en'].forEach(l => Object.keys((d && d[l]) || {}).forEach(k => { dicts[l][ns + '.' + k] = d[l][k]; })); },
  t(key, vars) { let s = dicts[LANG][key] != null ? dicts[LANG][key] : (dicts.ar[key] != null ? dicts.ar[key] : key); if (vars) Object.keys(vars).forEach(k => { s = s.split('{' + k + '}').join(String(vars[k])); }); return s; },
  has(key) { return dicts.ar[key] != null; }, lang() { return LANG; }, brand() { return 'Marsa'; }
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
    addEventListener() {}, removeEventListener() {}, dispatchEvent() {}, innerWidth: 1366, innerHeight: 900, MARSA_CONFIG: {} };
  w.window = w;
  class FileReader { readAsDataURL(f) { setTimeout(() => { this.result = 'data:' + f.type + ';base64,QUJD'; this.onload && this.onload(); }, 0); } }
  class FakeFile { constructor(parts, name, o) { this.name = name; this.type = (o && o.type) || ''; this.size = 10; this.lastModified = 1; } }
  const c = { window: w, document, location, history: { state: null, replaceState(s, t, u) { hashes.push(u); location.hash = u; } }, FileReader, File: FakeFile,
    fetch: () => Promise.resolve({ ok: true, blob: () => Promise.resolve({ type: 'application/pdf', size: 10 }) }),
    Intl, Date, Math, String, Object, Array, JSON, Number, RegExp, parseInt, parseFloat, isFinite, isNaN, Promise, setTimeout, clearTimeout, setInterval, clearInterval,
    encodeURIComponent, decodeURIComponent, Error, TextDecoder, TextEncoder, Uint8Array, DataView, ArrayBuffer, Blob,
    Event: function (t, x) { this.type = t; Object.assign(this, x || {}); }, CustomEvent: function (t) { this.type = t; }, console };
  vm.createContext(c);
  ['rptDict', 'lrptDict', 'opsDict', 'payDict', 'feeDict', 'alerts', 'xlite', 'xlsx', 'exp', 'colfilter', 'norm', 'inv', 'payai', 'draft', 'pay', 'view']
    .forEach(k => vm.runInContext(SRC[k], c, { filename: F[k] }));
  return { document, w, c, hashes };
}
const base = context();
const P = base.w.MarsaOps.views.tx_fees._pure, PP = base.w.MarsaOps.finPay.pure, K = base.w.MarsaExport.kit();

const TX1 = 'aaaaaaaa-0000-4000-8000-000000000001', TX2 = 'aaaaaaaa-0000-4000-8000-000000000002';
const FEE1 = 'ffffffff-0000-4000-8000-000000000001', FEE2 = 'ffffffff-0000-4000-8000-000000000002', FEE3 = 'ffffffff-0000-4000-8000-000000000003', FEE4 = 'ffffffff-0000-4000-8000-000000000004';
const PAY1 = 'bbbbbbbb-0000-4000-8000-000000000001';
const T_PORT = { id: 't-port', code: 'port', label_ar: 'أجور الموانئ', label_en: 'Port charges', service_code: 'port_charges', default_party_id: 'p2', red_after_days: 3 };
const T_EXT = { id: 't-ext', code: 'extension', label_ar: 'تمديد', label_en: 'Extension', service_code: null, default_party_id: null, red_after_days: 3 };
function feeRow(o) {
  return Object.assign({ id: FEE1, transaction_id: TX1, tx_ref: 'MRS-2026-000001', branch_id: 'b1', client_id: 'c1', client_name: 'تجريبي — عميل', is_archive: false, tx_cancelled: false,
    fee_type: T_PORT, issuer_party_id: null, issuer_name: 'هيئة الموانئ', invoice_no: 'INV-77', payment_no: '123456789', amount: 1150, vat_amount: 150, invoice_date: '2026-12-01',
    due_date: null, date: '2026-12-01', importer_no_read: null, bl_read: null, containers_read: [], document_id: null, status: 'unpaid', payer: null, paid_at: null,
    receipt_document_id: null, has_proof: false, disbursement: null, mismatch: [], tone: 'none', source: 'manual', note: null, hidden: false, can_record: false, version: 1,
    created_at: '2026-12-01T08:00:00Z' }, o || {});
}
function rowsAll() {
  return [
    feeRow({ id: FEE1, tone: 'red', due_date: '2026-12-02' }),
    feeRow({ id: FEE2, transaction_id: TX2, tx_ref: 'MRS-2026-000002', fee_type: T_EXT, invoice_no: 'EXT-9', status: 'paid', payer: 'office', paid_at: '2026-12-03', amount: 500, can_record: true, tone: 'yellow', mismatch: ['bl', 'container'], branch_id: 'b2' }),
    feeRow({ id: FEE3, status: 'paid', payer: 'client', paid_at: '2026-12-04', amount: 300, tone: 'green', receipt_document_id: 'doc-r', disbursement: { id: PAY1, ref: 'PAY-000009', linked: true } }),
    feeRow({ id: FEE4, status: 'undocumented', is_archive: true, tone: 'grey', amount: null, invoice_no: null })
  ];
}
const TOTALS = { office_paid: 500, client_paid: 300, unpaid: 1150, count: 4, undocumented_count: 1, tones: { red: 1, yellow: 1, green: 1, grey: 1, none: 0 } };

(async function main() {
  /* ------------------------------------------------------------ pure */
  section('pure: hash query ↔ state ↔ list filters, tiles, record rule, row class, fee type row');
  eq('defaults: the whole statement («الكل»), nothing else', P.defaults(), { period: 'all', date_from: '', date_to: '', q: '', status: '', payer: '', tone: '', fee_type: '', unrecorded: false, offset: 0 });
  const st = P.fromQuery({ period: 'week', q: 'MRS-1', status: 'paid', payer: 'office', tone: 'red', type: 'port', from: 'bad', to: '2026-12-31' });
  eq('fromQuery: known values kept, a malformed date dropped', [st.period, st.q, st.status, st.payer, st.tone, st.fee_type, st.date_from, st.date_to], ['week', 'MRS-1', 'paid', 'office', 'red', 'port', '', '2026-12-31']);
  eq('fromQuery: unknown period / status / tone / type are dropped', P.fromQuery({ period: 'year', status: 'x', tone: 'blue', type: 'Bad Type', payer: 'me' }), P.defaults());
  eq('toFilters: a date range replaces the period', P.toFilters(Object.assign(P.defaults(), { period: 'week', date_from: '2026-12-01' })), { date_from: '2026-12-01' });
  eq('toFilters: «الكل» sends no period; trimmed search', P.toFilters(Object.assign(P.defaults(), { period: 'all', q: '  INV ' })), { q: 'INV' });
  eq('toFilters: everything by default (no period)', P.toFilters(P.defaults()), {});
  eq('toFilters / toQuery / fromQuery: the «not recorded yet» tile', [P.toFilters(Object.assign(P.defaults(), { unrecorded: true })), P.toQuery(Object.assign(P.defaults(), { unrecorded: true })), P.fromQuery({ unrec: '1' }).unrecorded],
    [{ unrecorded: true }, { unrec: '1' }, true]);
  eq('toQuery: the default month stays out of the hash; the filters go in', P.toQuery(Object.assign(P.defaults(), { q: 'x', fee_type: 'port', tone: 'red' })), { q: 'x', tone: 'red', type: 'port' });
  eq('toQuery ∘ fromQuery round trip', P.toQuery(P.fromQuery(P.toQuery(st))), P.toQuery(st));
  const s1 = P.tileToggle(P.defaults(), 'office');
  eq('tile «paid by the office» → status paid + payer office; again = undo', [s1.status, s1.payer, P.tileOn(s1, 'office'), P.tileToggle(s1, 'office').status, P.tileToggle(s1, 'office').payer], ['paid', 'office', true, '', '']);
  eq('tile «not paid» → status unpaid without a payer; red / yellow → the tone', [P.tileToggle(s1, 'unpaid').status, P.tileToggle(s1, 'unpaid').payer, P.tileToggle(P.defaults(), 'red').tone, P.tileToggle(P.tileToggle(P.defaults(), 'red'), 'red').tone], ['unpaid', '', 'red', '']);
  const apiW = { can: (set, b) => set === 'finWrite' && b !== 'b9' }, apiR = { can: () => false };
  eq('canRecord: the server\'s can_record AND finWrite at the row\'s branch; hidden rows never',
    [P.canRecord(apiW, { can_record: true, branch_id: 'b1' }), P.canRecord(apiW, { can_record: false, branch_id: 'b1' }), P.canRecord(apiR, { can_record: true }), P.canRecord(apiW, { can_record: true, branch_id: 'b9' }), P.canRecord(apiW, { can_record: true, hidden: true })],
    [true, false, false, false, false]);
  eq('rowClass: tone class, clickable only with a transaction id', [P.rowClass({ tone: 'red', transaction_id: TX1 }), P.rowClass({ tone: 'none', transaction_id: 'x' }), P.rowClass({ tone: 'grey', hidden: true, transaction_id: TX1 })],
    ['fee-row fee-tone-red is-clickable', 'fee-row', 'fee-row fee-tone-grey is-hidden is-clickable']);
  eq('typeRow: a new type carries its code (lower case); defaults 3 days / sort 100', P.typeRow({ code: ' Port_X ', label_ar: ' رسوم ', label_en: '', red_after_days: '', sort_order: '', is_active: true }),
    { label_ar: 'رسوم', label_en: null, sort_order: 100, action_code: null, service_code: null, red_after_days: 3, hidden: false, is_active: true, code: 'port_x' });
  eq('typeRow: an edit carries the id, never the code', P.typeRow({ code: 'zzz', label_ar: 'أ', red_after_days: '5', sort_order: '20', hidden: true, is_active: false, service_code: 'port_charges' }, { id: 't1' }),
    { label_ar: 'أ', label_en: null, sort_order: 20, action_code: null, service_code: 'port_charges', red_after_days: 5, hidden: true, is_active: false, id: 't1' });

  /* ------------------------------------------------------------ export def */
  section('export: defs.tx_fees');
  const D = K.defs.tx_fees;
  check('def: report tx_fees, list_tx_fee_invoices, paged, in the export list of supa.js, org view reset', () =>
    (D && D.report === 'tx_fees' && D.method === 'listTxFeeInvoices' && D.paged === true && /'fasah_recon', 'tx_fees'(, 'transport_sheet')?\], EXPORT_FORMATS/.test(SRC.supa)
      && /var ORG_VIEWS = \[[^\]]*'tx_fees'(, 'transport_sheet')?\]/.test(SRC.exp)) || 'def');
  const cols = D.columns({});
  eq('columns: date, transaction, client, type, issuer, invoice no., SADAD no., amount, status, payer, proof, note (file only)', cols.map(c => c.key),
    ['date', 'tx_ref', 'client_name', 'fee_type', 'issuer_name', 'invoice_no', 'payment_no', 'amount', 'status', 'payer', 'proof', 'note']);
  check('columns: invoice / SADAD numbers LTR mono; amount money; only «note» is file-only', () =>
    (cols.filter(c => c.ltr && c.cls === 'fee-mono').map(c => c.key).join() === 'invoice_no,payment_no' && cols.find(c => c.key === 'amount').type === 'money'
      && cols.filter(c => c.fileOnly).map(c => c.key).join() === 'note') || 'cols');
  const R = rowsAll();
  eq('values: status + payer words, proof words, the note = tone words + what differs', [cols.find(c => c.key === 'status').value(R[1]), cols.find(c => c.key === 'payer').value(R[1]),
    cols.find(c => c.key === 'proof').value(R[2]), cols.find(c => c.key === 'proof').value(R[0]), cols.find(c => c.key === 'note').value(R[1]), cols.find(c => c.key === 'note').value(R[0])],
    [FD.ar.status_paid, FD.ar.payer_office, FD.ar.proof_payment.replace('{ref}', 'PAY-000009'), FD.ar.proof_none, FD.ar.tone_yellow + '؛ ' + FD.ar.mm_bl + '؛ ' + FD.ar.mm_container, FD.ar.tone_red]);
  eq('cell tones for the file: red → danger, yellow → warning, others none', R.map(x => cols.find(c => c.key === 'status').tone(x)), ['danger', 'warning', null, null]);
  check('proof cell: a receipt opens through the screen\'s ctx.onReceipt (a button), words only without it', () => {
    const pc = cols.find(c => c.key === 'proof'), x = Object.assign({}, R[0], { receipt_document_id: 'feedddd0-0000-4000-8000-000000000001', disbursement: null });
    const got = [];
    const b = pc.cell(x, { onReceipt: y => got.push(y.receipt_document_id) });
    b.click();
    const sp = pc.cell(x, {});
    return (b.tagName === 'BUTTON' && b.getAttribute('data-act') === 'fee-receipt' && got.length === 1 && sp.tagName === 'SPAN' && sp.textContent === FD.ar.proof_receipt) || J({ t: b.tagName, got });
  });
  const tr = D.totalsRows({ total: 4, totals: TOTALS });
  eq('totals rows: count, office, client, unpaid', tr.map(r => [r.tx_ref, r.amount == null ? null : r.amount]),
    [[FD.ar.tot_n.replace('{n}', '4'), null], [FD.ar.tot_office, 500], [FD.ar.tot_client, 300], [FD.ar.tot_unpaid, 1150]]);
  eq('verify: count and the office total checked against the rows', [D.verify(R, { totals: TOTALS }), D.verify(R.slice(1), { totals: TOTALS }), D.verify(R, { totals: Object.assign({}, TOTALS, { office_paid: 1 }) })], [null, 'count', 'office_paid']);
  eq('criteria: period, status, type (its label), tone in words', D.criteria({ period: 'week', status: 'paid', fee_type: 'port', tone: 'red' }, { types: [T_PORT] }),
    [[FD.ar.crit_period, FD.ar.period_week], [FD.ar.crit_status, FD.ar.status_paid], [FD.ar.crit_type, 'أجور الموانئ'], [FD.ar.crit_tone, FD.ar.tone_red]]);
  const rc0 = [];
  await D.read({ orgId: 'org', MarsaApi: { listTxFeeInvoices: (o, f) => { rc0.push([o, f]); return ok({ rows: [] }); } } }, { period: 'all', limit: 500 });
  eq('read: list_tx_fee_invoices(orgId, filters) — the org first (fetchAll / export use it)', rc0, [['org', { period: 'all', limit: 500 }]]);

  /* ------------------------------------------------------------ render */
  async function show(o) {
    o = o || {};
    const ctx = context(), rc = [], log = { go: [], toasts: [] };
    const U = ctx.w.MarsaOps.ui;
    const roles = o.roles || ['accounts_manager'];
    const A = Object.assign({
      listTxFeeInvoices: (org, f) => { rc.push(['list', org, JSON.parse(J(f))]); return o.listErr ? err(o.listErr) : ok({ total: (o.rows || rowsAll()).length, limit: 200, offset: 0, today: '2026-12-09', rows: o.rows || rowsAll(), totals: TOTALS }); },
      listTxFeeTypes: org => { rc.push(['types', org]); return ok([T_PORT, T_EXT]); },
      listServiceItems: f => { rc.push(['items', f]); return ok([{ id: 'svc2', code: 'port_charges', name_ar: 'أجور الموانئ' }]); },
      saveTxFeeType: r => { rc.push(['saveType', JSON.parse(J(r))]); return ok(Object.assign({ id: 't-new' }, r)); },
      logReportExport: p => { rc.push(['log', p]); return ok({ id: 'x' }); }
    }, o.A || {});
    const api = {
      orgId: 'org', roles, userId: 'u', branches: [{ id: 'b1', name_ar: 'جدة' }, { id: 'b2', name_ar: 'الدمام' }],
      can(set, b) {
        if (set === 'orgAdmin') return roles.indexOf('admin') !== -1;
        if (set === 'finRead') return roles.some(r => ['accountant', 'accounts_manager', 'branch_manager', 'supervisor', 'admin'].indexOf(r) !== -1);
        if (set === 'finWrite') return roles.some(r => ['accountant', 'accounts_manager', 'branch_manager', 'admin'].indexOf(r) !== -1) && b !== 'b2-ro';
        return false;
      },
      t: k => k, el: U.el, toast(m, t) { log.toasts.push([m, t]); }, confirm: () => Promise.resolve(true), go(h) { log.go.push(h); },
      label: (d, c) => c, fmtMoney: (n, c) => (+n).toFixed(2) + ' ' + (c || 'SAR'), fmtDate: v => String(v), isEn: () => false, errText: e => (e && e.message) || 'err',
      newIdemKey: () => 'k', hashQuery: () => o.q || {}, MarsaApi: A
    };
    const root = ctx.document.createElement('div'); ctx.document.body.appendChild(root);
    if (o.reset !== false) ctx.w.MarsaOps.views.tx_fees._reset();
    await ctx.w.MarsaOps.views.tx_fees.render(root, api); await settle(12);
    return { ctx, root, rc, log, api };
  }
  const txt = n => (n && n.textContent) || '';
  const lists = v => v.rc.filter(x => x[0] === 'list');

  section('render: the statement');
  let v = await show();
  check('view: finance readers, title key fee.nav_title, receipt icon, _reset for an org switch', () => {
    const V = v.ctx.w.MarsaOps.views.tx_fees;
    return (V.allow === 'finRead' && V.titleKey === 'fee.nav_title' && V.icon === 'receipt' && typeof V._reset === 'function') || 'meta';
  });
  eq('first load: list_tx_fee_invoices(org, {limit 200, offset 0}) — the whole statement', lists(v)[0], ['list', 'org', { limit: 200, offset: 0 }]);
  check('title + sub from i18n; six tiles: office / client / unpaid (SAR) + not recorded / late / differs counts', () => {
    const t = v.root.querySelectorAll('[data-tile]');
    return (txt(v.root.querySelector('.ops-title')) === FD.ar.nav_title && t.length === 6 && J(t.map(x => x.getAttribute('data-tile'))) === J(['office', 'client', 'unpaid', 'unrec', 'red', 'yellow'])
      && /500\.00 SAR/.test(txt(t[0])) && /300\.00 SAR/.test(txt(t[1])) && /1150\.00 SAR/.test(txt(t[2])) && /^1/.test(txt(t[4])) && /^1/.test(txt(t[5]))
      && t[4].className.indexOf('adm-tile-danger') !== -1 && t[5].className.indexOf('adm-tile-warning') !== -1) || t.map(txt);
  });
  check('period chips: today / week / month / all; «الكل» pressed', () => {
    const ch = v.root.querySelectorAll('[data-period]');
    return (J(ch.map(c => c.getAttribute('data-period'))) === J(['today', 'week', 'month', 'all']) && ch[3].getAttribute('aria-pressed') === 'true' && ch[2].getAttribute('aria-pressed') === 'false'
      && txt(ch[0]) === FD.ar.period_today) || ch.map(c => c.getAttribute('aria-pressed'));
  });
  const trs = () => v.root.querySelectorAll('tbody tr').filter(r => r.getAttribute('data-id'));
  check('rows: one per fee invoice with its tone class; the totals in the table foot', () =>
    (J(trs().map(r => r.className)) === J(['fee-row fee-tone-red is-clickable', 'fee-row fee-tone-yellow is-clickable', 'fee-row fee-tone-green is-clickable', 'fee-row fee-tone-grey is-clickable'])
      && v.root.querySelectorAll('tfoot tr').length === 4) || trs().map(r => r.className));
  check('colour words in the status cell: «متأخرة», «تختلف عن المعاملة» + what differs, green, grey', () => {
    const r = trs();
    return (txt(r[0]).indexOf(FD.ar.tone_red) !== -1 && txt(r[1]).indexOf(FD.ar.tone_yellow) !== -1 && txt(r[1]).indexOf(FD.ar.mm_bl) !== -1 && txt(r[1]).indexOf(FD.ar.mm_container) !== -1
      && txt(r[2]).indexOf(FD.ar.tone_green) !== -1 && txt(r[3]).indexOf(FD.ar.tone_grey) !== -1 && txt(r[3]).indexOf(FD.ar.status_undocumented) !== -1) || r.map(txt);
  });
  check('the screen has no «note» column (file only); invoice and SADAD numbers LTR', () => {
    const ths = v.root.querySelectorAll('thead th');
    const inv = trs()[0].querySelectorAll('td')[5];
    return (ths.length === 11 && !ths.some(h => txt(h).indexOf(FD.ar.c_note) !== -1) && inv.className.indexOf('fee-mono') !== -1 && !!inv.querySelector('bdi')) || ths.map(txt);
  });
  check('proof cell: the linked payment opens #payments/<id>; «سجّل في السدادات» only where the server allows and the user writes finance', () => {
    const r = trs();
    const a = r[2].querySelector('a.fee-proof-link');
    return (a && a.getAttribute('href') === '#payments/' + PAY1 && !!r[1].querySelector('[data-act="fee-record"]') && !r[0].querySelector('[data-act="fee-record"]')
      && !r[3].querySelector('[data-act="fee-record"]')) || r.map(x => !!x.querySelector('[data-act="fee-record"]'));
  });
  trs()[1].querySelector('[data-act="fee-record"]').click(); await settle();
  eq('«سجّل في السدادات» → the payment form prefilled from the fee invoice', v.log.go.slice(-1), ['#payments/new?fee=' + FEE2]);
  const box = v.root.querySelector('.fee-table');
  const td0 = trs()[0].querySelectorAll('td')[2];
  box.dispatch('click', { target: td0, button: 0 }); await settle();
  eq('a click anywhere on a row opens the transaction screen #txv/<id>', v.log.go.slice(-1), ['#txv/' + TX1]);
  const n0 = v.log.go.length;
  box.dispatch('click', { target: trs()[0].querySelector('a.ops-ref'), button: 0 });
  box.dispatch('click', { target: trs()[1].querySelector('[data-act="fee-record"]'), button: 0 });
  box.dispatch('click', { target: td0, button: 0, ctrlKey: true });
  eq('links, buttons and ctrl-clicks keep their own behaviour (no row navigation)', v.log.go.length, n0);

  section('filters: chips, tiles, search, dates, hash');
  v.root.querySelector('[data-period="week"]').click(); await settle(12);
  eq('chip «الأسبوع» → period week, offset 0', lists(v).slice(-1)[0][2], { period: 'week', limit: 200, offset: 0 });
  check('the hash carries the filters (#tx_fees?period=week)', () => /^#tx_fees\?period=week$/.test(v.ctx.hashes.slice(-1)[0] || '') || J(v.ctx.hashes));
  v.root.querySelector('[data-tile="red"]').click(); await settle(12);
  eq('tile «متأخرة» → tone red', lists(v).slice(-1)[0][2], { period: 'week', tone: 'red', limit: 200, offset: 0 });
  check('tile pressed state follows the filter', () => v.root.querySelector('[data-tile="red"]').getAttribute('aria-pressed') === 'true' || 'pressed');
  v.root.querySelector('[data-tile="red"]').click(); await settle(12);
  v.root.querySelector('[data-tile="office"]').click(); await settle(12);
  eq('tile again = undo; tile «سددها المكتب» → status paid + payer office', lists(v).slice(-1)[0][2], { period: 'week', status: 'paid', payer: 'office', limit: 200, offset: 0 });
  const search = v.root.querySelector('input[type="search"]');
  search.value = 'INV-77'; search.dispatch('input'); await new Promise(r => setTimeout(r, 400)); await settle(12);
  check('search → q; the search box stays (focus kept)', () => (lists(v).slice(-1)[0][2].q === 'INV-77' && v.root.querySelector('input[type="search"]') === search) || J(lists(v).slice(-1)[0]));
  const from = v.root.querySelector('input[name="date_from"]');
  from.value = '2026-12-01'; from.dispatch('change'); await settle(12);
  check('a from date replaces the period chips; no chip pressed', () => {
    const f = lists(v).slice(-1)[0][2];
    return (f.date_from === '2026-12-01' && !f.period && v.root.querySelectorAll('[data-period]').every(c => c.getAttribute('aria-pressed') === 'false')) || J(f);
  });
  const clear = v.root.querySelector('[data-act="fee-clear"]');
  clear.click(); await settle(12);
  eq('«مسح» → back to the whole statement', lists(v).slice(-1)[0][2], { limit: 200, offset: 0 });
  v.root.querySelector('[data-tile="unrec"]').click(); await settle(12);
  eq('tile «مسددة ولم تُسجَّل» → unrecorded: true', lists(v).slice(-1)[0][2], { unrecorded: true, limit: 200, offset: 0 });
  v.root.querySelector('[data-tile="unrec"]').click(); await settle(12);
  v = await show({ q: { period: 'today', tone: 'yellow', type: 'port' } });
  eq('#tx_fees?period=today&tone=yellow&type=port opens filtered', lists(v)[0][2], { period: 'today', tone: 'yellow', fee_type: 'port', limit: 200, offset: 0 });

  section('roles, empty, error');
  v = await show({ roles: ['supervisor'] });
  check('finance reader without write (supervisor): rows, no record button, no fee types card', () =>
    (v.root.querySelectorAll('tbody tr[data-id]').length === 4 && !v.root.querySelector('[data-act="fee-record"]') && !v.root.querySelector('[data-card="fee-types"]')) || 'ro');
  v = await show({ roles: ['clearance_staff'] });
  check('not a finance reader: forbidden state, nothing read', () => (!lists(v).length && !v.root.querySelector('table')) || 'forbidden');
  v = await show({ rows: [] });
  check('no rows: a calm empty state with «مسح»', () => (txt(v.root).indexOf(FD.ar.empty_title) !== -1 && !!v.root.querySelector('[data-act="fee-clear-empty"]') && !v.root.querySelector('table')) || txt(v.root).slice(0, 200));
  v = await show({ listErr: 'MRS_INTERNAL' });
  check('error: an error state with retry; tiles show «—»', () =>
    (!!v.root.querySelector('.alert-danger') && v.root.querySelectorAll('[data-tile]').every(t => txt(t.querySelector('.stat-value')) === '—')) || txt(v.root).slice(0, 200));
  v.root.querySelector('.alert-danger button').click(); await settle(12);
  eq('retry reads again', lists(v).length, 2);

  section('fee types settings (org admin)');
  v = await show({ roles: ['admin'] });
  const det = v.root.querySelector('[data-card="fee-types"]');
  check('admin: the folded card is there, nothing read before it opens', () => (det && det.tagName === 'DETAILS' && !v.rc.some(x => x[0] === 'types')) || 'card');
  det.open = true; det.dispatch('toggle'); await settle(12);
  check('opened: types listed with code (LTR), label, service item name, red days, state', () => {
    const r = det.querySelectorAll('tr[data-type]');
    return (r.length === 2 && txt(r[0]).indexOf('port') !== -1 && txt(r[0]).indexOf('أجور الموانئ') !== -1 && txt(r[0]).indexOf(FD.ar.t_on) !== -1 && v.rc.some(x => x[0] === 'types' && x[1] === 'org')) || r.map(txt);
  });
  const modal = () => v.ctx.document.querySelector('.ops-modal-backdrop');
  det.querySelector('[data-act="fee-type-add"]').click(); await settle();
  check('new type form: code (pattern), labels, action, service item select, red days, sort, hidden, active', () => {
    const vals = modal().__ops.values();
    return (['code', 'label_ar', 'label_en', 'action_code', 'service_code', 'red_after_days', 'sort_order', 'hidden', 'is_active'].every(k => k in vals) && vals.red_after_days === '3') || J(vals);
  });
  modal().querySelector('[name="code"]').value = 'Bad code';
  modal().querySelector('[name="label_ar"]').value = 'رسوم الفحص';
  modal().querySelector('form').dispatch('submit'); await settle();
  check('a bad code is refused in place; nothing saved', () => (!v.rc.some(x => x[0] === 'saveType') && !!modal()) || 'saved');
  modal().querySelector('[name="code"]').value = 'inspection';
  modal().querySelector('[name="service_code"]').value = 'port_charges';
  modal().querySelector('form').dispatch('submit'); await settle(12);
  eq('save: a tx_fee_types row through saveTxFeeType (RLS, org admin)', v.rc.filter(x => x[0] === 'saveType').map(x => x[1]),
    [{ label_ar: 'رسوم الفحص', label_en: null, sort_order: 100, action_code: null, service_code: 'port_charges', red_after_days: 3, hidden: false, is_active: true, code: 'inspection' }]);

  /* ------------------------------------------------------------ payments prefill */
  section('payments: stateFromFee (pure)');
  const ITEMS = [{ id: 'svc1', code: 'gate_in_appointment', name_ar: 'موعد دخول' }, { id: 'svc2', code: 'port_charges', name_ar: 'أجور الموانئ' }];
  const sf = PP.stateFromFee(feeRow({ status: 'paid', payer: 'office', paid_at: '2026-12-03' }), ITEMS, '2026-12-09');
  eq('office paid → org_paid; the type\'s service item; the transaction; claim no. = invoice no.; SADAD; amounts; date; issuer = the type\'s default party',
    [sf.movement_type, sf.service_item_id, sf.tx && sf.tx.id, sf.tx && sf.tx.ref, sf.claim_no, sf.method, sf.sadad_number, sf.expected_amount, sf.paid_amount, sf.invoice_vat_amount, sf.paid_at, sf.invoice_date, sf.beneficiary_party_id],
    ['org_paid', 'svc2', TX1, 'MRS-2026-000001', 'INV-77', 'sadad', '123456789', '1150.00', '1150.00', '150.00', '2026-12-03', '2026-12-01', 'p2']);
  const sc = PP.stateFromFee(feeRow({ status: 'paid', payer: 'client', fee_type: T_EXT, payment_no: null, issuer_party_id: 'p1', amount: null, paid_at: null }), ITEMS, '2026-12-09');
  eq('client paid → client_direct; no service item without a code; no SADAD number → no method; the row\'s own issuer; today when no paid date',
    [sc.movement_type, sc.service_item_id, sc.method, sc.sadad_number, sc.beneficiary_party_id, sc.paid_amount, sc.paid_at], ['client_direct', '', '', '', 'p1', '', '2026-12-09']);
  eq('draftScope: one draft per fee invoice', PP.draftScope({ fee: FEE2 }), 'pay-form.fee.' + FEE2);

  section('payments: #payments/new?fee=<id>');
  async function payForm(fee, over) {
    const ctx = context(), calls = [], log = { go: [], toasts: [] };
    const A = Object.assign({
      listServiceItems: o => { calls.push(['items']); return ok(ITEMS); },
      listParties: o => { calls.push(['parties']); return ok([{ id: 'p1', name_ar: 'شركة' }, { id: 'p2', name_ar: 'هيئة الموانئ' }]); },
      getTxFeeInvoice: id => { calls.push(['fee', id]); return fee ? ok(fee) : err('MRS_NOT_FOUND'); },
      getTransaction: id => { calls.push(['tx', id]); return ok({ id }); },
      listTransactions: () => ok([]),
      checkPaymentDuplicates: () => ok({ references: [], invoices: [] }),
      listDocuments: o => { calls.push(['docs', o]); return ok([{ id: 'doc-inv', original_name: 'port.pdf', mime_type: 'application/pdf', storage_path: 'x/port.pdf' }]); },
      documentUrl: (d, s) => { calls.push(['url', d.id, s]); return ok('https://storage.invalid/signed'); },
      uploadFinanceDocument: (o) => { calls.push(['upload', o.kind, o.file.name]); return ok({ id: 'fd-' + o.file.name }); },
      recordFeeInvoicePayment: (id, p, o) => { calls.push(['recordFee', id, JSON.parse(J(p)), o]); return ok({ payment: { id: PAY1, ref: 'PAY-000050' }, fee: Object.assign({}, fee, { disbursement: { id: PAY1, linked: true } }) }); },
      recordPaymentBundle: () => { calls.push(['bundle']); return ok({ id: 'x' }); }
    }, over || {});
    const api = { orgId: 'org', userId: 'u', roles: ['accounts_manager'], branches: [{ id: 'b1', name_ar: 'جدة', is_active: true }], orgName: 'مؤسسة الاختبار', can: () => true,
      t: (k, x) => I18N.t(k, x), el: null, MarsaApi: A, toast: (m, t) => log.toasts.push([t, m]), confirm: () => Promise.resolve(true), go: h => log.go.push(h), refresh() {},
      newIdemKey: () => 'key', label: (d, c) => c, fmtMoney: (n, c) => (+n).toFixed(2) + ' ' + (c || 'SAR'), fmtDate: x => String(x), errText: e => (e && e.message) || 'err',
      isEn: () => false, who: () => 'أنا', hashQuery: () => ({ fee: FEE2 }) };
    const root = ctx.document.createElement('div'); ctx.document.body.appendChild(root);
    await ctx.w.MarsaOps.views.payments.render(root, api, 'new'); await settle(12);
    return { ctx, root, calls, log };
  }
  const byName = (root, n) => root.querySelector('[data-name="' + n + '"]');
  const setVal = (root, n, x) => { const c = byName(root, n); if (!c) throw new Error('no control ' + n); c.value = x; c.dispatch(c.tagName === 'SELECT' ? 'change' : 'input'); return c; };
  const FEE_P = feeRow({ id: FEE2, status: 'paid', payer: 'office', paid_at: '2026-12-03', can_record: true, document_id: 'doc-inv', amount: 1150 });
  let pf = await payForm(FEE_P);
  check('reads the fee invoice (get_tx_fee_invoice) and prefills: the transaction, claim no., SADAD no., amount, service item', () =>
    (pf.calls.some(x => x[0] === 'fee' && x[1] === FEE2) && byName(pf.root, 'claim_no').value === 'INV-77' && byName(pf.root, 'sadad_number').value === '123456789'
      && byName(pf.root, 'paid_amount').value === '1150.00' && byName(pf.root, 'service_item_id').value === 'svc2' && /MRS-2026-000001/.test(pf.root.textContent)
      && !pf.calls.some(x => x[0] === 'tx')) || pf.root.textContent.slice(0, 300));
  check('banner: what the payment comes from + the movement note; back goes to #tx_fees', () => {
    const b = pf.root.querySelector('.pay-fee-banner');
    return (b && b.getAttribute('data-fee') === FEE2 && /INV-77/.test(b.textContent) && b.textContent.indexOf(FD.ar.pay_mt_note) !== -1
      && pf.root.querySelectorAll('a').some(a => a.getAttribute('href') === '#tx_fees' && a.textContent === FD.ar.pay_back)) || (b ? b.textContent : 'no banner');
  });
  const att = pf.root.querySelector('[data-act="fee-attach-entity_invoice"]');
  check('the invoice file of the transaction can be attached (one button; no receipt button without a receipt)', () =>
    (!!att && !pf.root.querySelector('[data-act="fee-attach-payment_proof"]')) || 'attach');
  att.click(); await settle(12);
  check('attach: listDocuments of the transaction → short signed link → the file goes to the attachments picker', () =>
    (pf.calls.some(x => x[0] === 'docs' && x[1].transactionId === TX1) && pf.calls.some(x => x[0] === 'url' && x[1] === 'doc-inv' && x[2] === 120)
      && pf.root.querySelector('.pay-fee-msg').textContent === FD.ar.pay_attached && /port\.pdf/.test(pf.root.textContent)) || pf.root.querySelector('.pay-fee-msg').textContent);
  setVal(pf.root, 'funding_source', 'org_account'); setVal(pf.root, 'method', 'sadad'); setVal(pf.root, 'sadad_number', '123456789'); setVal(pf.root, 'paying_account', 'الراجحي');
  setVal(pf.root, 'beneficiary_party_id', 'p2');
  pf.root.querySelector('[data-act="save"]').click(); await settle(40);
  const recs = pf.calls.filter(x => x[0] === 'recordFee');
  check('save: record_fee_invoice_payment(fee id, the payment payload, idempotency key) — never record_payment_bundle', () =>
    (recs.length === 1 && recs[0][1] === FEE2 && recs[0][2].movement_type === 'org_paid' && recs[0][2].transaction_id === TX1 && recs[0][2].sadad_number === '123456789'
      && recs[0][2].paid_amount === 1150 && typeof (recs[0][3] || {}).idemKey === 'string' && !pf.calls.some(x => x[0] === 'bundle')) || J(pf.calls.filter(x => x[0] !== 'items' && x[0] !== 'parties')));
  check('success: toast with the payment reference, back to #tx_fees', () => (pf.log.go.slice(-1)[0] === '#tx_fees' && /PAY-000050/.test((pf.log.toasts.slice(-1)[0] || [])[1] || '')) || J(pf.log));
  pf = await payForm(feeRow({ id: FEE2, status: 'unpaid', can_record: false }));
  check('a fee invoice that cannot be recorded (not paid / linked / no right): a warning, no form, nothing saved', () =>
    (pf.root.textContent.indexOf(FD.ar.pay_not_recordable) !== -1 && !pf.root.querySelector('[data-act="save"]')) || pf.root.textContent.slice(0, 200));
  pf = await payForm(null);
  check('a missing fee invoice: «غير موجودة» warning, no form', () => (pf.root.textContent.indexOf(FD.ar.pay_fee_missing) !== -1 && !pf.root.querySelector('[data-act="save"]')) || pf.root.textContent.slice(0, 200));

  /* ------------------------------------------------------------ done */
  console.log('\n' + (fail ? 'FAILED' : 'PASSED') + ': ' + pass + ' passed, ' + fail + ' failed');
  if (fail) { fails.forEach(f => console.log('  - ' + f)); process.exit(1); }
})().catch(e => { console.error(e); process.exit(1); });
